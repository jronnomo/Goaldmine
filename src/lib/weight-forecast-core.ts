/**
 * weight-forecast-core: the deterministic weight forecasting engine.
 *
 * Pure and client-safe (no Prisma, no clock, no locale/timezone calls). The
 * only randomness is a seeded PRNG, so the same input gives the same output on
 * the server, in the browser and through MCP.
 *
 * The model splits scale weight into two parts:
 *   F, settled weight: moves only with the calorie gap, and more slowly as the
 *      body gets leaner.
 *   G, transient weight (glycogen, water, food): fades by a constant factor
 *      each day and is topped up by eating well above maintenance.
 *
 * Two entry points, because the page has live sliders:
 *   fitForecast()      slow (grid fit + ensemble draws), JSON-serialisable result
 *   projectForecast()  fast (runs the stored draws forward for one goal/intake)
 *
 * The input is the contiguous one-row-per-day grid from fetchDailyPoints. A day
 * index is always a position in that grid, never a millisecond division.
 */

import type { DailyPoint } from "@/lib/trends-core";

export const ENGINE_VERSION = "1.0.0";

// ── Constants ────────────────────────────────────────────────────────────────

export const HORIZON_DAYS = 540;
/** fitForecast learns from at most this many days up to the as-of day. */
export const FIT_WINDOW_DAYS = 400;
export const DRAW_COUNT = 400;
export const MIN_RUNS = 1;
export const MIN_WEIGH_IN_DAYS = 30;
export const MIN_CALORIE_DAYS = 30;
export const MIN_CURRENT_RUN_WEIGH_INS = 3;
export const LOW_KCAL = 1200;
export const VERY_LEAN_PCT = 9;

const JUMP_LB = 4;
const GAP_DAYS = 7;
const STOP_DAYS = 2; // consecutive days without calories that end a run
const MIN_RUN_DAYS = 5;
const MIN_RUN_WEIGH_INS = 4;
const MIN_RUN_COVERAGE = 0.8;
const TRAILING_DAYS = 3; // how stale a current run or start weigh-in may be

const NOISE_SD = 1.3;
const TRANSIENT_PRIOR_MEAN = 6;
const TRANSIENT_PRIOR_SD = 4;
const RESIDUAL_WEIGHT = 0.6; // day-to-day errors are correlated
const MAINTENANCE_PER_LB = 13;
const MAINTENANCE_PRIOR_SD = 250;
const GAIN_PRIOR_MEAN = 0.8;
const GAIN_PRIOR_SD = 0.6;
const FIT_C = 7;
const OVEREAT_MARGIN_KCAL = 300;

const RHO_GRID = [0.5, 0.56, 0.62, 0.68, 0.74, 0.8, 0.86, 0.92];
const GAIN_GRID = [0, 0.4, 0.8, 1.2, 1.6, 2.0, 2.4];
const MAINTENANCE_OFFSETS = Array.from({ length: 19 }, (_, i) => -450 + 50 * i);
const KS_GRID = [9, 20, 35, 50];
const CAP_GRID = [0, 31, 26, 22];
const DRAW_C = [2.5, 5, 7, 7, 10, 13];
const BODY_FAT_C_LOW = 2.5;
const BODY_FAT_C_HIGH = 13;

const PACE_MIN = 0.3;
const PACE_MAX = 1.6;
const PACE_FALLBACK = [0.35, 0.65, 0.8, 0.95, 1.5];
const MIN_PACE_RATIOS = 4;
const MIN_BACKTEST_RUN_DAYS = 9;
const MIN_PACE_DROP_LB = 1;
const BACKTEST_CELLS = 50;
const SERIES_CELLS = 50;
const SEED = 0x9e3779b9;

const KCAL_PER_LB_PLAIN = 3500;
const KCAL_PER_LB_FAT = 4280;
const KCAL_PER_LB_LEAN = 824;

const BIG_DAY_THRESHOLD = 1.75;
const BIG_DAY_FALLBACK = 2.2;
const BAND_LOW = 0.2;
const BAND_HIGH = 0.8;
const DAYS_PER_MONTH = 30.4;
const SMOOTH_HALF_WINDOW = 12;

// ── Types ────────────────────────────────────────────────────────────────────

/** A user-supplied body-fat reading: "I was bodyFatPct at weightLb". */
export type BodyFatReference = { weightLb: number; bodyFatPct: number };

export type DetectedRun = {
  startIndex: number;
  endIndex: number; // inclusive
  startKey: string;
  endKey: string;
  days: number;
  weighIns: number;
  calorieDays: number;
  /** Long and complete enough to fit on. */
  usable: boolean;
};

export type RunDetection = {
  /** Usable runs, plus the current run even when it is still short. */
  runs: DetectedRun[];
  /** The run that reaches the as-of day, or null. */
  current: DetectedRun | null;
};

export type SimulateParams = {
  /** Change in maintenance kcal per lb of settled weight. */
  ks: number;
  /** Fat energy release limit, kcal per lb of fat per day. 0 = no limit. */
  cap: number;
  /** Daily retention of transient weight. */
  rho: number;
  /** Transient lb added per 1000 kcal above maintenance + 300. */
  gain: number;
  /** Maintenance kcal at settled weight w0Lb. */
  maintenanceKcal: number;
  w0Lb: number;
  settledLb: number;
  transientLb: number;
  /** Applies to deficits only. Default 1. */
  paceMultiplier?: number;
  /** Fat-to-lean partition constant. Default 7. */
  compositionC?: number;
  /** Without a reference every lb costs 3500 kcal and there is no limit. */
  reference?: BodyFatReference | null;
};

/** Arrays of length intakes + 1: the state before each day's intake, then the end. */
export type Simulation = { scale: number[]; settled: number[]; transient: number[] };

export type ForecastDraw = {
  ks: number;
  cap: number;
  rho: number;
  gain: number;
  maintenanceKcal: number;
  settledLb: number;
  transientLb: number;
  pace: number;
  c: number;
};

export type RunSeries = {
  startKey: string;
  endKey: string;
  current: boolean;
  /** Offset of the run's first day in the input grid (not the fit window). */
  startIndex: number;
  settled: number[];
  transient: number[];
};

export type Spike = {
  /** First weigh-in after the break. */
  startKey: string;
  /** Mean of the last 3 weigh-ins before it. */
  beforeLb: number;
  jumpLb: number;
  stuckLb: number;
  transientLb: number;
  /** Days from the first weigh-in back to a weigh-in at or below beforeLb. */
  daysBack: number | null;
  current: boolean;
};

export type BacktestSummary = {
  /** Runs long enough to hold out. */
  runs: number;
  /** Mean absolute miss in lb, predicting from the first 1 and first 5 days. */
  day1Mae: number | null;
  day5Mae: number | null;
  /** Actual progress over predicted progress from day 5, clamped. */
  paceRatios: number[];
  /**
   * Share of later weigh-ins inside the 20th-80th band of an ensemble built
   * from the first 1 and first 5 days of each held-out run. Nominally 0.6.
   */
  day1Coverage: number | null;
  day5Coverage: number | null;
};

/** Weigh-ins scored, and how many fell inside the band. */
export type CoverageCount = {
  weighIns: number;
  /** Band of the draws alone. */
  inside: number;
  /** Band with single-weigh-in scale noise: the one projectForecast returns. */
  insideWithNoise: number;
};

export type RunCoverage = {
  startKey: string;
  days: number;
  day1: CoverageCount;
  day5: CoverageCount;
};

export type ReasonCode =
  | "runs"
  | "weigh_in_days"
  | "calorie_days"
  | "current_run_weigh_ins"
  | "current_run_calorie_days"
  | "no_recent_weigh_in";

export type ForecastReason = { code: ReasonCode; have: number; need: number };

export type FitOptions = {
  /** Only data up to and including this day is used. Default: the last point. */
  asOfKey?: string;
  reference?: BodyFatReference | null;
  /**
   * Default true. False skips everything a projection does not need: the
   * back-test misses and band coverage come back null. Same draws either way.
   */
  summary?: boolean;
};

export type ForecastFit = {
  ok: true;
  engineVersion: string;
  /** The forecast's day 0: draws, band and goal days all count from this day. */
  asOfKey: string;
  w0Lb: number;
  /**
   * The start point: the latest weigh-in on the as-of day or up to 3 days
   * before it. currentWeightKey may therefore be earlier than asOfKey; band
   * index 0 is still the as-of day, not the weigh-in's day.
   */
  currentWeightLb: number;
  currentWeightKey: string;
  /** Median settled and transient weight at the as-of day. */
  settledNowLb: number;
  transientNowLb: number;
  lowestWeightLb: number;
  bigDayKcal: number;
  reference: BodyFatReference | null;
  draws: ForecastDraw[];
  runs: RunSeries[];
  spikes: Spike[];
  backtest: BacktestSummary;
};

export type ForecastFitResult =
  | ForecastFit
  | { ok: false; engineVersion: string; reasons: ForecastReason[] };

export type ProjectionOptions = {
  goalWeightLb: number;
  dailyKcal: number;
  bigDaysPerMonth?: number;
};

export type ForecastNoteCode =
  | "very_lean"
  | "below_history"
  | "low_kcal"
  | "not_reached"
  | "goal_not_below_current";

export type DaysPerPoundStep = {
  toLb: number;
  /** Size of the step in lb: 1, or 2 for long journeys. */
  stepLb: number;
  days: number;
  /** Day on which toLb is reached by the smoothed median. */
  day: number;
  /** The first step starts mid-pound. */
  partial: boolean;
  bodyFatPct: number | null;
};

/** lo and hi say where a single weigh-in lands; mid is noise-free. */
export type ForecastBand = { lo: number[]; mid: number[]; hi: number[] };

export type GoalDays = { p20: number | null; p50: number | null; p80: number | null };

export type BodyFatEstimate = {
  nowPct: number;
  goalPct: number;
  goalLowPct: number;
  goalHighPct: number;
};

export type ForecastProjection = {
  engineVersion: string;
  /** Index = days since fit.asOfKey (never currentWeightKey), 0..HORIZON_DAYS. */
  band: ForecastBand;
  goalDays: GoalDays;
  daysPerPound: DaysPerPoundStep[];
  bodyFat: BodyFatEstimate | null;
  /** Median weight at the horizon. */
  levelOffLb: number;
  notes: ForecastNoteCode[];
};

// ── Small helpers ────────────────────────────────────────────────────────────

const round = (v: number, dp: number): number => {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
};

const mean = (xs: number[]): number => xs.reduce((s, v) => s + v, 0) / xs.length;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Value at floor(q * n) of an ascending array. */
function quantile(sorted: ArrayLike<number>, q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianPair(rand: () => number): [number, number] {
  const r = Math.sqrt(-2 * Math.log(1 - rand()));
  const a = 2 * Math.PI * rand();
  return [r * Math.cos(a), r * Math.sin(a)];
}

// ── Body composition ─────────────────────────────────────────────────────────

const TABLE_STEP_LB = 0.1;
const TABLE_BELOW = 1500; // 150 lb under the reference
const TABLE_SIZE = 4001; // up to 250 lb over it

/** Fat mass (lb) by settled weight, integrating dFM/dW = FM / (C + FM). */
type Composition = { c: number; minLb: number; fat: Float64Array };

function buildComposition(ref: BodyFatReference, c: number): Composition {
  const fat = new Float64Array(TABLE_SIZE);
  fat[TABLE_BELOW] = (ref.bodyFatPct / 100) * ref.weightLb;
  for (let i = TABLE_BELOW; i < TABLE_SIZE - 1; i++) {
    fat[i + 1] = fat[i] + (TABLE_STEP_LB * fat[i]) / (c + fat[i]);
  }
  for (let i = TABLE_BELOW; i > 0; i--) {
    fat[i - 1] = fat[i] - (TABLE_STEP_LB * fat[i]) / (c + fat[i]);
  }
  return { c, minLb: ref.weightLb - TABLE_BELOW * TABLE_STEP_LB, fat };
}

type CompositionFor = (c: number) => Composition | null;

function compositionCache(ref: BodyFatReference | null): CompositionFor {
  const cache = new Map<number, Composition>();
  return (c) => {
    if (!ref) return null;
    let comp = cache.get(c);
    if (!comp) {
      comp = buildComposition(ref, c);
      cache.set(c, comp);
    }
    return comp;
  };
}

function fatAt(comp: Composition, weightLb: number): number {
  const i = Math.round((weightLb - comp.minLb) / TABLE_STEP_LB);
  return comp.fat[i < 0 ? 0 : i >= TABLE_SIZE ? TABLE_SIZE - 1 : i];
}

/** Estimated body fat percent at a settled weight, or null without a reference. */
export function bodyFatAt(
  weightLb: number,
  reference: BodyFatReference | null | undefined,
  c: number = FIT_C,
): number | null {
  if (!reference) return null;
  return (100 * fatAt(buildComposition(reference, c), weightLb)) / weightLb;
}

/** Settled-weight change for one day with calorie balance e (intake minus burn). */
function weightChange(
  e: number,
  settledLb: number,
  comp: Composition | null,
  cap: number,
  pace: number,
): number {
  if (!comp) return (e / KCAL_PER_LB_PLAIN) * (e < 0 ? pace : 1);
  const fat = fatAt(comp, settledLb);
  const p = fat / (comp.c + fat);
  let d = e / (p * KCAL_PER_LB_FAT + (1 - p) * KCAL_PER_LB_LEAN);
  if (e < 0) {
    d *= pace;
    if (cap > 0) d = Math.max(d, -((cap * fat) / KCAL_PER_LB_FAT) / p);
  }
  return d;
}

// ── Simulation ───────────────────────────────────────────────────────────────

function simulateInto(
  p: SimulateParams,
  comp: Composition | null,
  days: number,
  intakeAt: (day: number) => number,
  visit: (day: number, settled: number, transient: number) => void,
): void {
  const pace = p.paceMultiplier ?? 1;
  let settled = p.settledLb;
  let transient = p.transientLb;
  visit(0, settled, transient);
  for (let t = 0; t < days; t++) {
    const kcal = intakeAt(t);
    const burn = p.maintenanceKcal + p.ks * (settled - p.w0Lb);
    settled += weightChange(kcal - burn, settled, comp, p.cap, pace);
    transient = p.rho * transient + (p.gain * Math.max(0, kcal - burn - OVEREAT_MARGIN_KCAL)) / 1000;
    visit(t + 1, settled, transient);
  }
}

export function simulate(params: SimulateParams, intakes: readonly number[]): Simulation {
  const comp = params.reference
    ? buildComposition(params.reference, params.compositionC ?? FIT_C)
    : null;
  const out: Simulation = { scale: [], settled: [], transient: [] };
  simulateInto(params, comp, intakes.length, (t) => intakes[t], (_, f, g) => {
    out.settled.push(f);
    out.transient.push(g);
    out.scale.push(f + g);
  });
  return out;
}

// ── Run detection ────────────────────────────────────────────────────────────

function upToDay(points: readonly DailyPoint[], asOfKey: string | undefined): DailyPoint[] {
  return asOfKey === undefined ? [...points] : points.filter((p) => p.dateKey <= asOfKey);
}

function segmentStarts(days: readonly DailyPoint[]): number[] {
  const starts: number[] = [];
  let history: number[] = [];
  let lastWeighIn: number | null = null;
  let missing = 0; // consecutive days without calories before today
  let missingInRun = 0;
  let stopped = false; // the open run has already hit a calorie stop

  for (let i = 0; i < days.length; i++) {
    const { weight, kcal } = days[i];
    if (weight !== null) {
      const jumped =
        history.length >= 2 &&
        weight - mean(history.slice(-3)) >= JUMP_LB &&
        i - starts[starts.length - 1] >= 2;
      const gapped = lastWeighIn !== null && i - lastWeighIn > GAP_DAYS;
      if (starts.length === 0 || jumped || gapped || missing >= STOP_DAYS || stopped) {
        starts.push(i);
        history = [];
        missingInRun = 0;
        stopped = false;
      }
      history.push(weight);
      lastWeighIn = i;
    }
    missing = kcal === null ? missing + 1 : 0;
    if (starts.length > 0) {
      missingInRun = kcal === null ? missingInRun + 1 : 0;
      if (missingInRun >= STOP_DAYS) stopped = true;
    }
  }
  return starts;
}

export function detectRuns(points: readonly DailyPoint[], asOfKey?: string): RunDetection {
  const days = upToDay(points, asOfKey);
  const starts = segmentStarts(days);
  const runs: DetectedRun[] = [];
  let current: DetectedRun | null = null;

  starts.forEach((a, s) => {
    const next = s + 1 < starts.length ? starts[s + 1] : days.length;
    let end = a;
    let missing = 0;
    for (let i = a; i < next; i++) {
      missing = days[i].kcal === null ? missing + 1 : 0;
      if (missing >= STOP_DAYS) break;
      end = i;
    }
    while (end > a && days[end].weight === null) end--;

    const segment = days.slice(a, end + 1);
    const weighIns = segment.filter((d) => d.weight !== null).length;
    const calorieDays = segment.filter((d) => d.kcal !== null).length;
    const run: DetectedRun = {
      startIndex: a,
      endIndex: end,
      startKey: days[a].dateKey,
      endKey: days[end].dateKey,
      days: segment.length,
      weighIns,
      calorieDays,
      usable:
        segment.length >= MIN_RUN_DAYS &&
        weighIns >= MIN_RUN_WEIGH_INS &&
        calorieDays >= MIN_RUN_COVERAGE * segment.length,
    };
    const isCurrent = s === starts.length - 1 && days.length - 1 - end <= TRAILING_DAYS;
    if (isCurrent) current = run;
    if (run.usable || isCurrent) runs.push(run);
  });

  return { runs, current };
}

// ── Grid fit ─────────────────────────────────────────────────────────────────

/** One run's data: filled intakes and sparse weigh-ins (NaN = none). */
type RunData = { kcal: number[]; weight: number[] };

/** `partialIndex` is a day still being logged: left out of the fill mean. */
function runData(days: readonly DailyPoint[], run: DetectedRun, partialIndex: number): RunData {
  const segment = days.slice(run.startIndex, run.endIndex + 1);
  const logged = segment.flatMap((d, i) =>
    d.kcal !== null && run.startIndex + i !== partialIndex ? [d.kcal] : [],
  );
  const fallback = segment.flatMap((d) => (d.kcal !== null ? [d.kcal] : []));
  const fill = mean(logged.length > 0 ? logged : fallback);
  return {
    kcal: segment.map((d) => d.kcal ?? fill),
    weight: segment.map((d) => d.weight ?? NaN),
  };
}

type Cell = { ks: number; cap: number; rho: number; gain: number; maintenanceKcal: number };

/** Gaussian posterior of the initial (settled, transient) weights for one cell. */
type InitialState = {
  settled: number;
  transient: number;
  cost: number;
  cov00: number;
  cov01: number;
  cov11: number;
};

/** Settled-weight change from the run's first day, transient excluded. */
function settledPath(
  kcal: readonly number[],
  cell: { ks: number; cap: number; maintenanceKcal: number },
  base: number,
  w0: number,
  comp: Composition | null,
): Float64Array {
  const path = new Float64Array(kcal.length);
  let change = 0;
  for (let j = 1; j < kcal.length; j++) {
    const settled = base + change;
    const burn = cell.maintenanceKcal + cell.ks * (settled - w0);
    change += weightChange(kcal[j - 1] - burn, settled, comp, cell.cap, 1);
    path[j] = change;
  }
  return path;
}

/** Transient weight gained from intake, and the decay of the initial amount. */
function transientPaths(
  kcal: readonly number[],
  rho: number,
  gain: number,
  maintenanceKcal: number,
): { added: Float64Array; decay: Float64Array } {
  const added = new Float64Array(kcal.length);
  const decay = new Float64Array(kcal.length);
  let g = 0;
  let d = 1;
  for (let j = 0; j < kcal.length; j++) {
    added[j] = g;
    decay[j] = d;
    g = rho * g + (gain * Math.max(0, kcal[j] - maintenanceKcal - OVEREAT_MARGIN_KCAL)) / 1000;
    d *= rho;
  }
  return { added, decay };
}

/** The settled path at a base start weight, and its change per extra lb of start. */
type AnchoredPath = { base: number; path: Float64Array; slope: Float64Array };

/** How far apart the two paths behind the slope are: a typical run's drop. */
const ANCHOR_STEP_LB = 8;

function anchoredPath(
  kcal: readonly number[],
  cell: { ks: number; cap: number; maintenanceKcal: number },
  base: number,
  w0: number,
  comp: Composition | null,
): AnchoredPath {
  const path = settledPath(kcal, cell, base, w0, comp);
  const slope = settledPath(kcal, cell, base + ANCHOR_STEP_LB, w0, comp);
  for (let j = 0; j < slope.length; j++) slope[j] = (slope[j] - path[j]) / ANCHOR_STEP_LB;
  return { base, path, slope };
}

const lowestOf = (weight: readonly number[], observed: number): number =>
  weight.slice(0, observed).reduce((m, w) => (w === w && w < m ? w : m), Infinity);

/**
 * Linear least squares for (F0, G0) given the simulated offsets.
 *
 * The settled path depends on the start weight being solved for. Starting it at
 * the run's lowest weigh-in is fine for a few weeks but several lb out over
 * months, so the path is taken as linear in the start and solved for the
 * self-consistent one: the F0 that comes out is the F0 the path started from.
 */
function solveInitial(
  weight: readonly number[],
  { base, path, slope }: AnchoredPath,
  added: Float64Array,
  decay: Float64Array,
  observed: number,
): InitialState {
  const noise = 1 / (NOISE_SD * NOISE_SD);
  const prior = 1 / (TRANSIENT_PRIOR_SD * TRANSIENT_PRIOR_SD);
  let n = 0;
  let sg = 0;
  let sgg = 0;
  let sy = 0;
  let sgy = 0;
  let syy = 0;
  let sd = 0;
  let sgd = 0;
  let syd = 0;
  let sdd = 0;
  for (let j = 0; j < observed; j++) {
    const w = weight[j];
    if (w !== w) continue; // NaN: no weigh-in
    const y = w - path[j] - added[j];
    const g = decay[j];
    const d = slope[j];
    n++;
    sg += g;
    sgg += g * g;
    sy += y;
    sgy += g * y;
    syy += y * y;
    sd += d;
    sgd += g * d;
    syd += y * d;
    sdd += d * d;
  }
  const a00 = n * noise;
  const a01 = sg * noise;
  const a11 = sgg * noise + prior;
  const det = a00 * a11 - a01 * a01;
  const priorB = TRANSIENT_PRIOR_MEAN * prior;

  // With the path started at base + shift the observations become y - shift*d,
  // so F0 is linear in shift; pick the shift where F0 = base + shift.
  const atZero = (a11 * sy * noise - a01 * (sgy * noise + priorB)) / det;
  const perShift = (a11 * sd * noise - a01 * sgd * noise) / det;
  const shift = (atZero - base) / Math.max(0.05, 1 + perShift);

  const b0 = (sy - shift * sd) * noise;
  const b1 = (sgy - shift * sgd) * noise + priorB;
  const x0 = (a11 * b0 - a01 * b1) / det;
  const x1 = (a00 * b1 - a01 * b0) / det;
  const squares = syy - 2 * shift * syd + shift * shift * sdd;
  const constant = squares * noise + TRANSIENT_PRIOR_MEAN * priorB;
  return {
    settled: x0,
    transient: x1,
    cost: Math.max(0, constant - x0 * b0 - x1 * b1),
    cov00: a11 / det,
    cov01: -a01 / det,
    cov11: a00 / det,
  };
}

/** Fit one cell to the first `observed` days of a run. */
function fitCell(
  data: RunData,
  cell: Cell,
  w0: number,
  comp: Composition | null,
  observed: number = data.kcal.length,
): InitialState {
  const path = anchoredPath(data.kcal, cell, lowestOf(data.weight, observed), w0, comp);
  const { added, decay } = transientPaths(data.kcal, cell.rho, cell.gain, cell.maintenanceKcal);
  return solveInitial(data.weight, path, added, decay, observed);
}

type Grid = {
  cells: Cell[];
  /** costs[run][cell] */
  costs: Float64Array[];
  /** Prior penalty per cell. */
  prior: Float64Array;
};

function fitGrid(runs: readonly RunData[], w0: number, comp: Composition | null): Grid {
  const center = MAINTENANCE_PER_LB * w0;
  // Without a reference there is no fat mass, so the release limit is moot.
  const caps = comp ? CAP_GRID : [0];
  const cells: Cell[] = [];
  for (const ks of KS_GRID) {
    for (const cap of caps) {
      for (const offset of MAINTENANCE_OFFSETS) {
        for (const rho of RHO_GRID) {
          for (const gain of GAIN_GRID) {
            cells.push({ ks, cap, rho, gain, maintenanceKcal: center + offset });
          }
        }
      }
    }
  }

  const prior = Float64Array.from(cells, (cell) => {
    const m = (cell.maintenanceKcal - center) / MAINTENANCE_PRIOR_SD;
    const a = (cell.gain - GAIN_PRIOR_MEAN) / GAIN_PRIOR_SD;
    return m * m + a * a;
  });

  // The settled path depends only on (ks, cap, maintenance) and the transient
  // path only on (rho, gain, maintenance), so each is computed once per block.
  const block = RHO_GRID.length * GAIN_GRID.length;
  const costs = runs.map((data) => {
    const out = new Float64Array(cells.length);
    const base = lowestOf(data.weight, data.weight.length);
    const transients = new Map<number, ReturnType<typeof transientPaths>[]>();
    for (let start = 0; start < cells.length; start += block) {
      const head = cells[start];
      let paths = transients.get(head.maintenanceKcal);
      if (!paths) {
        paths = cells
          .slice(start, start + block)
          .map((c) => transientPaths(data.kcal, c.rho, c.gain, c.maintenanceKcal));
        transients.set(head.maintenanceKcal, paths);
      }
      const path = anchoredPath(data.kcal, head, base, w0, comp);
      for (let i = 0; i < block; i++) {
        const { added, decay } = paths[i];
        out[start + i] = solveInitial(data.weight, path, added, decay, data.kcal.length).cost;
      }
    }
    return out;
  });

  return { cells, costs, prior };
}

/** Normalised posterior over cells, optionally leaving one run out. */
function cellWeights(grid: Grid, skipRun = -1): Float64Array {
  const score = Float64Array.from(grid.prior);
  grid.costs.forEach((cost, r) => {
    if (r === skipRun) return;
    for (let i = 0; i < score.length; i++) score[i] += RESIDUAL_WEIGHT * cost[i];
  });
  let best = Infinity;
  for (let i = 0; i < score.length; i++) if (score[i] < best) best = score[i];
  let total = 0;
  for (let i = 0; i < score.length; i++) {
    score[i] = Math.exp(-0.5 * (score[i] - best));
    total += score[i];
  }
  for (let i = 0; i < score.length; i++) score[i] /= total;
  return score;
}

/** The n heaviest cells with their weights renormalised. */
function topCells(weights: Float64Array, n: number): { index: number; weight: number }[] {
  const top = Array.from(weights.keys())
    .sort((a, b) => weights[b] - weights[a] || a - b)
    .slice(0, n);
  const total = top.reduce((s, i) => s + weights[i], 0);
  return top.map((index) => ({ index, weight: weights[index] / total }));
}

// ── Ensemble ─────────────────────────────────────────────────────────────────

/** Leave-one-run-out ratios, or the default spread when there are too few. */
const paceSet = (ratios: readonly number[]): readonly number[] =>
  ratios.length >= MIN_PACE_RATIOS ? ratios : PACE_FALLBACK;

/**
 * Sample draws for one run, anchored on its first `observed` days, and roll
 * each forward through `roll` (the intakes from the run's first day up to, not
 * including, the as-of day). Draw states are those at the as-of day.
 */
function sampleDraws(
  grid: Grid,
  weights: Float64Array,
  data: RunData,
  observed: number,
  roll: readonly number[],
  w0: number,
  compFor: CompositionFor,
  paces: readonly number[],
): ForecastDraw[] {
  const cumulative = new Float64Array(weights.length);
  let total = 0;
  for (let i = 0; i < weights.length; i++) {
    total += weights[i];
    cumulative[i] = total;
  }

  const rand = mulberry32(SEED);
  const initialByCell = new Map<number, InitialState>();
  const draws: ForecastDraw[] = [];

  for (let d = 0; d < DRAW_COUNT; d++) {
    const u = rand() * total;
    let lo = 0;
    let hi = cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid] < u) lo = mid + 1;
      else hi = mid;
    }
    const cell = grid.cells[lo];
    let x = initialByCell.get(lo);
    if (!x) {
      x = fitCell(data, cell, w0, compFor(FIT_C), observed);
      initialByCell.set(lo, x);
    }

    // Correlated normal draw, redrawn until the transient part is not negative.
    const l00 = Math.sqrt(x.cov00);
    const l10 = x.cov01 / l00;
    const l11 = Math.sqrt(Math.max(0, x.cov11 - l10 * l10));
    let settled = x.settled;
    let transient = -1;
    for (let attempt = 0; attempt < 30 && transient < 0; attempt++) {
      const [z0, z1] = gaussianPair(rand);
      settled = x.settled + l00 * z0;
      transient = x.transient + l10 * z0 + l11 * z1;
    }
    transient = Math.max(0, transient);

    // Full factorial of pace ratio and partition constant.
    const pace = paces[d % paces.length];
    const c = DRAW_C[Math.floor(d / paces.length) % DRAW_C.length];

    const start: SimulateParams = { ...cell, w0Lb: w0, settledLb: settled, transientLb: transient };
    let endSettled = settled;
    let endTransient = transient;
    simulateInto(start, compFor(FIT_C), roll.length, (t) => roll[t], (_, f, g) => {
      endSettled = f;
      endTransient = g;
    });

    draws.push({
      ...cell,
      settledLb: round(endSettled, 3),
      transientLb: round(endTransient, 3),
      pace,
      c,
    });
  }
  return draws;
}

/** Scale-weight path of each draw from the as-of day. */
function drawPaths(
  draws: readonly ForecastDraw[],
  w0: number,
  compFor: CompositionFor,
  days: number,
  intakeAt: (day: number) => number,
): Float64Array[] {
  return draws.map((draw) => {
    const path = new Float64Array(days + 1);
    simulateInto(
      { ...draw, w0Lb: w0, paceMultiplier: draw.pace },
      compFor(draw.c),
      days,
      intakeAt,
      (t, f, g) => {
        path[t] = f + g;
      },
    );
    return path;
  });
}

// ── Weigh-in noise ───────────────────────────────────────────────────────────

const CDF_LIMIT = 6;
const CDF_STEP = 0.004;

/** Standard normal CDF tabulated on [-6, 6]. */
const NORMAL_CDF: Float64Array = (() => {
  const n = Math.round((2 * CDF_LIMIT) / CDF_STEP) + 1;
  const table = new Float64Array(n);
  let sum = 0;
  let previous = Math.exp(-0.5 * CDF_LIMIT * CDF_LIMIT);
  for (let i = 1; i < n; i++) {
    const z = -CDF_LIMIT + i * CDF_STEP;
    const density = Math.exp(-0.5 * z * z);
    sum += (previous + density) / 2;
    table[i] = sum;
    previous = density;
  }
  for (let i = 0; i < n; i++) table[i] /= sum;
  return table;
})();

/**
 * The q-quantile of "a draw picked at random plus normal weigh-in noise".
 * Solved on the exact mixture rather than sampled, so it is deterministic and
 * the band edge stays smooth from day to day. Newton, kept inside a bracket.
 */
function noisyQuantile(sorted: ArrayLike<number>, q: number, guess: number): number {
  const n = sorted.length;
  let low = sorted[0] - CDF_LIMIT * NOISE_SD;
  let high = sorted[n - 1] + CDF_LIMIT * NOISE_SD;
  let x = Math.min(high, Math.max(low, guess));
  const last = NORMAL_CDF.length - 1;
  for (let iteration = 0; iteration < 40; iteration++) {
    let cdf = 0;
    let slope = 0;
    for (let i = 0; i < n; i++) {
      const at = ((x - sorted[i]) / NOISE_SD + CDF_LIMIT) / CDF_STEP;
      if (at <= 0) continue;
      if (at >= last) {
        cdf += 1;
        continue;
      }
      const k = at | 0;
      const rise = NORMAL_CDF[k + 1] - NORMAL_CDF[k];
      cdf += NORMAL_CDF[k] + (at - k) * rise;
      slope += rise;
    }
    const error = cdf / n - q;
    if (error > 0) high = x;
    else low = x;
    const gradient = slope / (n * CDF_STEP * NOISE_SD);
    let next = gradient > 0 ? x - error / gradient : NaN;
    if (!(next > low && next < high)) next = (low + high) / 2;
    if (Math.abs(next - x) < 0.001) return next;
    x = next;
  }
  return x;
}

/** Median of the draws, with the 20th-80th range of where a weigh-in lands. */
function toBand(paths: readonly Float64Array[]): ForecastBand {
  const band: ForecastBand = { lo: [], mid: [], hi: [] };
  const column = new Float64Array(paths.length);
  let lo = 0;
  let hi = 0;
  for (let t = 0; t < paths[0].length; t++) {
    for (let i = 0; i < paths.length; i++) column[i] = paths[i][t];
    column.sort();
    // Warm start from the previous day's edges.
    lo = noisyQuantile(column, BAND_LOW, t === 0 ? quantile(column, BAND_LOW) : lo);
    hi = noisyQuantile(column, BAND_HIGH, t === 0 ? quantile(column, BAND_HIGH) : hi);
    const mid = quantile(column, 0.5);
    band.lo.push(round(Math.min(lo, mid), 2));
    band.mid.push(round(mid, 2));
    band.hi.push(round(Math.max(hi, mid), 2));
  }
  return band;
}

// ── Back-test ────────────────────────────────────────────────────────────────

/** Score one held-out run's later weigh-ins against its own ensemble. */
function coverRun(
  data: RunData,
  grid: Grid,
  weights: Float64Array,
  observed: number,
  w0: number,
  compFor: CompositionFor,
  paces: readonly number[],
): CoverageCount {
  const asOf = observed - 1;
  const draws = sampleDraws(
    grid, weights, data, observed, data.kcal.slice(0, asOf), w0, compFor, paces,
  );
  const ahead = data.kcal.length - 1 - asOf;
  const paths = drawPaths(draws, w0, compFor, ahead, (t) => data.kcal[asOf + t]);

  const count: CoverageCount = { weighIns: 0, inside: 0, insideWithNoise: 0 };
  const column = new Float64Array(paths.length);
  for (let t = 1; t <= ahead; t++) {
    const w = data.weight[asOf + t];
    if (w !== w) continue;
    for (let i = 0; i < paths.length; i++) column[i] = paths[i][t];
    column.sort();
    const lo = quantile(column, BAND_LOW);
    const hi = quantile(column, BAND_HIGH);
    count.weighIns++;
    if (w >= lo && w <= hi) count.inside++;
    if (w >= noisyQuantile(column, BAND_LOW, lo) && w <= noisyQuantile(column, BAND_HIGH, hi)) {
      count.insideWithNoise++;
    }
  }
  return count;
}

const pooledCoverage = (counts: readonly CoverageCount[]): number | null => {
  const total = counts.reduce((s, c) => s + c.weighIns, 0);
  return total > 0 ? counts.reduce((s, c) => s + c.insideWithNoise, 0) / total : null;
};

type Backtest = {
  summary: BacktestSummary;
  /** `run` indexes the runs passed in. */
  coverage: { run: number; day1: CoverageCount; day5: CoverageCount }[];
};

function backtestGrid(
  runs: readonly RunData[],
  grid: Grid,
  w0: number,
  compFor: CompositionFor,
  usable: readonly boolean[],
  full: boolean,
): Backtest {
  const comp = compFor(FIT_C);
  const errors: { 1: number[]; 5: number[] } = { 1: [], 5: [] };
  const ratios: { run: number; ratio: number }[] = [];
  const heldOut: number[] = [];

  runs.forEach((data, r) => {
    const n = data.kcal.length;
    // With no other usable run there is nothing to learn from but the priors.
    if (n < MIN_BACKTEST_RUN_DAYS || !usable.some((u, other) => u && other !== r)) return;
    heldOut.push(r);
    const top = topCells(cellWeights(grid, r), BACKTEST_CELLS);
    for (const observed of full ? ([1, 5] as const) : ([5] as const)) {
      const predicted = new Float64Array(n);
      for (const { index, weight } of top) {
        const cell = grid.cells[index];
        const x = fitCell(data, cell, w0, comp, observed);
        const path = settledPath(data.kcal, cell, x.settled, w0, comp);
        const { added, decay } = transientPaths(data.kcal, cell.rho, cell.gain, cell.maintenanceKcal);
        for (let j = 0; j < n; j++) {
          predicted[j] += weight * (x.settled + path[j] + added[j] + x.transient * decay[j]);
        }
      }
      for (let j = observed; full && j < n; j++) {
        if (data.weight[j] === data.weight[j]) {
          errors[observed].push(Math.abs(predicted[j] - data.weight[j]));
        }
      }
      if (observed === 5) {
        const tail = Array.from(data.weight.keys())
          .filter((j) => j >= observed && data.weight[j] === data.weight[j])
          .slice(-3);
        if (tail.length === 0) continue;
        // Progress is measured on the whole scale weight: isolating the settled
        // part amplifies weigh-in noise on runs this short.
        const anchor = predicted[observed - 1];
        const predictedDrop = anchor - mean(tail.map((j) => predicted[j]));
        if (predictedDrop < MIN_PACE_DROP_LB) continue; // too little movement to judge pace
        const actualDrop = anchor - mean(tail.map((j) => data.weight[j]));
        const ratio = actualDrop / predictedDrop;
        ratios.push({ run: r, ratio: round(Math.min(PACE_MAX, Math.max(PACE_MIN, ratio)), 3) });
      }
    }
  });

  // Coverage needs every ratio first: each run's ensemble may only use the
  // pace ratios of the other runs.
  const coverage = (full ? heldOut : []).map((r) => {
    const weights = cellWeights(grid, r);
    const paces = paceSet(ratios.filter((x) => x.run !== r).map((x) => x.ratio));
    const score = (observed: number) =>
      coverRun(runs[r], grid, weights, observed, w0, compFor, paces);
    return { run: r, day1: score(1), day5: score(5) };
  });

  return {
    summary: {
      runs: heldOut.length,
      day1Mae: errors[1].length > 0 ? mean(errors[1]) : null,
      day5Mae: errors[5].length > 0 ? mean(errors[5]) : null,
      paceRatios: ratios.map((x) => x.ratio),
      day1Coverage: pooledCoverage(coverage.map((c) => c.day1)),
      day5Coverage: pooledCoverage(coverage.map((c) => c.day5)),
    },
    coverage,
  };
}

type Prepared = {
  days: DailyPoint[];
  detection: RunDetection;
  data: RunData[];
  w0: number;
};

function prepare(points: readonly DailyPoint[], asOfKey: string | undefined): Prepared {
  const days = upToDay(points, asOfKey);
  const detection = detectRuns(days);
  const weights = days.flatMap((d) => (d.weight !== null ? [d.weight] : []));
  // A current run with no calories at all cannot be fitted.
  const runs = detection.runs.filter((r) => r.calorieDays > 0);
  return {
    days,
    detection: { runs, current: detection.current },
    data: runs.map((r) =>
      runData(days, r, r === detection.current ? days.length - 1 : -1),
    ),
    w0: weights.length > 0 ? median(weights) : 0,
  };
}

/** The last FIT_WINDOW_DAYS days up to the as-of day, and what came before. */
function fitWindow(points: readonly DailyPoint[], asOfKey: string | undefined) {
  const all = upToDay(points, asOfKey);
  const offset = Math.max(0, all.length - FIT_WINDOW_DAYS);
  return { all, offset, recent: all.slice(offset) };
}

function runBacktest(points: readonly DailyPoint[], opts: FitOptions) {
  const prepared = prepare(fitWindow(points, opts.asOfKey).recent, undefined);
  const { data, w0 } = prepared;
  const compFor = compositionCache(opts.reference ?? null);
  const usable = prepared.detection.runs.map((r) => r.usable);
  const grid = fitGrid(data, w0, compFor(FIT_C));
  return { prepared, ...backtestGrid(data, grid, w0, compFor, usable, true) };
}

/** Leave-one-run-out accuracy over runs of 9 days or more. */
export function backtest(points: readonly DailyPoint[], opts: FitOptions = {}): BacktestSummary {
  return runBacktest(points, opts).summary;
}

/** Per-run band coverage behind BacktestSummary's day1/day5 figures. */
export function bandCoverage(
  points: readonly DailyPoint[],
  opts: FitOptions = {},
): RunCoverage[] {
  const { prepared, coverage } = runBacktest(points, opts);
  return coverage.map(({ run, day1, day5 }) => ({
    startKey: prepared.detection.runs[run].startKey,
    days: prepared.data[run].kcal.length,
    day1,
    day5,
  }));
}

// ── Spikes ───────────────────────────────────────────────────────────────────

/** What each break's jump was made of: weight that stuck versus transient. */
export function spikeBreakdown(
  points: readonly DailyPoint[],
  runs: readonly RunSeries[],
): Spike[] {
  const spikes: Spike[] = [];
  for (let r = 1; r < runs.length; r++) {
    const run = runs[r];
    // "Before" is where the previous usable run ended (only the last run can be
    // unusable), so stray weigh-ins during a lapse do not hide the jump.
    const previous = runs[r - 1];
    const before: number[] = [];
    const end = previous.startIndex + previous.settled.length - 1;
    for (let i = end; i >= previous.startIndex && before.length < 3; i--) {
      const w = points[i].weight;
      if (w !== null) before.push(w);
    }
    const first = points[run.startIndex].weight;
    if (before.length === 0 || first === null) continue;
    const beforeLb = mean(before);
    const jump = first - beforeLb;
    if (jump <= 0) continue;
    const stuck = Math.max(0, Math.min(jump, run.settled[0] - beforeLb));
    let daysBack: number | null = null;
    for (let i = run.startIndex + 1; i < points.length; i++) {
      const w = points[i].weight;
      if (w !== null && w <= beforeLb) {
        daysBack = i - run.startIndex;
        break;
      }
    }
    spikes.push({
      startKey: run.startKey,
      beforeLb: round(beforeLb, 2),
      jumpLb: round(jump, 2),
      stuckLb: round(stuck, 2),
      transientLb: round(jump - stuck, 2),
      daysBack,
      current: run.current,
    });
  }
  return spikes;
}

// ── Fit ──────────────────────────────────────────────────────────────────────

export type StartPoint = { dateKey: string; weightLb: number };

/** Latest weigh-in on the as-of day or up to 3 days before it, else null. */
export function startPoint(points: readonly DailyPoint[], asOfKey?: string): StartPoint | null {
  const days = upToDay(points, asOfKey);
  for (let i = days.length - 1; i >= 0 && days.length - 1 - i <= TRAILING_DAYS; i--) {
    const weight = days[i].weight;
    if (weight !== null) return { dateKey: days[i].dateKey, weightLb: weight };
  }
  return null;
}

function missingData(prepared: Prepared): ForecastReason[] {
  const { days, detection } = prepared;
  const { current, runs } = detection;
  const reasons: ForecastReason[] = [];
  const need = (code: ReasonCode, have: number, min: number) => {
    if (have < min) reasons.push({ code, have, need: min });
  };
  need("runs", runs.filter((r) => r.usable).length, MIN_RUNS);
  need("weigh_in_days", days.filter((d) => d.weight !== null).length, MIN_WEIGH_IN_DAYS);
  need("calorie_days", days.filter((d) => d.kcal !== null).length, MIN_CALORIE_DAYS);
  need("current_run_weigh_ins", current?.weighIns ?? 0, MIN_CURRENT_RUN_WEIGH_INS);
  if (current) {
    need("current_run_calorie_days", current.calorieDays, Math.ceil(current.days / 2));
  }
  need("no_recent_weigh_in", startPoint(days) ? 1 : 0, 1);
  return reasons;
}

function runSeries(
  prepared: Prepared,
  grid: Grid,
  weights: Float64Array,
  comp: Composition | null,
): RunSeries[] {
  const { days, detection, data, w0 } = prepared;
  const top = topCells(weights, SERIES_CELLS);
  return detection.runs.map((run, r) => {
    const n = data[r].kcal.length;
    const settled = new Float64Array(n);
    const transient = new Float64Array(n);
    for (const { index, weight } of top) {
      const cell = grid.cells[index];
      const x = fitCell(data[r], cell, w0, comp);
      const path = settledPath(data[r].kcal, cell, x.settled, w0, comp);
      const { added, decay } = transientPaths(
        data[r].kcal,
        cell.rho,
        cell.gain,
        cell.maintenanceKcal,
      );
      const initial = Math.max(0, x.transient);
      for (let j = 0; j < n; j++) {
        settled[j] += weight * (x.settled + path[j]);
        transient[j] += weight * (added[j] + initial * decay[j]);
      }
    }
    return {
      startKey: days[run.startIndex].dateKey,
      endKey: days[run.endIndex].dateKey,
      current: run === detection.current,
      startIndex: run.startIndex,
      settled: Array.from(settled, (v) => round(v, 2)),
      transient: Array.from(transient, (v) => round(v, 2)),
    };
  });
}

function bigDayIntake(days: readonly DailyPoint[]): number {
  const logged = days.flatMap((d) => (d.kcal !== null ? [d.kcal] : []));
  const mid = median(logged);
  const big = logged.filter((k) => k > BIG_DAY_THRESHOLD * mid);
  // Median again: one wild estimate day should not set the size of every big day.
  return Math.round(big.length > 0 ? median(big) : BIG_DAY_FALLBACK * mid);
}

export function fitForecast(
  points: readonly DailyPoint[],
  opts: FitOptions = {},
): ForecastFitResult {
  const { all, offset, recent } = fitWindow(points, opts.asOfKey);
  const prepared = prepare(recent, undefined);
  const reasons = missingData(prepared);
  if (reasons.length > 0) return { ok: false, engineVersion: ENGINE_VERSION, reasons };

  const { days, data, w0 } = prepared;
  const reference = opts.reference ?? null;
  const compFor = compositionCache(reference);
  const grid = fitGrid(data, w0, compFor(FIT_C));
  const weights = cellWeights(grid);
  const usable = prepared.detection.runs.map((r) => r.usable);
  const full = opts.summary ?? true;
  const { summary } = backtestGrid(data, grid, w0, compFor, usable, full);

  const current = prepared.detection.current as DetectedRun;
  const currentData = data[prepared.detection.runs.indexOf(current)];
  // Intakes from the current run's first day up to (not including) the as-of day.
  const fill = mean(currentData.kcal);
  const roll = Array.from(
    { length: days.length - 1 - current.startIndex },
    (_, j) => days[current.startIndex + j].kcal ?? fill,
  );
  const draws = sampleDraws(
    grid, weights, currentData, currentData.kcal.length, roll, w0, compFor,
    paceSet(summary.paceRatios),
  );
  const runs = runSeries(prepared, grid, weights, compFor(FIT_C)).map((run) => ({
    ...run,
    startIndex: run.startIndex + offset,
  }));
  // The lowest weight ever logged, not just within the window.
  const weighIns = all.flatMap((d) => (d.weight !== null ? [d.weight] : []));
  const start = startPoint(days) as StartPoint; // checked by missingData
  const sorted = (pick: (d: ForecastDraw) => number) => draws.map(pick).sort((a, b) => a - b);

  return {
    ok: true,
    engineVersion: ENGINE_VERSION,
    asOfKey: days[days.length - 1].dateKey,
    w0Lb: w0,
    currentWeightLb: start.weightLb,
    currentWeightKey: start.dateKey,
    settledNowLb: round(quantile(sorted((d) => d.settledLb), 0.5), 2),
    transientNowLb: round(quantile(sorted((d) => d.transientLb), 0.5), 2),
    lowestWeightLb: weighIns.reduce((m, w) => Math.min(m, w), Infinity),
    bigDayKcal: bigDayIntake(days),
    reference,
    draws,
    runs,
    spikes: spikeBreakdown(all, runs),
    backtest: summary,
  };
}

// ── Projection ───────────────────────────────────────────────────────────────

/** Evenly spaced big days: is day t (1-based) one of them? */
function isBigDay(t: number, perMonth: number): boolean {
  if (perMonth <= 0) return false;
  const gap = DAYS_PER_MONTH / perMonth;
  return Math.floor((t + gap / 2) / gap) > Math.floor((t - 1 + gap / 2) / gap);
}

function runEnsemble(fit: ForecastFit, dailyKcal: number, bigDaysPerMonth: number): Float64Array[] {
  const intakes = Float64Array.from({ length: HORIZON_DAYS }, (_, t) =>
    isBigDay(t + 1, bigDaysPerMonth) ? fit.bigDayKcal : dailyKcal,
  );
  return drawPaths(
    fit.draws,
    fit.w0Lb,
    compositionCache(fit.reference),
    HORIZON_DAYS,
    (t) => intakes[t],
  );
}

/**
 * Days each pound takes, read off a smoothed median path (±12 days, so evenly
 * spaced big days do not make the crossings jump about).
 */
export function daysPerPound(
  mid: readonly number[],
  goalWeightLb: number,
  reference: BodyFatReference | null = null,
): DaysPerPoundStep[] {
  const last = mid.length - 1;
  if (last < 0) return [];
  const smooth = mid.map((_, t) => {
    const h = Math.min(SMOOTH_HALF_WINDOW, t, last - t);
    let sum = 0;
    for (let j = t - h; j <= t + h; j++) sum += mid[j];
    return sum / (2 * h + 1);
  });
  const crossing = (lb: number): number => {
    const i = smooth.findIndex((v) => v <= lb);
    if (i <= 0) return i;
    return i - 1 + (smooth[i - 1] - lb) / (smooth[i - 1] - smooth[i]);
  };

  const start = mid[0];
  let lb = Math.ceil(start) - 1;
  if (start - lb < 0.5) lb--;
  const stepLb = start - goalWeightLb > 16 ? 2 : 1;
  const comp = reference ? buildComposition(reference, FIT_C) : null;
  const steps: DaysPerPoundStep[] = [];
  let previous = 0;
  for (; lb >= goalWeightLb - 1e-6; lb -= stepLb) {
    const day = crossing(lb);
    if (day < 0) break;
    steps.push({
      toLb: lb,
      stepLb,
      days: round(Math.max(0, day - previous), 2),
      day: round(day, 2),
      partial: steps.length === 0,
      bodyFatPct: comp ? round((100 * fatAt(comp, lb)) / lb, 1) : null,
    });
    previous = Math.max(previous, day);
  }
  return steps;
}

export function projectForecast(fit: ForecastFit, opts: ProjectionOptions): ForecastProjection {
  const { goalWeightLb, dailyKcal, bigDaysPerMonth = 0 } = opts;
  const paths = runEnsemble(fit, dailyKcal, bigDaysPerMonth);
  const band = toBand(paths);

  const hits = Float64Array.from(paths, (path) => {
    const t = path.findIndex((w) => w <= goalWeightLb);
    return t < 0 ? Infinity : t;
  }).sort();
  const at = (q: number): number | null => {
    const v = quantile(hits, q);
    return Number.isFinite(v) ? v : null;
  };
  const goalDays: GoalDays = { p20: at(0.2), p50: at(0.5), p80: at(0.8) };

  let bodyFat: BodyFatEstimate | null = null;
  if (fit.reference) {
    const pct = (lb: number, c: number) => bodyFatAt(lb, fit.reference, c) as number;
    const a = pct(goalWeightLb, BODY_FAT_C_LOW);
    const b = pct(goalWeightLb, BODY_FAT_C_HIGH);
    bodyFat = {
      nowPct: round(pct(fit.settledNowLb, FIT_C), 1),
      goalPct: round(pct(goalWeightLb, FIT_C), 1),
      goalLowPct: round(Math.min(a, b), 1),
      goalHighPct: round(Math.max(a, b), 1),
    };
  }

  const notes: ForecastNoteCode[] = [];
  if (goalWeightLb >= fit.currentWeightLb) notes.push("goal_not_below_current");
  if (bodyFat && bodyFat.goalPct < VERY_LEAN_PCT) notes.push("very_lean");
  if (goalWeightLb < fit.lowestWeightLb) notes.push("below_history");
  if (dailyKcal < LOW_KCAL) notes.push("low_kcal");
  if (goalDays.p50 === null) notes.push("not_reached");

  return {
    engineVersion: ENGINE_VERSION,
    band,
    goalDays,
    daysPerPound: daysPerPound(band.mid, goalWeightLb, fit.reference),
    bodyFat,
    levelOffLb: band.mid[HORIZON_DAYS],
    notes,
  };
}

/** The median path from the fit's as-of day at a steady intake. */
export function medianHeading(
  fit: ForecastFit,
  dailyKcal: number,
  bigDaysPerMonth = 0,
): number[] {
  const paths = runEnsemble(fit, dailyKcal, bigDaysPerMonth);
  const column = new Float64Array(paths.length);
  return Array.from({ length: HORIZON_DAYS + 1 }, (_, t) => {
    for (let i = 0; i < paths.length; i++) column[i] = paths[i][t];
    column.sort();
    return round(quantile(column, 0.5), 2);
  });
}
