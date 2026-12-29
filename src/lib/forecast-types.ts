// Client-safe. No Prisma, no clock, no locale.
import type {
  BacktestSummary, BodyFatReference, DaysPerPoundStep, ForecastBand, ForecastFit,
  ForecastNoteCode, ForecastReason, GoalDays,
} from "@/lib/weight-forecast-core";

export const LIMITS = {
  goalWeightLb: [80, 500], dailyKcal: [800, 6000], macroG: [0, 1000],
  bigDaysPerMonth: [0, 12], refBodyFatPct: [3, 65], refWeightLb: [60, 700],
  milestonesMax: 8, noteMax: 500,
} as const;

export type ForecastInputs = {
  goalWeightLb: number;
  dailyKcal: number;              // given, or 4P + 4C + 9F rounded
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  bigDaysPerMonth: number;
  reference: BodyFatReference | null;
};

/** What callers send to preview/save. Either dailyKcal or all three macros. */
export type ForecastRequest = {
  goalWeightLb: number;
  dailyKcal?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
  bigDaysPerMonth?: number;
  refBodyFatPct?: number;         // both ref fields or neither
  refWeightLb?: number;
  asOf?: string;                  // yyyy-mm-dd, default today
  milestones?: number[];
  note?: string;
};

/** Day index i <-> calendar. t = t0 + i * 86_400_000 (t0 = UTC midnight of the first dateKey). */
export type ForecastHistory = {
  t0: number;
  firstKey: string;
  labels: string[];               // server-formatted "Mar 9" for the chart; runs past today (>= max(today, start) + 548)
  /** Same length: "Mar 9, 2028" when the day's year differs from today's, else the short form.
   *  Date windows, week rows, milestones and saved labels use these. */
  yearLabels: string[];
  todayIndex: number;
  weighIns: { i: number; weight: number; avg: number }[]; // asc; day mean; avg = 7-day trailing mean of raw readings
};

export type ForecastRange = "now" | "forecast" | "90d" | "all";

/** Everything WeightChart needs in forecast mode. Plain JSON. */
export type WeightForecastOverlay = ForecastHistory & {
  startIndex: number;
  startWeightLb: number;
  goalWeightLb: number;
  band: ForecastBand;             // index 0 = startIndex, full horizon (541)
  goalDays: GoalDays;             // offsets from startIndex
  heading: { fromIndex: number; values: number[] } | null; // values[0] is at fromIndex
  defaultRange: ForecastRange;
};

export function makeOverlay(
  history: ForecastHistory,
  f: Pick<WeightForecastOverlay, "startIndex" | "startWeightLb" | "goalWeightLb" | "band" | "goalDays">,
  heading: WeightForecastOverlay["heading"],
  defaultRange: ForecastRange,
): WeightForecastOverlay {
  return { ...history, ...f, heading, defaultRange };
}

export type MilestoneDays = { lb: number } & GoalDays;
export type DateWindow = { p20: string | null; p50: string | null; p80: string | null }; // yearLabels

/** Week N covers days 7N-6..7N after the start day (weekNumber in forecast-outlook);
 *  label and weights are read at the end of the week. */
export type WeekRow = { week: number; label: string; lo: number; mid: number; hi: number };

/** A note to show above the goal window: the engine's codes that describe a
 *  goal or intake, plus very_low_goal (no body-fat reading to judge by). */
export type ForecastCautionCode =
  | Exclude<ForecastNoteCode, "goal_not_below_current">
  | "very_low_goal";

export type ForecastOutlook = {
  goalWeightLb: number;
  goalDays: GoalDays;
  goalWindow: DateWindow;
  milestones: (MilestoneDays & { window: DateWindow })[];
  weeks: WeekRow[];
  daysPerPound: DaysPerPoundStep[];
  bodyFat: { goalPct: number; goalLowPct: number; goalHighPct: number } | null;
  levelOffLb: number;
  notes: ForecastCautionCode[];
};

export type SavedForecast = {
  id: string;
  startKey: string;
  startLabel: string;             // yearLabels form, as is createdLabel
  createdKey: string;
  createdLabel: string;
  startWeightLb: number;
  inputs: ForecastInputs;
  milestones: MilestoneDays[];
  band: ForecastBand;
  goalDays: GoalDays;
  engineVersion: string;
  note: string | null;
};

export type ForecastStatusKind =
  | "goal_reached" | "first_at_goal" | "ended" | "break" | "stale" | "start_only"
  | "no_weigh_in_today" | "inside" | "above" | "above_repeated" | "below" | "below_repeated";

export type BandPosition = "below" | "inside" | "above";

export type ForecastStatus = {
  kind: ForecastStatusKind;
  /** Latest weigh-in after the start day, or null. position is null past the horizon. */
  latest: { key: string; label: string; weightLb: number; lo: number; hi: number; position: BandPosition | null } | null;
  todayRange: { lo: number; hi: number } | null;
  avg7Lb: number | null;
  streak: number;                 // consecutive latest weigh-ins on the same outside side
  counted: number;                // R5: weigh-ins after BOTH start day and created day
  inside: number;
  daysSinceStart: number;
};

export type ActiveForecastView = {
  saved: SavedForecast;
  overlay: WeightForecastOverlay;
  outlook: ForecastOutlook;
  status: ForecastStatus;
  headingKcal: number | null;     // intake the heading used; null when no heading
};

export type ForecastLinkModel = { kind: "saved"; status: ForecastStatus } | { kind: "none" };

/** For /history and /progress. Both null on any read error (R8). */
export type ForecastChartSlot = { overlay: WeightForecastOverlay | null; link: ForecastLinkModel | null };

export type ForecastFormData = {
  fit: ForecastFit;               // runs: [] and spikes: [] (slim)
  startKey: string;
  startIndex: number;
  startLabel: string;
  startWeightLb: number;
  todayKey: string;               // max for the start-day input
  weighInsAfterStart: number;
  defaults: {
    goalWeightLb: number | null;  // active forecast's, else null
    dailyKcal: number | null;
    kcalSource: "saved" | "recent" | null;
    bigDaysPerMonth: number;
    reference: BodyFatReference | null; // active forecast's only (R15)
    milestones: number[];
    /** The saved forecast's, when it was entered as macros. */
    macros: { proteinG: number; carbsG: number; fatG: number } | null;
  };
};

export type SpikeView = {
  startKey: string; startLabel: string; jumpLb: number; stuckLb: number;
  transientLb: number; daysBack: number | null; current: boolean;
};

export type ForecastPageData =
  | { state: "unavailable" }                       // table missing / read error
  | { state: "no_data" }                           // zero weigh-ins
  | {
      state: "ok";
      history: ForecastHistory;
      active: ActiveForecastView | null;
      form: ForecastFormData | null;               // null = cannot make a new one now
      reasons: ForecastReason[];                   // non-empty iff form is null
      insights: { spikes: SpikeView[]; backtest: BacktestSummary } | null;
    };

export type ForecastErrorCode =
  | "unavailable" | "invalid_input" | "not_enough_data" | "no_recent_weigh_in"
  | "goal_not_below_current" | "kcal_too_low" | "not_found" | "conflict" | "save_failed";

/** Thrown by the server core and schema; lives here so neither imports the other. */
export class ForecastError extends Error {
  constructor(
    public code: ForecastErrorCode,
    message: string,
    public detail?: { reasons?: ForecastReason[]; startWeightLb?: number },
  ) {
    super(message);
    this.name = "ForecastError";
  }
}

export type ForecastFailure = {
  ok: false; code: ForecastErrorCode; message: string;
  reasons?: ForecastReason[]; startWeightLb?: number;
};

export type SaveForecastResult =
  | { ok: true; id: string; startKey: string; startLabel: string; replacedId: string | null }
  | ForecastFailure;
export type ArchiveForecastResult = { ok: true; id: string } | ForecastFailure;
export type RefitForecastResult = { ok: true; form: ForecastFormData } | ForecastFailure;
