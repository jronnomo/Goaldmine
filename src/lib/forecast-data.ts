// Server only: shared loader for /history, /progress, /forecast and MCP, so
// every surface shows the same numbers. Date helpers come from calendar-core.
import { z } from "zod";
import { getDb, type ScopedClient } from "@/lib/db";
import { USER_TZ, addDays, dateKey, endOfDay, parseDateKey, startOfDay } from "@/lib/calendar-core";
import { fetchDailyPoints } from "@/lib/trends-data";
import type { DailyPoint } from "@/lib/trends-core";
import { resolvePoints, trailingMean } from "@/lib/weight-chart-core";
import {
  HORIZON_DAYS,
  fitForecast,
  medianHeading,
  startPoint,
  type BodyFatReference,
  type ForecastFit,
  type ForecastReason,
} from "@/lib/weight-forecast-core";
import { buildOutlook, defaultMilestones, referenceError } from "@/lib/forecast-outlook";
import { computeStatus, lapsedRecently } from "@/lib/forecast-status";
import {
  ForecastError,
  makeOverlay,
  type ActiveForecastView,
  type ForecastChartSlot,
  type ForecastFormData,
  type ForecastHistory,
  type ForecastPageData,
  type ForecastRange,
  type SavedForecast,
  type SpikeView,
} from "@/lib/forecast-types";

/** Days of labels past the later of today and the start day. */
const LABEL_DAYS_AHEAD = HORIZON_DAYS + 8;
const RECENT_KCAL_DAYS = 14;
const RECENT_KCAL_MIN_LOGGED = 5;
const MAX_SPIKES = 6;
const HEADING_LOOKBACK_DAYS = 7;

/** Whole calendar days from key a to key b. UTC arithmetic, so DST cannot skew it. */
function dayDiff(a: string, b: string): number {
  return Math.round((utcMidnight(b) - utcMidnight(a)) / 86_400_000);
}

function utcMidnight(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

export async function loadHistory(
  db: ScopedClient,
  points: readonly DailyPoint[],
  now: Date,
  startKey?: string,
): Promise<ForecastHistory> {
  const rows = await db.measurement.findMany({
    where: { weightLb: { not: null }, date: { lte: endOfDay(now) } },
    orderBy: [{ date: "asc" }, { id: "asc" }],
    select: { date: true, weightLb: true },
  });
  const readings = resolvePoints(
    rows.map((r) => ({ date: r.date.toISOString(), weight: r.weightLb! })),
  );
  // 7-day trailing mean as of each day's last reading.
  const avgByDay = new Map<string, number>();
  readings.forEach((r, i) => avgByDay.set(dateKey(new Date(r.t)), trailingMean(readings, i)));

  const todayKey = dateKey(now);
  const weighed = points.filter((p) => p.weight !== null);
  let firstKey = weighed[0]?.dateKey ?? todayKey;
  if (startKey && startKey < firstKey) firstKey = startKey;

  const todayIndex = dayDiff(firstKey, todayKey);
  const startIndex = startKey ? dayDiff(firstKey, startKey) : todayIndex;
  const length = Math.max(todayIndex, startIndex) + LABEL_DAYS_AHEAD + 1;

  const short = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: USER_TZ });
  const long = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: USER_TZ });
  const thisYear = todayKey.slice(0, 4);
  const labels: string[] = [];
  const yearLabels: string[] = [];
  let day = parseDateKey(firstKey);
  for (let i = 0; i < length; i++, day = addDays(day, 1)) {
    const label = short.format(day);
    labels.push(label);
    yearLabels.push(dateKey(day).startsWith(thisYear) ? label : long.format(day));
  }

  return {
    t0: utcMidnight(firstKey),
    firstKey,
    labels,
    yearLabels,
    todayIndex,
    weighIns: weighed.map((p) => ({
      i: dayDiff(firstKey, p.dateKey),
      weight: p.weight!,
      avg: avgByDay.get(p.dateKey) ?? p.weight!,
    })),
  };
}

// ── Saved row ────────────────────────────────────────────────────────────────

const Day = z.number().int().nullable();
const GoalDaysSchema = z.object({ p20: Day, p50: Day, p80: Day });
const Series = z.array(z.number()).min(1);
const BandSchema = z.object({ lo: Series, mid: Series, hi: Series });
const MilestonesSchema = z.array(GoalDaysSchema.extend({ lb: z.number() })).nullable();

/** The active forecast, parsed. Throws on read errors and on a malformed row. */
export async function readActiveForecast(db: ScopedClient): Promise<SavedForecast | null> {
  const row = await db.weightForecast.findFirst({
    where: { status: "active" },
    orderBy: { createdAt: "desc" },
    omit: { userId: true },
  });
  if (!row) return null;
  const long = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: USER_TZ });
  const short = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: USER_TZ });
  const thisYear = dateKey(new Date()).slice(0, 4);
  const label = (d: Date) => (dateKey(d).startsWith(thisYear) ? short : long).format(d);
  return {
    id: row.id,
    startKey: dateKey(row.startDate),
    startLabel: label(row.startDate),
    createdKey: dateKey(row.createdAt),
    createdLabel: label(row.createdAt),
    startWeightLb: row.startWeightLb,
    inputs: {
      goalWeightLb: row.goalWeightLb,
      dailyKcal: row.dailyKcal,
      proteinG: row.proteinG,
      carbsG: row.carbsG,
      fatG: row.fatG,
      bigDaysPerMonth: row.bigDaysPerMonth,
      reference:
        row.refBodyFatPct !== null && row.refWeightLb !== null
          ? { bodyFatPct: row.refBodyFatPct, weightLb: row.refWeightLb }
          : null,
    },
    milestones: MilestonesSchema.parse(row.milestones) ?? [],
    band: BandSchema.parse(row.band),
    goalDays: GoalDaysSchema.parse(row.goalDays),
    engineVersion: row.engineVersion,
    note: row.note,
  };
}

// ── Active view ──────────────────────────────────────────────────────────────

const loggedKcal = (points: readonly DailyPoint[], fromKey: string, beforeKey: string): number[] =>
  points.flatMap((p) => (p.dateKey >= fromKey && p.dateKey < beforeKey && p.kcal !== null ? [p.kcal] : []));

const mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;

const recentFromKey = (now: Date) => dateKey(addDays(startOfDay(now), -RECENT_KCAL_DAYS));

/** Where the user is heading now. Null when there is not enough current data. */
function headingFor(
  saved: SavedForecast,
  points: readonly DailyPoint[],
  history: ForecastHistory,
  now: Date,
): { heading: NonNullable<ActiveForecastView["overlay"]["heading"]>; kcal: number } | null {
  try {
    const todayKey = dateKey(now);
    // A jump can leave the newest stretch too short to fit for a few days, so
    // fall back to the last day that did. A failed fit returns before any work.
    let found: { fit: ForecastFit; fromKey: string } | null = null;
    let tried = "";
    for (let back = 0; back <= HEADING_LOOKBACK_DAYS && !found; back++) {
      const sp = startPoint(points, dateKey(addDays(startOfDay(now), -back)));
      if (!sp || sp.dateKey === tried) continue;
      if (sp.dateKey <= saved.startKey) break;
      tried = sp.dateKey;
      const fit = fitForecast(points, {
        asOfKey: sp.dateKey,
        reference: saved.inputs.reference,
        summary: false,
      });
      if (fit.ok) found = { fit, fromKey: sp.dateKey };
    }
    if (!found) return null;
    const { fit } = found;

    const recentKey = recentFromKey(now);
    const recent = loggedKcal(points, recentKey > saved.startKey ? recentKey : saved.startKey, todayKey);
    // Logged intake already contains the big days; the planned figure does not.
    const logged = recent.length >= RECENT_KCAL_MIN_LOGGED;
    const kcal = logged
      ? Math.round(mean(loggedKcal(points, saved.startKey, todayKey)))
      : saved.inputs.dailyKcal;
    const values = medianHeading(fit, kcal, logged ? 0 : saved.inputs.bigDaysPerMonth);
    return { heading: { fromIndex: dayDiff(history.firstKey, found.fromKey), values }, kcal };
  } catch (e) {
    console.error("[forecast] heading failed", e);
    return null;
  }
}

function buildActiveView(
  saved: SavedForecast,
  points: readonly DailyPoint[],
  history: ForecastHistory,
  now: Date,
  defaultRange: ForecastRange,
): ActiveForecastView {
  const startIndex = dayDiff(history.firstKey, saved.startKey);
  const heading = headingFor(saved, points, history, now);
  const weights = points.flatMap((p) => (p.dateKey <= saved.startKey && p.weight !== null ? [p.weight] : []));
  const { goalWeightLb } = saved.inputs;

  const outlook = buildOutlook({
    band: saved.band,
    goalDays: saved.goalDays,
    milestones: saved.milestones,
    goalWeightLb,
    reference: saved.inputs.reference,
    lowestWeightLb: weights.length > 0 ? Math.min(...weights) : null,
    dailyKcal: saved.inputs.dailyKcal,
    startIndex,
    yearLabels: history.yearLabels,
  });
  const status = computeStatus({
    history,
    startIndex,
    createdIndex: dayDiff(history.firstKey, saved.createdKey),
    goalWeightLb,
    band: saved.band,
    lapsed: lapsedRecently(points, saved.startKey, dateKey(now)),
  });
  const overlay = makeOverlay(
    history,
    { startIndex, startWeightLb: saved.startWeightLb, goalWeightLb, band: saved.band, goalDays: saved.goalDays },
    heading?.heading ?? null,
    defaultRange,
  );
  return { saved, overlay, outlook, status, headingKcal: heading?.kcal ?? null };
}

const pointsTo = (db: ScopedClient, now: Date) => fetchDailyPoints(db, { to: startOfDay(now) });

/** Throws on read errors. null = no active forecast. */
export async function loadActiveForecast(
  db: ScopedClient,
  o: { now: Date; defaultRange: ForecastRange },
): Promise<ActiveForecastView | null> {
  const saved = await readActiveForecast(db);
  if (!saved) return null;
  const points = await pointsTo(db, o.now);
  const history = await loadHistory(db, points, o.now, saved.startKey);
  return buildActiveView(saved, points, history, o.now, o.defaultRange);
}

/** Never throws for data or table errors. */
export async function loadForecastChartSlot(
  defaultRange: ForecastRange,
): Promise<ForecastChartSlot> {
  const db = await getDb(); // outside try: an auth redirect must propagate
  try {
    const view = await loadActiveForecast(db, { now: new Date(), defaultRange });
    if (!view) return { overlay: null, link: { kind: "none" } };
    return { overlay: view.overlay, link: { kind: "saved", status: view.status } };
  } catch (e) {
    console.error("[forecast] chart overlay unavailable", e);
    return { overlay: null, link: null };
  }
}

// ── Form ─────────────────────────────────────────────────────────────────────

function recentKcalDefault(points: readonly DailyPoint[], now: Date): number | null {
  const recent = loggedKcal(points, recentFromKey(now), dateKey(now));
  return recent.length >= RECENT_KCAL_MIN_LOGGED ? Math.round(mean(recent) / 10) * 10 : null;
}

function savedMacros(saved: SavedForecast | null): ForecastFormData["defaults"]["macros"] {
  const { proteinG = null, carbsG = null, fatG = null } = saved?.inputs ?? {};
  return proteinG === null || carbsG === null || fatG === null ? null : { proteinG, carbsG, fatG };
}

function buildFormData(a: {
  fit: ForecastFit;
  points: readonly DailyPoint[];
  history: ForecastHistory;
  saved: SavedForecast | null;
  reference: BodyFatReference | null;
  now: Date;
}): ForecastFormData {
  const { fit, points, history, saved, now } = a;
  const startKey = fit.asOfKey;
  const startIndex = dayDiff(history.firstKey, startKey);

  // Carry milestones over only when the user chose them.
  let milestones: number[] = [];
  if (saved) {
    const chosen = saved.milestones.map((m) => m.lb);
    const usual = defaultMilestones(saved.startWeightLb, saved.inputs.goalWeightLb);
    if (chosen.join() !== usual.join()) milestones = chosen;
  }
  const dailyKcal = saved ? saved.inputs.dailyKcal : recentKcalDefault(points, now);

  return {
    fit: { ...fit, runs: [], spikes: [] },
    startKey,
    startIndex,
    startLabel: history.yearLabels[startIndex] ?? "",
    startWeightLb: fit.currentWeightLb,
    todayKey: dateKey(now),
    weighInsAfterStart: points.filter((p) => p.weight !== null && p.dateKey > startKey).length,
    defaults: {
      goalWeightLb: saved?.inputs.goalWeightLb ?? null,
      dailyKcal,
      kcalSource: saved ? "saved" : dailyKcal === null ? null : "recent",
      bigDaysPerMonth: saved?.inputs.bigDaysPerMonth ?? 0,
      reference: a.reference,
      milestones,
      macros: savedMacros(saved),
    },
  };
}

type FormFit =
  | { ok: true; fit: ForecastFit }
  | { ok: false; code: "not_enough_data" | "no_recent_weigh_in"; reasons: ForecastReason[] };

/** A fit that starts at the latest weigh-in on or just before the as-of day. */
function fitFromStart(
  points: readonly DailyPoint[],
  o: { asOfKey: string; reference: BodyFatReference | null; summary: boolean },
): FormFit {
  const sp = startPoint(points, o.asOfKey);
  const fit = fitForecast(points, {
    asOfKey: sp?.dateKey ?? o.asOfKey,
    reference: o.reference,
    summary: o.summary,
  });
  if (!fit.ok) return { ok: false, code: sp ? "not_enough_data" : "no_recent_weigh_in", reasons: fit.reasons };
  if (!sp) return { ok: false, code: "no_recent_weigh_in", reasons: [{ code: "no_recent_weigh_in", have: 0, need: 1 }] };
  return { ok: true, fit };
}

/** For the form when the start day or body fat reading changes. Writes nothing. */
export async function loadRefitForm(o: {
  asOf?: string;
  reference: BodyFatReference | null;
}): Promise<ForecastFormData> {
  const db = await getDb();
  const now = new Date();
  const todayKey = dateKey(now);
  const asOfKey = o.asOf ?? todayKey;
  if (asOfKey > todayKey) throw new ForecastError("invalid_input", "The start day can't be in the future.");

  const saved = await readActiveForecast(db);
  const points = await pointsTo(db, now);
  const history = await loadHistory(db, points, now, saved?.startKey);
  const result = fitFromStart(points, { asOfKey, reference: o.reference, summary: false });
  if (!result.ok) {
    throw new ForecastError(result.code, "Not enough history from that start day.", { reasons: result.reasons });
  }
  const noFat = referenceError(o.reference, [result.fit.currentWeightLb]);
  if (noFat) throw new ForecastError("invalid_input", noFat);
  return buildFormData({ fit: result.fit, points, history, saved, reference: o.reference, now });
}

// ── Page ─────────────────────────────────────────────────────────────────────

function spikeViews(fit: ForecastFit, history: ForecastHistory): SpikeView[] {
  return [...fit.spikes]
    .sort((a, b) => (a.startKey < b.startKey ? 1 : -1))
    .slice(0, MAX_SPIKES)
    .map((s) => ({
      startKey: s.startKey,
      startLabel: history.yearLabels[dayDiff(history.firstKey, s.startKey)] ?? "",
      jumpLb: s.jumpLb,
      stuckLb: s.stuckLb,
      transientLb: s.transientLb,
      daysBack: s.daysBack,
      current: s.current,
    }));
}

/** Never throws for data or table errors. */
export async function loadForecastPageData(): Promise<ForecastPageData> {
  const db = await getDb(); // outside try: an auth redirect must propagate
  try {
    const now = new Date();
    const saved = await readActiveForecast(db);
    const points = await pointsTo(db, now);
    const history = await loadHistory(db, points, now, saved?.startKey);
    if (history.weighIns.length === 0) return { state: "no_data" };

    const active = saved ? buildActiveView(saved, points, history, now, "forecast") : null;
    const reference = saved?.inputs.reference ?? null;
    // One fit feeds both the form and the insights, so it carries the summary.
    const result = fitFromStart(points, { asOfKey: dateKey(now), reference, summary: true });

    return {
      state: "ok",
      history,
      active,
      form: result.ok ? buildFormData({ fit: result.fit, points, history, saved, reference, now }) : null,
      reasons: result.ok ? [] : result.reasons,
      insights: result.ok
        ? { spikes: spikeViews(result.fit, history), backtest: result.fit.backtest }
        : null,
    };
  } catch (e) {
    console.error("[forecast] page data unavailable", e);
    return { state: "unavailable" };
  }
}
