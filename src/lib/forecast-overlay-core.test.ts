// forecast-overlay-core: windows, row merging, week blocks and readout wording.
// Synthetic numbers only: an invented user starting at 210 lb.

import { describe, it, expect } from "vitest";
import {
  availableRanges,
  buildForecastView,
  chartAriaLabel,
  dayIndexAt,
  forecastWindow,
  idleReadout,
  readoutFor,
} from "@/lib/forecast-overlay-core";
import type { WeightForecastOverlay } from "@/lib/forecast-types";
import { DAY_MS } from "@/lib/weight-chart-core";

const T0 = Date.UTC(2031, 0, 1);
const label = (i: number) => `d${i}`;
const labels = Array.from({ length: 800 }, (_, i) => label(i));

const START = 40;
const TODAY = 54;
const mid = Array.from({ length: 541 }, (_, k) => 210 - k / 10);

function weighIn(i: number, weight: number) {
  return { i, weight, avg: weight + 0.5 };
}

function overlay(patch: Partial<WeightForecastOverlay> = {}): WeightForecastOverlay {
  return {
    t0: T0,
    firstKey: "2031-01-01",
    labels,
    yearLabels: labels,
    todayIndex: TODAY,
    weighIns: [
      weighIn(0, 214),
      weighIn(20, 212),
      weighIn(38, 211),
      weighIn(40, 210),
      weighIn(44, 209.6), // 3-day miss before this one
      weighIn(45, 212.4),
      weighIn(50, 206),
    ],
    startIndex: START,
    startWeightLb: 210,
    goalWeightLb: 195,
    band: { lo: mid.map((v) => v - 1.5), mid, hi: mid.map((v) => v + 1.5) },
    goalDays: { p20: 130, p50: 150, p80: 180 },
    heading: { fromIndex: TODAY, values: mid.slice(14).map((v) => v - 1) },
    defaultRange: "now",
    ...patch,
  };
}

const rowAt = (o: WeightForecastOverlay, r: "now" | "forecast" | "all", i: number) =>
  buildForecastView(o, r).rows.find((row) => row.i === i)!;

describe("ranges and windows", () => {
  it("offers 90d only when there is more than that to cut", () => {
    expect(availableRanges(overlay())).toEqual(["now", "forecast", "all"]);
    expect(availableRanges(overlay({ todayIndex: 140 }))).toEqual(["now", "forecast", "90d", "all"]);
  });

  it("cuts each window", () => {
    const o = overlay();
    expect(forecastWindow(o, "now")).toEqual({ from: 40, to: 68 });
    expect(forecastWindow(o, "forecast")).toEqual({ from: 37, to: 227 });
    expect(forecastWindow(o, "90d")).toEqual({ from: 0, to: 54 });
    expect(forecastWindow(o, "all")).toEqual({ from: 0, to: 54 });
  });

  it("handles unreached goals and a start of today", () => {
    const noP80 = overlay({ goalDays: { p20: 100, p50: 150, p80: null } });
    expect(forecastWindow(noP80, "forecast").to).toBe(40 + 150 + 56);
    const never = overlay({ goalDays: { p20: null, p50: null, p80: null } });
    expect(forecastWindow(never, "forecast").to).toBe(40 + 182);
    expect(forecastWindow(overlay({ todayIndex: START }), "now")).toEqual({ from: 37, to: 65 });
  });
});

describe("rows", () => {
  it("has one row per calendar day, weighed or not", () => {
    const rows = buildForecastView(overlay(), "now").rows;
    expect(rows.map((r) => r.i)).toEqual(Array.from({ length: 29 }, (_, k) => 40 + k));
  });

  it("bridges a short miss in the average, breaks a long one and stops at the last weigh-in", () => {
    const o = overlay();
    expect(rowAt(o, "all", 42).trendLine).toBeCloseTo((210.5 + 210.1) / 2);
    expect(rowAt(o, "all", 10).trendLine).toBeNull(); // 20 days between weigh-ins
    expect(rowAt(o, "all", 52).trendLine).toBeNull();
  });

  it("draws the band from day 1 and the heading from today", () => {
    const o = overlay();
    expect(rowAt(o, "now", 40).band).toBeNull();
    expect(rowAt(o, "now", 40).mid).toBeNull();
    expect(rowAt(o, "now", 41).band).toEqual([mid[1] - 1.5, mid[1] + 1.5]);
    expect(rowAt(o, "now", 53).heading).toBeNull();
    expect(rowAt(o, "now", 54).heading).toBe(mid[14] - 1);
  });

  it("shows one line at a time", () => {
    expect(buildForecastView(overlay(), "now").layers).toEqual({ mid: true, heading: true, trend: false, dotRadius: 3 });
    expect(buildForecastView(overlay(), "all").layers).toEqual({ mid: false, heading: false, trend: true, dotRadius: 2 });
    expect(buildForecastView(overlay({ heading: null }), "now").layers.heading).toBe(false);
  });

  it("forces the goal into view in Forecast only", () => {
    const o = overlay({ goalWeightLb: 180 });
    expect(buildForecastView(o, "forecast").goal.onScale).toBe(true);
    expect(buildForecastView(o, "now").goal.onScale).toBe(false);
  });

  it("moves the goal label right once the range is below the goal there", () => {
    expect(buildForecastView(overlay({ goalWeightLb: 195 }), "forecast").goal.labelRight).toBe(true);
    expect(buildForecastView(overlay({ goalWeightLb: 190 }), "forecast").goal.labelRight).toBe(false);
  });

  it("indexes days by whole UTC days", () => {
    expect(dayIndexAt(overlay(), T0 + 45 * DAY_MS)).toBe(45);
  });
});

describe("week blocks", () => {
  it("counts 7-day blocks from the start and labels them", () => {
    const view = buildForecastView(overlay(), "now");
    expect(view.weeks!.blocks.map((b) => b.week)).toEqual([1, 2, 3, 4]);
    expect(view.weeks!.blocks[0]).toEqual({ week: 1, x1: T0 + 40 * DAY_MS, x2: T0 + 47.5 * DAY_MS, shaded: true });
    expect(view.weeks!.blocks[1]!.shaded).toBe(false);
    expect(view.weeks!.ticks.map((t) => t.label)).toEqual(["1", "2", "3", "4"]);
    expect(view.xTicks.map((t) => t.label)).toEqual(["d40", "d47", "d54", "d61", "d68"]);
  });

  it("thins the week numbers on a long forecast", () => {
    const ticks = buildForecastView(overlay(), "forecast").weeks!.ticks.map((t) => Number(t.label));
    expect(ticks).toEqual([4, 8, 12, 16, 20, 24]);
  });

  it("leaves off a week number that would touch the axis title", () => {
    // Window opens on day s + 4, which is where week 1 is centred.
    const view = buildForecastView(overlay({ todayIndex: START + 18 }), "now");
    expect(view.weeks!.ticks.map((t) => t.label)).toEqual(["2", "3", "4", "5"]);
  });

  it("is absent in the history ranges", () => {
    expect(buildForecastView(overlay(), "all").weeks).toBeNull();
    expect(buildForecastView(overlay(), "90d").weeks).toBeNull();
  });

  it("marks the week the middle reaches the goal, in Forecast only", () => {
    expect(buildForecastView(overlay(), "forecast").goalMarker).toEqual({ t: T0 + 190 * DAY_MS, week: 22 });
    expect(buildForecastView(overlay(), "now").goalMarker).toBeNull();
    const never = overlay({ goalDays: { p20: null, p50: null, p80: null } });
    expect(buildForecastView(never, "forecast").goalMarker).toBeNull();
  });
});

describe("readout", () => {
  const read = (i: number, r: "now" | "all" = "now", o = overlay()) => readoutFor(o, i, r, "lb");

  it("words days before and on the start without a range", () => {
    expect(read(38)).toEqual({ date: "d38", value: "211 lb", avg: "avg 211.5", detail: null });
    expect(read(39)).toEqual({ date: "d39", value: "no weigh-in", avg: null, detail: null });
    expect(read(40).detail).toBeNull();
  });

  it("places past weigh-ins against that day's range", () => {
    expect(read(44)).toEqual({ date: "Wk 1 · d44", value: "209.6 lb", avg: null, detail: "inside 208.1–211.1" });
    expect(read(45).detail).toBe("above 208.0–211.0");
    expect(read(50).detail).toBe("below 207.5–210.5");
    expect(read(43)).toEqual({ date: "Wk 1 · d43", value: "no weigh-in", avg: null, detail: "range 208.2–211.2" });
  });

  it("words today and the future", () => {
    expect(read(54)).toEqual({ date: "Wk 2 · Today", value: "not logged yet", avg: null, detail: "range 207.1–210.1" });
    expect(read(60)).toEqual({ date: "Wk 3 · d60", value: "range 206.5–209.5", avg: null, detail: "heading 207.0" });
    expect(read(60, "now", overlay({ heading: null })).detail).toBe("middle 208.0");
  });

  it("adds the average and drops the week number in the history ranges", () => {
    expect(read(44, "all")).toEqual({ date: "d44", value: "209.6 lb", avg: "avg 210.1", detail: "inside 208.1–211.1" });
  });

  it("idles on the last weigh-in, or on today once logged", () => {
    expect(idleReadout(overlay(), "now", "lb")).toEqual({ date: "Wk 2 · Last weigh-in d50", value: "206 lb", avg: null, detail: "below" });
    const logged = overlay({ weighIns: [weighIn(40, 210), weighIn(54, 208.6)] });
    expect(idleReadout(logged, "now", "lb")).toEqual({ date: "Wk 2 · Today", value: "208.6 lb", avg: null, detail: "inside 207.1–210.1" });
  });

  it("describes the chart in words", () => {
    expect(chartAriaLabel(overlay(), "lb")).toBe(
      "Weight forecast chart. Latest weigh-in 206 lb on d50, below its range. " +
        "Today's range is 207.1 to 210.1 lb. Goal 195 lb, likely between d170 and d220. " +
        "The range is a likely span, not a promise.",
    );
  });
});

describe("left-edge date label", () => {
  it("drops a date that would run into the weight labels", () => {
    const view = buildForecastView(overlay(), "all");
    const [x0, x1] = view.xDomain;
    expect(view.xTicks.length).toBeGreaterThan(0);
    for (const tick of view.xTicks) expect((tick.t - x0) / (x1 - x0)).toBeGreaterThanOrEqual(0.09);
  });
});

describe("chart label with an open late end", () => {
  it("says the same sentence as the status block", () => {
    const label = chartAriaLabel(overlay({ goalDays: { p20: 130, p50: 150, p80: null } }), "lb");
    expect(label).toContain("Half of simulated futures reach 195 lb by d190. The fastest 2 in 10 get there by d170");
  });
});
