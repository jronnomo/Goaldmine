// The form's parsing, and that the live preview is the engine's own answer.
// Synthetic numbers only.

import { describe, it, expect } from "vitest";
import {
  initialFields,
  parseForecastForm,
  parseReference,
  previewOutlook,
  type FormStrings,
} from "@/lib/forecast-form-core";
import { defaultMilestones } from "@/lib/forecast-outlook";
import type { ForecastFormData, ForecastHistory } from "@/lib/forecast-types";
import type { DailyPoint } from "@/lib/trends-core";
import { fitForecast, projectForecast } from "@/lib/weight-forecast-core";

const fields = (patch: Partial<FormStrings> = {}): FormStrings => ({
  goal: "195", mode: "kcal", kcal: "2000", protein: "", carbs: "", fat: "",
  bigDays: 0, bodyFat: "", bodyFatWeight: "", milestones: "", asOf: "2031-03-01", ...patch,
});

const T0 = Date.UTC(2031, 0, 1);
const day = (i: number) => new Date(T0 + i * 86_400_000).toISOString().slice(0, 10);

const points: DailyPoint[] = Array.from({ length: 60 }, (_, i) => ({
  t: T0 + i * 86_400_000,
  dateKey: day(i),
  label: day(i),
  weight: Math.round(10 * (214 - 0.12 * i + (i % 3) * 0.3)) / 10,
  kcal: 2150 + (i % 5) * 40,
  proteinG: null, carbsG: null, fatG: null, mealCount: 3,
  activeKcal: null, basalKcal: null, steps: null,
}));

function formData(): { data: ForecastFormData; history: ForecastHistory } {
  const fit = fitForecast(points);
  if (!fit.ok) throw new Error("synthetic series should fit");
  const labels = Array.from({ length: 700 }, (_, i) => day(i));
  return {
    history: { t0: T0, firstKey: day(0), labels, yearLabels: labels, todayIndex: 59, weighIns: [] },
    data: {
      fit, startKey: day(59), startIndex: 59, startLabel: day(59),
      startWeightLb: fit.currentWeightLb, todayKey: day(59), weighInsAfterStart: 0,
      defaults: {
        goalWeightLb: null, dailyKcal: 2150, kcalSource: "recent",
        bigDaysPerMonth: 0, reference: null, milestones: [], macros: null,
      },
    },
  };
}

describe("parseForecastForm", () => {
  it("reads calories, a decimal comma and a thousands comma", () => {
    const r = parseForecastForm(fields({ goal: "195,5", kcal: "2,000" }));
    expect(r).toEqual({ ok: true, dailyKcal: 2000, req: { goalWeightLb: 195.5, bigDaysPerMonth: 0, dailyKcal: 2000 } });
  });

  it("adds macros up and keeps them as macros", () => {
    const r = parseForecastForm(fields({ mode: "macros", protein: "160", carbs: "200", fat: "60" }));
    expect(r).toMatchObject({ ok: true, dailyKcal: 1980, req: { proteinG: 160, carbsG: 200, fatG: 60 } });
    expect(r.ok && r.req.dailyKcal).toBeUndefined();
  });

  it("asks for what is missing or out of range", () => {
    expect(parseForecastForm(fields({ goal: "" }))).toMatchObject({ ok: false, field: "goal" });
    expect(parseForecastForm(fields({ kcal: "500" }))).toMatchObject({ ok: false, field: "kcal" });
    expect(parseForecastForm(fields({ mode: "macros", protein: "150" }))).toMatchObject({ ok: false, field: "protein" });
    expect(parseForecastForm(fields({ bodyFat: "22" }))).toMatchObject({ ok: false, field: "bodyFat" });
    expect(parseForecastForm(fields({ milestones: "200 abc" }))).toMatchObject({ ok: false, field: "milestones" });
  });

  it("opens in macros mode when the saved forecast had macros", () => {
    const { data } = formData();
    data.defaults.macros = { proteinG: 160, carbsG: 200, fatG: 60 };
    expect(initialFields(data)).toMatchObject({ mode: "macros", protein: "160", carbs: "200", fat: "60" });
  });

  it.each([
    ["200,190", [200, 190]],
    ["200, 190 185", [200, 190, 185]],
    ["200,5 190", [200.5, 190]],
  ])("reads milestones %s", (milestones, list) => {
    expect(parseForecastForm(fields({ goal: "180", milestones }))).toMatchObject({ ok: true, req: { milestones: list } });
  });

  it("treats the body-fat pair as all or nothing", () => {
    expect(parseReference(fields())).toBeNull();
    expect(parseReference(fields({ bodyFat: "22" }))).toBeUndefined();
    expect(parseReference(fields({ bodyFat: "22", bodyFatWeight: "210" }))).toEqual({ bodyFatPct: 22, weightLb: 210 });
  });

  it("prefills from the form defaults", () => {
    const { data } = formData();
    expect(initialFields(data)).toMatchObject({ goal: "", kcal: "2150", asOf: data.todayKey, bodyFat: "" });
  });
});

describe("previewOutlook", () => {
  it("is the engine's projection with the default milestones", () => {
    const { data, history } = formData();
    const req = { goalWeightLb: 195, dailyKcal: 1900, bigDaysPerMonth: 2 };
    const out = previewOutlook(data, history, req);
    if (!out.ok) throw new Error("expected a preview");
    const direct = projectForecast(data.fit, req);
    expect(out.overlay.band).toEqual(direct.band);
    expect(out.overlay.goalDays).toEqual(direct.goalDays);
    expect(out.outlook.milestones.map((m) => m.lb)).toEqual(defaultMilestones(data.startWeightLb, 195));
    expect(out.outlook.milestones.at(-1)).toMatchObject(direct.goalDays);
  });

  it("refuses a goal that is not below the start weight", () => {
    const { data, history } = formData();
    expect(previewOutlook(data, history, { goalWeightLb: 300, dailyKcal: 1900 })).toEqual({
      ok: false, code: "goal_not_below_current",
    });
  });
});
