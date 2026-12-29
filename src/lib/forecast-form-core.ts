// Pure and client-safe: turns the form's text into a request, and a request
// into the same outlook the server and MCP build.
import { PAGE, errorCopy } from "@/lib/forecast-copy";
import { buildOutlook, normalizeMilestones, referenceError } from "@/lib/forecast-outlook";
import {
  LIMITS,
  makeOverlay,
  type ForecastFormData,
  type ForecastHistory,
  type ForecastOutlook,
  type ForecastRequest,
  type MilestoneDays,
  type WeightForecastOverlay,
} from "@/lib/forecast-types";
import { projectForecast, type ForecastProjection } from "@/lib/weight-forecast-core";

export type FormStrings = {
  goal: string;
  mode: "kcal" | "macros";
  kcal: string;
  protein: string;
  carbs: string;
  fat: string;
  bigDays: number;
  bodyFat: string;
  bodyFatWeight: string;
  milestones: string;
  asOf: string;
};

export type PreviewRequest = ForecastRequest & { dailyKcal: number };

export type ParsedForm =
  /** req is what gets sent (macros stay macros); dailyKcal is what they add up to. */
  | { ok: true; req: ForecastRequest; dailyKcal: number }
  | { ok: false; field: keyof FormStrings; hint: string };

export function initialFields(form: ForecastFormData): FormStrings {
  const d = form.defaults;
  return {
    goal: d.goalWeightLb === null ? "" : String(d.goalWeightLb),
    mode: d.macros ? "macros" : "kcal",
    kcal: d.dailyKcal === null ? "" : String(d.dailyKcal),
    protein: d.macros ? String(d.macros.proteinG) : "",
    carbs: d.macros ? String(d.macros.carbsG) : "",
    fat: d.macros ? String(d.macros.fatG) : "",
    bigDays: d.bigDaysPerMonth,
    bodyFat: d.reference ? String(d.reference.bodyFatPct) : "",
    bodyFatWeight: d.reference ? String(d.reference.weightLb) : "",
    milestones: d.milestones.join(" "),
    asOf: form.todayKey,
  };
}

/** A comma is a decimal point on many phone keypads. */
const decimal = (s: string) => Number(s.trim().replace(",", "."));
/** Whole numbers, where "1,900" means one thousand nine hundred. */
const whole = (s: string) => Math.round(Number(s.trim().replace(/,(?=\d{3}\b)/g, "")));

const within = (v: number, [lo, hi]: readonly [number, number]) => v >= lo && v <= hi;

/**
 * The body-fat pair: null when both are empty, undefined while it is
 * incomplete or out of range.
 */
export function parseReference(
  f: Pick<FormStrings, "bodyFat" | "bodyFatWeight">,
): { bodyFatPct: number; weightLb: number } | null | undefined {
  if (!f.bodyFat.trim() && !f.bodyFatWeight.trim()) return null;
  if (!f.bodyFat.trim() || !f.bodyFatWeight.trim()) return undefined;
  const bodyFatPct = decimal(f.bodyFat);
  const weightLb = decimal(f.bodyFatWeight);
  if (!within(bodyFatPct, LIMITS.refBodyFatPct) || !within(weightLb, LIMITS.refWeightLb)) {
    return undefined;
  }
  return { bodyFatPct, weightLb };
}

export function parseForecastForm(f: FormStrings): ParsedForm {
  const fail = (field: keyof FormStrings, hint: string): ParsedForm => ({ ok: false, field, hint });

  if (!f.goal.trim()) return fail("goal", PAGE.needGoal);
  const goalWeightLb = decimal(f.goal);
  if (!within(goalWeightLb, LIMITS.goalWeightLb)) {
    return fail("goal", PAGE.between("Goal weight", ...LIMITS.goalWeightLb));
  }

  const req: ForecastRequest = { goalWeightLb, bigDaysPerMonth: f.bigDays };
  let dailyKcal: number;
  if (f.mode === "kcal") {
    if (!f.kcal.trim()) return fail("kcal", PAGE.needKcal);
    dailyKcal = whole(f.kcal);
    req.dailyKcal = dailyKcal;
  } else {
    if (!f.protein.trim() || !f.carbs.trim() || !f.fat.trim()) {
      return fail("protein", PAGE.needMacros);
    }
    const [p, c, fat] = [f.protein, f.carbs, f.fat].map(whole);
    if (![p, c, fat].every((v) => within(v, LIMITS.macroG))) {
      return fail("protein", PAGE.between("Each macro", ...LIMITS.macroG));
    }
    dailyKcal = 4 * p + 4 * c + 9 * fat;
    Object.assign(req, { proteinG: p, carbsG: c, fatG: fat });
  }
  if (!within(dailyKcal, LIMITS.dailyKcal)) {
    return fail("kcal", PAGE.between("Calories a day", ...LIMITS.dailyKcal));
  }

  const reference = parseReference(f);
  if (reference === undefined) {
    if (!f.bodyFat.trim() || !f.bodyFatWeight.trim()) return fail("bodyFat", PAGE.needBoth);
    return within(decimal(f.bodyFat), LIMITS.refBodyFatPct)
      ? fail("bodyFatWeight", PAGE.between("Weight", ...LIMITS.refWeightLb))
      : fail("bodyFat", PAGE.between("Body fat", ...LIMITS.refBodyFatPct));
  }
  if (reference) {
    req.refBodyFatPct = reference.bodyFatPct;
    req.refWeightLb = reference.weightLb;
  }

  // A comma followed by exactly one digit is a decimal point; any other splits.
  const words = f.milestones.split(/[\s;]+|,(?!\d(?!\d))/).filter(Boolean);
  if (words.length > 0) {
    const list = words.map(decimal);
    if (list.length > LIMITS.milestonesMax || !list.every((v) => within(v, LIMITS.goalWeightLb))) {
      return fail("milestones", PAGE.milestoneHint(LIMITS.milestonesMax));
    }
    req.milestones = list;
  }

  return { ok: true, req, dailyKcal };
}

const options = (req: PreviewRequest, goalWeightLb: number) => ({
  goalWeightLb,
  dailyKcal: req.dailyKcal,
  bigDaysPerMonth: req.bigDaysPerMonth ?? 0,
});

export function goalError(data: ForecastFormData, goalWeightLb: number): string | null {
  if (goalWeightLb < data.startWeightLb) {
    return referenceError(data.fit.reference, [data.startWeightLb, goalWeightLb]);
  }
  return errorCopy(
    { ok: false, code: "goal_not_below_current", message: "", startWeightLb: data.startWeightLb },
    false,
  );
}

export function milestoneList(data: ForecastFormData, req: PreviewRequest): number[] {
  return normalizeMilestones(req.milestones, data.startWeightLb, req.goalWeightLb);
}

export function projectGoal(data: ForecastFormData, req: PreviewRequest): ForecastProjection {
  return projectForecast(data.fit, options(req, req.goalWeightLb));
}

export function projectMilestone(
  data: ForecastFormData,
  req: PreviewRequest,
  lb: number,
): MilestoneDays {
  return { lb, ...projectForecast(data.fit, options(req, lb)).goalDays };
}

export function previewOverlay(
  data: ForecastFormData,
  history: ForecastHistory,
  req: PreviewRequest,
  projection: ForecastProjection,
): WeightForecastOverlay {
  return makeOverlay(
    history,
    {
      startIndex: data.startIndex,
      startWeightLb: data.startWeightLb,
      goalWeightLb: req.goalWeightLb,
      band: projection.band,
      goalDays: projection.goalDays,
    },
    null,
    "forecast",
  );
}

export function previewText(
  data: ForecastFormData,
  history: ForecastHistory,
  req: PreviewRequest,
  projection: ForecastProjection,
  milestones: MilestoneDays[],
): ForecastOutlook {
  return buildOutlook({
    band: projection.band,
    goalDays: projection.goalDays,
    milestones,
    goalWeightLb: req.goalWeightLb,
    reference: data.fit.reference,
    lowestWeightLb: data.fit.lowestWeightLb,
    dailyKcal: req.dailyKcal,
    startIndex: data.startIndex,
    yearLabels: history.yearLabels,
  });
}

/** Everything at once. The board does the same work in steps to stay responsive. */
export function previewOutlook(data: ForecastFormData, history: ForecastHistory, req: PreviewRequest) {
  if (goalError(data, req.goalWeightLb)) {
    return {
      ok: false as const,
      code: req.goalWeightLb < data.startWeightLb ? ("invalid_input" as const) : ("goal_not_below_current" as const),
    };
  }
  const projection = projectGoal(data, req);
  const milestones = milestoneList(data, req).map((lb) =>
    lb === req.goalWeightLb ? { lb, ...projection.goalDays } : projectMilestone(data, req, lb),
  );
  return {
    ok: true as const,
    outlook: previewText(data, history, req, projection, milestones),
    overlay: previewOverlay(data, history, req, projection),
    bodyFatNow: projection.bodyFat?.nowPct ?? null,
  };
}
