import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { db, ops } = vi.hoisted(() => {
  const ops: string[] = [];
  const table = () => ({ findMany: vi.fn().mockResolvedValue([]) });
  const weightForecast = {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
  };
  const db = {
    measurement: table(),
    nutritionLog: table(),
    healthDaily: table(),
    weightForecast,
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => {
      ops.push("begin");
      const out = await fn(db);
      ops.push("commit");
      return out;
    }),
  };
  return { db, ops };
});

vi.mock("@/lib/db", () => ({ prisma: db, getDb: vi.fn().mockResolvedValue(db) }));

import { archiveForecast, prepareForecast, saveForecast, toFailure } from "@/lib/forecast-core";
import { loadActiveForecast, loadForecastChartSlot, loadForecastPageData } from "@/lib/forecast-data";
import { addDays, dateKey, parseDateKey } from "@/lib/calendar-core";

const NOW = new Date("2031-06-15T18:00:00Z");
const TODAY = dateKey(NOW);
const key = (ago: number) => dateKey(addDays(parseDateKey(TODAY), -ago));
const noon = (ago: number) => new Date(parseDateKey(key(ago)).getTime() + 12 * 3_600_000);

/** Synthetic steady loss: `days` days ending `lag` days ago. */
function seed(days: number, lag = 0) {
  const ago = Array.from({ length: days }, (_, i) => lag + days - 1 - i);
  const weights = ago.map((a, i) => ({ id: `m${i}`, date: noon(a), weightLb: Math.round((210 - i * 0.12) * 10) / 10 }));
  const meals = ago.map((a) => ({ date: noon(a), calories: 2000, proteinG: 150, carbsG: 180, fatG: 70 }));
  const upTo = <T extends { date: Date }>(rows: T[]) => (args?: { where?: { date?: { lte?: Date } } }) =>
    Promise.resolve(rows.filter((r) => !args?.where?.date?.lte || r.date <= args.where.date.lte));
  db.measurement.findMany.mockImplementation(upTo(weights));
  db.nutritionLog.findMany.mockImplementation(upTo(meals));
}

const REQ = { goalWeightLb: 185, dailyKcal: 2000 };
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code);

afterEach(() => vi.useRealTimers());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  ops.length = 0;
  db.weightForecast.findFirst.mockResolvedValue(null);
  db.weightForecast.findUnique.mockResolvedValue(null);
  db.weightForecast.update.mockResolvedValue({ id: "wf-1" });
  db.weightForecast.updateMany.mockImplementation(async () => void ops.push("archive"));
  db.weightForecast.create.mockImplementation(async () => (ops.push("create"), { id: "wf-new" }));
  seed(90);
});

describe("prepareForecast", () => {
  it("starts from a weigh-in up to 3 days back", async () => {
    seed(90, 3);
    const p = await prepareForecast(REQ, { now: NOW });
    expect(p.startKey).toBe(key(3));
    expect(p.history.weighIns.at(-1)!.i).toBe(p.startIndex);
    expect(p.outlook.milestones.at(-1)!.lb).toBe(185);
  });

  it("refuses when the latest weigh-in is older than that", async () => {
    seed(90, 4);
    expect(await codeOf(prepareForecast(REQ, { now: NOW }))).toBe("no_recent_weigh_in");
  });

  it("refuses a goal at or above the start weight", async () => {
    expect(await codeOf(prepareForecast({ goalWeightLb: 250, dailyKcal: 2000 }, { now: NOW }))).toBe(
      "goal_not_below_current",
    );
  });

  it("reports what is missing on a short history", async () => {
    seed(10);
    expect(await codeOf(prepareForecast(REQ, { now: NOW }))).toBe("not_enough_data");
  });

  it("refuses a start day in the future", async () => {
    expect(await codeOf(prepareForecast({ ...REQ, asOf: "2031-07-01" }, { now: NOW }))).toBe("invalid_input");
  });

  it("uses only data up to asOf", async () => {
    const asOf = key(20);
    const early = await prepareForecast({ ...REQ, asOf }, { now: NOW });
    seed(70, 20); // the same history with everything after asOf removed
    const truncated = await prepareForecast({ ...REQ, asOf }, { now: NOW });
    expect(early.startKey).toBe(asOf);
    expect(truncated.startKey).toBe(asOf);
    expect(truncated.projection).toEqual(early.projection);
  });

  it("gives the same answer for the same input", async () => {
    const a = await prepareForecast(REQ, { now: NOW });
    const b = await prepareForecast(REQ, { now: NOW });
    expect(b.projection).toEqual(a.projection);
  });

  it("rejects a body fat reading that leaves no fat at the current or goal weight", async () => {
    const lean = { ...REQ, refBodyFatPct: 4, refWeightLb: 300 };
    await expect(prepareForecast(lean, { now: NOW })).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("almost no body fat"),
    });
    const fine = { ...REQ, refBodyFatPct: 24, refWeightLb: 205 };
    expect((await prepareForecast(fine, { now: NOW })).outlook.bodyFat).not.toBeNull();
  });

  it("previews 1199 calories with a caution", async () => {
    const p = await prepareForecast({ goalWeightLb: 185, dailyKcal: 1199 }, { now: NOW });
    expect(p.outlook.notes).toContain("low_kcal");
  });
});

describe("saveForecast", () => {
  it("archives then creates inside one transaction, with the receipt last", async () => {
    db.weightForecast.findFirst.mockResolvedValue({ id: "wf-old" });
    const r = await saveForecast(REQ, { now: NOW, inTx: async () => void ops.push("receipt") });
    expect(ops).toEqual(["begin", "archive", "create", "receipt", "commit"]);
    expect(r).toMatchObject({ id: "wf-new", replacedId: "wf-old", startKey: TODAY });
    const data = db.weightForecast.create.mock.calls[0]![0].data;
    expect(data.band.mid).toHaveLength(541);
    expect(data.startDate).toEqual(parseDateKey(TODAY));
    expect(data).not.toHaveProperty("reference");
    expect(data).not.toHaveProperty("userId");
  });

  it("refuses under 1200 calories without writing", async () => {
    expect(await codeOf(saveForecast({ goalWeightLb: 185, dailyKcal: 1199 }, { now: NOW }))).toBe("kcal_too_low");
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("turns a unique-index collision into conflict", async () => {
    db.weightForecast.create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    expect(await codeOf(saveForecast(REQ, { now: NOW }))).toBe("conflict");
  });
});

describe("archiveForecast", () => {
  it("is not_found for an unknown (or another tenant's) id", async () => {
    expect(await codeOf(archiveForecast("nope"))).toBe("not_found");
  });

  it("does not write twice", async () => {
    db.weightForecast.findUnique.mockResolvedValue({ id: "wf-1", status: "archived" });
    expect(await archiveForecast("wf-1")).toMatchObject({ alreadyArchived: true });
    expect(db.weightForecast.update).not.toHaveBeenCalled();
  });
});

describe("loaders", () => {
  const savedRow = async () => {
    seed(100, 0);
    const p = await prepareForecast({ ...REQ, asOf: key(10) }, { now: NOW });
    return {
      id: "wf-1",
      status: "active",
      startDate: parseDateKey(p.startKey),
      createdAt: noon(10),
      startWeightLb: p.startWeightLb,
      ...REQ,
      proteinG: null,
      carbsG: null,
      fatG: null,
      bigDaysPerMonth: 0,
      refBodyFatPct: null,
      refWeightLb: null,
      milestones: p.milestones,
      engineVersion: p.projection.engineVersion,
      band: p.projection.band,
      goalDays: p.projection.goalDays,
      note: null,
    };
  };

  it("keeps the saved range as weigh-ins arrive, and adds a heading", async () => {
    const row = await savedRow();
    db.weightForecast.findFirst.mockResolvedValue(row);
    const view = await loadActiveForecast(db as never, { now: NOW, defaultRange: "now" });
    expect(view!.overlay.band).toEqual(row.band);
    expect(view!.overlay.heading!.fromIndex).toBe(view!.overlay.todayIndex);
    expect(view!.headingKcal).toBe(2000);
    expect(view!.status.counted).toBe(10);
  });

  it("has no heading when current data is too thin", async () => {
    const row = await savedRow();
    db.weightForecast.findFirst.mockResolvedValue(row);
    seed(15);
    const view = await loadActiveForecast(db as never, { now: NOW, defaultRange: "now" });
    expect(view!.overlay.heading).toBeNull();
    expect(view!.headingKcal).toBeNull();
  });

  it("keeps the heading through a fresh jump, from the last day that fitted", async () => {
    const row = await savedRow();
    db.weightForecast.findFirst.mockResolvedValue(row);
    const weights = db.measurement.findMany.getMockImplementation()!;
    db.measurement.findMany.mockImplementation(async (args?: unknown) =>
      (await weights(args)).map((r: { date: Date; weightLb: number }) =>
        r.date >= noon(1) ? { ...r, weightLb: r.weightLb + 6 } : r,
      ),
    );
    const view = await loadActiveForecast(db as never, { now: NOW, defaultRange: "now" });
    expect(view!.overlay.heading!.fromIndex).toBe(view!.overlay.todayIndex - 2);
    expect(view!.status.kind).toBe("above"); // a jump alone is not a break
  });

  it("hands the saved macros to the form", async () => {
    const row = { ...(await savedRow()), proteinG: 150, carbsG: 180, fatG: 76 };
    db.weightForecast.findFirst.mockResolvedValue(row);
    const data = await loadForecastPageData();
    if (data.state !== "ok") throw new Error(data.state);
    expect(data.form!.defaults.macros).toEqual({ proteinG: 150, carbsG: 180, fatG: 76 });
  });

  it("labels one calendar day per index across a DST change and a new year", async () => {
    const data = await loadForecastPageData();
    if (data.state !== "ok") throw new Error(data.state);
    const { labels, yearLabels, todayIndex } = data.history;
    expect(new Set(labels.slice(0, 365)).size).toBe(365);
    expect(labels[todayIndex]).toBe("Jun 15");
    expect(yearLabels[todayIndex]).toBe("Jun 15");
    expect(labels.length).toBeGreaterThanOrEqual(todayIndex + 548);
    expect(yearLabels.at(-1)).toMatch(/, 203\d$/);
    expect(data.form!.fit.runs).toEqual([]);
    expect(data.form!.defaults).toMatchObject({ dailyKcal: 2000, kcalSource: "recent", goalWeightLb: null });
  });

  it("returns no_data with no weigh-ins", async () => {
    db.measurement.findMany.mockResolvedValue([]);
    db.nutritionLog.findMany.mockResolvedValue([]);
    expect(await loadForecastPageData()).toEqual({ state: "no_data" });
  });

  it("survives a missing table", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const missing = Object.assign(new Error("no table"), { code: "P2021" });
    db.weightForecast.findFirst.mockRejectedValue(missing);
    expect(await loadForecastChartSlot("all")).toEqual({ overlay: null, link: null });
    expect(await loadForecastPageData()).toEqual({ state: "unavailable" });
    expect(toFailure(missing).code).toBe("unavailable");
  });

  it("offers the link when there is no forecast", async () => {
    expect(await loadForecastChartSlot("now")).toEqual({ overlay: null, link: { kind: "none" } });
  });
});
