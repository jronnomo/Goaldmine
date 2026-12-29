// forecast-outlook: the milestones rule, week numbering, date windows across a
// year boundary, and which cautions apply. Synthetic numbers only.

import { describe, it, expect } from "vitest";
import {
  buildOutlook,
  dateWindow,
  defaultMilestones,
  normalizeMilestones,
  outlookEndDay,
  weekNumber,
  weekRows,
} from "@/lib/forecast-outlook";
import { HORIZON_DAYS, type ForecastBand } from "@/lib/weight-forecast-core";

/** Labels as the loader builds them, with "today" in 2031. */
const yearLabels = Array.from({ length: 700 }, (_, i) => {
  const d = new Date(Date.UTC(2031, 10, 1) + i * 86_400_000);
  const year = d.getUTCFullYear();
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
    ...(year === 2031 ? {} : { year: "numeric" }),
  });
});

const mid = Array.from({ length: HORIZON_DAYS + 1 }, (_, t) => Math.round(100 * (200 - t / 20)) / 100);
const band: ForecastBand = { lo: mid.map((v) => v - 1.5), mid, hi: mid.map((v) => v + 1.5) };

const base = {
  band,
  goalDays: { p20: 80, p50: 100, p80: 130 },
  milestones: [{ lb: 196, p20: 60, p50: 80, p80: null }],
  goalWeightLb: 195,
  reference: null,
  lowestWeightLb: 190,
  dailyKcal: 1900,
  startIndex: 0,
  yearLabels,
};

describe("milestones", () => {
  it("defaults to multiples of 5 between start and goal, then the goal", () => {
    expect(defaultMilestones(203, 182)).toEqual([200, 195, 190, 185, 182]);
    expect(defaultMilestones(250, 180)).toEqual([245, 240, 235, 230, 225, 180]);
    expect(defaultMilestones(200, 198)).toEqual([198]);
    expect(normalizeMilestones(undefined, 203, 182)).toEqual(defaultMilestones(203, 182));
    expect(normalizeMilestones([], 203, 182)).toEqual(defaultMilestones(203, 182));
  });

  it("keeps the user's own that lie between start and goal, plus the goal", () => {
    expect(normalizeMilestones([188, 199, 188, 210, 203, 182, 170], 203, 182)).toEqual([199, 188, 182]);
    expect(normalizeMilestones([250], 203, 182)).toEqual([182]);
  });
});

describe("week numbers", () => {
  it("counts 7-day blocks from the start day", () => {
    expect([0, 1, 7, 8, 14, 15].map(weekNumber)).toEqual([1, 1, 1, 2, 2, 3]);
  });

  it("matches the weekly rows, which run to the far end of the goal window", () => {
    const rows = weekRows(band, base.goalDays, 0, yearLabels);
    expect(rows.map((r) => r.week)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
    expect(rows.at(-1)!.week).toBe(weekNumber(130));
    expect(rows[0]).toEqual({ week: 1, label: yearLabels[7], lo: mid[7] - 1.5, mid: mid[7], hi: mid[7] + 1.5 });
  });

  it("stops at the horizon and lists at least four weeks", () => {
    expect(weekRows(band, { p20: 1, p50: 2, p80: 3 }, 0, yearLabels)).toHaveLength(4);
    const far = weekRows(band, { p20: 500, p50: 540, p80: null }, 0, yearLabels);
    expect(far).toHaveLength(Math.ceil(HORIZON_DAYS / 7));
    expect(far.at(-1)!.mid).toBe(mid[HORIZON_DAYS]);
    expect(outlookEndDay({ p20: null, p50: null, p80: null })).toBe(182);
  });
});

describe("dateWindow", () => {
  it("names the year once a window crosses New Year", () => {
    expect(dateWindow({ p20: 30, p50: 61, p80: null }, 0, yearLabels)).toEqual({
      p20: "Dec 1",
      p50: "Jan 1, 2032",
      p80: null,
    });
  });

  it("counts from the start day and gives null past the labels", () => {
    expect(dateWindow({ p20: 0, p50: 1, p80: 5000 }, 10, yearLabels)).toEqual({
      p20: "Nov 11",
      p50: "Nov 12",
      p80: null,
    });
  });
});

describe("buildOutlook", () => {
  it("assembles windows, milestones and weeks from one label set", () => {
    const o = buildOutlook(base);
    expect(o.goalWindow).toEqual(dateWindow(base.goalDays, 0, yearLabels));
    expect(o.goalWindow.p80).toBe("Mar 10, 2032");
    expect(o.milestones[0].window).toEqual({ p20: "Dec 31", p50: "Jan 20, 2032", p80: null });
    expect(o.levelOffLb).toBe(mid[HORIZON_DAYS]);
    expect(o.bodyFat).toBeNull();
    expect(o.notes).toEqual([]);
  });

  it("cautions about a goal far below the lowest weight only without a reading", () => {
    const low = { ...base, goalWeightLb: 160 };
    expect(buildOutlook(low).notes).toEqual(["very_low_goal", "below_history"]);
    const read = buildOutlook({ ...low, reference: { weightLb: 200, bodyFatPct: 22 } });
    expect(read.notes).toEqual(["very_lean", "below_history"]);
    expect(read.bodyFat!.goalLowPct).toBeLessThanOrEqual(read.bodyFat!.goalPct);
    expect(buildOutlook({ ...base, goalWeightLb: 162 }).notes).toEqual(["below_history"]);
  });

  it("flags very low intake and an unreached goal", () => {
    const o = buildOutlook({ ...base, dailyKcal: 1100, goalDays: { p20: null, p50: null, p80: null } });
    expect(o.notes).toEqual(["low_kcal", "not_reached"]);
    expect(o.goalWindow).toEqual({ p20: null, p50: null, p80: null });
  });
});
