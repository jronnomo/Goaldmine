// weight-forecast-core: run detection, recovery of a synthetic user with known
// parameters, and the guarantees saved forecasts rely on. All data here is
// generated; none of it describes a real person.

import { describe, it, expect } from "vitest";
import type { DailyPoint } from "@/lib/trends-core";
import {
  FIT_WINDOW_DAYS,
  HORIZON_DAYS,
  backtest,
  bandCoverage,
  bodyFatAt,
  detectRuns,
  fitForecast,
  medianHeading,
  projectForecast,
  simulate,
  spikeBreakdown,
  startPoint,
  type ForecastFit,
  type SimulateParams,
} from "@/lib/weight-forecast-core";

const DAY_MS = 86_400_000;
const T0 = Date.UTC(2031, 0, 1);

function point(i: number, weight: number | null, kcal: number | null): DailyPoint {
  const t = T0 + i * DAY_MS;
  const dateKey = new Date(t).toISOString().slice(0, 10);
  return {
    t,
    dateKey,
    label: dateKey,
    weight,
    kcal,
    proteinG: null,
    carbsG: null,
    fatG: null,
    mealCount: kcal === null ? 0 : 1,
    activeKcal: null,
    basalKcal: null,
    steps: null,
  };
}

/** Build a grid from [weight, kcal] pairs. */
const grid = (rows: [number | null, number | null][]) =>
  rows.map(([w, k], i) => point(i, w, k));

const days = (n: number, weight = 180, kcal = 1800): [number | null, number | null][] =>
  Array.from({ length: n }, () => [weight, kcal]);

function noise(seed: number): () => number {
  let s = seed;
  const uniform = () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

const REFERENCE = { weightLb: 175, bodyFatPct: 18 };
const TRUTH = {
  ks: 20,
  cap: 26,
  rho: 0.74,
  gain: 1.2,
  maintenanceKcal: 2350,
  w0Lb: 180,
  reference: REFERENCE,
} satisfies Partial<SimulateParams>;

const DIET_KCAL = 1650;
const RUN_LENGTHS = [32, 26, 22, 30, 12];
const BREAK_DAYS = 12;
const STUCK_LB = 3;
const TRANSIENT_LB = 6;

/** Several diet runs separated by unlogged breaks that add weight. */
function syntheticUser(seed = 7) {
  const rand = noise(seed);
  const points: DailyPoint[] = [];
  let settled = 190;
  let transient = TRANSIENT_LB;
  let truthNow = { settled, transient };

  RUN_LENGTHS.forEach((length, run) => {
    if (run > 0) {
      for (let d = 0; d < BREAK_DAYS; d++) points.push(point(points.length, null, null));
      settled += STUCK_LB;
      transient = TRANSIENT_LB;
    }
    const intakes = Array.from({ length }, () => DIET_KCAL + 120 * rand());
    const sim = simulate({ ...TRUTH, settledLb: settled, transientLb: transient }, intakes);
    for (let d = 0; d < length; d++) {
      const weight = Math.round((sim.scale[d] + 0.8 * rand()) * 10) / 10;
      points.push(point(points.length, weight, Math.round(intakes[d])));
    }
    // State on the morning of the run's last day, then after it.
    truthNow = { settled: sim.settled[length - 1], transient: sim.transient[length - 1] };
    settled = sim.settled[length];
    transient = sim.transient[length];
  });

  return { points, truthNow };
}

const USER = syntheticUser();

function fitted(points: DailyPoint[] = USER.points, asOfKey?: string): ForecastFit {
  const fit = fitForecast(points, { reference: REFERENCE, asOfKey });
  if (!fit.ok) throw new Error(`fit failed: ${JSON.stringify(fit.reasons)}`);
  return fit;
}

const FIT = fitted();

describe("detectRuns", () => {
  const starts = (rows: [number | null, number | null][]) =>
    detectRuns(grid(rows)).runs.map((r) => r.startIndex);

  it("starts a new run on a 4 lb jump", () => {
    expect(starts([...days(8, 180), ...days(8, 184)])).toEqual([0, 8]);
    expect(starts([...days(8, 180), ...days(8, 183.9)])).toEqual([0]);
  });

  it("resets the weigh-in history at each new run", () => {
    // The second 185 is 3.3 lb above a mean that still held the old 180s, but
    // only the new run counts, so nothing else splits.
    const rows: [number | null, number | null][] = [...days(8, 180), ...days(3, 185), ...days(5, 188)];
    expect(starts(rows)).toEqual([0, 8]);
  });

  it("starts a new run after more than 7 days without a weigh-in", () => {
    const quiet: [number | null, number | null][] = Array.from({ length: 7 }, () => [null, 1800]);
    expect(starts([...days(8), ...quiet, ...days(8)])).toEqual([0, 15]);
    expect(starts([...days(8), ...quiet.slice(1), ...days(8)])).toEqual([0]);
  });

  it("ends a run before the second day without calories and restarts after", () => {
    const result = detectRuns(grid([...days(8), [180, null], [180, null], ...days(8)]));
    expect(result.runs.map((r) => [r.startIndex, r.endIndex])).toEqual([
      [0, 8],
      [10, 17],
    ]);
    expect(starts([...days(8), [180, null], ...days(8)])).toEqual([0]);
  });

  it("restarts even when calories resume a day before the next weigh-in", () => {
    const rows: [number | null, number | null][] = [
      ...days(8),
      [null, null],
      [null, null],
      [null, 1800],
      ...days(8),
    ];
    expect(starts(rows)).toEqual([0, 11]);
  });

  it("drops runs that are too short or too thinly logged", () => {
    const gap: [number | null, number | null][] = Array.from({ length: 8 }, () => [null, null]);
    const sparse: [number | null, number | null][] = [
      [180, 1800],
      [180, null],
      [180, 1800],
      [180, null],
      [180, 1800],
      [180, 1800],
    ];
    const result = detectRuns(grid([...days(4), ...gap, ...sparse, ...gap, ...days(6)]));
    expect(result.runs.map((r) => r.startIndex)).toEqual([26]);
  });

  it("keeps a short current run, allowing three trailing days", () => {
    const tail: [number | null, number | null][] = Array.from({ length: 3 }, () => [null, 1800]);
    const gap: [number | null, number | null][] = Array.from({ length: 8 }, () => [null, null]);
    const near = detectRuns(grid([...days(8), ...gap, ...days(3), ...tail]));
    expect(near.current?.startIndex).toBe(16);
    expect(near.current?.usable).toBe(false);
    expect(near.runs).toHaveLength(2);
    const far = detectRuns(grid([...days(8), ...gap, ...days(3), ...tail, [null, 1800]]));
    expect(far.current).toBeNull();
    expect(far.runs).toHaveLength(1);
  });
});

describe("simulate", () => {
  it("costs 3500 kcal a pound without a body-fat reference", () => {
    const sim = simulate(
      { ks: 0, cap: 26, rho: 0.5, gain: 0, maintenanceKcal: 2500, w0Lb: 180, settledLb: 180, transientLb: 4 },
      [1800, 1800],
    );
    expect(sim.settled[1]).toBeCloseTo(179.8, 10);
    expect(sim.settled[2]).toBeCloseTo(179.6, 10);
    expect(sim.transient).toEqual([4, 2, 1]);
    expect(sim.scale[0]).toBe(184);
  });

  it("applies the pace multiplier to deficits only", () => {
    const base = { ...TRUTH, settledLb: 180, transientLb: 0 };
    const full = simulate(base, [1500]);
    const half = simulate({ ...base, paceMultiplier: 0.5 }, [1500]);
    expect(180 - half.settled[1]).toBeCloseTo((180 - full.settled[1]) / 2, 10);
    expect(simulate({ ...base, paceMultiplier: 0.5 }, [3200]).settled[1]).toBe(
      simulate(base, [3200]).settled[1],
    );
  });
});

describe("bodyFatAt", () => {
  it("passes through the reference and falls as weight falls", () => {
    expect(bodyFatAt(175, REFERENCE)).toBeCloseTo(18, 6);
    expect(bodyFatAt(165, REFERENCE)!).toBeLessThan(18);
    expect(bodyFatAt(190, REFERENCE)!).toBeGreaterThan(18);
    expect(bodyFatAt(175, null)).toBeNull();
  });
});

describe("fitForecast", () => {
  it("is deterministic and survives a JSON round trip", () => {
    const again = fitted();
    expect(again).toEqual(FIT);
    const copy = JSON.parse(JSON.stringify(FIT)) as ForecastFit;
    const opts = { goalWeightLb: 172, dailyKcal: DIET_KCAL };
    expect(projectForecast(copy, opts)).toEqual(projectForecast(FIT, opts));
  });

  it("recovers the synthetic user's settled weight and future", () => {
    const truth = USER.truthNow;
    expect(Math.abs(FIT.settledNowLb - truth.settled)).toBeLessThan(2);

    const future = simulate(
      { ...TRUTH, settledLb: truth.settled, transientLb: truth.transient },
      Array.from({ length: 120 }, () => DIET_KCAL),
    ).scale;
    const { band } = projectForecast(FIT, { goalWeightLb: 172, dailyKcal: DIET_KCAL });
    // Widened by 1.5 lb: the band is a 6-in-10 range.
    const outside = future.filter((w, t) => w < band.lo[t] - 1.5 || w > band.hi[t] + 1.5);
    expect(outside).toHaveLength(0);
    expect(Math.abs(band.mid[60] - future[60])).toBeLessThan(2.5);
  });

  it("back-tests leave-one-run-out within weigh-in noise", () => {
    expect(FIT.backtest.runs).toBe(5);
    expect(FIT.backtest.day1Mae!).toBeLessThan(2);
    expect(FIT.backtest.day5Mae!).toBeLessThan(1.5);
    for (const r of FIT.backtest.paceRatios) {
      expect(r).toBeGreaterThanOrEqual(0.3);
      expect(r).toBeLessThanOrEqual(1.6);
    }
    expect(backtest(USER.points, { reference: REFERENCE })).toEqual(FIT.backtest);
  });

  it("has a band that covers at least about the share of weigh-ins it claims", () => {
    const { day1Coverage, day5Coverage } = FIT.backtest;
    for (const share of [day1Coverage!, day5Coverage!]) {
      expect(share).toBeGreaterThan(0.5);
      expect(share).toBeLessThanOrEqual(1);
    }
    const runs = bandCoverage(USER.points, { reference: REFERENCE });
    expect(runs).toHaveLength(FIT.backtest.runs);
    const sum = (pick: (r: (typeof runs)[number]) => number) =>
      runs.reduce((a, r) => a + pick(r), 0);
    expect(sum((r) => r.day5.insideWithNoise) / sum((r) => r.day5.weighIns)).toBe(day5Coverage);
    // Scale noise only ever widens the band.
    expect(sum((r) => r.day5.insideWithNoise)).toBeGreaterThanOrEqual(sum((r) => r.day5.inside));
  });

  it("sizes a big eating day by the median, so one wild estimate is ignored", () => {
    // Four 4000 kcal days, then one absurd one.
    const points = USER.points.map((p, i) =>
      [3, 9, 15, 21].includes(i)
        ? { ...p, kcal: 4000 }
        : i === 27
          ? { ...p, kcal: 15000 }
          : p,
    );
    expect(fitted(points).bigDayKcal).toBe(4000);
  });

  it("splits each break's jump into stuck and transient weight", () => {
    expect(FIT.spikes).toHaveLength(RUN_LENGTHS.length - 1);
    for (const s of FIT.spikes) {
      expect(s.stuckLb + s.transientLb).toBeCloseTo(s.jumpLb, 1);
      expect(Math.abs(s.transientLb - TRANSIENT_LB)).toBeLessThan(3);
    }
    expect(FIT.spikes.at(-1)?.current).toBe(true);
    for (const run of FIT.runs) {
      expect(run.settled.length).toBe(run.transient.length);
      expect(Math.min(...run.transient)).toBeGreaterThanOrEqual(0);
    }
  });

  it("does not change when later data arrives and the as-of day is the same", () => {
    const last = USER.points.length;
    const later = [
      ...USER.points,
      ...Array.from({ length: 20 }, (_, i) => point(last + i, 170 - i, 900)),
    ];
    expect(fitted(later, USER.points[last - 1].dateKey)).toEqual(FIT);
  });

  it("works without a body-fat reference", () => {
    const fit = fitForecast(USER.points);
    if (!fit.ok) throw new Error("fit failed");
    const p = projectForecast(fit, { goalWeightLb: 172, dailyKcal: DIET_KCAL });
    expect(p.bodyFat).toBeNull();
    expect(p.daysPerPound.every((s) => s.bodyFatPct === null)).toBe(true);
    expect(p.goalDays.p50).not.toBeNull();
    expect(fit.draws.every((d) => d.cap === 0)).toBe(true);
  });

  it("says what is missing when there is not enough data", () => {
    const fit = fitForecast(grid(days(10)));
    expect(fit).toMatchObject({
      ok: false,
      reasons: [
        { code: "weigh_in_days", have: 10, need: 30 },
        { code: "calorie_days", have: 10, need: 30 },
      ],
    });
    expect(fitForecast([])).toMatchObject({ ok: false });
    // Plenty of history, but nothing recent.
    const stale = [
      ...USER.points,
      ...Array.from({ length: 10 }, (_, i) => point(USER.points.length + i, null, null)),
    ];
    expect(fitForecast(stale)).toMatchObject({
      ok: false,
      reasons: [
        { code: "current_run_weigh_ins", have: 0, need: 3 },
        { code: "no_recent_weigh_in", have: 0, need: 1 },
      ],
    });
  });
});

describe("a steady logger with one long run", () => {
  const LENGTH = 120;
  const rand = noise(11);
  const intakes = Array.from({ length: LENGTH }, () => DIET_KCAL + 120 * rand());
  const sim = simulate({ ...TRUTH, settledLb: 195, transientLb: TRANSIENT_LB }, intakes);
  const points = intakes.map((kcal, d) =>
    point(d, Math.round((sim.scale[d] + 0.8 * rand()) * 10) / 10, Math.round(kcal)),
  );
  const fit = fitted(points);

  it("fits, with default pace ratios and nothing to back-test", () => {
    expect(fit.runs).toHaveLength(1);
    expect(fit.spikes).toEqual([]);
    expect(fit.backtest).toEqual({
      runs: 0,
      day1Mae: null,
      day5Mae: null,
      paceRatios: [],
      day1Coverage: null,
      day5Coverage: null,
    });
    expect([...new Set(fit.draws.map((d) => d.pace))].sort()).toEqual([0.35, 0.65, 0.8, 0.95, 1.5]);
  });

  it("keeps the true continuation inside a widened finite band", () => {
    const future = simulate(
      { ...TRUTH, settledLb: sim.settled[LENGTH - 1], transientLb: sim.transient[LENGTH - 1] },
      Array.from({ length: 120 }, () => DIET_KCAL),
    ).scale;
    const { band } = projectForecast(fit, { goalWeightLb: 165, dailyKcal: DIET_KCAL });
    expect([...band.lo, ...band.mid, ...band.hi].every(Number.isFinite)).toBe(true);
    expect(Math.abs(fit.settledNowLb - sim.settled[LENGTH - 1])).toBeLessThan(2);
    const outside = future.filter((w, t) => w < band.lo[t] - 1.5 || w > band.hi[t] + 1.5);
    expect(outside).toHaveLength(0);
  });
});

/** One unbroken synthetic diet of `length` days. */
function steadyRun(length: number, seed = 5): DailyPoint[] {
  const rand = noise(seed);
  const intakes = Array.from({ length }, () => 2000 + 120 * rand());
  const sim = simulate({ ...TRUTH, settledLb: 200, transientLb: 4 }, intakes);
  return intakes.map((kcal, d) =>
    point(d, Math.round((sim.scale[d] + 0.8 * rand()) * 10) / 10, Math.round(kcal)),
  );
}

describe("fit options", () => {
  it("skips the back-test extras without changing the draws", () => {
    const lean = fitted(USER.points);
    const quick = fitForecast(USER.points, { reference: REFERENCE, summary: false });
    if (!quick.ok) throw new Error("fit failed");
    expect(quick.draws).toEqual(lean.draws);
    expect(quick.runs).toEqual(lean.runs);
    expect(quick.backtest).toEqual({
      runs: lean.backtest.runs,
      day1Mae: null,
      day5Mae: null,
      paceRatios: lean.backtest.paceRatios,
      day1Coverage: null,
      day5Coverage: null,
    });
  });

  it("learns from the last 400 days but remembers the lowest weight ever", () => {
    const long = steadyRun(FIT_WINDOW_DAYS + 60);
    long[10] = { ...long[10], weight: 120 };
    const all = fitForecast(long, { reference: REFERENCE, summary: false });
    const recent = fitForecast(long.slice(-FIT_WINDOW_DAYS), { reference: REFERENCE, summary: false });
    if (!all.ok || !recent.ok) throw new Error("fit failed");
    expect(all.draws).toEqual(recent.draws);
    expect(all.lowestWeightLb).toBe(120);
    expect(recent.lowestWeightLb).toBeGreaterThan(120);
    expect(all.runs[0].startIndex).toBe(60);
    expect(all.spikes).toEqual([]);
  });

  it("fits 400 days quickly enough for a page render", () => {
    const long = steadyRun(FIT_WINDOW_DAYS);
    const start = performance.now();
    fitForecast(long, { reference: REFERENCE, summary: false });
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("counts big days in the heading when asked", () => {
    expect(medianHeading(FIT, DIET_KCAL, 4)[120]).toBeGreaterThan(medianHeading(FIT, DIET_KCAL)[120]);
  });
});

describe("the start point", () => {
  const last = USER.points.length;
  const quiet = (n: number) =>
    Array.from({ length: n }, (_, i) => point(last + i, null, DIET_KCAL));
  const lastWeighIn = USER.points[last - 1];

  it("is a weigh-in up to 3 days old, while day 0 stays the as-of day", () => {
    const points = [...USER.points, ...quiet(3)];
    const fit = fitted(points);
    expect(fit.asOfKey).toBe(points.at(-1)!.dateKey);
    expect(fit.currentWeightKey).toBe(lastWeighIn.dateKey);
    expect(startPoint(points)).toEqual({ dateKey: lastWeighIn.dateKey, weightLb: lastWeighIn.weight });
    // Three more days of dieting have passed since that weigh-in.
    expect(fit.settledNowLb).toBeLessThan(FIT.settledNowLb);
  });

  it("is missing after 4 days", () => {
    const points = [...USER.points, ...quiet(4)];
    expect(startPoint(points)).toBeNull();
    const fit = fitForecast(points);
    expect(fit.ok).toBe(false);
    if (!fit.ok) expect(fit.reasons).toContainEqual({ code: "no_recent_weigh_in", have: 0, need: 1 });
  });
});

describe("projectForecast", () => {
  const goal = FIT.currentWeightLb - 10;
  const base = projectForecast(FIT, { goalWeightLb: goal, dailyKcal: DIET_KCAL });

  it("draws band edges for a single weigh-in, without day-to-day jitter", () => {
    // 1.3 lb of scale noise alone puts the 20th-80th range at least 2.1 lb wide.
    for (let t = 0; t <= HORIZON_DAYS; t++) {
      expect(base.band.hi[t] - base.band.lo[t]).toBeGreaterThan(2.1);
    }
    for (let t = 30; t < HORIZON_DAYS; t++) {
      expect(Math.abs(base.band.lo[t + 1] - base.band.lo[t])).toBeLessThan(0.5);
      expect(Math.abs(base.band.hi[t + 1] - base.band.hi[t])).toBeLessThan(0.5);
    }
  });

  it("returns an ordered band and goal days over the horizon", () => {
    expect(base.band.mid).toHaveLength(HORIZON_DAYS + 1);
    for (let t = 0; t <= HORIZON_DAYS; t++) {
      expect(base.band.lo[t]).toBeLessThanOrEqual(base.band.mid[t]);
      expect(base.band.mid[t]).toBeLessThanOrEqual(base.band.hi[t]);
    }
    expect(base.goalDays.p20!).toBeLessThanOrEqual(base.goalDays.p50!);
    expect(base.goalDays.p50!).toBeLessThanOrEqual(base.goalDays.p80!);
    expect(medianHeading(FIT, DIET_KCAL)).toEqual(base.band.mid);
  });

  it("takes more days per pound the leaner you get", () => {
    const p = projectForecast(FIT, { goalWeightLb: goal - 6, dailyKcal: DIET_KCAL });
    const full = p.daysPerPound.filter((s) => !s.partial).map((s) => s.days);
    expect(full.length).toBeGreaterThan(6);
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(avg(full.slice(-3))).toBeGreaterThan(avg(full.slice(0, 3)));
    expect(p.bodyFat!.goalPct).toBeLessThan(p.bodyFat!.nowPct);
    expect(p.bodyFat!.goalLowPct).toBeLessThanOrEqual(p.bodyFat!.goalPct);
    expect(p.bodyFat!.goalHighPct).toBeGreaterThanOrEqual(p.bodyFat!.goalPct);
  });

  it("slows down with big eating days", () => {
    const big = projectForecast(FIT, { goalWeightLb: goal, dailyKcal: DIET_KCAL, bigDaysPerMonth: 4 });
    expect(big.band.mid[120]).toBeGreaterThan(base.band.mid[120]);
  });

  it("says when the goal is not reached and where weight levels off", () => {
    const p = projectForecast(FIT, { goalWeightLb: goal, dailyKcal: 2300 });
    expect(p.goalDays).toEqual({ p20: expect.toSatisfy((v) => v === null || v > 0), p50: null, p80: null });
    expect(p.notes).toContain("not_reached");
    expect(p.levelOffLb).toBeGreaterThan(goal);
  });

  it("flags risky or unsupported goals with codes", () => {
    const notes = (goalWeightLb: number, dailyKcal: number) =>
      projectForecast(FIT, { goalWeightLb, dailyKcal }).notes;
    expect(notes(FIT.lowestWeightLb + 1, DIET_KCAL)).toEqual([]);
    expect(notes(goal, 1100)).toContain("low_kcal");
    expect(notes(FIT.lowestWeightLb - 1, DIET_KCAL)).toContain("below_history");
    expect(notes(140, 1200)).toContain("very_lean");
    expect(notes(FIT.currentWeightLb, DIET_KCAL)).toContain("goal_not_below_current");
  });

  it("stays fast enough for live sliders", () => {
    let start = performance.now();
    fitted();
    expect(performance.now() - start).toBeLessThan(5000);
    start = performance.now();
    projectForecast(FIT, { goalWeightLb: goal, dailyKcal: DIET_KCAL, bigDaysPerMonth: 2 });
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("a long lapse with stray weigh-ins", () => {
  it("measures the jump from the previous run, not from the strays", () => {
    const rows: [number | null, number | null][] = [
      ...days(20, 180),
      ...Array.from({ length: 30 }, (_, i): [number | null, number | null] => [
        [5, 15, 25].includes(i) ? 187 : null,
        null,
      ]),
      ...days(10, 188),
    ];
    const run = (startIndex: number, length: number, settled: number, current: boolean) => ({
      startKey: point(startIndex, null, null).dateKey,
      endKey: point(startIndex + length - 1, null, null).dateKey,
      current,
      startIndex,
      settled: Array.from({ length }, () => settled),
      transient: Array.from({ length }, () => 0),
    });
    const [spike, ...rest] = spikeBreakdown(grid(rows), [run(0, 20, 180, false), run(50, 10, 185, true)]);
    expect(rest).toEqual([]);
    expect(spike).toMatchObject({ beforeLb: 180, jumpLb: 8, stuckLb: 5, transientLb: 3 });
  });
});
