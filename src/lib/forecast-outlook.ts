/**
 * forecast-outlook: turns a projection into what the page, the live form and
 * MCP all show (date windows, week rows, milestones, cautions). Pure.
 */
import {
  HORIZON_DAYS,
  VERY_LEAN_PCT,
  LOW_KCAL,
  bodyFatAt,
  daysPerPound,
  type BodyFatReference,
  type ForecastBand,
  type GoalDays,
} from "@/lib/weight-forecast-core";
import { noFatMessage } from "@/lib/forecast-copy";
import { LIMITS } from "@/lib/forecast-types";
import type {
  BandPosition,
  DateWindow,
  ForecastCautionCode,
  ForecastOutlook,
  MilestoneDays,
  WeekRow,
} from "@/lib/forecast-types";

/** Without a body-fat reading, a goal this share below the lowest logged weight gets a caution. */
const VERY_LOW_GOAL_SHARE = 0.85;
const MAX_DEFAULT_STEPS = 5;

/** Band edges are shown to 0.1 lb, so they are compared at 0.1 lb too. */
export const roundEdge = (v: number) => Math.round(v * 10) / 10;

export function bandPosition(weightLb: number, lo: number, hi: number): BandPosition {
  return weightLb < roundEdge(lo) ? "below" : weightLb > roundEdge(hi) ? "above" : "inside";
}

/** Below this estimate a reading cannot be right for that weight. */
const MIN_ESTIMATE_PCT = LIMITS.refBodyFatPct[0];

/** Why a body fat reading cannot be used with these weights, or null. */
export function referenceError(
  reference: BodyFatReference | null,
  weightsLb: readonly number[],
): string | null {
  if (!reference) return null;
  const bad = weightsLb.find((w) => (bodyFatAt(w, reference) as number) < MIN_ESTIMATE_PCT);
  return bad === undefined ? null : noFatMessage(bad);
}

/** Multiples of 5 lb strictly between start and goal (highest 5), then the goal. */
export function defaultMilestones(startLb: number, goalLb: number): number[] {
  const out: number[] = [];
  for (let v = Math.floor((startLb - 0.5) / 5) * 5; v > goalLb; v -= 5) out.push(v);
  return [...out.slice(0, MAX_DEFAULT_STEPS), goalLb];
}

/**
 * The one milestones rule, shared by preview, save and the live form: the
 * user's own between start and goal (heaviest first) plus the goal, or the
 * defaults when they gave none.
 */
export function normalizeMilestones(
  requested: readonly number[] | undefined,
  startLb: number,
  goalLb: number,
): number[] {
  if (!requested || requested.length === 0) return defaultMilestones(startLb, goalLb);
  const between = new Set(requested.filter((v) => v < startLb && v > goalLb));
  return [...[...between].sort((a, b) => b - a), goalLb];
}

/** Week N covers days 7N-6..7N after the start; the start day itself is in week 1. */
export function weekNumber(daysSinceStart: number): number {
  return Math.max(1, Math.ceil(daysSinceStart / 7));
}

export function dateWindow(
  d: GoalDays,
  startIndex: number,
  yearLabels: readonly string[],
): DateWindow {
  const at = (v: number | null) => (v === null ? null : (yearLabels[startIndex + v] ?? null));
  return { p20: at(d.p20), p50: at(d.p50), p80: at(d.p80) };
}

/** Last offset worth listing. */
export function outlookEndDay(d: GoalDays): number {
  return Math.min(HORIZON_DAYS, d.p80 ?? (d.p50 !== null ? d.p50 + 56 : 182));
}

export function weekRows(
  band: ForecastBand,
  goalDays: GoalDays,
  startIndex: number,
  yearLabels: readonly string[],
): WeekRow[] {
  const end = Math.max(28, outlookEndDay(goalDays));
  const last = band.mid.length - 1;
  const rows: WeekRow[] = [];
  for (let week = 1; (week - 1) * 7 < end; week++) {
    const d = Math.min(week * 7, last);
    rows.push({
      week,
      label: yearLabels[startIndex + d] ?? "",
      lo: band.lo[d],
      mid: band.mid[d],
      hi: band.hi[d],
    });
    if (d === last) break;
  }
  return rows;
}

export function buildOutlook(a: {
  band: ForecastBand;
  goalDays: GoalDays;
  milestones: MilestoneDays[];
  goalWeightLb: number;
  reference: BodyFatReference | null;
  lowestWeightLb: number | null;
  dailyKcal: number;
  startIndex: number;
  yearLabels: readonly string[];
}): ForecastOutlook {
  let bodyFat: ForecastOutlook["bodyFat"] = null;
  if (a.reference) {
    const pct = (c?: number) =>
      Math.round(10 * (bodyFatAt(a.goalWeightLb, a.reference, c) as number)) / 10;
    const x = pct(2.5);
    const y = pct(13);
    bodyFat = { goalPct: pct(), goalLowPct: Math.min(x, y), goalHighPct: Math.max(x, y) };
  }

  const notes: ForecastCautionCode[] = [];
  if (bodyFat && bodyFat.goalPct < VERY_LEAN_PCT) notes.push("very_lean");
  if (
    !a.reference &&
    a.lowestWeightLb !== null &&
    a.goalWeightLb < VERY_LOW_GOAL_SHARE * a.lowestWeightLb
  ) {
    notes.push("very_low_goal");
  }
  if (a.lowestWeightLb !== null && a.goalWeightLb < a.lowestWeightLb) notes.push("below_history");
  if (a.dailyKcal < LOW_KCAL) notes.push("low_kcal");
  if (a.goalDays.p50 === null) notes.push("not_reached");

  return {
    goalWeightLb: a.goalWeightLb,
    goalDays: a.goalDays,
    goalWindow: dateWindow(a.goalDays, a.startIndex, a.yearLabels),
    milestones: a.milestones.map((m) => ({
      ...m,
      window: dateWindow(m, a.startIndex, a.yearLabels),
    })),
    weeks: weekRows(a.band, a.goalDays, a.startIndex, a.yearLabels),
    daysPerPound: daysPerPound(a.band.mid, a.goalWeightLb, a.reference),
    bodyFat,
    levelOffLb: a.band.mid[a.band.mid.length - 1],
    notes,
  };
}
