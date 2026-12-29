import { describe, expect, it } from "vitest";
import { computeStatus, lapsedRecently } from "@/lib/forecast-status";
import type { DailyPoint } from "@/lib/trends-core";
import type { ForecastHistory } from "@/lib/forecast-types";

const flat = (v: number) => Array.from({ length: 541 }, () => v);
const band = { lo: flat(195), mid: flat(197), hi: flat(199) };

type W = [i: number, weight: number, avg?: number];

function status(
  weighIns: W[],
  today: number,
  o: { start?: number; created?: number; goal?: number; broke?: boolean } = {},
) {
  const length = today + 10;
  const history: ForecastHistory = {
    t0: Date.UTC(2031, 0, 1),
    firstKey: "2031-01-01",
    labels: Array.from({ length }, (_, i) => `d${i}`),
    yearLabels: Array.from({ length }, (_, i) => `d${i}`),
    todayIndex: today,
    weighIns: weighIns.map(([i, weight, avg]) => ({ i, weight, avg: avg ?? weight })),
  };
  return computeStatus({
    history,
    startIndex: o.start ?? 10,
    createdIndex: o.created ?? o.start ?? 10,
    goalWeightLb: o.goal ?? 180,
    band,
    lapsed: o.broke ?? false,
  });
}

describe("computeStatus kinds", () => {
  it("inside, with today's range and latest reading", () => {
    const s = status([[14, 197]], 14);
    expect(s.kind).toBe("inside");
    expect(s.todayRange).toEqual({ lo: 195, hi: 199 });
    expect(s.latest).toMatchObject({ key: "2031-01-15", label: "d14", position: "inside" });
    expect(s.daysSinceStart).toBe(4);
  });

  it("above and below, repeated from the third in a row", () => {
    expect(status([[13, 200], [14, 200]], 14).kind).toBe("above");
    expect(status([[12, 200], [13, 200], [14, 200]], 14)).toMatchObject({ kind: "above_repeated", streak: 3 });
    expect(status([[13, 194], [14, 194]], 14).kind).toBe("below");
    expect(status([[12, 194], [13, 194], [14, 194]], 14).kind).toBe("below_repeated");
    // A change of side restarts the count.
    expect(status([[12, 194], [13, 200], [14, 200]], 14).streak).toBe(2);
  });

  it("start_only, no_weigh_in_today, stale", () => {
    expect(status([], 11).kind).toBe("start_only");
    expect(status([[12, 197]], 13).kind).toBe("no_weigh_in_today");
    expect(status([[12, 197]], 15).kind).toBe("stale");
    expect(status([], 13).kind).toBe("stale");
  });

  it("goal_reached on the 7-day mean, first_at_goal on one reading", () => {
    expect(status([[14, 179, 179.5]], 14).kind).toBe("goal_reached");
    expect(status([[14, 179, 183]], 14).kind).toBe("first_at_goal");
  });

  it("ended past the horizon, with no position there", () => {
    const s = status([[560, 190]], 560);
    expect(s.kind).toBe("ended");
    expect(s.latest!.position).toBeNull();
    expect(s.todayRange).toBeNull();
  });

  it("break only when the latest reading is above after a break", () => {
    expect(status([[40, 201]], 41, { broke: true }).kind).toBe("break");
    expect(status([[40, 197]], 40, { broke: true }).kind).toBe("inside");
  });

  it("goal_reached outranks ended", () => {
    expect(status([[560, 170]], 560).kind).toBe("goal_reached");
  });
});

describe("computeStatus counting", () => {
  it("counts only weigh-ins after both the start day and the day it was made", () => {
    const w: W[] = [[10, 197], [11, 197], [12, 200], [15, 197], [16, 200], [17, 197]];
    expect(status(w, 17)).toMatchObject({ counted: 5, inside: 3 });
    expect(status(w, 17, { created: 15 })).toMatchObject({ counted: 2, inside: 1 });
  });
});

describe("band edges", () => {
  it("are compared as shown, to 0.1 lb", () => {
    const history: ForecastHistory = {
      t0: Date.UTC(2031, 0, 1), firstKey: "2031-01-01", labels: [], yearLabels: [], todayIndex: 11,
      weighIns: [{ i: 11, weight: 199, avg: 199 }],
    };
    const s = computeStatus({
      history, startIndex: 10, createdIndex: 10, goalWeightLb: 180, lapsed: false,
      band: { lo: flat(195), mid: flat(197), hi: flat(198.96) },
    });
    expect(s.latest).toMatchObject({ hi: 199, position: "inside" });
  });
});

describe("lapsedRecently", () => {
  const key = (k: number) => new Date(Date.UTC(2031, 0, 1 + k)).toISOString().slice(0, 10);
  /** Days 0..today, fully logged except where listed. */
  const run = (today: number, o: { noKcal?: number[]; noWeight?: number[] } = {}) =>
    lapsedRecently(
      Array.from({ length: today + 1 }, (_, k) => ({
        dateKey: key(k),
        weight: o.noWeight?.includes(k) ? null : k === 20 ? 205 : 200, // one jump
        kcal: o.noKcal?.includes(k) ? null : 2000,
      })) as DailyPoint[],
      key(0),
      key(today),
    );

  it("ignores a jump on the scale with steady logging", () => {
    expect(run(21)).toBe(false);
  });

  it("needs two calorie days in a row, not counting today", () => {
    expect(run(21, { noKcal: [19] })).toBe(false);
    expect(run(21, { noKcal: [20, 21] })).toBe(false);
    expect(run(21, { noKcal: [18, 19] })).toBe(true);
  });

  it("needs more than 3 days without a weigh-in", () => {
    expect(run(21, { noWeight: [15, 16, 17] })).toBe(false);
    expect(run(21, { noWeight: [15, 16, 17, 18] })).toBe(true);
    expect(run(21, { noWeight: [18, 19, 20, 21] })).toBe(false); // still open: that is "stale"
  });

  it("forgets a lapse that ended more than 14 days ago", () => {
    expect(run(30, { noKcal: [15, 16] })).toBe(true);
    expect(run(31, { noKcal: [15, 16] })).toBe(false);
  });
});
