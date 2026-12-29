// Zod shape and input rules shared by the MCP pack and the server actions.
import { z } from "zod";
import { LIMITS, ForecastError, type ForecastInputs, type ForecastRequest } from "@/lib/forecast-types";

const num = (range: readonly [number, number]) => z.number().min(range[0]).max(range[1]);
const int = (range: readonly [number, number]) => z.number().int().min(range[0]).max(range[1]);

/** Raw shape for ForecastRequest. Cross-field rules live in normalizeInputs. */
export const ForecastShape = {
  goalWeightLb: num(LIMITS.goalWeightLb).describe("Goal body weight in lb."),
  dailyKcal: int(LIMITS.dailyKcal).optional().describe("Planned calories per day. Or give all three macros; if both, they must agree within 5%."),
  proteinG: int(LIMITS.macroG).optional().describe("Planned protein, grams per day."),
  carbsG: int(LIMITS.macroG).optional().describe("Planned carbs, grams per day."),
  fatG: int(LIMITS.macroG).optional().describe("Planned fat, grams per day."),
  bigDaysPerMonth: int(LIMITS.bigDaysPerMonth).optional().describe("Much-bigger-than-usual eating days per month."),
  refBodyFatPct: num(LIMITS.refBodyFatPct).optional().describe("A body fat reading in percent. Give with refWeightLb."),
  refWeightLb: num(LIMITS.refWeightLb).optional().describe("Body weight when that reading was taken, lb."),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Start from this past day (yyyy-mm-dd), using only data up to it."),
  milestones: z.array(num(LIMITS.goalWeightLb)).max(LIMITS.milestonesMax).optional().describe("Weights in lb to date along the way."),
};

export const ForecastRequestSchema = z.object({
  ...ForecastShape,
  note: z.string().max(LIMITS.noteMax).optional(),
});

const invalid = (message: string) => new ForecastError("invalid_input", message);

/** How far planned calories may sit from what the macros add up to. */
const MACRO_TOLERANCE = 0.05;

/** 2031-11-31 parses (as Dec 1) but does not come back as itself. */
function isRealDate(key: string): boolean {
  const t = Date.parse(`${key}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === key;
}

/** Resolves calories and the body fat reference; throws invalid_input. */
export function normalizeInputs(req: ForecastRequest): ForecastInputs {
  const { proteinG = null, carbsG = null, fatG = null } = req;
  if (req.asOf !== undefined && !isRealDate(req.asOf)) {
    throw invalid(`${req.asOf} isn't a real date. Use a day that exists, as yyyy-mm-dd.`);
  }
  let dailyKcal = req.dailyKcal;
  if (dailyKcal !== undefined && proteinG !== null && carbsG !== null && fatG !== null) {
    const fromMacros = Math.round(4 * proteinG + 4 * carbsG + 9 * fatG);
    if (Math.abs(fromMacros - dailyKcal) > MACRO_TOLERANCE * dailyKcal) {
      throw invalid(
        `Daily calories say ${dailyKcal}, but the macros add up to ${fromMacros}. Send one, or make them agree within 5%.`,
      );
    }
  }
  if (dailyKcal === undefined) {
    if (proteinG === null || carbsG === null || fatG === null) {
      throw invalid("Give daily calories, or all of protein, carbs and fat.");
    }
    dailyKcal = Math.round(4 * proteinG + 4 * carbsG + 9 * fatG);
    const [min, max] = LIMITS.dailyKcal;
    if (dailyKcal < min || dailyKcal > max) {
      throw invalid(`Those macros add up to ${dailyKcal} calories; it has to be ${min} to ${max}.`);
    }
  }
  if ((req.refBodyFatPct === undefined) !== (req.refWeightLb === undefined)) {
    throw invalid("A body fat reading needs both the percent and the weight it was taken at.");
  }
  return {
    goalWeightLb: req.goalWeightLb,
    dailyKcal,
    proteinG,
    carbsG,
    fatG,
    bigDaysPerMonth: req.bigDaysPerMonth ?? 0,
    reference:
      req.refBodyFatPct !== undefined && req.refWeightLb !== undefined
        ? { bodyFatPct: req.refBodyFatPct, weightLb: req.refWeightLb }
        : null,
  };
}
