// Weight forecast MCP pack. Responses carry windows and sampled rows, never the
// full day-by-day range or userId.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { addDays, dateKey, parseDateKey } from "@/lib/calendar-core";
import { safe } from "@/lib/mcp/tool-helpers";
import { RequestIdShape, withWriteReceipt } from "@/lib/mcp/idempotency";
import {
  LOW_KCAL,
  type DaysPerPoundStep,
  type ForecastBand,
  type GoalDays,
} from "@/lib/weight-forecast-core";
import {
  archiveForecast,
  isMissingTable,
  prepareForecast,
  saveForecast,
  type SavedReceipt,
} from "@/lib/forecast-core";
import { loadActiveForecast } from "@/lib/forecast-data";
import { ForecastShape } from "@/lib/forecast-schema";
import { cautionsFor } from "@/lib/forecast-copy";
import { bandPosition, roundEdge, weekNumber } from "@/lib/forecast-outlook";
import { ForecastError, LIMITS, type ActiveForecastView, type ForecastOutlook } from "@/lib/forecast-types";

const UNAVAILABLE = "Weight forecasts aren't available on this database yet.";
const MAX_WEEK_ROWS = 30;
const MAX_DAYS_PER_POUND = 40;
const MAX_WEIGH_INS = 28;
const MAX_DAILY_ROWS = 120;
const DAILY_DAYS_AHEAD = 60;
const HEADING_AHEAD = [7, 14, 28, 56];

const addKey = (key: string, days: number) => dateKey(addDays(parseDateKey(key), days));

function windowKeys(startKey: string, d: GoalDays) {
  const at = (v: number | null) => (v === null ? null : addKey(startKey, v));
  return { p20: at(d.p20), p50: at(d.p50), p80: at(d.p80) };
}

function mcpOutlook(
  o: ForecastOutlook,
  startKey: string,
  horizon: number,
  daysPerPound: DaysPerPoundStep[] = o.daysPerPound,
) {
  return {
    goalWeightLb: o.goalWeightLb,
    goalWindow: windowKeys(startKey, o.goalDays),
    milestones: o.milestones.map((m) => ({ lb: m.lb, window: windowKeys(startKey, m) })),
    weeks: o.weeks
      .filter((w) => w.week <= 12 || w.week % 4 === 0)
      .slice(0, MAX_WEEK_ROWS)
      .map((w) => ({
        week: w.week,
        date: addKey(startKey, Math.min(w.week * 7, horizon)),
        lo: w.lo,
        mid: w.mid,
        hi: w.hi,
      })),
    daysPerPound: daysPerPound.slice(0, MAX_DAYS_PER_POUND).map((s) => ({
      toLb: s.toLb,
      stepLb: s.stepLb,
      days: s.days,
      bodyFatPct: s.bodyFatPct,
    })),
    bodyFat: o.bodyFat,
    levelOffLb: o.levelOffLb,
    notes: o.notes,
    cautions: cautionsFor(o),
  };
}

/** Rows from the start day to two months ahead, newest MAX_DAILY_ROWS. */
function dailyRows(view: ActiveForecastView, band: ForecastBand) {
  const { overlay, saved } = view;
  const { startIndex, todayIndex, heading } = overlay;
  const weightByIndex = new Map(overlay.weighIns.map((w) => [w.i, w.weight]));
  const last = Math.min(todayIndex - startIndex + DAILY_DAYS_AHEAD, band.mid.length - 1);
  const rows = [];
  for (let k = Math.max(0, last - MAX_DAILY_ROWS + 1); k <= last; k++) {
    const i = startIndex + k;
    rows.push({
      date: addKey(saved.startKey, k),
      lo: band.lo[k]!,
      mid: band.mid[k]!,
      hi: band.hi[k]!,
      weightLb: weightByIndex.get(i) ?? null,
      heading: heading ? (heading.values[i - heading.fromIndex] ?? null) : null,
    });
  }
  return rows;
}

function activeForecast(view: ActiveForecastView, includeDaily: boolean) {
  const { saved, overlay, status, headingKcal } = view;
  const { startIndex, heading } = overlay;
  const band = saved.band;
  const horizon = band.mid.length - 1;

  let headingOut = null;
  if (heading && headingKcal !== null) {
    const from = addKey(saved.startKey, heading.fromIndex - startIndex);
    headingOut = {
      from,
      kcal: headingKcal,
      next: HEADING_AHEAD.map((n) => ({ date: addKey(from, n), lb: heading.values[n]! })),
    };
  }

  return {
    id: saved.id,
    madeOn: saved.createdKey,
    start: { date: saved.startKey, weightLb: saved.startWeightLb },
    inputs: saved.inputs,
    note: saved.note,
    engineVersion: saved.engineVersion,
    status: { ...status, week: weekNumber(status.daysSinceStart) },
    outlook: mcpOutlook(view.outlook, saved.startKey, horizon),
    heading: headingOut,
    weighIns: overlay.weighIns
      .filter((w) => w.i > startIndex && w.i - startIndex <= horizon)
      .slice(-MAX_WEIGH_INS)
      .map((w) => {
        const k = w.i - startIndex;
        const lo = roundEdge(band.lo[k]!);
        const hi = roundEdge(band.hi[k]!);
        return {
          date: addKey(saved.startKey, k),
          weightLb: w.weight,
          lo,
          hi,
          position: bandPosition(w.weight, lo, hi),
        };
      }),
    ...(includeDaily ? { daily: dailyRows(view, band) } : {}),
  };
}

function toSaveReturn(r: SavedReceipt) {
  return {
    id: r.id,
    message:
      `Forecast saved; the range is locked from ${r.startKey}.` +
      (r.replacedId ? " The previous one is archived." : ""),
    replacedId: r.replacedId,
    start: { date: r.startKey, weightLb: r.prepared.startWeightLb },
    goalWindow: windowKeys(r.startKey, r.prepared.projection.goalDays),
  };
}

/** `code: message`, plus what is still missing, for the tool's error text. */
function toToolError(e: unknown): Error {
  if (isMissingTable(e)) return new Error(`unavailable: ${UNAVAILABLE}`);
  if (!(e instanceof ForecastError)) return e instanceof Error ? e : new Error(String(e));
  const reasons = e.detail?.reasons?.map((r) => `${r.code} ${r.have}/${r.need}`).join(", ");
  return new Error(`${e.code}: ${e.message}${reasons ? ` (${reasons})` : ""}`);
}

export function registerForecastTools(server: McpServer): void {
  server.registerTool(
    "preview_weight_forecast",
    {
      title: "Preview a weight forecast (writes nothing)",
      description:
        "Simulate when a weight-loss goal is likely to be reached, from the user's own logged weigh-ins and calories. " +
        "Give dailyKcal, or proteinG+carbsG+fatG. refBodyFatPct and refWeightLb go together and only come from what " +
        "the user tells you now. asOf starts from a past day using only data up to it. Returns date windows, never a " +
        "single date; say them as windows. The range is a likely span, not a promise. Pass on anything in cautions. " +
        `Do not recommend an intake under ${LOW_KCAL} calories a day, and do not present a very lean goal as routine. ` +
        "ok:false lists what is still needed. Saves nothing.",
      inputSchema: ForecastShape,
    },
    async (input) =>
      safe(async () => {
        try {
          const p = await prepareForecast(input, { summary: true });
          const { backtest } = p.fit;
          const bodyFat = p.outlook.bodyFat && {
            nowPct: p.projection.bodyFat?.nowPct,
            ...p.outlook.bodyFat,
          };
          return {
            ok: true,
            saveable: p.inputs.dailyKcal >= LOW_KCAL,
            start: { date: p.startKey, weightLb: p.startWeightLb },
            inputs: p.inputs,
            outlook: { ...mcpOutlook(p.outlook, p.startKey, p.projection.band.mid.length - 1), bodyFat },
            backtest: {
              day1Mae: backtest.day1Mae,
              day5Mae: backtest.day5Mae,
              day1Coverage: backtest.day1Coverage,
              day5Coverage: backtest.day5Coverage,
            },
          };
        } catch (e) {
          if (e instanceof ForecastError && (e.code === "not_enough_data" || e.code === "no_recent_weigh_in")) {
            return { ok: false, code: e.code, reasons: e.detail?.reasons ?? [] };
          }
          throw toToolError(e);
        }
      }),
  );

  server.registerTool(
    "get_weight_forecast",
    {
      title: "Read the saved weight forecast",
      description:
        "The active saved forecast: its locked range, goal date windows, today's status, the current heading and " +
        "weigh-ins since the start. Use it to say whether a weigh-in is inside, above or below the range. Some " +
        "weigh-ins are expected to land outside it, so one reading outside is normal. Pass on anything in cautions, " +
        "and never shame or blame the user for a reading. heading is a middle-only line with no range, separate " +
        "from the saved forecast; never quote it as a date. status.kind: inside, above, below (latest weigh-in " +
        "against today's range); above_repeated, below_repeated (3 or more in a row); break (above the range after " +
        "logging lapsed); no_weigh_in_today; stale (none for 3 days or more); start_only (just made); " +
        "first_at_goal (one reading at the goal); goal_reached (7-day average at the goal); ended (past the " +
        "18-month horizon). Pass includeDaily only when you need day-by-day rows.",
      inputSchema: { includeDaily: z.boolean().optional().describe("Add day-by-day rows.") },
    },
    async ({ includeDaily }) =>
      safe(async () => {
        const db = await getDb();
        try {
          const view = await loadActiveForecast(db, { now: new Date(), defaultRange: "forecast" });
          if (!view) return { available: true, active: null, message: "No saved forecast." };
          return { available: true, active: activeForecast(view, includeDaily ?? false) };
        } catch (e) {
          console.error("[forecast] get_weight_forecast failed", e);
          return {
            available: false,
            message: isMissingTable(e) ? UNAVAILABLE : "The saved forecast couldn't be read. Try again shortly.",
          };
        }
      }),
  );

  server.registerTool(
    "save_weight_forecast",
    {
      title: "Save a weight forecast (locks the range)",
      description:
        "Propose first: call preview_weight_forecast, show the user the goal, calories, start point and date window, " +
        "say that saving replaces and archives any current forecast, and call this only after they explicitly " +
        `approve. The saved range never moves. Needs at least ${LOW_KCAL} calories a day and a weigh-in within 3 ` +
        "days of the start. Resend exactly the asOf, milestones, body fat pair (refBodyFatPct, refWeightLb) and " +
        "macros that were previewed, or the saved forecast will differ from what they approved.",
      inputSchema: {
        ...ForecastShape,
        note: z.string().max(LIMITS.noteMax).optional().describe("A short note kept with the forecast."),
        requestId: RequestIdShape,
      },
    },
    async ({ requestId, ...input }) =>
      safe(async () => {
        const db = await getDb();
        try {
          return await withWriteReceipt("save_weight_forecast", requestId, db, async (storeReceipt) =>
            toSaveReturn(
              await saveForecast(input, { inTx: (tx, r) => storeReceipt(tx, toSaveReturn(r)) }),
            ),
          );
        } catch (e) {
          // A retry racing its own first attempt loses on the one-active index
          // before it can reach the receipt: hand back the original result.
          if (requestId && e instanceof ForecastError && e.code === "conflict") {
            const first = await db.writeReceipt.findFirst({ where: { requestId } });
            if (first) return { ...(first.resultJson as Record<string, unknown>), replayed: true };
          }
          throw toToolError(e);
        }
      }),
  );

  server.registerTool(
    "archive_weight_forecast",
    {
      title: "Archive a weight forecast",
      description:
        "Take a saved forecast off the charts. Weigh-ins are not touched. Get the id from get_weight_forecast, and " +
        "confirm with the user first.",
      inputSchema: {
        id: z.string().min(1).describe("Forecast id from get_weight_forecast."),
        requestId: RequestIdShape,
      },
    },
    async ({ id, requestId }) =>
      safe(async () => {
        const db = await getDb();
        try {
          return await withWriteReceipt("archive_weight_forecast", requestId, db, async () => {
            const r = await archiveForecast(id);
            return {
              id: r.id,
              status: r.status,
              message: r.alreadyArchived ? "It was already archived." : "Forecast archived. Your weigh-ins are unchanged.",
            };
          });
        } catch (e) {
          throw toToolError(e);
        }
      }),
  );
}
