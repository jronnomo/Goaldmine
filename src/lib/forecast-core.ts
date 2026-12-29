// Server write core, shared by the MCP pack and the server actions (so no
// "use server" here).
import { getDb, type ScopedClient } from "@/lib/db";
import { dateKey, parseDateKey, startOfDay } from "@/lib/calendar-core";
import { fetchDailyPoints } from "@/lib/trends-data";
import {
  LOW_KCAL,
  fitForecast,
  projectForecast,
  startPoint,
  type ForecastFit,
  type ForecastProjection,
} from "@/lib/weight-forecast-core";
import { loadHistory } from "@/lib/forecast-data";
import { buildOutlook, normalizeMilestones, referenceError } from "@/lib/forecast-outlook";
import { normalizeInputs } from "@/lib/forecast-schema";
import {
  ForecastError,
  type ForecastFailure,
  type ForecastHistory,
  type ForecastInputs,
  type ForecastOutlook,
  type ForecastRequest,
  type MilestoneDays,
} from "@/lib/forecast-types";

type ScopedTx = Parameters<Parameters<ScopedClient["$transaction"]>[0]>[0];

const errorCode = (e: unknown): unknown =>
  typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined;

/** Prisma's "table does not exist": the migration has not reached this database. */
export const isMissingTable = (e: unknown): boolean => errorCode(e) === "P2021";

export function toFailure(e: unknown): ForecastFailure {
  if (e instanceof ForecastError) {
    return { ok: false, code: e.code, message: e.message, ...e.detail };
  }
  if (isMissingTable(e)) {
    return { ok: false, code: "unavailable", message: "Forecasts aren't available yet." };
  }
  console.error("[forecast] request failed", e);
  return { ok: false, code: "save_failed", message: "That didn't save." };
}

export type PreparedForecast = {
  inputs: ForecastInputs;
  fit: ForecastFit;
  projection: ForecastProjection;
  startKey: string;
  startLabel: string;
  startWeightLb: number;
  startIndex: number;
  history: ForecastHistory;
  milestones: MilestoneDays[];
  outlook: ForecastOutlook;
};

/** Read only. `summary` adds the back-test figures the preview reports. */
export async function prepareForecast(
  req: ForecastRequest,
  o: { now?: Date; summary?: boolean } = {},
): Promise<PreparedForecast> {
  const now = o.now ?? new Date();
  const inputs = normalizeInputs(req);
  const todayKey = dateKey(now);
  const asOf = req.asOf ?? todayKey;
  if (asOf > todayKey) throw new ForecastError("invalid_input", "The start day can't be in the future.");

  const db = await getDb();
  const points = await fetchDailyPoints(db, { to: startOfDay(now) });
  const sp = startPoint(points, asOf);
  const fit = fitForecast(points, {
    asOfKey: sp?.dateKey ?? asOf,
    reference: inputs.reference,
    summary: o.summary ?? false,
  });
  if (!sp) {
    throw new ForecastError("no_recent_weigh_in", "No weigh-in on the start day or the 3 days before it.", {
      reasons: fit.ok ? [{ code: "no_recent_weigh_in", have: 0, need: 1 }] : fit.reasons,
    });
  }
  if (!fit.ok) {
    throw new ForecastError("not_enough_data", "Not enough history for a forecast yet.", { reasons: fit.reasons });
  }
  if (inputs.goalWeightLb >= sp.weightLb) {
    throw new ForecastError("goal_not_below_current", `The goal has to be below the start weight of ${sp.weightLb} lb.`, {
      startWeightLb: sp.weightLb,
    });
  }

  const noFat = referenceError(inputs.reference, [sp.weightLb, inputs.goalWeightLb]);
  if (noFat) throw new ForecastError("invalid_input", noFat);

  const projection = projectForecast(fit, inputs);
  const milestones = normalizeMilestones(req.milestones, sp.weightLb, inputs.goalWeightLb).map((lb) => ({
    lb,
    ...(lb === inputs.goalWeightLb
      ? projection.goalDays
      : projectForecast(fit, { ...inputs, goalWeightLb: lb }).goalDays),
  }));

  const history = await loadHistory(db, points, now, sp.dateKey);
  // Both are UTC midnights, so this is a whole number of calendar days.
  const startIndex = Math.round((Date.parse(sp.dateKey) - history.t0) / 86_400_000);
  const outlook = buildOutlook({
    band: projection.band,
    goalDays: projection.goalDays,
    milestones,
    goalWeightLb: inputs.goalWeightLb,
    reference: inputs.reference,
    lowestWeightLb: fit.lowestWeightLb,
    dailyKcal: inputs.dailyKcal,
    startIndex,
    yearLabels: history.yearLabels,
  });

  return {
    inputs,
    fit,
    projection,
    startKey: sp.dateKey,
    startLabel: history.yearLabels[startIndex] ?? "",
    startWeightLb: sp.weightLb,
    startIndex,
    history,
    milestones,
    outlook,
  };
}

export type SavedReceipt = {
  id: string;
  startKey: string;
  startLabel: string;
  replacedId: string | null;
  prepared: PreparedForecast;
};

/** Archives the active forecast and locks in a new one, in one transaction. */
export async function saveForecast(
  req: ForecastRequest,
  o: { now?: Date; inTx?: (tx: ScopedTx, r: SavedReceipt) => Promise<void> } = {},
): Promise<SavedReceipt> {
  const now = o.now ?? new Date();
  // All the simulating happens before the transaction opens.
  const p = await prepareForecast(req, { now });
  const { reference, ...inputs } = p.inputs;
  if (inputs.dailyKcal < LOW_KCAL) {
    throw new ForecastError("kcal_too_low", `A forecast under ${LOW_KCAL} calories a day can't be saved.`);
  }

  const db = await getDb();
  try {
    return await db.$transaction(async (tx) => {
      const previous = await tx.weightForecast.findFirst({ where: { status: "active" }, select: { id: true } });
      await tx.weightForecast.updateMany({
        where: { status: "active" },
        data: { status: "archived", archivedAt: now },
      });
      const row = await tx.weightForecast.create({
        data: {
          ...inputs,
          status: "active",
          startDate: parseDateKey(p.startKey),
          startWeightLb: p.startWeightLb,
          refBodyFatPct: reference?.bodyFatPct ?? null,
          refWeightLb: reference?.weightLb ?? null,
          milestones: p.milestones,
          engineVersion: p.projection.engineVersion,
          band: p.projection.band,
          goalDays: p.projection.goalDays,
          note: req.note?.trim() || null,
        },
        select: { id: true },
      });
      const receipt: SavedReceipt = {
        id: row.id,
        startKey: p.startKey,
        startLabel: p.startLabel,
        replacedId: previous?.id ?? null,
        prepared: p,
      };
      await o.inTx?.(tx, receipt);
      return receipt;
    });
  } catch (e) {
    // The partial unique index allows one active row per user.
    if (errorCode(e) === "P2002") {
      throw new ForecastError("conflict", "Another forecast was saved at the same time.");
    }
    throw e;
  }
}

export async function archiveForecast(
  id: string,
  now: Date = new Date(),
): Promise<{ id: string; status: "archived"; alreadyArchived: boolean }> {
  const db = await getDb();
  const row = await db.weightForecast.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!row) throw new ForecastError("not_found", "No forecast with that id.");
  const alreadyArchived = row.status === "archived";
  if (!alreadyArchived) {
    await db.weightForecast.update({
      where: { id },
      data: { status: "archived", archivedAt: now },
      select: { id: true },
    });
  }
  return { id, status: "archived", alreadyArchived };
}
