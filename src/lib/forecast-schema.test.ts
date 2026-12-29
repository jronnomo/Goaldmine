import { describe, expect, it } from "vitest";
import { normalizeInputs } from "@/lib/forecast-schema";
import { ForecastError } from "@/lib/forecast-types";

describe("normalizeInputs", () => {
  it("derives calories from macros", () => {
    const r = normalizeInputs({ goalWeightLb: 180, proteinG: 150, carbsG: 200, fatG: 60 });
    expect(r.dailyKcal).toBe(1940);
    expect(r.bigDaysPerMonth).toBe(0);
    expect(r.reference).toBeNull();
  });

  it("lets dailyKcal win over macros and keeps them", () => {
    const r = normalizeInputs({ goalWeightLb: 180, dailyKcal: 2000, proteinG: 150, carbsG: 200, fatG: 60 });
    expect(r.dailyKcal).toBe(2000);
    expect(r.proteinG).toBe(150);
  });

  it.each([
    ["neither calories nor all macros", { goalWeightLb: 180, proteinG: 150, carbsG: 200 }],
    ["macros adding up out of range", { goalWeightLb: 180, proteinG: 10, carbsG: 10, fatG: 10 }],
    ["a body fat percent without its weight", { goalWeightLb: 180, dailyKcal: 2000, refBodyFatPct: 20 }],
    ["a weight without its body fat percent", { goalWeightLb: 180, dailyKcal: 2000, refWeightLb: 200 }],
  ])("rejects %s", (_name, req) => {
    expect(() => normalizeInputs(req)).toThrow(ForecastError);
  });

  it("rejects calories that disagree with the macros, naming both totals", () => {
    const req = { goalWeightLb: 180, dailyKcal: 2200, proteinG: 150, carbsG: 200, fatG: 60 };
    expect(() => normalizeInputs(req)).toThrow(/2200.*1940/);
  });

  it("rejects a date that does not exist", () => {
    const req = { goalWeightLb: 180, dailyKcal: 2000 };
    expect(() => normalizeInputs({ ...req, asOf: "2031-11-31" })).toThrow(/isn't a real date/);
    expect(normalizeInputs({ ...req, asOf: "2032-02-29" }).dailyKcal).toBe(2000);
  });

  it("builds the reference from both fields", () => {
    const r = normalizeInputs({ goalWeightLb: 180, dailyKcal: 2000, refBodyFatPct: 22, refWeightLb: 205 });
    expect(r.reference).toEqual({ bodyFatPct: 22, weightLb: 205 });
  });
});
