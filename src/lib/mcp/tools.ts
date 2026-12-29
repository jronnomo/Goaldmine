// Tools registered on the MCP server. Pure read/write — no LLM calls.
// Each tool returns JSON content; errors set isError on the result.

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Prisma } from "@/generated/prisma/client";
import {
  createWorkoutCore,
  updateWorkoutCore,
  updateWorkoutSetCore,
  workoutOpsCore,
  deleteWorkoutCore,
  WorkoutOpSchema,
} from "@/lib/workout-core";
import { logHikeCore, updateHikeCore, deleteHikeCore } from "@/lib/hike-core";
import { deleteMeasurementCore } from "@/lib/measurement-core";
import {
  deleteBodyMetricsCore,
  findBodyMetricsOnDay,
  updateBodyMetricCore,
} from "@/lib/body-metric-core";
import { deleteNutritionCore } from "@/lib/nutrition-core";
import { deleteBaselineCore } from "@/lib/baseline-core";
import {
  appendBaselineToDayWorkout,
  syncBaselineUpdateToWorkout,
} from "@/lib/baseline-workout";
import {
  addDays,
  dateKey as toDateKey,
  endOfDay,
  endOfWeekSunday,
  parseDateKey,
  resolveDay,
  rotationBaselineNamesForDate,
  startOfDay,
  startOfWeekMonday,
  templateForRotationDay,
  weekConflicts,
  type WeekConflict,
  type ResolveDayCtx,
} from "@/lib/calendar";
import {
  daysDelta,
  weekIndex as weekIndexOf,
  dateForRotationSlot,
} from "@/lib/rotation-core";
import { orphanedOverrideWarning } from "@/lib/override-integrity";
import { getGoalEventsResult } from "@/lib/goal-events";
import { crossGoalConflicts as computeCrossGoalConflicts } from "@/lib/goal-conflicts";
import { prisma, getDb } from "@/lib/db";
import type { ScopedClient } from "@/lib/db";
// get_trend_window — the SAME query + aggregate path as /trends (blueprint
// §0.S2 / G1 criterion 20): fetchDailyPoints/getAdherenceTargets are shared
// with the page, aggregateWindow is the shared pure core.
import { fetchDailyPoints, getAdherenceTargets } from "@/lib/trends-data";
import { aggregateWindow, sampleEvenly, MAX_DAILY_ROWS, DAY_MS } from "@/lib/trends-core";
import { autoLinkNutrition, swallowAutoLinkError } from "@/lib/attribution-hooks";
import { formatWorkout, toFormattableWorkout, type ExportFormat } from "@/lib/formatters";
import { createGoalCore, ensurePlanForGoalCore } from "@/lib/goal-core";
import { isFlavorKey, legendForFlavor } from "@/lib/goal-flavors";
import { lastTrainedForGoals, relativeTrainedLabel } from "@/lib/goal-attribution";
import { computeReadiness } from "@/lib/readiness";
import type { GoalTarget } from "@/lib/goal-targets";
import { LegendSchema } from "@/lib/legend";
import {
  getActiveProgram,
  getActiveProgramMembership,
  getPlanWindowCandidates,
  pickProgramForDate,
  type ActiveProgramSnapshot,
} from "@/lib/program";
// #297/#300: THE shared "current goal" accessor — rotation owner under a
// Program, legacy isFocus fallback for zero-Program tenants, null for
// rotation-less/retired-Program tenants. Replaces this file's inline
// `isFocus: true` default-goal reads.
import { getRotationOwnerGoal } from "@/lib/goal-focus";
import { getGoalStory } from "@/lib/goal-story";
import {
  MAX_DAY_TEMPLATE_BYTES,
  assertDayTemplateWithinSize,
  assertValidDayTemplate,
  assertBaselineDecisionMade,
} from "@/lib/day-template-validation";
import { WorkoutJsonOpSchema, applyWorkoutJsonOps } from "@/lib/day-template-ops";
import type { DayTemplate, ProgramTemplate } from "@/lib/program-template";
import { assertValidProgramTemplate } from "@/lib/program-validation";
import { fingerprintFinding, lintActivePlan, lintTemplate, type LintFinding, type LintAcknowledgement } from "@/lib/plan-lint";
import {
  canonicalExerciseName,
  getBaselineHistory,
  getBaselineSchedule,
  getBaselineSummaries,
  getExerciseHistory,
  getExerciseSummaries,
} from "@/lib/records";
import {
  NutritionPlanShape,
  PlannedMealMacrosShape,
  MACRO_KEYS,
  applyNutritionPlanPatch,
  parseStoredNutritionPlan,
} from "@/lib/nutrition-plan";
import {
  NutritionLogOpSchema,
  applyNutritionLogOps,
  parseStoredItems,
  stripItemSource,
} from "@/lib/nutrition-log-ops";
import {
  BaselineOpSchema,
  applyBaselineOps,
  summarizeBaselineChanges,
} from "@/lib/baseline-ops";
import { computeGameState } from "@/lib/game/engine";
import { computeComparison } from "@/lib/compare";
import { rulePackForGoal } from "@/lib/game/attributes-registry";
import { setGoalTrackedCore, setPlanActiveCore } from "@/lib/goal-core";
import { computeGoalFeasibility, computeStackRarity } from "@/lib/rarity";
import { RARITY_TIERS, parseCoachFeasibility, type GoalFeasibility } from "@/lib/rarity-core";
import {
  GoalTargetSchema,
  normalizeMetricKey,
  BODY_METRIC_BY_KEY,
  BODY_METRICS,
  resolveBodyMetric,
  resolveTemplateTargets,
} from "@/lib/metrics-registry";
import { canonicalizeRollingTargets } from "@/lib/rolling-metrics";
import { registerProjectTools } from "@/lib/mcp/tools/project-tools";
import { registerProgramTools } from "@/lib/mcp/tools/program-tools";
import { registerGitHubTools } from "@/lib/mcp/tools/github-tools";
import { registerRenderTools } from "@/lib/mcp/tools/render-tools";
import { registerForecastTools } from "@/lib/mcp/tools/forecast-tools";
import { resolveWorkoutIdForDay } from "@/lib/footage-core";
import {
  shapeProgramTodayPayload,
  shapeLegacyProjectTodayPayload,
} from "@/lib/mcp/today-shapers";
import { deriveSavedMealLog, linkedFoodPortions, type SavedMealItem } from "@/lib/saved-meal";
import { buildItemSnapshot, buildQtyDisplay, computeItemMacros } from "@/lib/food-units";
import type { LibraryFood } from "@/lib/food-types";
import { withWriteReceipt, RequestIdShape } from "@/lib/mcp/idempotency";

const DateKeyShape = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "use yyyy-mm-dd")
  .describe("ISO date yyyy-mm-dd in the user's local time zone");

// NOTE: a log_note with type:"shared_recap" SHOULD pass targetDate = the week's
// Monday (yyyy-mm-dd), otherwise the web idempotency guard in recap-actions.ts
// (calendar-day range query) won't match the MCP-written marker and may duplicate it.
const NoteTypeShape = z.enum(["journal", "audible", "feedback", "standing_rule", "review", "shared_recap"]);

/** Note types surfaced by recent_history. First-class types (review, open_item,
 *  standing_rule) are excluded — they have dedicated read tools. */
const ACTIVITY_NOTE_TYPES = ["journal", "audible", "feedback"] as const;

const MealTypeShape = z.enum([
  "preworkout",
  "postworkout",
  "breakfast",
  "lunch",
  "dinner",
  "snack",
]);

const NutritionItemShape = z.object({
  name: z.string().min(1).describe("Food group / brand item, e.g. '97% beef', 'Kroger hamburger buns'"),
  qty: z.string().optional().describe("Free-form quantity, e.g. '8 oz', '1 cup', '2 slices'"),
  notes: z.string().optional(),
});

// save_meal items: NutritionItemShape plus OPTIONAL food-linked bundle fields.
// A foodId links the item to a FoodLibrary row; at save time the server
// snapshots that food's per-basis macros (source) and computes the item's own
// macro contribution (itemMacros) from amount+unit — §B.5 snapshot-off-at-save,
// so a later FoodLibrary edit never silently rewrites the bundle. Legacy
// text-only items (name/qty/notes) remain fully valid.
const SavedMealItemShape = NutritionItemShape.extend({
  foodId: z
    .string()
    .optional()
    .describe(
      "FoodLibrary id to LINK this item to a real food (get ids from the day's logged items or the food library). Linked items expand on log with full per-item fidelity: structured amount/unit, per-item macros, and FoodUsage counting — exactly as if the user had picked the food by hand.",
    ),
  amount: z
    .number()
    .positive()
    .optional()
    .describe("Structured quantity for the linked food (pairs with unit), e.g. 8 for '8 oz'."),
  unit: z
    .string()
    .optional()
    .describe("Unit key for amount: 'g' | 'oz' | 'serving' | a portion key (e.g. 'large')."),
  itemMacros: PlannedMealMacrosShape.optional().describe(
    "This item's OWN macro contribution for defaultServings worth of the meal. Usually omit — it's computed from the linked food's snapshot at amount×unit; pass explicitly only to override.",
  ),
});

// Shared input shapes for the single-op tools below. Exposed as constants so
// the batch tools (batch_apply_day_overrides, batch_log_nutrition,
// batch_log_note) can reuse them inside an `operations` array without
// drifting from the single-op contract.
const ApplyDayOverrideShape = {
  date: DateKeyShape,
  workoutJson: z
    .unknown()
    .nullish()
    .describe(
      "Full DayTemplate to swap the day's blocks. null clears a prior workout swap; omit to leave unchanged. Mutually exclusive with workoutJsonOps.",
    ),
  workoutJsonOps: z
    .array(WorkoutJsonOpSchema)
    .min(1)
    .optional()
    .describe(
      "Surgical edits to the day's workout — addExercise / updateExercise / removeExercise. Applied against the existing override (if any) or the rotation-day template (if no override yet), so you can edit one exercise without re-emitting the full DayTemplate. Mutually exclusive with workoutJson.",
    ),
  baselineTestNames: z
    .array(z.string())
    .nullish()
    .describe(
      "Override which baseline tests show today. Empty array suppresses tests; null reverts to rotation default; omit to leave unchanged. Required when workoutJson is being set on a date with rotation-default baselines and no prior baseline decision exists.",
    ),
  nutritionText: z
    .string()
    .nullish()
    .describe(
      "Free-form day-level nutrition guidance (e.g. 'hydrate heavily', 'watch sodium'). " +
        "Use nutritionPlan for structured per-meal planning. null clears; omit to leave unchanged.",
    ),
  nutritionPlan: NutritionPlanShape
    .nullish()
    .describe(
      "Structured per-slot meal plan: { preworkout?, breakfast?, lunch?, snack?, postworkout?, dinner? }. " +
        "Each slot is { items: [{name, qty?, notes?}], macros?: {calories?, proteinG?, carbsG?, fatG?, sodiumMg?, fiberG?}, notes? }. " +
        "PATCH semantics: omit a slot to leave it unchanged, set it to null to clear that slot, pass an object to replace it. " +
        "Pass null on this whole field to clear the entire plan; omit to leave unchanged.",
    ),
  mobilityText: z
    .string()
    .nullish()
    .describe("Per-day mobility guidance. null clears; omit to leave unchanged."),
  notes: z
    .string()
    .nullish()
    .describe("Why this date diverges. null clears; omit to leave unchanged."),
} as const;
const ApplyDayOverrideSchema = z.object(ApplyDayOverrideShape);
type ApplyDayOverrideInput = z.infer<typeof ApplyDayOverrideSchema>;

const LogNoteShape = {
  body: z.string(),
  type: NoteTypeShape.default("journal"),
  targetDate: DateKeyShape.optional(),
} as const;
const LogNoteSchema = z.object(LogNoteShape);
type LogNoteInput = z.infer<typeof LogNoteSchema>;

// WorkoutOpSchema and related op shapes moved to src/lib/workout-core.ts.
// Imported above as WorkoutOpSchema.

const LogNutritionShape = {
  mealType: MealTypeShape,
  items: z
    .array(NutritionItemShape)
    .min(1)
    .optional()
    .describe(
      "Food items eaten. REQUIRED unless savedMealId is provided. Precedence: when items are passed together with savedMealId, these items replace the saved meal's items entirely (explicit values win over derived ones).",
    ),
  notes: z.string().optional(),
  macros: PlannedMealMacrosShape.optional().describe(
    "Optional estimated macros for this meal (calories, proteinG, carbsG, fatG, fiberG, sodiumMg). Provide your best estimate from the items so the dashboard can total the day; omit any field you can't estimate. " +
      "Precedence: when passed together with savedMealId, these macros replace the saved meal's scaled macros entirely (explicit values win over derived ones).",
  ),
  date: z.string().optional().describe("ISO datetime; default = now"),
  savedMealId: z
    .string()
    .optional()
    .describe(
      "Log a SavedMeal by reference (id from list_saved_meals). Items + macros are derived from the saved meal, scaled by servings ÷ the meal's defaultServings. " +
        "Food-linked bundle items expand to full structured rows (scaled amount/unit + per-item itemMacros from the save-time food snapshot, FoodUsage counted per food) — identical to the user hand-picking each food; text-only items get qty annotated (e.g. '1 bowl ×2') when the factor ≠ 1. " +
        "Unknown/foreign ids return a friendly not-found error. Explicit items/macros passed in the same call take precedence over the derived values.",
    ),
  servings: z
    .number()
    .positive()
    .optional()
    .describe(
      "How many servings were eaten (default 1). Only meaningful with savedMealId: the saved meal's macros are multiplied by servings ÷ defaultServings.",
    ),
} as const;
const LogNutritionSchema = z.object(LogNutritionShape);
type LogNutritionInput = z.infer<typeof LogNutritionSchema>;

// The functional-overload of $transaction passes a stripped Prisma client (no
// $transaction/$connect/etc.). Capture that exact type so the *_Core helpers
// below can accept either the global `prisma` or a transaction client `tx`.
// Picking the second overload via Parameters<…>[0] resolves to the callback,
// then [0] grabs its first param.
type DbClient = Parameters<Parameters<ScopedClient['$transaction']>[0]>[0];

import { safe, parseDateInput, errorResult, imageAndJsonResult } from "@/lib/mcp/tool-helpers";
import { COACHING_RULES, COACHING_RULES_VERSION } from "@/lib/mcp/instructions";
import { computeWeeklyRecap, resolveHighlight } from "@/lib/recap";
import type { RecapTemplate } from "@/lib/recap";
import { renderRecapCard, renderCompletionCard } from "@/lib/recap-render";
import { completeGoalCore, reopenGoalCore } from "@/lib/goal-completion";
import { parseCompletionSnapshot, parseGoalRetrospective, type GoalRetrospective } from "@/lib/goal-completion-core";

// ----------------------------------------------------------------------------
// Core write helpers. Each takes a DbClient (either the global prisma or a
// transaction client) so the single-op MCP tools and the batch_* tools can
// share one source of truth for write semantics. Inputs are the same shape
// Zod produces from the registered tool's inputSchema.
// ----------------------------------------------------------------------------

type ApplyDayOverrideResult = {
  overrideId: string | null;
  dateKey: string;
  updatedFields: string[];
  preservedFields?: string[];
  message: string;
};

async function applyDayOverrideCore(
  db: DbClient,
  program: ActiveProgramSnapshot,
  input: ApplyDayOverrideInput,
): Promise<ApplyDayOverrideResult> {
  const date = startOfDay(parseDateKey(input.date));

  // PATCH semantics: fetch existing first, merge against it, baseline-guard
  // relaxation checks whether a prior decision is already on file.
  const existing = await db.planDayOverride.findUnique({
    where: { planId_date: { planId: program.id, date } },
  });

  // Mutex: workoutJson (full replace) and workoutJsonOps (surgical edit)
  // describe two different write modes for the same field. Allowing both at
  // once would silently make one win, so we reject up front.
  if (input.workoutJson !== undefined && input.workoutJsonOps !== undefined) {
    throw new Error(
      "workoutJson and workoutJsonOps are mutually exclusive — pass workoutJson for a full replace, workoutJsonOps for surgical edits to the existing workout.",
    );
  }

  // Auto-recover: occasionally workoutJson comes in stringified. Parse it
  // back to an object so resolveDay can read it as a DayTemplate.
  let workoutValue: unknown = input.workoutJson;
  if (typeof workoutValue === "string") {
    try {
      workoutValue = JSON.parse(workoutValue);
    } catch (e) {
      throw new Error(
        `workoutJson was passed as a string but isn't valid JSON: ${e instanceof Error ? e.message : String(e)}. ` +
          `Pass the DayTemplate as a plain object.`,
      );
    }
  }

  // workoutJsonOps path: resolve a base DayTemplate (existing override's
  // workoutJson if present, else the rotation-day template) and apply ops.
  // The resulting object replaces workoutValue from here on, so the rest of
  // the pipeline (size guard, structural validation, baseline guard, write)
  // treats it identically to a full workoutJson replace.
  if (input.workoutJsonOps !== undefined) {
    let base: DayTemplate | null = null;
    if (existing?.workoutJson != null && typeof existing.workoutJson === "object" && !Array.isArray(existing.workoutJson)) {
      base = existing.workoutJson as unknown as DayTemplate;
    } else {
      base = templateForRotationDay(program, date);
    }
    if (!base) {
      throw new Error(
        `workoutJsonOps needs a base workout to edit, but ${input.date} has no override and no rotation-day template (out of plan range). Use workoutJson to seed an override from scratch first.`,
      );
    }
    try {
      workoutValue = applyWorkoutJsonOps(base, input.workoutJsonOps);
    } catch (e) {
      throw new Error(
        `workoutJsonOps failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  // Structural + size validation. Field-level error messages instead of a
  // generic downstream Prisma error. Runs on whatever produced workoutValue —
  // either a direct workoutJson replace or the result of workoutJsonOps.
  if (workoutValue !== undefined && workoutValue !== null) {
    assertDayTemplateWithinSize(workoutValue);
    assertValidDayTemplate(workoutValue);
  }

  // Audible-with-baselines guard: fires only when SETTING a new workout, no
  // baselineTestNames is in scope (input undefined AND no prior decision on
  // file), and the rotation default has baselines for this date. Shared with
  // the dashboard form write path (day-actions.ts) via day-template-validation.ts.
  const settingWorkout = workoutValue !== undefined && workoutValue !== null;
  const baselineInputProvided = input.baselineTestNames !== undefined;
  assertBaselineDecisionMade({
    settingWorkout,
    baselineInputProvided,
    existingBaselineTestNames: existing?.baselineTestNames,
    rotationBaselineNames: rotationBaselineNamesForDate(program, date),
    dateKey: input.date,
  });

  const updateData: Prisma.PlanDayOverrideUpdateInput = {};
  const updatedFields: string[] = [];

  // workoutJson was "touched" by this call if EITHER:
  // - the caller passed workoutJson directly (full replace, including null=clear), or
  // - the caller passed workoutJsonOps (surgical edit; workoutValue holds the result).
  // Both modes write to the workoutJson column via the same workoutValue var.
  const touchedWorkout = input.workoutJson !== undefined || input.workoutJsonOps !== undefined;
  const touchedViaOps = input.workoutJsonOps !== undefined;
  if (touchedWorkout) {
    updateData.workoutJson =
      workoutValue === null || workoutValue === undefined
        ? Prisma.JsonNull
        : (workoutValue as Prisma.InputJsonValue);
    updatedFields.push("workoutJson");
  }
  if (input.baselineTestNames !== undefined) {
    updateData.baselineTestNames =
      input.baselineTestNames === null
        ? Prisma.JsonNull
        : (input.baselineTestNames as Prisma.InputJsonValue);
    updatedFields.push("baselineTestNames");
  }
  if (input.nutritionText !== undefined) {
    updateData.nutritionText = input.nutritionText;
    updatedFields.push("nutritionText");
  }
  // PATCH-merge nutritionPlan slot-by-slot against the existing stored plan
  // so callers can update one meal without re-emitting the whole day.
  let mergedNutritionPlan: ReturnType<typeof applyNutritionPlanPatch> | undefined;
  if (input.nutritionPlan !== undefined) {
    const existingPlan = parseStoredNutritionPlan(existing?.nutritionPlan);
    mergedNutritionPlan = applyNutritionPlanPatch(existingPlan, input.nutritionPlan);
    updateData.nutritionPlan =
      mergedNutritionPlan === null
        ? Prisma.JsonNull
        : (mergedNutritionPlan as unknown as Prisma.InputJsonValue);
    updatedFields.push("nutritionPlan");
  }
  if (input.mobilityText !== undefined) {
    updateData.mobilityText = input.mobilityText;
    updatedFields.push("mobilityText");
  }
  if (input.notes !== undefined) {
    updateData.notes = input.notes;
    updatedFields.push("notes");
  }

  if (updatedFields.length === 0) {
    return {
      overrideId: existing?.id ?? null,
      dateKey: toDateKey(date),
      updatedFields,
      message: "No fields provided — nothing changed.",
    };
  }

  const written = await db.planDayOverride.upsert({
    where: { planId_date: { planId: program.id, date } },
    create: {
      planId: program.id,
      date,
      workoutJson:
        workoutValue === undefined || workoutValue === null
          ? Prisma.JsonNull
          : (workoutValue as Prisma.InputJsonValue),
      baselineTestNames:
        input.baselineTestNames === undefined || input.baselineTestNames === null
          ? Prisma.JsonNull
          : (input.baselineTestNames as Prisma.InputJsonValue),
      nutritionText: input.nutritionText ?? null,
      nutritionPlan:
        mergedNutritionPlan == null
          ? Prisma.JsonNull
          : (mergedNutritionPlan as unknown as Prisma.InputJsonValue),
      mobilityText: input.mobilityText ?? null,
      notes: input.notes ?? null,
    },
    update: updateData,
  });

  const preserved =
    existing != null
      ? ["workoutJson", "baselineTestNames", "nutritionText", "nutritionPlan", "mobilityText", "notes"].filter(
          (f) => !updatedFields.includes(f),
        )
      : [];

  const opsSuffix = touchedViaOps ? ` workoutJson edited via ${input.workoutJsonOps!.length} op${input.workoutJsonOps!.length === 1 ? "" : "s"}.` : "";
  return {
    overrideId: written.id,
    dateKey: toDateKey(date),
    updatedFields,
    preservedFields: preserved,
    message:
      existing == null
        ? `Override created (set: ${updatedFields.join(", ")}).${opsSuffix}`
        : `Override updated (changed: ${updatedFields.join(", ")}). Other fields preserved.${opsSuffix}`,
  };
}

async function logNoteCore(db: DbClient, input: LogNoteInput): Promise<{ id: string; message: string }> {
  const n = await db.note.create({
    data: {
      body: input.body,
      type: input.type,
      targetDate: input.targetDate ? startOfDay(parseDateKey(input.targetDate)) : null,
      lastAcknowledgedAt: input.type === "standing_rule" ? new Date() : null,
    },
  });
  return { id: n.id, message: "Note logged" };
}

/**
 * Best-effort FoodUsage bump for a saved-meal expansion: each linked food
 * counts a "use" (usageCount + lastUsedAt + last portion), mirroring the web
 * composer's recordFoodUse on bundle expansion / chip picks. Rides the
 * caller's client so batch_log_nutrition's bumps join its transaction.
 * Never throws — usage stats must not fail a log write.
 */
async function bumpFoodUsagesBestEffort(
  db: DbClient,
  portions: Array<{ foodId: string; amount?: number; unit?: string }>,
): Promise<void> {
  for (const p of portions) {
    try {
      const portionFields =
        p.amount != null && p.unit ? { lastAmount: p.amount, lastUnit: p.unit } : {};
      const existing = await db.foodUsage.findFirst({ where: { foodId: p.foodId } });
      if (existing) {
        await db.foodUsage.update({
          where: { id: existing.id },
          data: { usageCount: { increment: 1 }, lastUsedAt: new Date(), ...portionFields },
        });
      } else {
        await db.foodUsage.create({
          data: { foodId: p.foodId, usageCount: 1, lastUsedAt: new Date(), ...portionFields },
        });
      }
    } catch {
      // best-effort — a failed bump never fails the nutrition write
    }
  }
}

async function logNutritionCore(db: DbClient, input: LogNutritionInput): Promise<{ id: string; message: string }> {
  let items = input.items;
  let macros = input.macros;
  let savedMealSuffix = "";
  let expandedPortions: Array<{ foodId: string; amount?: number; unit?: string }> = [];

  // #275: savedMealId derives items+macros from the user's SavedMeal, scaled
  // by servings ÷ defaultServings. The scoped client injects userId into the
  // findUnique where — another user's meal id resolves to null, so the same
  // friendly not-found error covers both "deleted" and "not yours".
  if (input.savedMealId) {
    const meal = await db.savedMeal.findUnique({ where: { id: input.savedMealId } });
    if (!meal) {
      throw new Error(
        `Saved meal not found: ${input.savedMealId}. It may have been deleted — call list_saved_meals to look up current ids, or pass items directly.`,
      );
    }
    const servings = input.servings ?? 1;
    const derived = deriveSavedMealLog(
      { items: meal.items, macros: meal.macros, defaultServings: meal.defaultServings },
      servings,
    );
    // Precedence (documented in the input schema): explicit items/macros
    // passed in the same call win wholesale over the derived values.
    if (!input.items) {
      // The derived expansion is what actually gets logged → each linked food
      // counts a use (same contract as the web composer's bundle expansion).
      expandedPortions = linkedFoodPortions(derived.items);
    }
    items = items ?? derived.items;
    macros = macros ?? derived.macros;
    savedMealSuffix = ` from saved meal "${meal.name}" (${servings} serving${servings === 1 ? "" : "s"})`;
  }

  if (!items || items.length === 0) {
    throw new Error(
      "items is required when savedMealId is not provided — pass the foods eaten, or a savedMealId from list_saved_meals.",
    );
  }

  const n = await db.nutritionLog.create({
    data: {
      date: input.date ? parseDateInput(input.date) : new Date(),
      mealType: input.mealType,
      items: items as Prisma.InputJsonValue,
      notes: input.notes ?? null,
      // Optional macros — undefined fields are omitted (stored as null).
      // Items + macros land in ONE row in ONE write, so the item list and the
      // day's totals can never desync (the update_nutrition invariant).
      ...macros,
    },
  });
  // #309 v1c: link the meal to ACTIVE fitness-kind member goals only (never
  // project goals; Program attributionRules do NOT apply to nutrition in v1 —
  // see evaluateNutritionLinks). Written through the SAME client `db` so
  // batch_log_nutrition's links ride its transaction. No-op without an active
  // Program; idempotent; best-effort.
  await autoLinkNutrition(db, { nutritionLogId: n.id, date: n.date }).catch(
    swallowAutoLinkError("logNutritionCore"),
  );
  // Saved-meal bundle expansion → FoodUsage bump per linked food (parity with
  // the web composer's recordFoodUse). Best-effort; empty for text-only meals.
  if (expandedPortions.length > 0) {
    await bumpFoodUsagesBestEffort(db, expandedPortions);
  }
  return { id: n.id, message: `Nutrition logged${savedMealSuffix}` };
}

// Decode a literal `\uXXXX` escape into its character. Conservative on purpose:
// it ONLY touches \uXXXX sequences, never \n / \" / \\, so a legitimate
// backslash in free text is left alone. A no-op on any string lacking the
// pattern (ids, dates, enums pass through untouched).
function decodeUnicodeEscapes(s: string): string {
  // Single pass: an escaped backslash (\\) is consumed untouched so a
  // double-escaped sequence like "\\u2014" stays literal, while a lone
  // \uXXXX decodes to its character.
  return s.replace(/\\\\|\\u([0-9a-fA-F]{4})/g, (m, hex: string | undefined) =>
    hex === undefined ? m : String.fromCodePoint(parseInt(hex, 16)),
  );
}

// Recursively decode \uXXXX escapes across all string values of a tool's
// validated arguments. Plain JSON-RPC payloads only (objects/arrays/primitives).
function decodeArgsDeep<T>(v: T): T {
  if (typeof v === "string") return decodeUnicodeEscapes(v) as T;
  if (Array.isArray(v)) return v.map((x) => decodeArgsDeep(x)) as T;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = decodeArgsDeep(val);
    return out as T;
  }
  return v;
}

// Bumped per deploy via the Git commit SHA. MCP clients (e.g. claude.ai's
// connector) cache tools/list keyed by the server's advertised (name, version)
// from the initialize handshake — a static version means a stale tool list
// survives every deploy. Stamping the SHA forces a fresh fetch after each deploy.
export const MCP_SERVER_VERSION = `1.1.0+${process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "dev"}`;

export function registerAll(server: McpServer) {
  // Defensive guard against re-introducing the literal-escape corruption that
  // had to be batch-fixed once: when a caller double-escapes JSON, free text
  // arrives as e.g. "—" instead of "—" and gets stored verbatim. Decode at
  // this single registration chokepoint so every tool's args are normalized
  // before its handler runs — no need to touch 48 handlers individually.
  const origRegister = server.registerTool.bind(server) as (
    ...a: unknown[]
  ) => unknown;
  (server as { registerTool: unknown }).registerTool = (
    name: unknown,
    config: unknown,
    cb: unknown,
  ) => {
    const handler = cb as (args: unknown, ...rest: unknown[]) => unknown;
    return origRegister(name, config, (args: unknown, ...rest: unknown[]) =>
      handler(decodeArgsDeep(args), ...rest),
    );
  };

  registerReadTools(server);
  registerWriteTools(server);
  registerProjectTools(server);
  registerProgramTools(server);
  registerGitHubTools(server);
  registerRenderTools(server);
  registerForecastTools(server);
}

// ----------------------------------------------------------------------------
// Module helpers for new cold-start tools
// ----------------------------------------------------------------------------

// Shared helper: fetch unresolved open_item notes sorted by targetDate
// (nulls last) then createdAt date. Computes overdue flag from startOfDay(now).
async function fetchOpenItems(): Promise<
  { id: string; body: string; targetDate: string | null; priority: string | null; overdue: boolean }[]
> {
  const db = await getDb();
  const now = startOfDay(new Date());
  const items = await db.note.findMany({
    where: { type: "open_item", resolvedAt: null },
    orderBy: [{ targetDate: { sort: "asc", nulls: "last" } }, { date: "asc" }],
    select: { id: true, body: true, targetDate: true, priority: true, date: true },
  });
  return items.map((item) => ({
    id: item.id,
    body: item.body,
    targetDate: item.targetDate ? toDateKey(item.targetDate) : null,
    priority: item.priority,
    overdue: item.targetDate !== null && item.targetDate < now,
  }));
}

/** Returns the first line of `body`, capped at 80 chars. Used for standing-rule
 *  headers in get_session_brief so full bodies are not repeated there. */
function noteHeader(body: string): string {
  const firstLine = body.split("\n")[0] ?? body;
  return firstLine.length <= 80 ? firstLine : firstLine.slice(0, 77) + "...";
}

// parseCoachFeasibilityLocal is now parseCoachFeasibility from rarity-core (shared export).
// Alias kept here so call sites below remain unchanged without a mass rename.
const parseCoachFeasibilityLocal = parseCoachFeasibility;

// ----------------------------------------------------------------------------
// Read tools — context for coaching reasoning
// ----------------------------------------------------------------------------

function registerReadTools(server: McpServer) {
  // Full coaching manual. Lives in a tool because claude.ai truncates server
  // `instructions` at ~4k chars (see instructions.ts change note 12). Static
  // text: no DB access, no tenant data.
  server.registerTool(
    "get_coaching_rules",
    {
      title: "Get the full coaching manual",
      description:
        "Returns the complete Goaldmine coaching manual: critical-thinking principles, operating rules 1-15, session routing, project + career rhythms, and the goal-completion ceremony. Call it ONCE per session right after get_today_plan, before recommending any change or making any structural write, and follow it. The server instructions are only a short summary of it. `version` is a content hash: if it differs from the version named in the server instructions, the claude.ai connector is stale and the user should reconnect it.",
      inputSchema: {},
    },
    async () =>
      safe(async () => ({
        version: COACHING_RULES_VERSION,
        chars: COACHING_RULES.length,
        rules: COACHING_RULES,
      })),
  );

  server.registerTool(
    "get_today_plan",
    {
      title: "Get today's plan",
      description:
        "SESSION START: call this first, then get_coaching_rules once per session (the full coaching manual; the server instructions are only a summary). " +
        "Resolve today's workout, nutrition phase, mobility, baselines due, and any logged workouts. Combines the user's active plan rotation with per-day overrides. Returns full DayTemplate plus context. Also surfaces all active standing_rule notes (with lastAcknowledgedAt freshness) under `standingRules` so the coach sees persistent guidance at session start. Call acknowledge_standing_rule when you reference one in a turn so the freshness timestamp stays current. " +
        "AUTHORITATIVE TASK FIELDS: `todayTask` is one of 'workout' | 'rest' | 'baseline' | 'hike' | 'out_of_plan' — the single source of truth for what today actually is. `activeWorkout` is the session to do (null on baseline/hike/out_of_plan); `deferredWorkout` is the rotation session that stepped aside (non-null only on baseline/hike). On a baseline day the tests in `baselinesDue` ARE the session — do NOT prescribe `deferredWorkout` as today's work. For the full prescription regardless of deferral, read `activeWorkout ?? deferredWorkout`. `workoutDeferredForBaseline`/`workoutDeferredForHike` are deprecated booleans kept for one release (they equal todayTask === 'baseline'/'hike'). " +
        "Also surfaces plannedHikeToday (hike detail if planned today) and " +
        "longEffortConflict (if today is the Day-6 slot and a hike is elsewhere this week). " +
        "focusGoal is the goal driving the day — the focus goal (or the Program's rotation-owning goal when a Program is active); activeGoal is a duplicate kept for one release (saved-prompt compatibility — remove next release). " +
        "otherGoalEvents contains target dates, retest checkpoints, and planned hikes for non-focus active goals on today. crossGoalConflicts surfaces cross-goal collision kinds for today. " +
        "PROGRAM-SHAPED MERGE (when the user has an active Program): the payload is ONE merged shape, never a fitness-vs-project fork. Rotation fields above reflect the PROGRAM's plan only (isInPlan/confidence describe that plan's window — never some other goal's plan); an active Program with no rotation plan yields todayTask 'out_of_plan' with null/[] fitness fields — that is the normal 'no rotation today' state for a pure-project Program, NOT an error. On top: `program` {id,name,status,startedOn,endsOn,memberGoals[]}, `scheduledItemsToday` (today's ScheduledItems unioned across ALL member goals, each with goalId+goalObjective), `goalMarks` (per-goal day-service claims: rotation / scheduled_item / baseline:<testName> / nutrition), `todayItems` (same union, saved-prompt-compatible shape + goalId/goalObjective), and `goalSections` keyed by goalId ({objective, kind, status, todayItems, feasibility}) — feasibility computed per ACTIVE project-kind member goal (null if unrated/error). A day can carry BOTH a rotation session and project work — read both. " +
        "LEGACY (no Program): behavior is unchanged. focusGoal.kind === 'project' → the old project-shaped payload (todayTask null, fitness scalars null/false/[], todayItems + feasibility for that goal only); fitness or no focus goal → fitness fields fully populated, todayItems [], feasibility absent, and `program` is null with scheduledItemsToday/goalMarks [].",
    },
    async () =>
      safe(async () => {
        const db = await getDb();
        const now = new Date();
        const [r, standingRules, ownerResolution] = await Promise.all([
          resolveDay(now),
          db.note.findMany({
            where: { type: "standing_rule", resolvedAt: null },
            // nulls: "last" so freshly-acknowledged rules bubble up first
            // and never-acknowledged rules (lastAcknowledgedAt IS NULL) don't
            // outrank them by Postgres's default null-greater-than treatment.
            orderBy: [{ lastAcknowledgedAt: { sort: "desc", nulls: "last" } }, { date: "desc" }],
            select: {
              id: true,
              body: true,
              date: true,
              lastAcknowledgedAt: true,
            },
          }),
          // #300: the day-driving goal via the shared #297 accessor —
          // rotation owner under a Program, legacy focus goal for
          // zero-Program tenants (byte-identical row there). null under a
          // rotation-less/retired Program — the merged Program payload
          // carries the member context then; no goal is silently guessed.
          getRotationOwnerGoal(),
        ]);
        const activeGoalRow = ownerResolution.goal;
        const activeGoal = activeGoalRow
          ? {
              id: activeGoalRow.id,
              kind: activeGoalRow.kind,
              objective: activeGoalRow.objective,
              githubRepo: activeGoalRow.githubRepo,
            }
          : null;

        // ── #283: program-shaped merge — ANY user with an active Program ────
        // No kind branching here: rotation fields pass through from r (already
        // Program-scoped by the seam — isInPlan/confidence can no longer leak
        // an unrelated plan's window), plus program/scheduledItemsToday/
        // goalMarks/goalSections. One feasibility computation per ACTIVE
        // project-kind member goal.
        if (r.program) {
          const projectMemberIds = r.program.memberGoals
            .filter((g) => g.kind === "project" && g.status === "active")
            .map((g) => g.id);
          const feasibilityByGoalId = new Map<string, GoalFeasibility | null>();
          if (projectMemberIds.length > 0) {
            const projectGoalRows = await db.goal.findMany({
              where: { id: { in: projectMemberIds } },
              select: { id: true, kind: true, targetDate: true, targets: true },
            });
            await Promise.all(
              projectGoalRows.map(async (row) => {
                feasibilityByGoalId.set(row.id, await computeGoalFeasibility(row).catch(() => null));
              }),
            );
          }
          return shapeProgramTodayPayload(r, activeGoal, standingRules, feasibilityByGoalId);
        }

        // ── Zero-Program legacy paths — byte-identical to pre-#283 (the #282
        //    keys ride along as null/[]/[]) ─────────────────────────────────
        let todayItems: {
          id: string;
          type: string;
          title: string;
          status: string;
          completedAt: string | null;
        }[] = [];
        if (activeGoalRow?.kind === "project") {
          const rows = await db.scheduledItem.findMany({
            where: {
              goalId: activeGoalRow.id,
              date: { gte: startOfDay(now), lte: endOfDay(now) },
            },
            orderBy: { date: "asc" },
            select: { id: true, type: true, title: true, status: true, completedAt: true },
          });
          todayItems = rows.map((row) => ({
            id: row.id,
            type: row.type,
            title: row.title,
            status: row.status,
            completedAt: row.completedAt?.toISOString() ?? null,
          }));
          const feasibility = await computeGoalFeasibility({
            id: activeGoalRow.id,
            targetDate: activeGoalRow.targetDate,
            targets: activeGoalRow.targets,
            kind: activeGoalRow.kind,
          }).catch(() => null);
          return shapeLegacyProjectTodayPayload(r, activeGoal!, standingRules, todayItems, feasibility);
        }
        return {
          ...r,
          standingRules,
          focusGoal: activeGoal,
          activeGoal, // activeGoal: saved-prompt compat, remove next release
          todayItems,
          ...(activeGoal === null
            ? { message: "No goals set up yet — create your first goal to get a daily plan and coaching." }
            : {}),
        };
      }),
  );

  server.registerTool(
    "get_day",
    {
      title: "Get any day's plan",
      description:
        "Resolve a specific date the same way as get_today_plan. Past dates surface logged workouts; future dates surface the planned rotation + any override. Use to scope a coaching turn to one date. " +
        "Read the authoritative task fields `todayTask` ('workout'|'rest'|'baseline'|'hike'|'out_of_plan'), `activeWorkout` (the session to do; null when deferred), and `deferredWorkout` (the stepped-aside rotation session). For the full prescription regardless of deferral, read `activeWorkout ?? deferredWorkout`. The deprecated workoutDeferredFor* flags equal todayTask === 'baseline'/'hike'. " +
        "Also surfaces plannedHikeToday and longEffortConflict. " +
        "otherGoalEvents contains target dates, retest checkpoints, and planned hikes for non-focus active goals on that date. crossGoalConflicts surfaces cross-goal collision kinds for that date. " +
        "PROGRAM CONTEXT (when the user has an active Program — null/[] otherwise): `program` {id,name,status,startedOn,endsOn,memberGoals[]}, `scheduledItemsToday` (that date's ScheduledItems unioned across ALL member goals, each with goalId+goalObjective), and `goalMarks` (per-member-goal day-service claims: rotation / scheduled_item / baseline:<testName> / nutrition) — for past AND future dates alike, so member-goal work is never invisible on a day scan.",
      inputSchema: { date: DateKeyShape },
    },
    async ({ date }) =>
      safe(async () => {
        const r = await resolveDay(parseDateKey(date));
        return r;
      }),
  );

  server.registerTool(
    "get_week",
    {
      title: "Get all 7 days of a rotation week",
      description:
        "Resolve all 7 days of the rotation week containing the given date. " +
        "Returns weekIndex, startDate/endDate of the rotation week, totalWeeks, and a days[] array. " +
        "Each day includes the full ResolvedDay (todayTask, activeWorkout, deferredWorkout, overrides, " +
        "plannedHikeToday, longEffortConflict, baselinesDue, resolvedPlan, etc.). " +
        "Per-day cross-goal events live in days[].otherGoalEvents and days[].crossGoalConflicts " +
        "(there is no days[].events field). " +
        "Top-level otherGoalEvents (non-focus goals' events for the whole week) and crossGoalConflicts are also returned for coach convenience. " +
        "Use for a weekly maintenance scan or when the coach needs the full week picture at once. " +
        "Snaps to the rotation week (anchored to plan.startedOn) — NOT necessarily calendar Mon–Sun. " +
        "REQ-007a (time-aware): past weeks resolve against whichever plan covered them, INCLUDING a completed goal's now-archived plan — each day resolves independently, so a week straddling a plan transition (e.g. the week a goal was completed) can show archived-plan days alongside active-plan/out-of-plan days in the same response. Read days[].resolvedPlan ({id,name,source:'active'|'archived'}, or null) per day to see which plan governed it. " +
        "PROGRAM CONTEXT (when the user has an active Program — null/[] otherwise): each days[] entry also carries `program` (Program id/name/status/window/memberGoals), `scheduledItemsToday` (that day's ScheduledItems unioned across ALL member goals, with goalId+goalObjective per row), and `goalMarks` (per-goal day-service claims) — so the weekly scan surfaces member-goal work, not just the rotation. " +
        "Goal events + Program membership assembled once for the week and passed to each resolveDay via ctx (zero extra event/membership queries per day).",
      inputSchema: {
        startDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "use yyyy-mm-dd")
          .optional()
          .describe(
            "Any date within the target rotation week (yyyy-mm-dd, USER_TZ). " +
            "Defaults to the current week. The tool snaps to the rotation week " +
            "that contains this date — it is NOT necessarily the calendar Mon–Sun week.",
          ),
      },
    },
    async ({ startDate }) =>
      safe(async () => {
        const baseDate = startDate ? parseDateInput(startDate) : new Date();
        const now = new Date();
        const todayKey = toDateKey(now);

        // S1 (binding, architecture-blueprint-v2.md): fetch the active program
        // + the full plan-window candidate list ONCE for the whole week — never
        // reuse a single getProgramForDate/pickProgramForDate result across all
        // 7 days. A week straddling a plan transition (e.g. the week of a
        // complete_goal) must resolve each day against its OWN covering plan,
        // via the same pure pickProgramForDate the month view and resolveDay's
        // own internal lookup use — so this can never disagree with them.
        // #284: Program membership fetched ONCE here too and threaded to every
        // resolveDay via ctx.membership — never 7 redundant lookups.
        // #297: same batching for the day-driving goal (rotation owner under a
        // Program, legacy focus goal for zero-Program tenants) via ctx.dayGoal.
        const [activeProgram, membership, candidates, weekOwnerResolution] = await Promise.all([
          getActiveProgram(),
          getActiveProgramMembership(),
          getPlanWindowCandidates(),
          getRotationOwnerGoal(),
        ]);
        const dayGoalRow = weekOwnerResolution.goal;
        const dayGoal = dayGoalRow
          ? { id: dayGoalRow.id, targetDate: dayGoalRow.targetDate, objective: dayGoalRow.objective }
          : null;

        // Anchor pick: identifies which plan's rotation the requested week
        // snaps to (rotation weeks are plan-relative — anchored on that plan's
        // startedOn, never calendar Mon–Sun). `null` only when NO plan exists
        // to anchor on — either the legacy "create a goal" empty state, or an
        // active Program that owns no rotation plan (pure-project Programs:
        // there is no plan-relative week to resolve).
        const baseDayKey = toDateKey(baseDate);
        const anchorPick = pickProgramForDate(candidates, baseDayKey, todayKey, activeProgram);
        if (!anchorPick) {
          return {
            weekIndex: null,
            startDate: null,
            endDate: null,
            totalWeeks: null,
            days: [],
            otherGoalEvents: [],
            crossGoalConflicts: [],
            // #284: an active Program with no rotation plan is a normal state
            // — don't tell a Program user to "create a goal". Rotation weeks
            // are plan-relative, so with no plan there is no week to resolve;
            // point at the per-day tools, which DO carry the item union.
            ...(membership
              ? {
                  program: {
                    id: membership.id,
                    name: membership.name,
                    status: membership.status,
                    memberGoals: membership.memberGoals,
                  },
                  message:
                    `Active Program '${membership.name}' has no rotation plan, so there is no rotation week to resolve. ` +
                    "Use get_today_plan / get_day for scheduled items across member goals.",
                }
              : {
                  message: "No active program yet — create a goal with a target date to generate a plan.",
                }),
          };
        }

        // B4/A3: rotation-core's canonical anchor math (same formulas
        // resolveDay uses — floor daysDelta → weekIndex).
        const anchorWi = weekIndexOf(daysDelta(anchorPick.startedOn, baseDate));
        const weekStart = dateForRotationSlot(anchorPick.startedOn, anchorWi, 1);
        const weekEnd = addDays(weekStart, 6);

        // Pre-assemble goal events + cross-goal conflicts for the whole week
        // and pass as ctx (plus the per-day pick below) to resolveDay — each
        // of the 7 calls performs zero extra goal-event queries and zero extra
        // program lookups (DC-3 pattern from REQ-104 architecture).
        // MR-3 ACCEPTED: overrideDateKeys omitted — saves 1 extra DB round-trip.
        // Conflicts near overridden days may still appear (advisory, not structural).
        const eventsResult = await getGoalEventsResult({ start: weekStart, end: endOfDay(weekEnd) });
        const plannedHikeDks = eventsResult.events
          .filter((e) => e.type === "planned-hike")
          .map((e) => e.dateKey);
        const weekCrossConflicts = computeCrossGoalConflicts({
          events: eventsResult.events,
          focusGoalId: eventsResult.focusGoalId,
          focusProgram: activeProgram,
          plannedHikeDateKeys: plannedHikeDks,
          overrideDateKeys: [],
          range: { start: weekStart, end: weekEnd },
        });

        // S1: per-day pick — NEVER reuse one pick across the week. Each day's
        // own pickProgramForDate result (which may be the active program, an
        // archived plan, or null) is handed to resolveDay via ctx.program.
        const dayDates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(weekStart, i));
        const dayPicks = dayDates.map((d) =>
          pickProgramForDate(candidates, toDateKey(d), todayKey, activeProgram),
        );

        const dayCtxs: ResolveDayCtx[] = dayPicks.map((pick) => ({
          goalEvents: eventsResult.events,
          crossGoalConflicts: weekCrossConflicts,
          focusGoalId: eventsResult.focusGoalId,
          program: pick,
          // #284: membership fetched once above — explicit value (including
          // null) short-circuits resolveDay's own lookup on all 7 days.
          membership,
          // #297: day-driving goal fetched once above — same short-circuit.
          dayGoal,
        }));

        const days = await Promise.all(
          dayDates.map((d, i) => resolveDay(d, dayCtxs[i])),
        );

        // Guard (S1): error only if NO day in the requested week is actually
        // covered by any plan (isInPlan false for all 7) — replaces the old
        // single-program-window check, which would incorrectly reject a
        // transition week where only SOME days are covered by an archived plan.
        if (!days.some((d) => d.isInPlan)) {
          return { error: "Date is outside any plan window" };
        }

        // Label the week (weekIndex/totalWeeks) from the FIRST day's pick, not
        // the anchor — in a transition week these usually agree (weekStart is
        // itself derived from the anchor), but labeling from day[0] means a
        // transition week reports the ENTERING plan's week label, which is the
        // more coach-legible framing ("week 8 of the old plan, which ends this
        // week") than an arbitrary extrapolation from whichever date the caller
        // happened to pass in.
        const day0Pick = dayPicks[0];
        // weekIndexOf(daysDelta(...)) — identical to the old direct
        // floor(msDiff / 7 days) + 1 by the identity floor(floor(x)/7) === floor(x/7).
        const wi = day0Pick ? weekIndexOf(daysDelta(day0Pick.startedOn, weekStart)) : null;
        const totalWeeks = day0Pick ? day0Pick.template.totalWeeks : null;

        return {
          weekIndex: wi,
          startDate: toDateKey(weekStart),
          endDate: toDateKey(weekEnd),
          totalWeeks,
          days,
          // Top-level arrays for coach convenience (non-focus events + conflicts for the week).
          otherGoalEvents: eventsResult.events.filter((e) => !e.isFocusGoal),
          crossGoalConflicts: weekCrossConflicts,
        };
      }),
  );

  server.registerTool(
    "recent_history",
    {
      title: "Recent activity / lookback window — workouts, measurements, notes, baselines, hikes",
      description:
        "Pull the last N days of activity across every log type — workouts, body measurements, notes (journal/audible/feedback only), baseline test results, hikes, nutrition. " +
        "Use to answer 'what happened recently', 'what did I do last week', or before proposing a plan revision so the audible reflects actual recent state. " +
        "Default lookback is 14 days; max 180. " +
        "NOTE: this is a firehose — a wide window (e.g. 42 days) can exceed the client's tool-result size cap and get truncated. " +
        "For nutrition-only questions use get_nutrition_history; for a single day use get_day. " +
        "For standing-rule bodies use get_today_plan; for reviews use get_latest_review; for open items use list_open_items.",
      inputSchema: {
        days: z
          .number()
          .int()
          .min(1)
          .max(180)
          .default(14)
          .describe("Look-back window in days (default 14, max 180)"),
      },
    },
    async ({ days }) =>
      safe(async () => {
        const db = await getDb();
        const since = startOfDay(addDays(new Date(), -days));

        const [workouts, measurements, notes, baselines, hikes, nutrition, bodyMetricRows] = await Promise.all([
          db.workout.findMany({
            where: { startedAt: { gte: since } },
            omit: { userId: true },
            include: { exercises: { include: { sets: true } } },
            orderBy: { startedAt: "desc" },
          }),
          db.measurement.findMany({
            where: { date: { gte: since } },
            omit: { userId: true },
            orderBy: { date: "desc" },
          }),
          db.note.findMany({
            where: { date: { gte: since }, type: { in: [...ACTIVITY_NOTE_TYPES] } },
            omit: { userId: true },
            orderBy: { date: "desc" },
          }),
          db.baseline.findMany({
            where: { date: { gte: since } },
            omit: { userId: true },
            orderBy: { date: "desc" },
          }),
          db.hike.findMany({
            where: { date: { gte: since } },
            omit: { userId: true },
            orderBy: { date: "desc" },
          }),
          db.nutritionLog.findMany({
            where: { date: { gte: since } },
            omit: { userId: true },
            orderBy: { date: "desc" },
          }),
          // R-S1: include latest body metric per key so the coach sees wearable data inline.
          // bodyMetric: NO omit needed — result is DTO-mapped to { key, value, unit, date } only.
          db.bodyMetric.findMany({
            where: { date: { gte: since } },
            orderBy: [{ date: "desc" }, { createdAt: "desc" }],
          }),
        ]);

        // B-4: strip source from nutrition items before sending to coach (saves ~73 KB
        // in a 14-day recent_history window; source is the rendering payload, not coaching context).
        const nutritionStripped = nutrition.map((n) => ({ ...n, items: stripItemSource(n.items) }));

        // R-S1: reduce bodyMetricRows to latest-per-key (desc order → first seen = latest).
        const seenBmKeys = new Set<string>();
        const bodyMetrics: Array<{ key: string; value: number; unit: string | null; date: string }> = [];
        for (const row of bodyMetricRows) {
          if (!seenBmKeys.has(row.key)) {
            seenBmKeys.add(row.key);
            bodyMetrics.push({ key: row.key, value: row.value, unit: row.unit, date: toDateKey(row.date) });
          }
        }

        return { since, days, workouts, measurements, notes, baselines, hikes, nutrition: nutritionStripped, bodyMetrics };
      }),
  );

  server.registerTool(
    "list_goals",
    {
      title: "List all training goals",
      description:
        "Show every training goal — active and inactive — with focus flag, tracking status, target date, status, and target count. " +
        "active=true means the goal is tracked and contributes events to the calendar and Today strip. isFocus is the LEGACY single-focus flag: for tenants without a Program it marks the goal whose plan drives the daily prescription (exactly one should be true at a time); under an active Program the day is driven by the Program's rotation-owning goal instead, and isFocus remains only as a display/compat field. " +
        "targetDate=null indicates a someday goal (no calendar pin, no countdown). " +
        "Use to discover which goal is in focus, list all tracked goals with their target dates, or find someday goals. " +
        "Pair with get_goal for full detail on one goal. " +
        "coachFeasibilityTier is the coach's stored override tier (null when not set). " +
        "For the computed feasibility tier (and full stack math), call get_rarity. " +
        "attributionHints is the array of canonical exercise names that count as training this goal (null when none set). " +
        "lastTrained is a human label ('trained today', 'trained 3d ago', 'never trained') derived from attributionHints — null when the goal has no hints. " +
        "completedAtDateKey (yyyy-mm-dd, or null while active/abandoned) is set by complete_goal — achieved goals are archived: they no longer drive Today or emit calendar target-date/baseline events (only a 🏆 goal-completed event on their completion date).",
    },
    async () =>
      safe(async () => {
        const db = await getDb();
        const goals = await db.goal.findMany({
          orderBy: [
            { isFocus: "desc" },
            { active: "desc" },
            { targetDate: { sort: "asc", nulls: "last" } },
          ],
          include: { plans: { where: { active: true }, select: { id: true, weeks: true } } },
        });
        const trainedMap = await lastTrainedForGoals(goals);
        return goals.map((g) => ({
          id: g.id,
          objective: g.objective,
          targetDate: g.targetDate,
          isFocus: g.isFocus,
          status: g.status,
          active: g.active,
          kind: g.kind,
          targetCount: Array.isArray(g.targets) ? (g.targets as unknown[]).length : 0,
          activePlanId: g.plans[0]?.id ?? null,
          completedAtDateKey: g.completedAt ? toDateKey(g.completedAt) : null,
          coachFeasibilityTier: parseCoachFeasibilityLocal(g.coachFeasibility)?.tier ?? null,
          attributionHints: Array.isArray(g.attributionHints) ? g.attributionHints : null,
          lastTrained: Array.isArray(g.attributionHints) && (g.attributionHints as unknown[]).length > 0
            ? relativeTrainedLabel(trainedMap.get(g.id) ?? null)
            : null,
        }));
      }),
  );

  server.registerTool(
    "get_goal",
    {
      title: "Get goal detail (with active plan, revisions, upcoming overrides)",
      description:
        "Full goal with targets, references, the active plan (with planJson — the ROTATION TEMPLATE, not the resolved per-date prescription), the most recent plan revisions, and an upcomingOverrides summary so you can see which dates diverge from the template. " +
        "Important: planJson tells you 'Mondays do this' — it does NOT include per-date overrides. To answer 'what's actually prescribed on date X', call get_day(X), not get_goal. To answer 'what's exercise Y prescribed at on its next occurrences', call find_exercise_in_plan. " +
        "isFocus=true marks the legacy focus goal — its plan drives the daily prescription only for tenants without a Program (under an active Program, the rotation-owning member goal drives the day); other active goals stay visible in the calendar and MCP read tools as goal events and cross-goal conflicts. " +
        "Use get_goal to gather goal context (targets, references, recent revisions) before proposing a plan revision. " +
        "Plan fields (plans[]) are empty for someday goals (targetDate=null — no plan scaffolded; call update_goal with a targetDate to scaffold one). " +
        "attributionHints is the array of canonical exercise names that count as training this goal. " +
        "lastTrained is a human label ('trained today', 'trained 3d ago', 'never trained') derived from attributionHints. " +
        "feasibility.computed is the honest Reach assessment from the same engine the dashboard shows (Today + the goal page): an overall tier, weeksRemaining, and a perTarget[] with requiredRate vs observedRate + verdict per target — plus unratedReason (someday | no-targets | no-data). A log: metric (e.g. MRR) reads unratedReason='no-data' with null requiredRate at 0 logs and only gets an observedRate once it has >=3 logged entries, so a project goal stays honestly unrated until the metric is logged a few times. feasibility.coach is the optional coach override.",
      inputSchema: {
        goalId: z.string().describe("Goal id; use list_goals to discover"),
      },
    },
    async ({ goalId }) =>
      safe(async () => {
        const db = await getDb();
        const goal = await db.goal.findUniqueOrThrow({
          where: { id: goalId },
          omit: { userId: true },
          include: {
            plans: {
              omit: { userId: true },
              where: { active: true },
              orderBy: { createdAt: "desc" },
              take: 1,
              include: {
                revisions: {
                  orderBy: { createdAt: "desc" },
                  take: 10,
                  include: {
                    triggerNote: {
                      omit: { userId: true },
                    },
                  },
                },
              },
            },
          },
        });

        // Surface upcoming per-date overrides so the coach can't accidentally
        // read planJson and miss that a date diverges. Window starts today
        // and extends 60 days — long enough to cover any plan in flight.
        // Each entry lists *which* fields are actively overriding so the
        // coach knows whether to call get_day to see the details.
        const activePlan = goal.plans[0];
        let upcomingOverrides: Array<{
          dateKey: string;
          date: Date;
          overrides: string[];
          workoutTitle: string | null;
        }> = [];
        if (activePlan) {
          const today = startOfDay(new Date());
          const windowEnd = addDays(today, 60);
          const rows = await prisma.planDayOverride.findMany({
            where: {
              planId: activePlan.id,
              date: { gte: today, lte: windowEnd },
            },
            orderBy: { date: "asc" },
          });
          upcomingOverrides = rows.map((o) => {
            const driving: string[] = [];
            if (o.workoutJson != null) driving.push("workoutJson");
            if (o.baselineTestNames != null) driving.push("baselineTestNames");
            if (o.nutritionText != null) driving.push("nutritionText");
            if (o.nutritionPlan != null) driving.push("nutritionPlan");
            if (o.mobilityText != null) driving.push("mobilityText");
            if (o.notes != null) driving.push("notes");
            const workoutTitle =
              o.workoutJson != null && typeof o.workoutJson === "object" && !Array.isArray(o.workoutJson)
                ? ((o.workoutJson as Record<string, unknown>).title as string | undefined) ?? null
                : null;
            return {
              dateKey: toDateKey(o.date),
              date: o.date,
              overrides: driving,
              workoutTitle,
            };
          });
        }

        // Compute feasibility for this goal — read-through, no cache.
        const computed = await computeGoalFeasibility({
          id: goal.id,
          targetDate: goal.targetDate,
          targets: goal.targets,
          kind: goal.kind,
        });
        const coach = parseCoachFeasibilityLocal(goal.coachFeasibility);

        const trainedMap = await lastTrainedForGoals([{ id: goal.id, attributionHints: goal.attributionHints }]);
        const lastTrained = Array.isArray(goal.attributionHints) && (goal.attributionHints as unknown[]).length > 0
          ? relativeTrainedLabel(trainedMap.get(goal.id) ?? null)
          : null;

        return { ...goal, upcomingOverrides, feasibility: { computed, coach }, lastTrained };
      }),
  );

  server.registerTool(
    "get_goal_story",
    {
      title: "Full story bundle for a goal (frozen for achieved, story-so-far for active)",
      description:
        "The retrospective bundle for a single goal — everything needed to look back on it years later and visualize/compare/reflect. " +
        "For an ACHIEVED goal: readiness arc, targets (start→final), baseline arcs, hike arc, and project metric arcs are FROZEN — captured at complete_goal time, never live-recomputed (this is R9: an achieved goal's story never changes after the fact). readinessSeries is null when the goal was completed before this capture existed, or has zero targets — that is NOT an error; if you want the arc for an already-achieved goal, use reopen_goal then complete_goal (with the original completion date) to recapture it, which recomputes XP/badges identically but now also freezes the series. " +
        "For an ACTIVE goal: readinessSeries/targets are the live 'story so far' (same computeReadiness path as compute_readiness), sampled/capped to at most 104 points. " +
        "window {startKey,endKey} is the goal's created→completed (or created→today) span every arc below is clipped to. " +
        "baselineArcs (fitness only): per-test history clipped to window — NOTE Baseline rows have no goalId (they're user-global), so an arc reflects ALL of the user's logged tests for that test name within the goal's window, not just tests explicitly tied to this goal (same semantics readiness itself already uses for baseline:* targets). " +
        "hikeArc (fitness only) and metricArcs (project only, one per log:* target) are goal-scoped and clipped to window. " +
        "timeline is the goal's latest plan's phase breakdown + revision changelog (summary + reasoning, fetched regardless of the plan's active state — an achieved goal's plan is always deactivated) — null when the goal never had a plan. Revisions intentionally omit trigger-note contents (leaky-reads-safe); for full-fidelity note excerpts use the app's /goals page. " +
        "snapshot is the raw frozen GoalCompletionSnapshot for an achieved goal (null while active) if you need fields not otherwise surfaced. " +
        "Use for retrospective evidence-gathering — 'how did I actually get to the summit', comparing two goals' arcs, or answering a reflection question long after completion.",
      inputSchema: {
        goalId: z.string().describe("Goal to tell the story of"),
      },
    },
    async ({ goalId }) =>
      safe(async () => {
        const story = await getGoalStory(goalId);
        if (!story) throw new Error(`Goal not found: ${goalId}`);
        return story;
      }),
  );

  server.registerTool(
    "compute_readiness",
    {
      title: "Compute a goal's readiness score + per-target breakdown",
      description:
        "Live readiness for a goal: an overall 0-100 score, a per-target breakdown (each target's current value, start, and 0..1 progress), " +
        "and the targets with no data yet. " +
        "Score = min(rawScore, ceiling). rawScore = weighted average over ALL targets (untested = 0 progress, full weight in denominator — a target you haven't logged is dragging the score). " +
        "Coverage = { tested, total } showing how many targets have any data. " +
        "Gating: targets with gating:true cap the score at 80 until cleared (progress ≥ 1). " +
        "gates[] lists each gating target with its cleared status; openGateCount is the number still open. " +
        "Compound gates carry a subConditions readout — e.g. the hike prep gate exposes { qualifyingCount, packHikes, above12k } so you can see WHICH sub-condition is still blocking (a full progress bar alone does not clear it). " +
        "ceiling is 80 when any gate is open, 100 when all are cleared. " +
        "Use it to answer 'how ready am I for the goal', 'which gates are still open', or to check if a logged result moved the needle. " +
        "Read-only — never writes. To change targets/weights/gate flags, use update_goal_targets.",
      inputSchema: {
        goalId: z
          .string()
          .optional()
          .describe(
            "Goal id (use list_goals to discover). Omit to default to the focus goal (or the Program's rotation-owning goal when a Program is active).",
          ),
        asOf: DateKeyShape.optional().describe(
          "Compute as of this date (yyyy-mm-dd), end-of-day in the user's timezone. Defaults to today — pass a past date to inspect an earlier point.",
        ),
      },
    },
    async ({ goalId, asOf }) =>
      safe(async () => {
        const db = await getDb();
        // #300: omitted-goalId default via the shared #297 accessor (rotation
        // owner under a Program; legacy focus goal for zero-Program tenants).
        const goal = goalId
          ? await db.goal.findUniqueOrThrow({ where: { id: goalId } })
          : (await getRotationOwnerGoal()).goal;
        if (!goal) {
          throw new Error(
            "No current goal to default to — the active Program has no rotation (or no goal is focused). Pass goalId explicitly (use list_goals to discover ids).",
          );
        }
        const targets = (goal.targets as unknown as GoalTarget[] | null) ?? [];
        const asOfDate = asOf ? parseDateKey(asOf) : new Date();
        if (targets.length === 0) {
          // Spread an empty-targets snapshot so the new fields (coverage, gates,
          // ceiling, rawScore, openGateCount) are always present and consistent.
          const empty = await computeReadiness([], asOfDate, goal.id);
          return {
            goalId: goal.id,
            objective: goal.objective,
            asOf: toDateKey(asOfDate),
            ...empty,
            message: "This goal has no readiness targets. Set them with update_goal_targets.",
          };
        }
        const snap = await computeReadiness(targets, asOfDate, goal.id);
        return { goalId: goal.id, objective: goal.objective, asOf: toDateKey(asOfDate), ...snap };
      }),
  );

  server.registerTool(
    "get_pending_notes",
    {
      title: "Unresolved notes",
      description:
        "Notes (audibles/journals/feedback) that haven't been resolved yet — i.e. resolvedAt IS NULL. The natural input set for a 'review my notes' coaching turn. Resolve a note either by including its id in apply_plan_revision.resolvedNoteIds when the revision addresses it, or by calling acknowledge_notes when no plan change is warranted.",
    },
    async () =>
      safe(async () => {
        const db = await getDb();
        // #300: the rotation plan via getActiveProgram() — snapshot.id IS a
        // Plan id (frozen #277 contract); the legacy isFocus-desc branch
        // inside the seam covers zero-Program tenants. Mirrors
        // getPendingNotesCount (#297).
        const [program, notes] = await Promise.all([
          getActiveProgram(),
          db.note.findMany({
            where: { resolvedAt: null },
            omit: { userId: true },
            orderBy: { date: "desc" },
          }),
        ]);
        return {
          planId: program?.id ?? null,
          notes,
          count: notes.length,
        };
      }),
  );

  server.registerTool(
    "list_promotable_notes",
    {
      title: "Notes that might be standing rules or goals",
      description:
        "Lists feedback-type notes (and optionally standing_rule notes and/or audible+journal aspiration candidates) for review. " +
        "Default (feedback only) covers unpromoted coaching rules → use promote_note to promote to standing_rule. " +
        "includeAspirations=true widens to audible+journal so you can find someday-goal candidates for promote_note_to_goal. " +
        "Overlaps with get_pending_notes for unresolved audibles — this tool's advantage is that it also returns RESOLVED notes (resolvedAt is included so you can filter pending vs folded-in). " +
        "Use on first session after the standing_rule migration, any time the user mentions a rule not yet promoted, or when scanning for aspirations to promote to goals. " +
        "Returns all matching notes sorted newest first. Pure read — no side effects.",
      inputSchema: {
        includeStandingRules: z
          .boolean()
          .default(false)
          .describe(
            "When true, also include notes that are already type='standing_rule' (useful for a freshness audit). Default false.",
          ),
        includeAspirations: z
          .boolean()
          .default(false)
          .describe(
            "When true, also include audible and journal notes — widens the result to aspiration candidates for promote_note_to_goal. Default false.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .default(50)
          .describe("Max notes to return. Default 50."),
      },
    },
    async ({ includeStandingRules, includeAspirations, limit }) =>
      safe(async () => {
        const db = await getDb();
        const types: string[] = ["feedback"];
        if (includeStandingRules) types.push("standing_rule");
        if (includeAspirations) types.push("audible", "journal");
        const notes = await db.note.findMany({
          where: { type: { in: types } },
          orderBy: { date: "desc" },
          take: limit,
          select: {
            id: true,
            body: true,
            type: true,
            date: true,
            targetDate: true,
            resolvedAt: true,
            lastAcknowledgedAt: true,
          },
        });
        return { count: notes.length, notes };
      }),
  );

  server.registerTool(
    "acknowledge_notes",
    {
      title: "Acknowledge notes without revising the plan",
      description:
        "Mark notes resolved when they don't warrant a plan change (pure journals, observations already addressed, etc.). Sets resolvedAt = now and stores the reason. Always propose to the user before calling — same propose-before-apply rule as apply_plan_revision.",
      inputSchema: {
        noteIds: z.array(z.string()).min(1),
        reason: z
          .string()
          .min(1)
          .describe(
            "Why these notes don't need a plan change. Stored on each note as resolvedReason.",
          ),
      },
    },
    async ({ noteIds, reason }) =>
      safe(async () => {
        const db = await getDb();
        const result = await db.note.updateMany({
          where: { id: { in: noteIds }, resolvedAt: null },
          data: { resolvedAt: new Date(), resolvedReason: reason },
        });
        return { resolved: result.count, message: `Resolved ${result.count} note(s)` };
      }),
  );

  server.registerTool(
    "weekly_summary_data",
    {
      title: "Weekly recap / Sunday review data bundle",
      description:
        "Bundle one week's data (workouts, measurements, notes, baselines, hikes, nutrition) for a coaching review or Sunday weekly recap. " +
        "Use when the user asks 'how did this week go', 'summarize last week', or for the standing Sunday review cadence. " +
        "weekOffset=0 is the current week, -1 is last week, -2 the week before, etc.",
      inputSchema: {
        weekOffset: z
          .number()
          .int()
          .min(-26)
          .max(0)
          .default(-1)
          .describe("Negative offset from this week (default -1 = last week)"),
      },
    },
    async ({ weekOffset }) =>
      safe(async () => {
        const db = await getDb();
        const now = new Date();
        const thisMonday = startOfWeekMonday(now);
        const monday = addDays(thisMonday, weekOffset * 7);
        const sunday = endOfWeekSunday(monday);

        const [workouts, measurements, notes, baselines, hikes, nutrition] = await Promise.all([
          db.workout.findMany({
            where: { startedAt: { gte: monday, lte: sunday } },
            omit: { userId: true },
            include: { exercises: { include: { sets: true } } },
            orderBy: { startedAt: "asc" },
          }),
          db.measurement.findMany({
            where: { date: { gte: monday, lte: sunday } },
            omit: { userId: true },
            orderBy: { date: "asc" },
          }),
          db.note.findMany({
            where: { date: { gte: monday, lte: sunday } },
            omit: { userId: true },
            orderBy: { date: "asc" },
          }),
          db.baseline.findMany({
            where: { date: { gte: monday, lte: sunday } },
            omit: { userId: true },
            orderBy: { date: "asc" },
          }),
          db.hike.findMany({
            where: { date: { gte: monday, lte: sunday } },
            omit: { userId: true },
            orderBy: { date: "asc" },
          }),
          db.nutritionLog.findMany({
            where: { date: { gte: monday, lte: sunday } },
            omit: { userId: true },
            orderBy: { date: "asc" },
          }),
        ]);

        // B-4: strip source from nutrition items (rendering payload, not coaching context).
        const nutritionStripped = nutrition.map((n) => ({ ...n, items: stripItemSource(n.items) }));
        return { monday, sunday, weekOffset, workouts, measurements, notes, baselines, hikes, nutrition: nutritionStripped };
      }),
  );

  server.registerTool(
    "compare_dates",
    {
      title: "Two-date snapshot comparison (glance back, forge ahead)",
      description:
        "Side-by-side snapshot of every tracked metric as of two dates — latest-known value ≤ end of each day, NOT what happened on that day. " +
        "Covers per-goal targets + readiness, strength PRs, baseline tests, body/wearable metrics, consistency counters between the dates " +
        "(workouts, hikes, XP/level), and trailing-7-day nutrition averages. Use for 'how far have I come since X', " +
        "'compare today vs program start', 'progress since goal creation'. Dates auto-normalize (swapped if b < a, clamped to today). " +
        "b defaults to today. Goals include both active goals and achieved (completed) goals whose lifetime " +
        "[createdAt, completedAt] overlaps the compared window — marked by status:'achieved' and a completedDateKey. " +
        "Useful for retrospectives: compare_dates(createdAt of the goal → its completedAt) to see the full journey.",
      inputSchema: {
        a: DateKeyShape.describe("Earlier date, yyyy-mm-dd"),
        b: DateKeyShape.optional().describe("Later date, yyyy-mm-dd; defaults to today"),
      },
    },
    async ({ a, b }) =>
      safe(() => computeComparison(a, b ?? toDateKey(new Date()))),
  );

  server.registerTool(
    "get_baseline_schedule",
    {
      title: "Baseline test schedule — what's due, overdue, upcoming",
      description:
        "Every scheduled baseline test for the active plan with per-checkpoint status: initial collection (week 1) and each retest week. " +
        "Use to answer 'what fitness tests are due', 'what baselines are overdue', 'when's the next retest', or to plan a baseline-collection day. " +
        "Includes overdue/due flags so the coach can call out missed tests before they drift. " +
        "Returns the empty shape when no rotation plan is active — the focus goal has no active plan (or, under a Program, the Program owns no rotation plan); set a targetDate on a someday goal to scaffold its plan first.",
    },
    async () => safe(() => getBaselineSchedule()),
  );

  server.registerTool(
    "get_baseline_history",
    {
      title: "Baseline / fitness test trend over time",
      description:
        "Every recorded result for one named baseline test (initial + every retest), oldest first. " +
        "Use to see the trend / progression / progress on a specific test ('how has my 1.5-mile run improved', 'pull-up max over time'). " +
        "For PRs on regular exercises (not baseline tests), use get_exercise_history.",
      inputSchema: { testName: z.string() },
    },
    async ({ testName }) => safe(() => getBaselineHistory(testName)),
  );

  server.registerTool(
    "get_records_summary",
    {
      title: "All-time PRs / personal records / max lifts summary",
      description:
        "Every exercise's personal record (PR) — best 1RM, max reps, longest duration — plus a summary row for each baseline test. " +
        "Use to answer 'what are my PRs', 'what's my best ever for X', 'max lift on bench/squat/deadlift', or to anchor a coaching turn in lifetime bests. " +
        "For the trend of one exercise (not just the peak), use get_exercise_history.",
    },
    async () =>
      safe(async () => {
        const [exercises, baselines] = await Promise.all([
          getExerciseSummaries(),
          getBaselineSummaries(),
        ]);
        return { exercises, baselines };
      }),
  );

  server.registerTool(
    "list_open_items",
    {
      title: "List unresolved open items (action threads)",
      description:
        "All unresolved open items — structured action threads, decisions, or reminders created via log_open_item. " +
        "Returns them sorted by targetDate (soonest first, nulls last) with an overdue flag. " +
        "Use this (NOT recent_history) to surface pending decisions and in-flight threads across coaching sessions. " +
        "To create an open item use log_open_item; to resolve one use resolve_open_item. " +
        "Surfaced in get_session_brief.openItems — call this for a live standalone view.",
    },
    async () =>
      safe(async () => {
        const openItems = await fetchOpenItems();
        return { count: openItems.length, openItems };
      }),
  );

  server.registerTool(
    "get_latest_review",
    {
      title: "Get the most recent weekly review",
      description:
        "The most recent review note (type:'review') as a discrete object with body, date, and weekOf. " +
        "Returns null when no review has been logged yet. " +
        "Use this (NOT recent_history) to surface the most recent Sunday recap in a coaching session. " +
        "To log a review use log_review. " +
        "Surfaced in get_session_brief.latestReview — call this for a standalone latest review.",
    },
    async () =>
      safe(async () => {
        const db = await getDb();
        const note = await db.note.findFirst({
          where: { type: "review" },
          orderBy: { date: "desc" },
          select: { id: true, body: true, date: true, targetDate: true },
        });
        if (!note) return { review: null };
        return {
          review: {
            body: note.body,
            date: toDateKey(note.date),
            weekOf: note.targetDate ? toDateKey(note.targetDate) : null,
          },
        };
      }),
  );

  server.registerTool(
    "get_session_brief",
    {
      title: "Cold-start coaching catch-up (one call)",
      description:
        "One-call cold-start catch-up for a NEW coaching conversation — today's date, the current goal (the focus goal, or the Program's rotation-owning goal when a Program is active) + days-to-go, " +
        "current plan week/phase, the last ~5 sessions (workouts + hikes blended newest-first), weight trend, " +
        "standing-rule HEADERS (NOT bodies; call get_today_plan for full bodies + today's prescription), " +
        "the latest review (body truncated to 400 chars + truncated:true; full text via get_latest_review), " +
        "unresolved open items, any scheduling conflicts for the current rotation week " +
        "(currentWeekConflicts — long-effort phantom + retest-on-hike collisions + cross-goal conflict kinds: " +
        "event-on-hard-day, key-events-same-week, event-near-long-effort), " +
        "and slim stackRarity {tier, baseTier, loadBump}. " +
        "PROGRAM BLOCK (when the user has an active Program — null otherwise): `program` {name, status, memberGoalCount, memberGoals[], rotationOwnerObjective (which member goal's plan drives today's rotation, null when no rotation), scheduledItemsToday (compact cross-goal item list: goalId/goalObjective/type/title/status)} — so session-start context is never blind to non-fitness member-goal work. " +
        "otherActiveGoals: non-focus active goals with their next event in a 30-day window; isSomeday:true when targetDate is null. " +
        "Call this after get_today_plan in a fresh FITNESS chat — it is the rich second call that delivers history, weight trend, standing-rule headers, latest review, open items, week conflicts, and rarity stack; equivalent routing signal to get_today_plan for fitness session context. See COACH_INSTRUCTIONS for the full two-call session-start sequence. " +
        "For today's full workout/nutrition/baselines use get_today_plan; " +
        "for a wide activity lookback use recent_history; " +
        "for all-time PRs use get_records_summary; " +
        "for full stack Reach math use get_rarity; " +
        "for per-day conflict detail use get_week.",
    },
    async () =>
      safe(async () => {
        const db = await getDb();
        const now = new Date();
        const MS_PER_DAY = 1000 * 60 * 60 * 24;
        const cutoff30 = addDays(startOfDay(now), -31);

        // Parallel fetch everything — resolveDay + getActiveProgram both call
        // getActiveProgram internally but since they're separate awaits the
        // overhead is one extra DB round-trip (acceptable for a cold-start tool).
        const thirtyDayEnd = addDays(startOfDay(now), 30);
        const [
          resolved,
          program,
          briefOwnerResolution,
          standingRules,
          recentWorkouts,
          recentHikes,
          latestReviewNote,
          openItems,
          measurements,
          otherGoalsResult,
          stackRarityResult,
        ] = await Promise.all([
          resolveDay(now),
          getActiveProgram(),
          // #300: the session's default goal via the shared #297 accessor
          // (rotation owner under a Program; legacy focus goal for
          // zero-Program tenants; null when a Program has no rotation).
          getRotationOwnerGoal(),
          // ASC puts NULL first (Postgres default) → never-acknowledged rules surface
          // first in the brief. Intentional: stale rules are the ones the coach is most
          // at risk of forgetting. get_today_plan uses desc/nulls-last (freshest first)
          // because it's a per-turn surface, not a cold-start orientation.
          db.note.findMany({
            where: { type: "standing_rule", resolvedAt: null },
            orderBy: { lastAcknowledgedAt: "asc" },
            select: { id: true, body: true, lastAcknowledgedAt: true },
          }),
          db.workout.findMany({
            where: { status: "completed", startedAt: { lte: now } },
            orderBy: { startedAt: "desc" },
            take: 5,
            select: {
              id: true,
              startedAt: true,
              title: true,
              notes: true,
              exercises: { select: { name: true }, take: 3 },
            },
          }),
          db.hike.findMany({
            where: { status: "completed", date: { lte: endOfDay(now) } },
            orderBy: { date: "desc" },
            take: 5,
            select: { id: true, date: true, route: true, distanceMi: true, elevationFt: true, durationMin: true },
          }),
          db.note.findFirst({
            where: { type: "review" },
            orderBy: { date: "desc" },
            select: { id: true, body: true, date: true, targetDate: true },
          }),
          fetchOpenItems(),
          db.measurement.findMany({
            where: { date: { gte: cutoff30 }, weightLb: { not: null } },
            orderBy: { date: "asc" },
            select: { date: true, weightLb: true },
          }),
          // 30-day window for other active goals' next events.
          getGoalEventsResult({ start: now, end: thirtyDayEnd }),
          // Slim stack rarity for cold-start orientation (acceptable cold-start cost).
          computeStackRarity({ now }),
        ]);

        // --- goal ---
        const activeGoal = briefOwnerResolution.goal;
        let goal: {
          id: string;
          objective: string;
          targetDate: string | null;
          daysToGo: number | null;
          kind: string | null;
        } | null = null;
        if (activeGoal) {
          const daysToGo = activeGoal.targetDate
            ? Math.round(
                (startOfDay(activeGoal.targetDate).getTime() - startOfDay(now).getTime()) /
                  MS_PER_DAY,
              )
            : null;
          goal = {
            id: activeGoal.id,
            objective: activeGoal.objective,
            targetDate: activeGoal.targetDate ? toDateKey(activeGoal.targetDate) : null,
            daysToGo,
            kind: activeGoal.kind,
          };
        }

        // --- plan ---
        let plan: {
          name: string;
          week: number;
          totalWeeks: number;
          phase: { index: number; name: string } | null;
        } | null = null;
        if (resolved.isInPlan && program && resolved.weekIndex !== null) {
          const weekIndex = resolved.weekIndex;
          const matchedPhase = program.template.phases?.find(
            (p) => Array.isArray(p?.weeks) && p.weeks.includes(weekIndex),
          );
          plan = {
            name: program.name,
            week: weekIndex,
            totalWeeks: program.template.totalWeeks,
            phase: matchedPhase
              ? { index: matchedPhase.index, name: matchedPhase.name }
              : null,
          };
        }

        // --- recentSessions: blend workouts + hikes, newest-first, take 5 ---
        type Session = { date: string; kind: "workout" | "hike"; title: string; summary: string };
        const sessions: Session[] = [
          ...recentWorkouts.map((w) => ({
            date: toDateKey(w.startedAt),
            kind: "workout" as const,
            title: w.title ?? "Workout",
            summary:
              w.exercises.length > 0
                ? w.exercises
                    .slice(0, 3)
                    .map((e) => e.name)
                    .join(", ") + (w.exercises.length > 3 ? ` +${w.exercises.length - 3} more` : "")
                : w.notes ?? "",
          })),
          ...recentHikes.map((h) => ({
            date: toDateKey(h.date),
            kind: "hike" as const,
            title: h.route,
            summary: `${h.distanceMi} mi, ${h.elevationFt} ft gain, ${h.durationMin} min`,
          })),
        ]
          .sort((a, b) => b.date.localeCompare(a.date))
          .slice(0, 5);

        // --- weightTrend ---
        const latest = measurements.at(-1) ?? null;
        const target7d = addDays(startOfDay(now), -7);
        const target30d = addDays(startOfDay(now), -30);

        function nearestMeasurement(
          mList: { date: Date; weightLb: number | null }[],
          target: Date,
        ): { date: Date; weightLb: number } | null {
          let best: { date: Date; weightLb: number } | null = null;
          let bestDist = Infinity;
          for (const m of mList) {
            if (m.weightLb === null) continue;
            const weightLb = m.weightLb;
            const dist = Math.abs(m.date.getTime() - target.getTime());
            if (dist < bestDist) { best = { date: m.date, weightLb }; bestDist = dist; }
          }
          return best;
        }

        const m7d = nearestMeasurement(measurements, target7d);
        const m30d = nearestMeasurement(measurements, target30d);
        const weightTrend = {
          latest: latest
            ? { date: toDateKey(latest.date), weightLb: latest.weightLb }
            : null,
          delta7d:
            m7d && latest && latest.weightLb !== null
              ? Math.round((latest.weightLb - m7d.weightLb) * 10) / 10
              : null,
          delta30d:
            m30d && latest && latest.weightLb !== null
              ? Math.round((latest.weightLb - m30d.weightLb) * 10) / 10
              : null,
        };

        // --- standingRules (headers, NOT bodies) ---
        const standingRulesOut = standingRules.map((r) => ({
          id: r.id,
          header: noteHeader(r.body),
          lastAcknowledgedAt: r.lastAcknowledgedAt?.toISOString() ?? null,
        }));

        // --- latestReview (body truncated to 400 chars; full text via get_latest_review) ---
        const REVIEW_BODY_LIMIT = 400;
        const latestReview = latestReviewNote
          ? {
              id: latestReviewNote.id,
              body: latestReviewNote.body.length > REVIEW_BODY_LIMIT
                ? latestReviewNote.body.slice(0, REVIEW_BODY_LIMIT)
                : latestReviewNote.body,
              truncated: latestReviewNote.body.length > REVIEW_BODY_LIMIT,
              date: toDateKey(latestReviewNote.date),
              weekOf: latestReviewNote.targetDate
                ? toDateKey(latestReviewNote.targetDate)
                : null,
              note: latestReviewNote.body.length > REVIEW_BODY_LIMIT
                ? "Body truncated to 400 chars — full text via get_latest_review"
                : undefined,
            }
          : null;

        // --- otherActiveGoals (30-day next-event window) ---
        // Non-focus active goals with their soonest event in the 30-day window.
        // The otherGoalsMeta is derived from the same getGoalEventsResult query
        // (no extra DB round-trip). nextEvent = first event per non-focus goal.
        const otherActiveGoals = otherGoalsResult.otherGoalsMeta.map((meta) => {
          const nextEvent =
            otherGoalsResult.events
              .filter((e) => e.goalId === meta.id)
              .sort((a, b) => a.dateKey.localeCompare(b.dateKey))[0] ?? null;
          const daysToGo = meta.targetDate
            ? Math.round(
                (startOfDay(meta.targetDate).getTime() - startOfDay(now).getTime()) / MS_PER_DAY,
              )
            : null;
          return {
            id: meta.id,
            objective: meta.objective,
            targetDate: meta.targetDate ? toDateKey(meta.targetDate) : null,
            isSomeday: meta.targetDate === null,
            daysToGo,
            nextEvent: nextEvent
              ? { dateKey: nextEvent.dateKey, type: nextEvent.type, label: nextEvent.label }
              : null,
          };
        });

        // --- currentWeekConflicts ---
        // Compact WeekConflict[] for the current rotation week. Merges same-goal
        // conflicts (long-effort phantom + retest-on-hike) with cross-goal conflicts
        // (event-on-hard-day, key-events-same-week, event-near-long-effort).
        // CRIT-4: filter the 30-day events to the current rotation week's dateKeys
        // before calling computeCrossGoalConflicts — avoids false cross-week hits.
        const sameGoalWeekConflicts: WeekConflict[] =
          program && resolved.isInPlan && resolved.weekIndex !== null
            ? await weekConflicts(program, resolved.weekIndex)
            : [];

        const weekCgConflicts: WeekConflict[] = (() => {
          if (!program || !resolved.isInPlan || resolved.weekIndex === null) return [];
          const weekStart = addDays(startOfDay(program.startedOn), (resolved.weekIndex - 1) * 7);
          const weekEnd = addDays(weekStart, 6);
          const weekStartDk = toDateKey(weekStart);
          const weekEndDk = toDateKey(weekEnd);
          const weekEvents = otherGoalsResult.events.filter(
            (e) => e.dateKey >= weekStartDk && e.dateKey <= weekEndDk,
          );
          if (weekEvents.length === 0) return [];
          return computeCrossGoalConflicts({
            events: weekEvents,
            focusGoalId: otherGoalsResult.focusGoalId,
            focusProgram: program,
            plannedHikeDateKeys: [],
            range: { start: weekStart, end: weekEnd },
          });
        })();

        const currentWeekConflicts: WeekConflict[] = [...sameGoalWeekConflicts, ...weekCgConflicts];

        // Slim stack rarity for cold-start orientation
        const stackRarity = {
          tier: stackRarityResult.tier,
          baseTier: stackRarityResult.baseTier,
          loadBump: stackRarityResult.loadBump,
        };

        // --- #284: compact Program-membership block — derived entirely from
        // resolveDay's #282 fields (program/goalMarks/scheduledItemsToday), so
        // this adds ZERO extra queries to the cold-start call. rotationOwner =
        // the member goal whose goalMarks carry the "rotation" claim (the
        // goal whose plan drives today's prescription); null when the Program
        // has no rotation today. null program = no active Program.
        const programBrief = resolved.program
          ? {
              name: resolved.program.name,
              status: resolved.program.status,
              memberGoalCount: resolved.program.memberGoals.length,
              memberGoals: resolved.program.memberGoals,
              rotationOwnerObjective:
                resolved.goalMarks.find((m) => m.claims.includes("rotation"))?.objective ?? null,
              scheduledItemsToday: resolved.scheduledItemsToday.map((it) => ({
                goalId: it.goalId,
                goalObjective: it.goalObjective,
                type: it.type,
                title: it.title,
                status: it.status,
              })),
            }
          : null;

        return {
          today: toDateKey(now),
          goal,
          plan,
          program: programBrief,
          recentSessions: sessions,
          weightTrend,
          standingRules: standingRulesOut,
          latestReview,
          openItems,
          otherActiveGoals,
          currentWeekConflicts,
          stackRarity,
          ...(goal === null
            ? { message: "No goals set up yet — create your first goal to get a daily plan, session briefs, and progress tracking." }
            : {}),
        };
      }),
  );

  server.registerTool(
    "get_exercise_history",
    {
      title: "Exercise progress / trend over time (best set per session)",
      description:
        "Best-set-per-session over time for one specific exercise — shows progression / trend / progress on that lift or movement. " +
        "Use for questions like 'how has my push-up max changed', 'bench press over the last month', 'am I progressing on RDLs'. " +
        "For all-time peaks (just the PR row), use get_records_summary instead.",
      inputSchema: {
        name: z.string(),
      },
    },
    async ({ name }) => safe(() => getExerciseHistory(name)),
  );

  server.registerTool(
    "get_nutrition_history",
    {
      title: "Logged meals / nutrition over a date window (compact, grouped by day)",
      description:
        "Every logged meal (NutritionLog) over the last N days, grouped by day with per-day macro totals. " +
        "Use this for ANY question about what the user has actually eaten — 'my nutrition this week', 'meals over the last month', 'how has my protein been'. " +
        "Prefer this over recent_history for nutrition questions: recent_history bundles workouts + every other log type and can be large enough that the client truncates it and drops the trailing nutrition. This tool is nutrition-only and stays compact. " +
        "Default look-back 14 days (max 180). Optional mealType filter. Days are newest-first.",
      inputSchema: {
        days: z
          .number()
          .int()
          .min(1)
          .max(180)
          .default(14)
          .describe("Look-back window in days (default 14, max 180)"),
        mealType: z
          .enum(["preworkout", "postworkout", "breakfast", "lunch", "dinner", "snack"])
          .optional()
          .describe("Optional: restrict to a single meal slot"),
      },
    },
    async ({ days, mealType }) =>
      safe(async () => {
        const db = await getDb();
        const since = startOfDay(addDays(new Date(), -days));
        const rows = await db.nutritionLog.findMany({
          where: { date: { gte: since }, ...(mealType ? { mealType } : {}) },
          orderBy: { date: "desc" },
          select: {
            date: true,
            mealType: true,
            items: true,
            notes: true,
            calories: true,
            proteinG: true,
            carbsG: true,
            fatG: true,
            fiberG: true,
            sodiumMg: true,
          },
        });

        const MACROS = ["calories", "proteinG", "carbsG", "fatG", "fiberG", "sodiumMg"] as const;
        type MacroKey = (typeof MACROS)[number];
        // Group by USER_TZ date key (a 00:30Z meal is the prior evening in MT —
        // toDateKey buckets it on the correct local day, never raw UTC date).
        const byDayMap = new Map<
          string,
          { dateKey: string; totals: Partial<Record<MacroKey, number>>; meals: Array<Record<string, unknown>> }
        >();

        for (const r of rows) {
          const key = toDateKey(r.date);
          let day = byDayMap.get(key);
          if (!day) {
            day = { dateKey: key, totals: {}, meals: [] };
            byDayMap.set(key, day);
          }
          day.meals.push({
            mealType: r.mealType,
            // B-4: strip source — amount/unit preserved for coach context; perBasis/portions not needed.
            items: stripItemSource(r.items),
            notes: r.notes,
            calories: r.calories,
            proteinG: r.proteinG,
            carbsG: r.carbsG,
            fatG: r.fatG,
            fiberG: r.fiberG,
            sodiumMg: r.sodiumMg,
          });
          for (const m of MACROS) {
            const v = r[m];
            if (typeof v === "number") day.totals[m] = (day.totals[m] ?? 0) + v;
          }
        }

        // Map preserves insertion order; rows are date-desc, so byDay is newest-first.
        const byDay = Array.from(byDayMap.values());

        // frequentFoods — top-5 by usageCount for coach macro estimates.
        // E-1: rerouted from prisma.foodLibrary (global sort) to getDb().foodUsage
        // (per-user sort) so each user sees their own top-5, not a global ranking.
        // getDb() returns the ALS-scoped client (runWithUser wraps handleRequest in
        // route.ts:53) — no extra getCurrentUserId() call needed.
        // Independent try/catch: FoodUsage failure degrades to [] without
        // breaking nutrition history (migration may not be applied yet, or
        // the table may have a transient query error).
        let frequentFoods: Array<{
          name: string;
          brand: string | null;
          servingSize: string | null;
          basis: string;
          perServing: {
            calories: number | null;
            proteinG: number | null;
            carbsG: number | null;
            fatG: number | null;
            fiberG: number | null;
            sodiumMg: number | null;
          };
        }> = [];
        try {
          const db = await getDb(); // ALS-scoped to token owner in MCP context
          const usageRows = await db.foodUsage.findMany({
            orderBy: [{ usageCount: "desc" }, { lastUsedAt: "desc" }],
            take: 5,
            include: { food: true },
          });
          frequentFoods = usageRows.map((u) => ({
            name: u.food.name,
            brand: u.food.brand,
            servingSize: u.food.servingSize,
            basis: u.food.basis,
            perServing: {
              calories: u.food.calories,
              proteinG: u.food.proteinG,
              carbsG: u.food.carbsG,
              fatG: u.food.fatG,
              fiberG: u.food.fiberG,
              sodiumMg: u.food.sodiumMg,
            },
          }));
        } catch {
          // FoodUsage migration not yet applied, or query error.
          // Return empty array; byDay data is unaffected.
        }

        return {
          since,
          days,
          mealType: mealType ?? null,
          entryCount: rows.length,
          frequentFoods,
          byDay,
        };
      }),
  );

  server.registerTool(
    "list_saved_meals",
    {
      title: "List the user's saved meals (reusable meal templates)",
      description:
        "Every SavedMeal for the current user — id, name, items, macros, defaultServings — sorted by name. " +
        "Use this to find the savedMealId for log_nutrition(savedMealId, servings), to check whether a name already exists before save_meal (save_meal upserts by name), " +
        "or to answer 'what meals do I have saved'. The stored items/macros describe defaultServings worth of the meal. " +
        "Items may be food-linked bundle rows (foodId/amount/unit/itemMacros + a save-time source snapshot) that expand with per-item fidelity at log time; users can also create these from the web composer's 'Save as meal'.",
    },
    async () =>
      safe(async () => {
        const db = await getDb();
        const savedMeals = await db.savedMeal.findMany({
          omit: { userId: true },
          orderBy: { name: "asc" },
        });
        return { count: savedMeals.length, savedMeals };
      }),
  );

  server.registerTool(
    "find_exercise_in_plan",
    {
      title: "Where + when is this exercise prescribed? (override-aware lookup)",
      description:
        "Walk the next N days (default 14) and return every date where the named exercise is prescribed, with its FULLY RESOLVED prescription — template-or-override. " +
        "Answers: 'what's Hollow Body Hold prescribed at this week', 'when's the next Push-up day', 'is the bumped RDL weight applied to upcoming sessions'. " +
        "Use this instead of reading planJson directly — planJson is the rotation template and silently misses per-date overrides. " +
        "Match is case-insensitive substring on exercise name. Each occurrence includes the source (template vs override), the parent block, and the prescription fields (sets, reps, durationSec, weightHint, notes).",
      inputSchema: {
        exerciseName: z
          .string()
          .min(1)
          .describe("Case-insensitive substring; e.g. 'hollow', 'pull-up', 'RDL'"),
        windowDays: z
          .number()
          .int()
          .min(1)
          .max(90)
          .default(14)
          .describe("How many days forward to scan, starting at fromDate. Default 14, max 90."),
        fromDate: DateKeyShape.optional().describe(
          "Start of the window (yyyy-mm-dd). Default = today in the user's local TZ.",
        ),
      },
    },
    async ({ exerciseName, windowDays, fromDate }) =>
      safe(async () => {
        const start = fromDate ? startOfDay(parseDateKey(fromDate)) : startOfDay(new Date());
        const needle = exerciseName.toLowerCase();
        const occurrences: Array<{
          date: Date;
          dateKey: string;
          source: "template" | "override";
          blockTitle: string | null;
          blockType: string | null;
          exercise: Record<string, unknown>;
        }> = [];

        for (let i = 0; i < windowDays; i++) {
          const day = addDays(start, i);
          const resolved = await resolveDay(day);
          // Full prescription regardless of deferral (a deferred exercise is still
          // "in the plan" on that date) — activeWorkout ?? deferredWorkout.
          const tmpl = resolved.activeWorkout ?? resolved.deferredWorkout;
          if (!tmpl || !Array.isArray(tmpl.blocks)) continue;
          for (const block of tmpl.blocks) {
            for (const ex of block.exercises ?? []) {
              if (typeof ex.name === "string" && ex.name.toLowerCase().includes(needle)) {
                occurrences.push({
                  date: resolved.date,
                  dateKey: resolved.dateKey,
                  source: resolved.isOverride ? "override" : "template",
                  blockTitle: (block as { label?: string }).label ?? null,
                  blockType: (block as { type?: string }).type ?? null,
                  exercise: ex as unknown as Record<string, unknown>,
                });
              }
            }
          }
        }

        return {
          exerciseName,
          fromDate: toDateKey(start),
          windowDays,
          occurrenceCount: occurrences.length,
          occurrences,
        };
      }),
  );

  server.registerTool(
    "list_planned_hikes",
    {
      title: "List planned / scheduled / upcoming hikes (to review, move, or reschedule)",
      description:
        "Return every Hike row with status='planned' — the upcoming hikes on the calendar (the faded boot icons): training hikes, a summit-goal build-up, backpacking trips. " +
        "This is THE tool to call when you need to see or move planned hikes — 'what hikes are scheduled', 'list all planned hikes', 'which Saturdays have a hike between now and date X', 'reschedule/shift the planned hikes'. " +
        "Do NOT poll get_day per Saturday and do NOT read planJson — planned hikes are Hike rows, returned here directly with their ids so you can then finalize (log_hike.replacesPlannedHikeId), delete (delete_hike), or reschedule them. " +
        "Each hike includes goalId (which goal it trains) and goalObjective; null goalId means the hike is attributed to the focus goal at read time. " +
        "Defaults to all future planned hikes (today onward); pass from/to (yyyy-mm-dd) to bound the window, or includePast=true to also surface stale/overdue planned rows. " +
        "Note: one-off special days inserted as day OVERRIDES (races, vacation, sick swaps) are not Hike rows — those show up in get_goal.upcomingOverrides instead.",
      inputSchema: {
        from: z
          .string()
          .optional()
          .describe("yyyy-mm-dd lower bound (inclusive). Default = today (USER_TZ)."),
        to: z
          .string()
          .optional()
          .describe("yyyy-mm-dd upper bound (inclusive). Default = no upper bound (all future)."),
        includePast: z
          .boolean()
          .optional()
          .describe("Also include planned hikes dated before the lower bound (default false) — useful to catch overdue/stale planned rows."),
      },
    },
    async ({ from, to, includePast }) =>
      safe(async () => {
        const db = await getDb();
        const lower = from ? parseDateInput(from) : startOfDay(new Date());
        const dateFilter: { gte?: Date; lte?: Date } = {};
        if (!includePast) dateFilter.gte = lower;
        if (to) dateFilter.lte = endOfDay(parseDateInput(to));
        const rows = await db.hike.findMany({
          where: {
            status: "planned",
            ...(dateFilter.gte || dateFilter.lte ? { date: dateFilter } : {}),
          },
          orderBy: { date: "asc" },
          select: {
            id: true,
            date: true,
            route: true,
            distanceMi: true,
            elevationFt: true,
            packWeightLb: true,
            durationMin: true,
            notes: true,
            goalId: true,
          },
        });

        // Batch-fetch goal objectives for non-null goalIds (at most 1 extra query).
        const goalIds = [...new Set(rows.map((h) => h.goalId).filter((id): id is string => id !== null))];
        const goalsById: Record<string, string> =
          goalIds.length > 0
            ? Object.fromEntries(
                (
                  await db.goal.findMany({
                    where: { id: { in: goalIds } },
                    select: { id: true, objective: true },
                  })
                ).map((g) => [g.id, g.objective]),
              )
            : {};

        return {
          count: rows.length,
          hikes: rows.map((h) => ({
            id: h.id,
            date: toDateKey(h.date),
            route: h.route,
            distanceMi: h.distanceMi,
            elevationFt: h.elevationFt,
            packWeightLb: h.packWeightLb,
            durationMin: h.durationMin,
            notes: h.notes,
            // goalId null = attributed to focus goal at read time
            goalId: h.goalId ?? null,
            goalObjective: h.goalId ? (goalsById[h.goalId] ?? null) : "focus goal (attribution at read time)",
          })),
          message:
            rows.length === 0
              ? "No planned hikes in range."
              : `${rows.length} planned hike${rows.length === 1 ? "" : "s"}.`,
        };
      }),
  );

  server.registerTool(
    "lint_plan",
    {
      title: "Lint the active plan for scheduling / data-integrity problems",
      description:
        "Run structural + data-integrity checks over the active plan and surface findings before they bite. " +
        "Call this when reviewing a long plan, before proposing a revision, or when something on the calendar looks off. " +
        "Checks: unanchored retests (a retest with no initial collected), retest/initial weeks past the plan horizon, a retest at or before its initial week, phase weeks that don't tile 1..totalWeeks, " +
        "metadata drift (Plan.weeks/endsOn or Goal.targetDate out of sync with the template), " +
        "phantom baseline values (≤0, excluding signed metrics like Toe Touch Reach), day overrides outside the plan range, duplicate planned hikes on a date, " +
        "orphaned-hike-override (a hike-flavored day override with no Hike row on that date — a phantom hike left by a removed/rescheduled hike), " +
        "hike-outside-plan (planned hike before startedOn or past plan window), " +
        "multiple-hikes-one-week (>1 planned hike per rotation week — informational), " +
        "pre-hike-leg-load (hike the day after a lower/lower-power rotation day), and " +
        "retest-on-hike-day (baseline retest due on a date with a planned hike). " +
        "Each finding has severity 'error' (structural invariant broken — apply_plan_revision will refuse), " +
        "'warning' (worth fixing, non-blocking), or 'info' (advisory — may be intentional). " +
        "Intentional findings acknowledged via acknowledge_lint_finding move to the `suppressed` list instead of cluttering active findings. " +
        "Read-only — fix via apply_plan_revision (template), update_plan_metadata (drift), " +
        "update_baseline/delete_baseline (phantoms), delete_hike (dup hikes), or apply_day_override (hike conflicts). " +
        "To suppress a deliberate exception: acknowledge_lint_finding. To undo: clear_lint_acknowledgement.",
      inputSchema: {},
    },
    async () =>
      safe(async () => {
        const { planId, findings } = await lintActivePlan();
        if (planId === null) {
          return { ok: true, findings: [], suppressed: [], counts: { errors: 0, warnings: 0, info: 0, suppressed: 0 }, message: "No active plan to lint." };
        }
        const active     = findings.filter((f) => !f.suppressed);
        const suppressed = findings.filter((f) => f.suppressed);
        const errors     = active.filter((f) => f.severity === "error");
        const warnings   = active.filter((f) => f.severity === "warning");
        // D-2: "info" severity added for advisory findings (multiple-hikes-one-week, etc.)
        const infos      = active.filter((f) => f.severity === "info");
        return {
          ok: errors.length === 0,
          planId,
          findings: active,
          suppressed,
          counts: {
            errors: errors.length,
            warnings: warnings.length,
            info: infos.length,
            suppressed: suppressed.length,
          },
          message:
            active.length === 0 && suppressed.length === 0
              ? "Plan is clean — no lint findings."
              : active.length === 0
                ? `Plan is clean — ${suppressed.length} acknowledged finding${suppressed.length === 1 ? "" : "s"} suppressed.`
                : [
                    errors.length > 0 ? `${errors.length} error${errors.length === 1 ? "" : "s"}` : "",
                    warnings.length > 0 ? `${warnings.length} warning${warnings.length === 1 ? "" : "s"}` : "",
                    infos.length > 0 ? `${infos.length} info` : "",
                    suppressed.length > 0 ? `${suppressed.length} suppressed` : "",
                  ]
                    .filter(Boolean)
                    .join(", ") + ".",
        };
      }),
  );

  server.registerTool(
    "export_workout",
    {
      title: "Export / share / copy / print a logged workout",
      description:
        "Format a stored workout for sharing or copying — Strong-app txt, Markdown, plain text, or JSON. " +
        "Use when the user asks to share, copy, print, or export a workout, or wants a paste-friendly summary. " +
        "Default 'strong' format round-trips the import — paste it back into Strong or log_workout and you get the same session. " +
        "'json' and 'markdown'/'plain' formats also surface each exercise's and set's real id (json: exercises[].id/sets[].id fields; markdown/plain: an inline '[id: ...]' marker) plus set-level rpe/notes — " +
        "use those ids with update_workout_exercise, update_workout_set, or workout_ops. " +
        "'strong' format omits ids/rpe/set-notes to stay byte-identical with the importable Strong txt shape.",
      inputSchema: {
        workoutId: z.string(),
        format: z.enum(["strong", "markdown", "plain", "json"]).default("strong"),
      },
    },
    async ({ workoutId, format }) =>
      safe(async () => {
        const db = await getDb();
        const w = await db.workout.findUniqueOrThrow({
          where: { id: workoutId },
          include: {
            exercises: {
              orderBy: { orderIndex: "asc" },
              include: { sets: { orderBy: { setIndex: "asc" } } },
            },
          },
        });
        const text = formatWorkout(toFormattableWorkout(w), format as ExportFormat);
        return { workoutId, format, text };
      }),
  );

  // ── get_game_state ──────────────────────────────────────────────────────────
  server.registerTool(
    "get_game_state",
    {
      title: "Get RPG character state",
      description:
        "Returns the derived game state: overall level + XP, per-attribute levels and progress, " +
        "plan-adherence streak, last 10 unlocked badges, 20 recent XP events, and today's quest " +
        "projection (projected vs earned XP). Recomputed from full history on every call — " +
        "fully retroactive. Use to give progress feedback, identify which stat to target, frame " +
        "today's quest, or check whether a bonus landed.",
    },
    async () =>
      safe(async () => {
        const [state, stack] = await Promise.all([computeGameState(), computeStackRarity()]);
        if (!state.goalKind) {
          return { goalKind: null, message: "No active program" };
        }
        const unlockedBadges = state.badges.filter((b) => b.dateKey !== null);
        return {
          goalKind: state.goalKind,
          level: state.level,
          xp: state.xp,
          xpIntoLevel: state.xpIntoLevel,
          xpToNext: state.xpToNext,
          attributes: state.attributes.map((a) => ({
            id: a.id,
            label: a.label,
            level: a.level,
            xp: a.xp,
            intoLevel: a.xpIntoLevel,
            toNext: a.xpToNext,
          })),
          streak: state.streak,
          badges: unlockedBadges.slice(-10).map((b) => ({
            id: b.def.id,
            name: b.def.name,
            dateKey: b.dateKey,
          })),
          lockedBadgeCount: state.badges.filter((b) => b.dateKey === null).length,
          recentEvents: state.recentEvents.slice(0, 20),
          questToday: state.questToday
            ? {
                projectedXp: state.questToday.projectedXp,
                earnedXp: state.questToday.earnedXp,
                complete: state.questToday.complete,
                bonusHints: state.questToday.bonusHints,
              }
            : null,
          stackRarity: {
            tier: stack.tier,
            baseTier: stack.baseTier,
            loadBump: stack.loadBump,
            perGoal: stack.perGoal.map((pg) => ({
              goalId: pg.goalId,
              objective: pg.objective,
              effectiveTier: pg.effectiveTier,
            })),
          },
        };
      }),
  );

  // ── get_body_metrics ─────────────────────────────────────────────────────────
  server.registerTool(
    "get_body_metrics",
    {
      title: "Latest body metrics summary",
      description:
        "Returns the latest recorded value for every body-metric key, with registry label/units/direction and row counts. " +
        "Covers all registered keys (rhr, sleep_score, spo2, vo2max, hrv) plus any ad-hoc keys the user has logged. " +
        "Use to get a snapshot of all wearable health metrics. " +
        "For the full trend of one metric use get_metric_history.",
    },
    async () =>
      safe(async () => {
        const db = await getDb();
        // R-S2: tie-break by createdAt so latest-per-day is deterministic.
        const rows = await db.bodyMetric.findMany({
          orderBy: [{ date: "desc" }, { createdAt: "desc" }],
        });

        // Reduce to latest-per-key (first occurrence wins given desc ordering).
        const seenKeys = new Set<string>();
        const latestByKey = new Map<
          string,
          { id: string; value: number; unit: string | null; date: Date; createdAt: Date }
        >();
        const countByKey = new Map<string, number>();
        const firstDateByKey = new Map<string, Date>();
        const lastDateByKey = new Map<string, Date>();

        for (const row of rows) {
          const cnt = (countByKey.get(row.key) ?? 0) + 1;
          countByKey.set(row.key, cnt);

          // Track first/last date (rows are desc so first row per key = lastDate, final = firstDate)
          if (!lastDateByKey.has(row.key)) {
            lastDateByKey.set(row.key, row.date);
          }
          firstDateByKey.set(row.key, row.date); // keeps overwriting → ends up at oldest

          if (!seenKeys.has(row.key)) {
            seenKeys.add(row.key);
            latestByKey.set(row.key, { id: row.id, value: row.value, unit: row.unit, date: row.date, createdAt: row.createdAt });
          }
        }

        // Order: registry order first, then ad-hoc keys alphabetically.
        const registryKeys = BODY_METRICS.map((m) => m.key);
        const adHocKeys = [...seenKeys]
          .filter((k) => !registryKeys.includes(k))
          .sort();
        const orderedKeys = [...registryKeys.filter((k) => seenKeys.has(k)), ...adHocKeys];

        const metrics = orderedKeys.map((key) => {
          const latest = latestByKey.get(key)!;
          const resolved = resolveBodyMetric(key, latest.unit);
          return {
            key,
            label: resolved.label,
            units: resolved.units,
            direction: resolved.direction,
            latest: {
              // id addresses this exact reading for update_body_metric /
              // delete_body_metric — the fix for a mistyped latest value.
              id: latest.id,
              value: latest.value,
              date: toDateKey(latest.date),
            },
            count: countByKey.get(key) ?? 0,
            firstDate: toDateKey(firstDateByKey.get(key)!),
            lastDate: toDateKey(lastDateByKey.get(key)!),
          };
        });

        return { metrics };
      }),
  );

  // ── get_metric_history ───────────────────────────────────────────────────────
  server.registerTool(
    "get_metric_history",
    {
      title: "Body metric trend over time",
      description:
        "All recorded readings for one body-metric key (oldest-first), with registry label/units/direction. " +
        "Use to view the trend / progression for a wearable metric — rhr, sleep_score, spo2, vo2max, or any ad-hoc key. " +
        "Default lookback is 180 days; set days to narrow the window.",
      inputSchema: {
        key: z
          .string()
          .min(1)
          .describe("Bare metric key — rhr | sleep_score | spo2 | vo2max | hrv | ad-hoc."),
        days: z
          .number()
          .int()
          .min(1)
          .max(365)
          .default(180)
          .optional()
          .describe("Lookback window in days (default 180, max 365)."),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const key = normalizeMetricKey(input.key);
        const lookback = input.days ?? 180;
        const since = startOfDay(addDays(new Date(), -lookback));

        // R-S2: oldest-first for charting; tie-break by createdAt asc.
        const rows = await db.bodyMetric.findMany({
          where: { key, date: { gte: since } },
          orderBy: [{ date: "asc" }, { createdAt: "asc" }],
        });

        const resolved = resolveBodyMetric(key, rows[0]?.unit ?? null);
        // id is load-bearing, not decoration: delete_body_metric /
        // update_body_metric address a single reading by it, and this is the
        // only read that surfaces individual rows.
        const points = rows.map((r) => ({
          id: r.id,
          date: toDateKey(r.date),
          value: r.value,
          unit: r.unit,
        }));

        return {
          key,
          label: resolved.label,
          units: resolved.units,
          direction: resolved.direction,
          points,
        };
      }),
  );

  // ── get_trend_window ─────────────────────────────────────────────────────────
  server.registerTool(
    "get_trend_window",
    {
      title: "Weight, calories and macros over a date window, with TDEE and coverage",
      description:
        "Daily weight, calorie and macro series over a date window, plus the window aggregate: " +
        "average calories and macros, weight delta and rate, observed TDEE (derived from intake and " +
        "the weight slope), measured TDEE (imported Apple active+basal energy when available), plan " +
        "adherence, and data coverage. Use this for ANY question that compares eating to weight over " +
        "a period — \"how did my vacation eating affect my weight\", \"what's my maintenance\", " +
        "\"was I in a deficit last month\". Averages EXCLUDE days with no log and every response " +
        "carries a coverage block — quote it when you quote an average. TDEE is null with a `reason` " +
        "when there isn't enough data to compute it honestly; do not estimate it yourself in that " +
        "case. Defaults to the last 30 days; max window 365 days.",
      inputSchema: {
        from: z
          .string()
          .optional()
          .describe("Window start, yyyy-mm-dd (USER_TZ). Default: 30 days before `to`."),
        to: z
          .string()
          .optional()
          .describe("Window end, yyyy-mm-dd (USER_TZ), inclusive. Default: today."),
        includeDaily: z
          .boolean()
          .default(false)
          .describe(
            "Include the per-day series. Default false — the aggregate alone answers most " +
            "questions and stays compact.",
          ),
      },
    },
    async ({ from, to, includeDaily }) =>
      safe(async () => {
        const toDate = startOfDay(to ? parseDateInput(to) : new Date());
        let fromDate = from ? startOfDay(parseDateInput(from)) : addDays(toDate, -29);
        let end = toDate;
        if (fromDate.getTime() > end.getTime()) [fromDate, end] = [end, fromDate]; // swap, never throw
        const windowDays = Math.round((end.getTime() - fromDate.getTime()) / DAY_MS) + 1;
        if (windowDays > 365) {
          throw new Error(
            `Window is ${windowDays} days — the cap is 365. Narrow from/to and retry.`,
          );
        }
        const db = await getDb();
        // SAME query + grid path as /trends (fetchDailyPoints — blueprint §0.S2);
        // every finder inside it passes omit: { userId: true }.
        const points = await fetchDailyPoints(db, { from: fromDate, to: end });
        const targets = await getAdherenceTargets();
        // SAME aggregate path as the page (G1 criterion 20), computed over ALL
        // rows BEFORE the daily series is sampled. The bounds are the REQUESTED
        // window (QA C-2): aggregateWindow derives totalDays from them, so this
        // tool and the /trends island cannot disagree on the denominator for
        // the same window — a 30-day ask over 10 days of history is 10/30 on
        // both surfaces, gates included.
        const fromKey = toDateKey(fromDate);
        const toKey = toDateKey(end);
        const agg = aggregateWindow(
          points,
          {
            fromT: parseDateKey(fromKey).getTime(),
            toT: parseDateKey(toKey).getTime(),
            fromKey,
            toKey,
          },
          { targets },
        );
        const daily = includeDaily ? sampleEvenly(points, MAX_DAILY_ROWS) : [];
        return { ...agg, daily };
      }),
  );

  // ── get_rarity ───────────────────────────────────────────────────────────────
  server.registerTool(
    "get_rarity",
    {
      title: "Get full stack rarity (Reach meter)",
      description:
        "Returns the full StackRarity for the user's active dated goals. " +
        "Tiers: common → uncommon → rare → epic → legendary. HIGHER tier = HARDER goal. " +
        "legendary = 'near-impossible in the time set'. " +
        "effectiveTier = coach override (if set) ?? computed tier. " +
        "computed is always present; coach is null when no override is stored. " +
        "Someday goals (no targetDate) are unrated and excluded from stack math. " +
        "ratio is a difficulty score (required/plausible weekly rate; lower = easier) — NOT a progress percentage. " +
        "loadBump = 1 means concurrent-goal load pushed the stack tier one step higher than the worst individual goal. " +
        "UI displays this as the 'Reach' meter. " +
        "To override a goal's tier, use set_goal_feasibility.",
    },
    async () =>
      safe(async () => {
        return await computeStackRarity();
      }),
  );
}

// ----------------------------------------------------------------------------
// Write tools — Claude takes action on behalf of the user
// ----------------------------------------------------------------------------

const SetInputShape = z.object({
  setIndex: z.number().int().min(1),
  reps: z.number().int().min(0).optional(),
  weightLb: z.number().min(0).optional(),
  durationSec: z.number().min(0).optional(),
  distanceMi: z.number().min(0).optional(),
  rpe: z.number().min(0).max(10).optional(),
  notes: z.string().optional(),
});

const ExerciseInputShape = z.object({
  name: z.string(),
  equipment: z.string().optional(),
  orderIndex: z.number().int().min(0),
  notes: z.string().optional(),
  sets: z.array(SetInputShape),
});

// ---------------------------------------------------------------------------
// Shared helper — guarded advance of Plan.confirmedThroughDate (REQ-003/004).
// Advances the mark to end-of-week `targetWeekIndex`.
// Refuses (ok:false) when:
//   - targetWeekIndex < currentConfirmedWeekIdx  → direct to reopen_week (C-1)
//   - targetWeekIndex === currentConfirmedWeekIdx → no-op, returns ok:true  (M-2)
//   - targetWeekIndex > totalWeeks               → out of range
//   - any week in the newly-covered span has conflicts (past weeks skipped, C-2)
// ---------------------------------------------------------------------------
async function guardedAdvanceConfirmedThrough(
  program: ActiveProgramSnapshot,
  targetWeekIndex: number,
  opts?: { dryRun?: boolean },
): Promise<
  | { ok: true; confirmedThroughDate: Date; previousConfirmedThroughDate: Date | null }
  | { ok: false; blockedBy: WeekConflict[]; reason?: string; previousConfirmedThroughDate: Date | null }
> {
  const db = await getDb();
  const previous: Date | null = program.confirmedThroughDate ?? null;

  // Clamp guard: refuse beyond plan end.
  if (targetWeekIndex > program.template.totalWeeks) {
    return {
      ok: false,
      blockedBy: [],
      reason: `weekIndex ${targetWeekIndex} exceeds plan length (${program.template.totalWeeks} weeks).`,
      previousConfirmedThroughDate: previous,
    };
  }

  // Derive the current confirmed week index from confirmedThroughDate
  // (rotation-core's canonical daysDelta → weekIndex).
  const currentWeekIdx: number = (() => {
    if (!program.confirmedThroughDate) return 0;
    const delta = daysDelta(program.startedOn, program.confirmedThroughDate);
    return delta < 0 ? 0 : weekIndexOf(delta);
  })();

  // C-1: refuse if target is below current mark — use reopen_week instead.
  if (targetWeekIndex < currentWeekIdx) {
    return {
      ok: false,
      blockedBy: [],
      reason: `Week ${targetWeekIndex} is already below the confirmed mark (week ${currentWeekIdx}). Use reopen_week to move the mark backward.`,
      previousConfirmedThroughDate: previous,
    };
  }

  // M-2: same-week re-confirm is a no-op — return early without a DB write.
  if (targetWeekIndex === currentWeekIdx) {
    return {
      ok: true,
      confirmedThroughDate: program.confirmedThroughDate!,
      previousConfirmedThroughDate: previous,
    };
  }

  // Guard: check each newly-covered week for conflicts.
  // C-2: skip past weeks — stale planned-hike conflicts on past weeks are
  //      unresolvable and must never block confirmation.
  const todayMid = startOfDay(new Date());
  const accumulated: WeekConflict[] = [];
  for (let w = currentWeekIdx + 1; w <= targetWeekIndex; w++) {
    if (w > program.template.totalWeeks) continue; // M-1: skip out-of-plan weeks
    // Determine if this week's last day is already in the past.
    const weekLastDay = addDays(startOfDay(program.startedOn), (w - 1) * 7 + 6);
    if (weekLastDay.getTime() < todayMid.getTime()) continue; // past week — skip
    const wConflicts = await weekConflicts(program, w);
    accumulated.push(...wConflicts);
  }
  if (accumulated.length > 0) {
    return { ok: false, blockedBy: accumulated, previousConfirmedThroughDate: previous };
  }

  // Compute the target mark date.
  const targetDate = endOfDay(
    addDays(startOfDay(program.startedOn), (targetWeekIndex - 1) * 7 + 6),
  );
  // Write the new mark (skipped in dryRun mode — everything above still runs so the
  // preview is accurate; confirmedThroughDate in the return is the value that WOULD be set).
  if (!opts?.dryRun) {
    await db.plan.update({
      where: { id: program.id },
      data: { confirmedThroughDate: targetDate },
    });
  }
  return { ok: true, confirmedThroughDate: targetDate, previousConfirmedThroughDate: previous };
}

function registerWriteTools(server: McpServer) {
  server.registerTool(
    "log_workout",
    {
      title: "Log a completed workout",
      description:
        "Persist a completed session with structured exercises and sets. Accepts the same shape produced by parsing a Strong-app txt — pass the data Claude reasoned out from a paste.",
      inputSchema: {
        title: z.string().optional(),
        startedAt: z
          .string()
          .describe("ISO datetime, e.g. 2026-05-02T15:59:00-06:00"),
        source: z.string().default("claude"),
        sourceUrl: z.string().optional(),
        notes: z.string().optional(),
        exercises: z.array(ExerciseInputShape),
        requestId: RequestIdShape,
      },
    },
    async (input) =>
      safe(async () =>
        withWriteReceipt("log_workout", input.requestId, await getDb(), async () => {
          const { id, recordsSet } = await createWorkoutCore({
            title: input.title,
            startedAt: new Date(input.startedAt),
            status: "completed",
            source: input.source,
            sourceUrl: input.sourceUrl,
            notes: input.notes,
            exercises: input.exercises,
          });
          return { id, message: "Workout logged", recordsSet };
        }),
      ),
  );

  server.registerTool(
    "log_measurement",
    {
      title: "Log body weight or body fat",
      description:
        "Record a daily weigh-in or body fat %. " +
        "Use for weight + body-fat only — these drive the weight trend on the dashboard and feed weekly summaries. " +
        "For resting HR, sleep score, SpO₂, VO₂ max, HRV, or any other wearable number use log_body_metric instead. " +
        "Pass only the fields measured; omit the rest.",
      inputSchema: {
        weightLb: z.number().min(0).optional(),
        restingHr: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Deprecated — forwarded to BodyMetric(key='rhr'); prefer log_body_metric.",
          ),
        bodyFatPct: z.number().min(0).max(100).optional(),
        notes: z.string().optional(),
        date: z.string().optional().describe("ISO datetime; default = now"),
        requestId: RequestIdShape,
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        return withWriteReceipt("log_measurement", input.requestId, db, async () => {
          const date = input.date ? parseDateInput(input.date) : startOfDay(new Date());

          // restingHr is deprecated — route to BodyMetric instead of Measurement.restingHr.
          let rhrRow: { id: string } | undefined;
          if (input.restingHr !== undefined) {
            rhrRow = await db.bodyMetric.create({
              data: {
                date,
                key: "rhr",
                value: input.restingHr,
                unit: "bpm",
                source: "claude",
              },
            });
          }

          // Only write a Measurement row when weight or body-fat are provided.
          if (input.weightLb !== undefined || input.bodyFatPct !== undefined || input.notes !== undefined) {
            const m = await db.measurement.create({
              data: {
                date,
                weightLb: input.weightLb ?? null,
                bodyFatPct: input.bodyFatPct ?? null,
                notes: input.notes ?? null,
              },
            });
            return { id: m.id, message: "Measurement logged" };
          }

          // restingHr-only path: return the BodyMetric row id so the coach has a handle.
          if (rhrRow) {
            return {
              id: rhrRow.id,
              key: "rhr",
              message: "Resting HR logged as body metric (key='rhr') — use log_body_metric going forward",
            };
          }

          return { message: "Measurement logged" };
        });
      }),
  );

  // ── log_body_metric ──────────────────────────────────────────────────────────
  server.registerTool(
    "log_body_metric",
    {
      title: "Log a wearable / body-sensor metric",
      description:
        "Record a numeric body metric from the Apple Watch or other wearable: resting HR, sleep score, SpO₂, VO₂ max, HRV, or any ad-hoc key. " +
        "Use this tool for wearable/Watch numbers beyond weight and body fat. " +
        "For weight or body fat use log_measurement; for program/goal metrics (MRR, milestones) use log_metric; for fitness benchmarks use log_baseline. " +
        "Key is a bare lowercase snake string — e.g. rhr | sleep_score | spo2 | vo2max | hrv — or any custom key. " +
        "Multiple readings per day are allowed (Watch can emit several SpO₂ spot-checks) — but that is for genuinely separate readings. " +
        "To fix a wrong value use update_body_metric, and to remove one use delete_body_metric; never stack a corrected reading on top of a bad one.",
      inputSchema: {
        key: z
          .string()
          .min(1)
          .describe(
            "Bare metric key, lowercase snake — rhr | sleep_score | spo2 | vo2max | hrv | ad-hoc. No prefix.",
          ),
        value: z.number().describe("Numeric reading."),
        unit: z
          .string()
          .optional()
          .describe("Unit e.g. bpm | % | ml/kg/min. Optional for registered keys (registry default used)."),
        date: z
          .string()
          .optional()
          .describe("yyyy-mm-dd (USER_TZ) or ISO datetime. Default today."),
        notes: z.string().optional(),
        source: z
          .enum(["manual", "claude", "watch", "imported"])
          .default("claude"),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const key = normalizeMetricKey(input.key);
        if (!Number.isFinite(input.value)) throw new Error("value must be a finite number");
        const date = input.date ? parseDateInput(input.date) : startOfDay(new Date());
        const unit = input.unit ?? BODY_METRIC_BY_KEY.get(key)?.units ?? null;
        const row = await db.bodyMetric.create({
          data: {
            date,
            key,
            value: input.value,
            unit,
            notes: input.notes ?? null,
            source: input.source,
          },
        });
        return {
          id: row.id,
          key: row.key,
          value: row.value,
          unit: row.unit,
          date: toDateKey(row.date),
          message: "Body metric logged",
        };
      }),
  );

  server.registerTool(
    "log_baseline",
    {
      title: "Log a fitness test / benchmark / baseline result",
      description:
        "Record the result of a fitness test or benchmark — initial collection (week 1) or retest. " +
        "Examples: 1.5-mile run time, max pull-ups, deep-squat hold seconds, 8-rep DB press max, vertical jump. " +
        "Use a testName from the program template's baseline week when applicable so the result joins the existing test schedule; " +
        "use a custom name only for one-off measurements. Each result drives the trend on /baselines/test/[testName] and " +
        "feeds get_baseline_history / get_baseline_schedule. " +
        "Idempotent per day: logging the same testName again on the same calendar date updates that result in place rather than creating a duplicate row. If the result was limited by available equipment (e.g. maxed the heaviest dumbbell), pass capped=true so reads/dashboard mark the plateau as expected. " +
        "value must be > 0 — a 0/blank result is rejected as a phantom completion; to deliberately document a DNF / skipped / substituted test, pass allowZero=true (recorded with no workout mirror).",
      inputSchema: {
        testName: z.string(),
        value: z.number(),
        units: z.string(),
        date: z.string().optional(),
        notes: z.string().optional(),
        allowZero: z
          .boolean()
          .optional()
          .describe(
            "Permit value=0 to document a DNF / skipped / substituted test. Without this, value<=0 is rejected as a phantom completion.",
          ),
        capped: z
          .boolean()
          .optional()
          .describe(
            "Set true when the value hit an equipment ceiling (e.g. a 65 lb dumbbell max) — a plateau at this value is expected, not a stall. " +
              "Display annotation only (defaults to false): surfaces as a 'capped' marker in records/history/schedule reads and the dashboard; NEVER feeds PR or readiness math.",
          ),
        requestId: RequestIdShape,
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        return withWriteReceipt("log_baseline", input.requestId, db, async () => {
          // Reject phantom completions: a bare 0 reads as "logged but no real
          // effort" and produces no workout mirror (see appendBaselineToDayWorkout).
          // Negatives are NOT blocked — signed metrics are real (e.g. a sit-and-
          // reach 6.5 cm short of the toes is -6.5). The linter surfaces value<=0
          // as a non-blocking warning so signed/legacy values still get a look.
          if (input.value === 0 && !input.allowZero) {
            throw new Error(
              `value=0 for "${input.testName}" looks like a phantom completion. Pass the real measured value, ` +
                `or set allowZero=true to deliberately record a DNF / skipped / substituted test.`,
            );
          }

          const date = input.date ? parseDateInput(input.date) : new Date();

          // Idempotency: one result per testName per calendar day. A repeat call
          // updates the existing row in place (mirrors apply_day_override's upsert
          // and log_hike's finalize-in-place) instead of stacking duplicates.
          const existing = await db.baseline.findFirst({
            where: {
              testName: input.testName,
              date: { gte: startOfDay(date), lte: endOfDay(date) },
            },
            orderBy: { date: "asc" },
          });

          if (existing) {
            const updated = await db.baseline.update({
              where: { id: existing.id },
              data: {
                value: input.value,
                units: input.units,
                date,
                notes: input.notes ?? null,
                // Full re-log semantics (mirrors notes): omitting capped on a
                // re-log clears it rather than sticking stale.
                capped: input.capped ?? false,
              },
            });
            await syncBaselineUpdateToWorkout({
              testName: input.testName,
              oldDate: existing.date,
              oldValue: existing.value,
              newDate: date,
              newValue: input.value,
              newUnits: input.units,
              newNotes: input.notes ?? null,
            });
            return {
              id: updated.id,
              deduped: true,
              message: `Existing ${input.testName} result on this date updated in place (no duplicate created).`,
            };
          }

          const b = await db.baseline.create({
            data: {
              testName: input.testName,
              value: input.value,
              units: input.units,
              date,
              notes: input.notes ?? null,
              capped: input.capped ?? false,
            },
          });
          await appendBaselineToDayWorkout({
            testName: input.testName,
            value: input.value,
            units: input.units,
            date,
            notes: input.notes ?? null,
          });
          return { id: b.id, deduped: false, message: "Baseline logged (and appended to day's baseline workout)" };
        });
      }),
  );

  server.registerTool(
    "log_mobility",
    {
      title: "Log a standalone mobility / flexibility session",
      description:
        "Record a mobility/flexibility session that wasn't logged as a full workout — e.g. the daily 12-min routine, " +
        "an off-plan stretch session, or a recovery-day mobility block. Writes a MobilityCheckin, which earns the " +
        "Mobility (MOB) trait +15 XP for that day (1/day cap; if a mobility workout is already logged that day the XP " +
        "is not double-counted). Use this when the user did mobility work but you are NOT logging a full set-by-set " +
        "workout. If you ARE logging the session as a workout via log_workout, you don't need this — the game engine " +
        "now detects mobility content and credits MOB automatically. " +
        "Capture deepSquatHoldSec when the user hits a hold milestone; for a tracked flexibility benchmark that should " +
        "trend over time (Deep Squat Hold, Toe Touch Reach, Shoulder Flexion), prefer log_baseline so it joins the test schedule. " +
        "Idempotent per day: a second call on the same calendar date updates that day's check-in in place rather than stacking duplicates.",
      inputSchema: {
        date: z.string().optional().describe("yyyy-mm-dd (USER_TZ). Omit for today."),
        areasWorked: z
          .array(z.string())
          .optional()
          .describe("Body areas worked, e.g. ['ankles','hips','thoracic']. Stored comma-separated."),
        deepSquatHoldSec: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Deep-squat hold time in seconds, if measured this session."),
        notes: z.string().optional(),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const date = input.date ? parseDateInput(input.date) : new Date();
        const areasWorked = (input.areasWorked ?? []).join(",");

        // Idempotency: one check-in per calendar day (mirrors log_baseline /
        // log_hike). Matches the engine's 1/day MOB award per MobilityCheckin.
        const existing = await db.mobilityCheckin.findFirst({
          where: { date: { gte: startOfDay(date), lte: endOfDay(date) } },
          orderBy: { date: "asc" },
        });

        if (existing) {
          const updated = await db.mobilityCheckin.update({
            where: { id: existing.id },
            data: {
              date,
              areasWorked,
              deepSquatHoldSec: input.deepSquatHoldSec ?? null,
              notes: input.notes ?? null,
            },
          });
          return {
            id: updated.id,
            deduped: true,
            message: "Existing mobility check-in on this date updated in place (no duplicate created).",
          };
        }

        const m = await db.mobilityCheckin.create({
          data: {
            date,
            areasWorked,
            deepSquatHoldSec: input.deepSquatHoldSec ?? null,
            notes: input.notes ?? null,
          },
        });
        return { id: m.id, deduped: false, message: "Mobility session logged (+15 MOB for the day)." };
      }),
  );

  server.registerTool(
    "log_hike",
    {
      title: "Record a completed hike, schedule a planned hike, or finalize a planned hike",
      description:
        "Log an out-of-gym training day: completed hike, training hike, scheduled future hike, or backpacking trip. " +
        "Captures route, distance (mi), elevation gain (ft), optional pack weight (lb), duration (min), and post-hike RPE. " +
        "Use status='completed' (default) when the user finished the hike, or status='planned' to put an upcoming hike on the calendar " +
        "(planned hikes render as faded boot icons). For a hero hiking goal especially, planned hikes anchor the progression. " +
        "Pass goalId to attribute the hike to a specific goal (use list_goals to find ids); omit to attribute to the current focus goal. " +
        "Scheduling is idempotent per day per goal: calling with status='planned' for a date + goal that already has a planned hike updates that row in place. " +
        "Two different goals may each plan a hike on the same day — idempotency is scoped per-goal. " +
        "To finalize a previously-planned hike (the user did the hike that was on the calendar), pass replacesPlannedHikeId — the existing planned row " +
        "is updated in place with the actual route/distance/elevation/duration/pack/rpe/notes and status flips to 'completed' (or 'skipped' if you pass that). " +
        "The original Hike id is preserved, so any downstream references stay intact. Avoids the duplicate-row trap where you'd otherwise have a " +
        "planned hike AND a completed hike on the calendar for the same trip. If the actual date differs from the planned date (planned for Saturday, " +
        "happened Sunday), pass the actual date and the row's date is updated too. Errors if the named row isn't found or isn't status='planned'.",
      inputSchema: {
        date: z.string(),
        route: z.string(),
        distanceMi: z.number().min(0),
        elevationFt: z.number().int().min(0),
        durationMin: z.number().int().min(0),
        packWeightLb: z.number().min(0).optional(),
        rpe: z.number().min(0).max(10).optional(),
        status: z.enum(["completed", "planned", "skipped"]).default("completed"),
        notes: z.string().optional(),
        replacesPlannedHikeId: z
          .string()
          .optional()
          .describe(
            "Hike id of a previously-planned hike (status='planned') to finalize in place instead of creating a new row. The row's date, route, distance, etc. are all updated to the values passed in this call. Errors if the id doesn't exist or the row isn't status='planned'.",
          ),
        goalId: z
          .string()
          .optional()
          .describe(
            "Which goal this hike trains (use list_goals to find goal ids). Omit to attribute to the current focus goal. Stored permanently on the hike row — affects calendar markers and goal-level readiness.",
          ),
        requestId: RequestIdShape,
      },
    },
    async (input) =>
      safe(async () =>
        withWriteReceipt("log_hike", input.requestId, await getDb(), () =>
          logHikeCore({
            date: parseDateInput(input.date),
            route: input.route,
            distanceMi: input.distanceMi,
            elevationFt: input.elevationFt,
            durationMin: input.durationMin,
            packWeightLb: input.packWeightLb,
            rpe: input.rpe,
            status: input.status,
            notes: input.notes,
            goalId: input.goalId,
            replacesPlannedHikeId: input.replacesPlannedHikeId,
          }),
        ),
      ),
  );

  server.registerTool(
    "update_hike",
    {
      title: "PATCH an existing hike row in place (any field, any status)",
      description:
        "General PATCH on any existing Hike row (completed/planned/skipped) by id. " +
        "Unlike log_hike's replacesPlannedHikeId (which finalizes a *planned* row into completed), " +
        "update_hike edits a row in place WITHOUT changing what it represents — use it to fix attribution " +
        "(goalId), backfill summit altitude (summitFt — the high-point altitude, distinct from elevationFt which is GAIN), " +
        "or correct route/distance/rpe/notes without losing splits or RPE via delete-and-relog. " +
        "PATCH semantics: omit a field to preserve it; pass an explicit null to CLEAR a nullable field " +
        "(summitFt, packWeightLb, rpe, notes, goalId). Non-nullable fields (date, route, distanceMi, " +
        "elevationFt, durationMin, status) reject null. " +
        "Returns { ok, updatedFields, preservedFields, hike }; ok:false with error 'hike_not_found' or " +
        "'goal_not_found' (with no write performed) when the id or a non-null goalId doesn't resolve.",
      inputSchema: {
        id: z.string(),
        date: z.string().optional(),
        route: z.string().min(1).optional(),
        distanceMi: z.number().min(0).optional(),
        elevationFt: z.number().int().min(0).optional(),
        summitFt: z.number().int().min(0).nullish(),
        packWeightLb: z.number().min(0).nullish(),
        durationMin: z.number().int().min(0).optional(),
        rpe: z.number().min(0).max(10).nullish(),
        notes: z.string().nullish(),
        status: z.enum(["completed", "planned", "skipped"]).optional(),
        goalId: z.string().nullish(),
      },
    },
    async (input) => safe(() => updateHikeCore(input, parseDateInput)),
  );

  server.registerTool(
    "log_note",
    {
      title: "Log a note",
      description:
        "Audible / journal / feedback / standing_rule / review. Set targetDate (yyyy-mm-dd) when the note is *about* a specific future day. When type='standing_rule', lastAcknowledgedAt is stamped to NOW so the rule starts fresh in get_today_plan's freshness ordering. For bulk note creation (e.g. promoting many rules at once), use batch_log_note. For a structured first-class weekly review (surfaced by get_latest_review) use log_review.",
      inputSchema: { ...LogNoteShape, requestId: RequestIdShape },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        return withWriteReceipt("log_note", input.requestId, db, () => logNoteCore(db, input));
      }),
  );

  server.registerTool(
    "log_open_item",
    {
      title: "Log a resolvable open item (action thread)",
      description:
        "Create a resolvable open item — an unresolved decision, pending action, or thread to track across sessions. " +
        "NOT for plan-change coaching notes (use log_note type:'audible'). " +
        "NOT for week recaps (use log_review). " +
        "Resolve via resolve_open_item; list via list_open_items or get_session_brief.",
      inputSchema: {
        body: z
          .string()
          .min(1)
          .describe("The unresolved thread, e.g. 'Pick the Longs Peak date' or 'Test Bierstadt fueling strategy'"),
        targetDate: DateKeyShape.optional().describe(
          "Optional due/decide-by date (yyyy-mm-dd, USER_TZ). Surfaces as overdue in list_open_items / get_session_brief once past.",
        ),
        priority: z
          .enum(["high", "normal", "low"])
          .optional()
          .describe("Optional priority. Default: normal when omitted."),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const n = await db.note.create({
          data: {
            body: input.body,
            type: "open_item",
            targetDate: input.targetDate ? parseDateInput(input.targetDate) : null,
            priority: input.priority ?? null,
          },
        });
        return { id: n.id, message: "Open item logged" };
      }),
  );

  server.registerTool(
    "resolve_open_item",
    {
      title: "Resolve an open item",
      description:
        "Mark an open item as resolved with a reason. " +
        "Removes it from list_open_items and get_session_brief.openItems. " +
        "Errors if the note is not type:'open_item'. " +
        "Use list_open_items to find the id.",
      inputSchema: {
        id: z.string().describe("The open item's Note.id"),
        reason: z
          .string()
          .min(1)
          .describe("Brief resolution note, e.g. 'Decided on July 12 for Longs'"),
      },
    },
    async ({ id, reason }) =>
      safe(async () => {
        const db = await getDb();
        const note = await db.note.findUniqueOrThrow({ where: { id } });
        if (note.type !== "open_item") {
          throw new Error(`Note ${id} is type '${note.type}', not 'open_item'.`);
        }
        const updated = await db.note.update({
          where: { id },
          data: { resolvedAt: new Date(), resolvedReason: reason },
        });
        return { id: updated.id, message: "Open item resolved" };
      }),
  );

  server.registerTool(
    "confirm_week",
    {
      title: "Confirm (lock) a rotation week",
      description:
        "Advance Plan.confirmedThroughDate to the end of the given rotation weekIndex. " +
        "Refused if any week in the newly-covered span has an unresolved conflict " +
        "(long-effort or retest-on-hike) — returns blockedBy listing the conflicts. " +
        "Past weeks are skipped in the conflict guard (stale planned hikes are unresolvable). " +
        "Call reopen_week to move the mark backward. Coach-driven only; the app never auto-advances. " +
        "Pass dryRun:true to preview blockedBy and the target mark WITHOUT writing — useful for inspecting conflicts before committing. " +
        "Operates on the active rotation plan (the Program's plan when a Program is active; the focus goal's plan otherwise). If that goal has no plan (someday goal), set a target date on it to scaffold one first.",
      inputSchema: {
        weekIndex: z
          .number()
          .int()
          .min(1)
          .describe("Rotation week number (1-based) to confirm through."),
        dryRun: z
          .boolean()
          .optional()
          .describe(
            "Preview only — compute blockedBy and the target mark WITHOUT advancing confirmedThroughDate. Use to inspect conflicts before committing.",
          ),
      },
    },
    async (input) =>
      safe(async () => {
        const program = await getActiveProgram();
        if (!program) throw new Error("No active plan to confirm.");
        const result = await guardedAdvanceConfirmedThrough(program, input.weekIndex, { dryRun: input.dryRun });
        const previousConfirmedThroughDate = result.previousConfirmedThroughDate
          ? result.previousConfirmedThroughDate.toISOString()
          : null;
        if (result.ok) {
          return {
            ok: true,
            dryRun: !!input.dryRun,
            previousConfirmedThroughDate,
            confirmedThroughDate: result.confirmedThroughDate.toISOString(),
          };
        }
        return {
          ok: false,
          dryRun: !!input.dryRun,
          previousConfirmedThroughDate,
          blockedBy: result.blockedBy,
          reason: result.reason,
        };
      }),
  );

  server.registerTool(
    "reopen_week",
    {
      title: "Reopen (un-confirm) a rotation week",
      description:
        "Move Plan.confirmedThroughDate back to the end of weekIndex-1 (or null if weekIndex ≤ 1). " +
        "Use when a work trip, injury, or plan deviation makes a previously-locked week provisional again. " +
        "No conflict guard — the coach explicitly chooses to reopen. " +
        "Returns previousConfirmedThroughDate so the coach can offer to restore the prior mark.",
      inputSchema: {
        weekIndex: z
          .number()
          .int()
          .min(1)
          .describe("The week to reopen; the mark is set to the end of weekIndex-1 (null if ≤ 1)."),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const program = await getActiveProgram();
        if (!program) throw new Error("No active plan.");
        const previous: Date | null = program.confirmedThroughDate ?? null;
        const previousConfirmedThroughDate = previous ? previous.toISOString() : null;
        // D-6: guard against weekIndex far beyond plan end (would set mark past endsOn).
        if (input.weekIndex > program.template.totalWeeks + 1) {
          return {
            ok: false,
            confirmedThroughDate: null as string | null,
            previousConfirmedThroughDate,
            reason: `weekIndex ${input.weekIndex} exceeds plan length (${program.template.totalWeeks} weeks).`,
          };
        }
        let newDate: Date | null = null;
        if (input.weekIndex > 1) {
          newDate = endOfDay(
            addDays(startOfDay(program.startedOn), (input.weekIndex - 2) * 7 + 6),
          );
        }
        await db.plan.update({
          where: { id: program.id },
          data: { confirmedThroughDate: newDate },
        });
        return {
          ok: true,
          confirmedThroughDate: newDate ? newDate.toISOString() : null,
          previousConfirmedThroughDate,
        };
      }),
  );

  server.registerTool(
    "log_review",
    {
      title: "Log a weekly review / Sunday recap",
      description:
        "Log a weekly review or Sunday recap as a first-class review object (NOT a plain journal note). " +
        "Surfaced by get_latest_review and get_session_brief.latestReview. " +
        "For day-to-day observations use log_note; " +
        "for trackable action items pulled out of the review use log_open_item.",
      inputSchema: {
        body: z
          .string()
          .min(1)
          .describe("The week review / Sunday recap prose."),
        weekOf: DateKeyShape.optional().describe(
          "Week-ending date the review covers (yyyy-mm-dd). Stored so get_latest_review can report it.",
        ),
        confirmThroughWeekEnd: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "If present, advances Plan.confirmedThroughDate to the end of this rotation weekIndex " +
            "as part of the review. Same conflict guard as confirm_week. Omit to skip confirmation.",
          ),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        // Note is always persisted; confirm failure is a non-fatal advisory in the return.
        const n = await db.note.create({
          data: {
            body: input.body,
            type: "review",
            targetDate: input.weekOf ? parseDateInput(input.weekOf) : null,
          },
        });

        let confirmResult:
          | { ok: true; confirmedThroughDate: string }
          | { ok: false; blockedBy: WeekConflict[]; reason?: string }
          | undefined = undefined;

        if (input.confirmThroughWeekEnd !== undefined) {
          const program = await getActiveProgram();
          if (!program) {
            confirmResult = { ok: false, blockedBy: [], reason: "No active plan to confirm." };
          } else {
            const raw = await guardedAdvanceConfirmedThrough(program, input.confirmThroughWeekEnd);
            confirmResult = raw.ok
              ? { ok: true, confirmedThroughDate: raw.confirmedThroughDate.toISOString() }
              : raw;
          }
        }

        return {
          id: n.id,
          message: "Review logged",
          ...(confirmResult !== undefined && { confirm: confirmResult }),
        };
      }),
  );

  server.registerTool(
    "log_nutrition",
    {
      title: "Log a meal",
      description:
        "Record what the user ate for one meal. Items are food groups/brands (e.g. '97% beef', 'Kroger hamburger buns', 'cheddar cheese', 'frozen vegetables') with optional free-form qty. Pass your best estimated `macros` (calories/proteinG/carbsG/fatG/fiberG/sodiumMg) so the dashboard can total the day's intake vs. target — omit any field you can't estimate. " +
        "SAVED MEALS: for a frequently-eaten meal saved via save_meal, pass savedMealId (+ servings, default 1) instead of re-entering items/macros — items and macros are derived from the saved meal, scaled by servings ÷ defaultServings. Food-linked bundle items expand with full per-item fidelity (structured amount/unit + itemMacros per item), exactly as if the user picked each food by hand. Explicit items/macros passed alongside savedMealId take precedence over the derived values. " +
        "Use apply_day_override(nutritionText=…) for one-off adjustments or apply_plan_revision (Phase.nutrition.habits) for systemic changes. For logging many meals at once (e.g. a HelloFresh week), use batch_log_nutrition.",
      inputSchema: { ...LogNutritionShape, requestId: RequestIdShape },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        return withWriteReceipt("log_nutrition", input.requestId, db, () =>
          logNutritionCore(db, input),
        );
      }),
  );

  server.registerTool(
    "update_nutrition",
    {
      title: "Edit / correct / fix / amend a logged meal (items + macros together)",
      description:
        "The canonical, default tool for editing a logged meal — use this to edit, correct, fix, change, modify, or amend any field of a NutritionLog: mealType, items, notes, macros, or date. " +
        "This is the only edit path that keeps a meal coherent: pass the corrected items AND the recomputed macros in the same call so the item list and the day's totals stay in sync. " +
        "Prefer this over nutrition_log_ops for any change that affects quantity or food content (nutrition_log_ops edits only the items array and silently leaves the stored macros stale). " +
        "Pass only the fields to change. For macros, pass a number to set it or null to clear it; omitted macro fields are left unchanged.",
      inputSchema: {
        id: z.string(),
        mealType: MealTypeShape.optional(),
        items: z.array(NutritionItemShape).min(1).optional(),
        notes: z.string().nullable().optional(),
        macros: PlannedMealMacrosShape.partial()
          .extend({
            calories: z.number().nonnegative().nullable().optional(),
            proteinG: z.number().nonnegative().nullable().optional(),
            carbsG: z.number().nonnegative().nullable().optional(),
            fatG: z.number().nonnegative().nullable().optional(),
            fiberG: z.number().nonnegative().nullable().optional(),
            sodiumMg: z.number().nonnegative().nullable().optional(),
          })
          .optional()
          .describe("Macro fields to set (number) or clear (null); omit a field to leave it unchanged."),
        date: z.string().optional().describe("ISO datetime"),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const data: Record<string, unknown> = {};
        if (input.mealType !== undefined) data.mealType = input.mealType;
        if (input.items !== undefined) data.items = input.items as Prisma.InputJsonValue;
        if (input.notes !== undefined) data.notes = input.notes;
        if (input.date !== undefined) data.date = parseDateInput(input.date);
        if (input.macros !== undefined) {
          for (const k of MACRO_KEYS) {
            if (input.macros[k] !== undefined) data[k] = input.macros[k];
          }
        }
        const updated = await db.nutritionLog.update({ where: { id: input.id }, data });
        return { id: updated.id, message: "Nutrition updated" };
      }),
  );

  server.registerTool(
    "nutrition_log_ops",
    {
      title: "Surgical edits to a logged meal's items list (does NOT touch macros)",
      description:
        "Apply a sequence of addItem / updateItem / removeItem operations to a single NutritionLog's items array, without re-emitting the whole list. " +
        "Mirrors workout_ops on the nutrition side. " +
        "IMPORTANT: this edits ONLY the items array — it never recomputes or updates the stored macros (calories/protein/carbs/fat/fiber/sodium). " +
        "Any op that changes food content or quantity (addItem, removeItem, or an updateItem that patches qty) leaves the day's totals frozen at the old, now-wrong value. " +
        "For quantity or content corrections, use update_nutrition instead and pass the corrected items AND the recomputed macros in one call. " +
        "Reserve this tool for pure text fixes that don't change the food eaten — renaming an item, fixing a typo, editing item notes, reordering. " +
        "When an op does change content/qty, the response sets macrosMayBeStale:true with the current stored macros so you can reconcile via update_nutrition. " +
        "Ops are applied sequentially against a working copy; any op that fails (no match, out-of-range index, ambiguous substring) aborts the batch and nothing is written. " +
        "Op types: " +
        "{op:'addItem', item:{name, qty?, notes?}, at?:'end'|'start'|number} — defaults to 'end'. " +
        "{op:'updateItem', match:string|number, patch:{name?, qty?, notes?}} — match is a 0-based index OR a case-insensitive name substring; must match exactly one item. " +
        "{op:'removeItem', match:string|number} — same match rules. " +
        "Look up the NutritionLog id and current items via recent_history. To edit which mealType a meal sits in, or its top-level notes/date, use update_nutrition.",
      inputSchema: {
        id: z.string().describe("NutritionLog.id"),
        ops: z.array(NutritionLogOpSchema).min(1).describe("Operations applied in order to the log's items array."),
        requestId: RequestIdShape,
      },
    },
    async ({ id, ops, requestId }) =>
      safe(async () => {
        const db = await getDb();
        return withWriteReceipt("nutrition_log_ops", requestId, db, async () => {
          const log = await db.nutritionLog.findUniqueOrThrow({ where: { id } });
          const items = parseStoredItems(log.items);
          let next: ReturnType<typeof applyNutritionLogOps>;
          try {
            next = applyNutritionLogOps(items, ops);
          } catch (e) {
            throw new Error(
              `nutrition_log_ops failed: ${e instanceof Error ? e.message : String(e)}. Nothing was written.`,
            );
          }
          await db.nutritionLog.update({
            where: { id },
            data: { items: next as unknown as Prisma.InputJsonValue },
          });
          // This tool only rewrites the items array; the stored macro columns are
          // left untouched. Any op that changes food content or quantity desyncs
          // the day's totals from the new item list — warn the caller and hand
          // back the stale macros so they can reconcile via update_nutrition.
          const macrosMayBeStale = ops.some(
            (op) =>
              op.op === "addItem" ||
              op.op === "removeItem" ||
              (op.op === "updateItem" && op.patch.qty !== undefined),
          );
          const baseMessage = `Applied ${ops.length} op${ops.length === 1 ? "" : "s"}; log now has ${next.length} item${next.length === 1 ? "" : "s"}.`;
          if (!macrosMayBeStale) {
            return { id, itemCount: next.length, opsApplied: ops.length, items: next, macrosMayBeStale, message: baseMessage };
          }
          const storedMacros = Object.fromEntries(
            MACRO_KEYS.map((k) => [k, (log as Record<string, unknown>)[k] ?? null]),
          );
          return {
            id,
            itemCount: next.length,
            opsApplied: ops.length,
            items: next,
            macrosMayBeStale,
            storedMacros,
            message:
              baseMessage +
              " ⚠️ This changed food content/quantity but the stored macros were NOT recomputed — the day's totals are now stale. " +
              "Reconcile by calling update_nutrition with the corrected macros (current stored values returned as storedMacros).",
          };
        });
      }),
  );

  server.registerTool(
    "delete_nutrition",
    {
      title: "Delete / remove a logged meal or nutrition entry",
      description:
        "Remove a logged meal (NutritionLog row) by id. Use when a meal was logged in error, duplicated, or needs to be re-entered. " +
        "To edit instead of delete, use update_nutrition.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      safe(async () => {
        await deleteNutritionCore(id); // also cleans ActivityGoalLink rows (#272)
        return { id, message: "Nutrition deleted" };
      }),
  );

  // save_meal item resolution: items carrying a foodId get the linked food's
  // per-basis macro snapshot (source) captured AT SAVE TIME — §B.5
  // snapshot-off-at-save doctrine: a later FoodLibrary edit does NOT silently
  // rewrite the bundle (re-save the meal to refresh). itemMacros/qty are
  // computed from amount×unit when not explicitly passed. FoodLibrary is the
  // SHARED catalog (non-scoped) → raw prisma read, matching food-actions.ts.
  async function resolveSavedMealItemsForSave(
    items: Array<z.infer<typeof SavedMealItemShape>>,
  ): Promise<{ items: SavedMealItem[]; unresolvedFoodIds: string[] }> {
    const foodIds = [...new Set(items.map((i) => i.foodId).filter((v): v is string => !!v))];
    const rows =
      foodIds.length > 0
        ? await prisma.foodLibrary.findMany({ where: { id: { in: foodIds } } })
        : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const unresolvedFoodIds: string[] = [];

    const resolved = items.map((i): SavedMealItem => {
      const base: SavedMealItem = {
        name: i.name,
        ...(i.qty !== undefined && { qty: i.qty }),
        ...(i.notes !== undefined && { notes: i.notes }),
        ...(i.foodId !== undefined && { foodId: i.foodId }),
        ...(i.amount !== undefined && { amount: i.amount }),
        ...(i.unit !== undefined && { unit: i.unit }),
        ...(i.itemMacros !== undefined && { itemMacros: i.itemMacros }),
      };
      if (!i.foodId) return base;
      const row = byId.get(i.foodId);
      if (!row) {
        unresolvedFoodIds.push(i.foodId);
        return base;
      }
      const lf: LibraryFood = {
        id: row.id,
        barcode: row.barcode,
        name: row.name,
        brand: row.brand,
        servingSize: row.servingSize,
        basis: row.basis as "serving" | "100g",
        perServing: {
          calories: row.calories,
          proteinG: row.proteinG,
          carbsG: row.carbsG,
          fatG: row.fatG,
          fiberG: row.fiberG,
          sodiumMg: row.sodiumMg,
        },
      };
      const source = buildItemSnapshot(lf);
      const hasPortion =
        typeof i.amount === "number" && Number.isFinite(i.amount) && i.amount > 0 && !!i.unit;
      const qty =
        i.qty ?? (hasPortion ? buildQtyDisplay(i.amount!, i.unit!, source) : undefined);
      const itemMacros =
        i.itemMacros ??
        (hasPortion
          ? computeItemMacros({ name: i.name, amount: i.amount, unit: i.unit, source })
          : undefined);
      return {
        ...base,
        ...(qty !== undefined && { qty }),
        ...(itemMacros !== undefined && { itemMacros }),
        source,
      };
    });

    return { items: resolved, unresolvedFoodIds };
  }

  server.registerTool(
    "save_meal",
    {
      title: "Save a reusable meal (upsert by name)",
      description:
        "Save a frequently-eaten meal ONCE so it can be re-logged by reference via log_nutrition(savedMealId, servings) without re-entering items and macros — e.g. 'Protein Brookie', 'Chipotle Protein Bowl'. " +
        "UPSERT BY NAME (per user): one saved meal per name — saving a name that already exists (case-insensitive match) REPLACES that meal's items/macros/defaultServings in place and keeps the newly passed casing; no duplicate is created. Omitting macros on a re-save clears any stored macros. " +
        "items + macros should describe defaultServings worth of the meal (defaultServings defaults to 1); log_nutrition scales macros by servings ÷ defaultServings at log time. " +
        "FOOD-LINKED BUNDLES: give an item a foodId (+ amount/unit) to link it to a FoodLibrary food — the food's macro snapshot is captured at save time, and logging the meal expands each linked item as a full structured row (per-item macros, scaled amounts, FoodUsage counting), indistinguishable from the user picking that food by hand. Text-only items remain fully supported. " +
        "Browse with list_saved_meals; remove with delete_saved_meal.",
      inputSchema: {
        name: z
          .string()
          .min(1)
          .describe(
            "Meal name, unique per user (e.g. 'Protein Brookie'). Re-saving an existing name (case-insensitive) updates that meal in place.",
          ),
        items: z
          .array(SavedMealItemShape)
          .min(1)
          .describe(
            "Food items for defaultServings worth of the meal — log_nutrition item shape plus optional food-linking fields (foodId/amount/unit/itemMacros).",
          ),
        macros: PlannedMealMacrosShape.optional().describe(
          "Estimated macros (calories/proteinG/carbsG/fatG/fiberG/sodiumMg) for defaultServings worth of the meal. Omit fields you can't estimate; omitting the whole object stores no macros (and clears them on a re-save). For fully food-linked bundles this can be omitted — totals derive from the linked items at log time.",
        ),
        defaultServings: z
          .number()
          .positive()
          .optional()
          .describe(
            "How many servings the stored items/macros describe (default 1). log_nutrition scales macros by servings ÷ this value.",
          ),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const name = input.name.trim();
        // Zod already rejects the empty string; this catches whitespace-only.
        if (!name) throw new Error("save_meal requires a non-empty name.");

        // Snapshot linked foods at save time (see resolveSavedMealItemsForSave).
        const { items: resolvedItems, unresolvedFoodIds } =
          await resolveSavedMealItemsForSave(input.items);
        const unresolvedSuffix =
          unresolvedFoodIds.length > 0
            ? ` NOTE: ${unresolvedFoodIds.length} foodId${unresolvedFoodIds.length === 1 ? "" : "s"} not found in FoodLibrary (${unresolvedFoodIds.join(", ")}) — those items were stored as text-only.`
            : "";

        // Upsert-by-name: the scoped client injects userId into the where, so
        // the case-insensitive match only ever sees the caller's own meals.
        const existing = await db.savedMeal.findFirst({
          where: { name: { equals: name, mode: "insensitive" } },
        });

        const defaultServings = input.defaultServings ?? 1;
        if (existing) {
          const updated = await db.savedMeal.update({
            where: { id: existing.id },
            data: {
              name, // latest casing wins
              items: resolvedItems as Prisma.InputJsonValue,
              // Replace semantics: a re-save describes the meal fully — an
              // omitted macros object clears any previously stored macros.
              macros:
                input.macros === undefined
                  ? Prisma.DbNull
                  : (input.macros as Prisma.InputJsonValue),
              defaultServings,
            },
          });
          return {
            id: updated.id,
            name: updated.name,
            updated: true,
            message: `Saved meal "${updated.name}" updated in place (upsert-by-name — no duplicate created).${unresolvedSuffix}`,
          };
        }

        const created = await db.savedMeal.create({
          data: {
            name,
            items: resolvedItems as Prisma.InputJsonValue,
            ...(input.macros !== undefined && { macros: input.macros as Prisma.InputJsonValue }),
            defaultServings,
          },
        });
        return {
          id: created.id,
          name: created.name,
          updated: false,
          message: `Saved meal "${created.name}" created. Log it via log_nutrition(savedMealId: "${created.id}", servings).${unresolvedSuffix}`,
        };
      }),
  );

  server.registerTool(
    "delete_saved_meal",
    {
      title: "Delete a saved meal",
      description:
        "Permanently remove a SavedMeal by id (look ids up via list_saved_meals). " +
        "Past NutritionLog rows that were logged from it are untouched — this only removes the reusable template.",
      inputSchema: { id: z.string().describe("SavedMeal.id from list_saved_meals") },
    },
    async ({ id }) =>
      safe(async () => {
        const db = await getDb();
        await db.savedMeal.delete({ where: { id } });
        return { id, message: "Saved meal deleted" };
      }),
  );

  server.registerTool(
    "apply_plan_revision",
    {
      title: "Apply a plan revision",
      description:
        "Atomically write a PlanRevision and update Plan.planJson to the new full snapshot. Use after reasoning over a note + recent state. snapshotJson is the *complete* plan template after the change (cascades included). Pass resolvedNoteIds for every note this revision folds in — they'll be marked resolved in the same transaction so they drop from pending. " +
        "The snapshot is linted before it's written: structural errors (phase weeks that don't tile 1..totalWeeks, a retest week past totalWeeks) REJECT the write; non-blocking warnings (metadata drift, baseline-on-heavy-day) are returned in the response. " +
        "Plan.weeks/endsOn drift: by default this tool rewrites only the template snapshot, so if totalWeeks changed you must follow up with update_plan_metadata — OR pass cascadeMetadata=true to sync Plan.weeks and Plan.endsOn in the same transaction. Either way, when totalWeeks ≠ Plan.weeks the response carries a metadataDrift block. Goal.targetDate is never auto-changed (event date may intentionally differ from plan end) — use update_plan_metadata for that. " +
        "It also does NOT anchor anything to a specific calendar date — events (races, inserted hikes, vacation days, sick swaps) need apply_day_override on each date. If the user asked to shift, extend, insert, or skip days, your proposal must list those follow-up calls explicitly.",
      inputSchema: {
        planId: z.string(),
        summary: z.string().min(1).max(200),
        reasoning: z.string().min(1),
        snapshotJson: z.unknown().describe("Full ProgramTemplate after the revision"),
        triggerNoteId: z.string().optional(),
        triggerSource: z.enum(["note", "claude", "manual"]).default("claude"),
        resolvedNoteIds: z
          .array(z.string())
          .optional()
          .describe(
            "Notes addressed by this revision. They'll be marked resolved with a reference to the new revision id.",
          ),
        cascadeMetadata: z
          .boolean()
          .optional()
          .describe(
            "When true and the snapshot's totalWeeks differs from Plan.weeks, also update Plan.weeks and Plan.endsOn (= startedOn + totalWeeks*7) in the same transaction, so the calendar's week counter and plan range stay in sync. Does not touch Goal.targetDate.",
          ),
        requestId: RequestIdShape,
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        return withWriteReceipt("apply_plan_revision", input.requestId, db, async (storeReceipt) => {
          // Common mistake: Claude passes snapshotJson as a JSON-encoded string.
          // Auto-recover then validate structural shape.
          let snapshot: unknown = input.snapshotJson;
          if (typeof snapshot === "string") {
            try {
              snapshot = JSON.parse(snapshot);
            } catch {
              throw new Error(
                "snapshotJson was passed as a string but isn't valid JSON. Pass the ProgramTemplate as a plain object.",
              );
            }
          }
          assertValidProgramTemplate(snapshot);

          const plan = await db.plan.findUniqueOrThrow({ where: { id: input.planId } });
          const template = snapshot as ProgramTemplate;

          // Lint the proposed snapshot before writing. Structural errors block;
          // warnings ride along in the response. goalTargetDate isn't used by the
          // template-only rules, so the plan end stands in here.
          const lintFindings: LintFinding[] = lintTemplate(template, {
            weeks: plan.weeks,
            endsOn: plan.endsOn,
            startedOn: plan.startedOn,
            goalTargetDate: plan.endsOn,
          });
          const lintErrors = lintFindings.filter((f) => f.severity === "error");
          if (lintErrors.length > 0) {
            throw new Error(
              `Refusing to apply: the snapshot has ${lintErrors.length} structural error(s). ` +
                lintErrors.map((f) => `[${f.rule}] ${f.message}`).join(" ") +
                " Fix the template and retry.",
            );
          }
          const lintWarnings = lintFindings.filter((f) => f.severity === "warning");
          // Note: "info" findings (e.g. multiple-hikes-one-week from lintActivePlan) are
          // intentionally excluded here — lintTemplate never produces info findings, and
          // advisory info items must not block revisions.

          // Metadata drift / Phase-5 cascade.
          const totalWeeks = template.totalWeeks;
          const weeksChanged = totalWeeks !== plan.weeks;
          const expectedEndsOn = startOfDay(addDays(plan.startedOn, totalWeeks * 7));
          const willCascade = weeksChanged && input.cascadeMetadata === true;

          // Surface drift so the two can't silently diverge even when the coach
          // didn't opt into the cascade. Computed from pre-transaction values —
          // hoisted above the transaction so the full response payload can be
          // assembled inside it for the atomic receipt write.
          const metadataDrift = weeksChanged
            ? {
                planWeeks: plan.weeks,
                snapshotTotalWeeks: totalWeeks,
                currentEndsOn: toDateKey(plan.endsOn),
                expectedEndsOn: toDateKey(expectedEndsOn),
                cascaded: willCascade,
                ...(willCascade
                  ? {}
                  : { fix: "Call update_plan_metadata to sync Plan.weeks/endsOn (and Goal.targetDate if the goal date moved)." }),
              }
            : null;

          const resolveIds = [
            ...new Set([
              ...(input.resolvedNoteIds ?? []),
              ...(input.triggerNoteId ? [input.triggerNoteId] : []),
            ]),
          ];
          return db.$transaction(async (tx) => {
            const r = await tx.planRevision.create({
              data: {
                planId: plan.id,
                triggerNoteId: input.triggerNoteId ?? null,
                triggerSource: input.triggerSource,
                summary: input.summary,
                reasoning: input.reasoning,
                snapshotJson: snapshot as Prisma.InputJsonValue,
              },
            });
            await tx.plan.update({
              where: { id: plan.id },
              data: {
                planJson: snapshot as Prisma.InputJsonValue,
                ...(willCascade ? { weeks: totalWeeks, endsOn: expectedEndsOn } : {}),
              },
            });
            let resolvedCount = 0;
            if (resolveIds.length > 0) {
              const update = await tx.note.updateMany({
                where: { id: { in: resolveIds }, resolvedAt: null },
                data: {
                  resolvedAt: r.createdAt,
                  resolvedReason: `applied via revision ${r.id}`,
                },
              });
              resolvedCount = update.count;
            }
            const payload = {
              revisionId: r.id,
              resolvedNoteCount: resolvedCount,
              warnings: lintWarnings,
              metadataDrift,
              message:
                `Plan revision applied${resolvedCount > 0 ? ` (resolved ${resolvedCount} note(s))` : ""}` +
                (willCascade ? ` — Plan.weeks/endsOn synced to ${totalWeeks}w.` : "") +
                (metadataDrift && !willCascade ? " — metadata drift detected (see metadataDrift); follow up with update_plan_metadata." : "") +
                (lintWarnings.length > 0 ? ` ${lintWarnings.length} lint warning(s).` : ""),
            };
            // Last op in the tx: the receipt commits atomically with the revision.
            await storeReceipt(tx, payload);
            return payload;
          });
        });
      }),
  );

  server.registerTool(
    "update_plan_metadata",
    {
      title: "Extend / shorten / rename plan; shift goal date",
      description:
        "Use this to extend or shorten the plan duration, change the plan end date, rename the plan, or shift the goal target date / race day / event day. " +
        "Patches the active Plan's metadata fields (name, endsOn, weeks) and optionally the parent Goal's targetDate atomically. " +
        "Use this when a plan revision shifted the schedule — apply_plan_revision only rewrites planJson, not the Plan/Goal columns " +
        "that PlanOverview, the calendar's isInPlan range, baseline retest scheduling, and the goal-date pin all read. " +
        "All four fields are optional but at least one must be set. Dates are yyyy-mm-dd in USER_TZ. Keep planJson.totalWeeks in sync " +
        "with `weeks` yourself — this tool does not touch the snapshot.",
      inputSchema: {
        planId: z.string(),
        name: z.string().min(1).max(200).optional(),
        endsOn: DateKeyShape.optional(),
        weeks: z.number().int().min(1).max(104).optional(),
        goalTargetDate: DateKeyShape.optional().describe(
          "If set, also updates the parent Goal.targetDate in the same transaction.",
        ),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        if (
          input.name === undefined &&
          input.endsOn === undefined &&
          input.weeks === undefined &&
          input.goalTargetDate === undefined
        ) {
          throw new Error(
            "Nothing to update — pass at least one of name, endsOn, weeks, or goalTargetDate.",
          );
        }
        const plan = await db.plan.findUniqueOrThrow({ where: { id: input.planId } });
        const planData: Record<string, unknown> = {};
        if (input.name !== undefined) planData.name = input.name;
        if (input.endsOn !== undefined) planData.endsOn = startOfDay(parseDateKey(input.endsOn));
        if (input.weeks !== undefined) planData.weeks = input.weeks;

        await db.$transaction(async (tx) => {
          if (Object.keys(planData).length > 0) {
            await tx.plan.update({ where: { id: plan.id }, data: planData });
          }
          if (input.goalTargetDate !== undefined) {
            await tx.goal.update({
              where: { id: plan.goalId },
              data: { targetDate: startOfDay(parseDateKey(input.goalTargetDate)) },
            });
          }
        });

        const changed: string[] = [];
        if (input.name !== undefined) changed.push("name");
        if (input.endsOn !== undefined) changed.push("endsOn");
        if (input.weeks !== undefined) changed.push("weeks");
        if (input.goalTargetDate !== undefined) changed.push("goalTargetDate");
        return {
          planId: plan.id,
          goalId: plan.goalId,
          updated: changed,
          message: `Plan metadata updated (${changed.join(", ")})`,
        };
      }),
  );

  server.registerTool(
    "baseline_ops",
    {
      title: "Edit baseline tests (patch)",
      description:
        "Surgically add / update / remove baseline tests in the plan's baselineWeek without re-emitting the whole ProgramTemplate. This is the safe path for a one-line baseline change — apply_plan_revision forces a full-snapshot rewrite where a transcription slip can silently corrupt unrelated fields the lint waves through; baseline_ops only touches the tests you name. " +
        "Each op targets a baseline day (dayOfWeek 1-7 or a title substring) and, for update/remove, a test (testName substring or — with a day — a 0-based index). Ops apply sequentially; the first one that can't be applied aborts the whole batch (nothing is written). " +
        "Like apply_plan_revision, the patched template is linted before write (structural errors — a retest week past totalWeeks, an initialWeek out of range, a retest at/before its initial — REJECT the write; warnings ride along in the response) and the change is recorded as a PlanRevision so it's auditable and revertible. " +
        "Baseline tests are template-level — the schedule derives checkpoints from initialWeek/retestWeeks — so writing the patched planJson fully takes effect with no calendar cascade (unlike date overrides). Still propose the change and get approval before calling.",
      inputSchema: {
        planId: z.string(),
        ops: z.array(BaselineOpSchema).min(1),
        summary: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Audit summary for the PlanRevision. Auto-generated from the ops when omitted."),
        reasoning: z.string().min(1).optional().describe("Why this change — stored on the PlanRevision."),
        triggerNoteId: z.string().optional(),
        triggerSource: z.enum(["note", "claude", "manual"]).default("claude"),
        resolvedNoteIds: z
          .array(z.string())
          .optional()
          .describe("Notes addressed by this edit — marked resolved in the same transaction."),
        requestId: RequestIdShape,
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        return withWriteReceipt("baseline_ops", input.requestId, db, async (storeReceipt) => {
          const plan = await db.plan.findUniqueOrThrow({ where: { id: input.planId } });

          // The live snapshot should already be valid (apply_plan_revision gates
          // every write), but assert before patching so a malformed planJson fails
          // loudly here rather than producing a half-typed result.
          const current: unknown = plan.planJson;
          assertValidProgramTemplate(current);
          const tpl = current as ProgramTemplate;

          const { baselineWeek, changes } = applyBaselineOps(tpl.baselineWeek, input.ops);
          const next: ProgramTemplate = { ...tpl, baselineWeek };
          assertValidProgramTemplate(next);

          // Same lint gate as apply_plan_revision: errors block, warnings ride along.
          const lintFindings: LintFinding[] = lintTemplate(next, {
            weeks: plan.weeks,
            endsOn: plan.endsOn,
            startedOn: plan.startedOn,
            goalTargetDate: plan.endsOn,
          });
          const lintErrors = lintFindings.filter((f) => f.severity === "error");
          if (lintErrors.length > 0) {
            throw new Error(
              `Refusing to apply: the patched baseline has ${lintErrors.length} structural error(s). ` +
                lintErrors.map((f) => `[${f.rule}] ${f.message}`).join(" ") +
                " Adjust the ops and retry.",
            );
          }
          const lintWarnings = lintFindings.filter((f) => f.severity === "warning");

          const summary = input.summary ?? summarizeBaselineChanges(changes);
          const reasoning = input.reasoning ?? "Baseline test edit via baseline_ops.";
          const resolveIds = [
            ...new Set([
              ...(input.resolvedNoteIds ?? []),
              ...(input.triggerNoteId ? [input.triggerNoteId] : []),
            ]),
          ];

          return db.$transaction(async (tx) => {
            const r = await tx.planRevision.create({
              data: {
                planId: plan.id,
                triggerNoteId: input.triggerNoteId ?? null,
                triggerSource: input.triggerSource,
                summary,
                reasoning,
                snapshotJson: next as Prisma.InputJsonValue,
              },
            });
            await tx.plan.update({
              where: { id: plan.id },
              data: { planJson: next as Prisma.InputJsonValue },
            });
            let resolvedCount = 0;
            if (resolveIds.length > 0) {
              const update = await tx.note.updateMany({
                where: { id: { in: resolveIds }, resolvedAt: null },
                data: {
                  resolvedAt: r.createdAt,
                  resolvedReason: `applied via revision ${r.id}`,
                },
              });
              resolvedCount = update.count;
            }
            const payload = {
              revisionId: r.id,
              changes,
              resolvedNoteCount: resolvedCount,
              warnings: lintWarnings,
              message:
                `${changes.length} baseline edit(s) applied via revision ${r.id}.` +
                (resolvedCount > 0 ? ` Resolved ${resolvedCount} note(s).` : "") +
                (lintWarnings.length > 0 ? ` ${lintWarnings.length} lint warning(s).` : ""),
            };
            // Last op in the tx: the receipt commits atomically with the revision.
            await storeReceipt(tx, payload);
            return payload;
          });
        });
      }),
  );

  server.registerTool(
    "apply_day_override",
    {
      title: "Override a single day",
      description:
        "PATCH-style partial update for a single date's override on the active plan. " +
        "Only fields you pass are touched: omit a field to leave its current value alone; pass null to clear a previously-set field. " +
        "Pass workoutJson as a full DayTemplate (object, not stringified) to swap the regular blocks; null clears the workout swap. " +
        "workoutJson is validated: must be an object with title (string) and blocks (array of { exercises: [{ name, … }] }); " +
        `dayOfWeek (1..7) and category (upper|lower|zone2-mobility|calisthenics|lower-power|long-endurance|rest) checked when present. ` +
        `Stringified payload must be ≤ ${MAX_DAY_TEMPLATE_BYTES.toLocaleString()} bytes (real DayTemplates are 2–8KB; oversized usually means a full plan snapshot was pasted by mistake). ` +
        "Validation errors name the specific field — read them and fix the named field, don't guess. " +
        "Alternative to workoutJson: pass workoutJsonOps for surgical edits — an array of {op: addExercise|updateExercise|removeExercise, …}. Ops apply to the existing override's workoutJson if one exists, else to the rotation-day template, so you can add/edit/remove one exercise without re-emitting the whole DayTemplate. Mutually exclusive with workoutJson. Examples: " +
        "[{op:'addExercise', block:'Mobility', exercise:{name:'Calf Stretch', durationSec:30}}] adds to the end of the Mobility block. " +
        "[{op:'updateExercise', exerciseName:'Hollow Body Hold', patch:{durationSec:60}}] bumps the duration. " +
        "[{op:'removeExercise', exerciseName:'Bird-Dog'}] drops it. " +
        "If an exerciseName matches in multiple blocks, pass `block` (substring or index) to disambiguate. After ops apply, the result is validated like a full workoutJson — same field-level errors. " +
        "Pass baselineTestNames as an array of testName strings (any test from the program's baselineWeek) to override which baseline tests appear today — " +
        "empty array = no tests; null = revert to rotation default; omit to leave unchanged. " +
        "When you pass workoutJson on a date that has rotation-default baselines AND no prior baseline decision exists on this override, " +
        "you MUST also pass baselineTestNames explicitly (re-list to keep, [] to suppress, swap to replace). Once a baseline decision is on file, " +
        "subsequent calls that only update other fields (e.g. nutritionText) will preserve it. Don't tell the user to ignore the baseline form — own the decision. " +
        "Day-level nutrition has two shapes: nutritionText is free-form prose (e.g. 'hydrate heavily today'); nutritionPlan is structured per-slot meal planning (preworkout/breakfast/lunch/snack/postworkout/dinner) rendered alongside logged meals. " +
        "nutritionPlan is PATCH-merged slot-by-slot against the existing plan: omit a slot to keep it, pass null to clear that slot, pass an object to replace it. Pass null on the whole nutritionPlan field to clear every slot at once. " +
        "Prefer nutritionPlan when prescribing specific meals — it renders structured and shows planned-vs-eaten adherence. " +
        "Returns the list of fields actually changed by this call. " +
        "For applying many overrides atomically (e.g. a 12-day meal-planning batch), use batch_apply_day_overrides — all-or-nothing transaction.",
      inputSchema: ApplyDayOverrideShape,
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const program = await getActiveProgram();
        if (!program) throw new Error("No active plan");
        return applyDayOverrideCore(db, program, input);
      }),
  );

  server.registerTool(
    "clear_day_override",
    {
      title: "Clear a single-day override",
      inputSchema: { date: DateKeyShape },
    },
    async ({ date }) =>
      safe(async () => {
        const program = await getActiveProgram();
        if (!program) throw new Error("No active plan");
        const d = startOfDay(parseDateKey(date));
        const r = await prisma.planDayOverride.deleteMany({
          where: { planId: program.id, date: d },
        });
        return { removed: r.count };
      }),
  );

  server.registerTool(
    "update_goal_targets",
    {
      title: "Update a goal's readiness scoring (targets / rubric / weighted metrics)",
      description:
        "Replace the readiness-targets array — the weighted metrics that define 'ready for the goal' (e.g. body weight ≤ 175 lb, 1.5-mi run ≤ 11:30, max pull-ups ≥ 12). " +
        "Use when adjusting the success criteria / rubric / scoring weights for the goal. " +
        "Each target = { metric, label, target, weight, units, direction, rationale?, gating?, rolling? }. Weights should sum near 1. " +
        "Metric families: weightLb / bodyFatPct / baseline:<test> / hike:* / workout:count / log:<key> / exercise:<canonical name> / rolling:<slug>. " +
        "rolling:* = engine-computed session-consistency window over logged attempt sets (completed workouts with timed sets of rolling.exercise); " +
        "the `rolling` params object ({exercise, minSeconds, hitsPerSession?, attemptCap?, window?}) is REQUIRED for rolling:* metrics and forbidden elsewhere. " +
        "These are snapshots that can REGRESS as old hit-sessions roll out of the window — never re-log them via log_metric; the engine computes them from workout sets. " +
        "Set gating:true on a target to make it a hard gate — readiness is capped at 80 until that target reaches progress ≥ 1; also floors the rarity/Reach tier to no easier than 'rare' while the gate is unrated (no data). " +
        "Read the current targets via get_goal first; this is a full-replace, not a patch.",
      inputSchema: {
        goalId: z.string(),
        // GoalTargetSchema adopted (M5): all required fields (metric, label, units,
        // direction, target, weight) have always been set by the create/update flows.
        // Optional fields (start, rationale) are already optional in the schema,
        // so existing stored targets validate cleanly.
        targets: z.array(GoalTargetSchema).min(1).describe(
          "Full replacement targets array. Each entry: { metric, label, units, direction, target, weight, start?, rationale?, gating?, rolling? }. " +
          "Weights should sum near 1. rolling:* metrics require the rolling params object. Use get_goal to read current targets before replacing.",
        ),
      },
    },
    async ({ goalId, targets }) =>
      safe(async () => {
        const db = await getDb();
        await db.goal.update({
          where: { id: goalId },
          // rolling:* params.exercise canonicalized on write (same doctrine as
          // createGoalCore's attributionHints canonicalization).
          data: { targets: canonicalizeRollingTargets(targets) as Prisma.InputJsonValue },
        });
        return { message: "Targets updated" };
      }),
  );

  // Surgical body-edit ops for update_note.
  const NoteBodyOpSchema = z.discriminatedUnion("op", [
    z.object({
      op: z.literal("append"),
      text: z.string().min(1).describe("Appended on a new line at the end of the body."),
    }),
    z.object({
      op: z.literal("prepend"),
      text: z.string().min(1).describe("Prepended on its own line at the start of the body."),
    }),
    z.object({
      op: z.literal("replace"),
      find: z.string().min(1),
      replace: z.string(),
      all: z
        .boolean()
        .optional()
        .describe("Replace all occurrences (default: first only)."),
    }),
  ]);

  server.registerTool(
    "update_note",
    {
      title: "Edit a note (body, type, target date, resolve)",
      description:
        "Edit an existing note's body, type, or targetDate without losing the note id. " +
        "Common uses: fix a typo, retarget a note to a different date, change a journal entry to a feedback note, or mark a pending audible 'resolved' by rewriting the body. " +
        "Pass only the fields to change; omit the rest. To change type to standing_rule, prefer promote_note (it stamps lastAcknowledgedAt). To delete entirely, use delete_note. " +
        "Note types: journal / audible / feedback / standing_rule / review. Note: open_item is not a retargetable type here — create open items via log_open_item. " +
        "Use bodyOps for surgical edits (append/prepend/replace) without resending the whole body; mutually exclusive with body.",
      inputSchema: {
        id: z.string(),
        body: z.string().optional(),
        bodyOps: z
          .array(NoteBodyOpSchema)
          .min(1)
          .optional()
          .describe(
            "Surgical edits to the note body, applied in order, WITHOUT resending the whole body. " +
            "Mutually exclusive with body. 'replace' errors if find is not present.",
          ),
        type: NoteTypeShape.optional(),
        targetDate: DateKeyShape.nullable().optional().describe(
          "Pass an ISO date to retarget; pass null to clear; omit to leave unchanged",
        ),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        if (input.body !== undefined && input.bodyOps !== undefined) {
          throw new Error(
            "body and bodyOps are mutually exclusive — pass body for a full replace, bodyOps for surgical edits.",
          );
        }

        const data: Record<string, unknown> = {};

        if (input.bodyOps !== undefined) {
          // Load existing note and apply ops in order.
          const existing = await db.note.findUniqueOrThrow({ where: { id: input.id } });
          let current = existing.body;
          for (const op of input.bodyOps) {
            if (op.op === "append") {
              current = current.length ? current + "\n" + op.text : op.text;
            } else if (op.op === "prepend") {
              current = current.length ? op.text + "\n" + current : op.text;
            } else {
              // replace
              if (!current.includes(op.find)) {
                throw new Error(`replace op: "${op.find}" not found in note body.`);
              }
              if (op.all) {
                current = current.split(op.find).join(op.replace);
              } else {
                const idx = current.indexOf(op.find);
                current = current.slice(0, idx) + op.replace + current.slice(idx + op.find.length);
              }
            }
          }
          data.body = current;
        } else if (input.body !== undefined) {
          data.body = input.body;
        }

        if (input.type !== undefined) data.type = input.type;
        if (input.targetDate !== undefined) {
          data.targetDate = input.targetDate ? startOfDay(parseDateKey(input.targetDate)) : null;
        }
        const updated = await db.note.update({
          where: { id: input.id },
          data,
        });
        return { id: updated.id, message: "Note updated" };
      }),
  );

  server.registerTool(
    "update_baseline",
    {
      title: "Update a logged baseline result",
      description:
        "Fix a baseline value/units/date/notes after the fact. Common when the user logs a misinterpreted score (e.g. total weight instead of per-DB). " +
        "Also toggles the capped marker (equipment-ceiling annotation) on an existing result. Patch semantics: only fields you pass are changed.",
      inputSchema: {
        id: z.string(),
        value: z.number().optional(),
        units: z.string().optional(),
        date: z.string().optional().describe("ISO datetime"),
        notes: z.string().nullable().optional(),
        capped: z
          .boolean()
          .optional()
          .describe(
            "Toggle the equipment-ceiling marker after the fact — true when the value hit a fixed load cap (e.g. 65 lb DB), so a plateau there is expected, not a stall. " +
              "Display annotation only; never feeds PR or readiness math. Omit to leave unchanged.",
          ),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const data: Record<string, unknown> = {};
        if (input.value !== undefined) data.value = input.value;
        if (input.units !== undefined) data.units = input.units;
        if (input.date !== undefined) data.date = parseDateInput(input.date);
        if (input.notes !== undefined) data.notes = input.notes;
        if (input.capped !== undefined) data.capped = input.capped;
        const before = await db.baseline.findUniqueOrThrow({ where: { id: input.id } });
        const updated = await db.baseline.update({ where: { id: input.id }, data });
        await syncBaselineUpdateToWorkout({
          testName: updated.testName,
          oldDate: before.date,
          oldValue: before.value,
          newDate: updated.date,
          newValue: updated.value,
          newUnits: updated.units,
          newNotes: updated.notes,
        });
        return { id: updated.id, message: "Baseline updated (workout synced)" };
      }),
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete / remove a note (journal, audible, feedback, standing rule)",
      description:
        "Permanently remove a note by id — any type (journal, audible, feedback, standing_rule, review, open_item). " +
        "PlanRevision.triggerNoteId references are set to null (the audit entry stays but loses the link). " +
        "To resolve a note without deleting (preserves history), use acknowledge_notes. To edit, use update_note.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      safe(async () => {
        const db = await getDb();
        await db.note.delete({ where: { id } });
        return { id, message: "Note deleted" };
      }),
  );

  server.registerTool(
    "promote_note",
    {
      title: "Change a note's type (e.g. promote feedback → standing_rule)",
      description:
        "Change the type of an existing note. The intended use is promoting a feedback-type note that captures a persistent coaching rule into the standing_rule type so it auto-surfaces in get_today_plan. Also accepts type:'review' to promote a note to a first-class review. When promoting to 'standing_rule', lastAcknowledgedAt is stamped to now (override with stampAcknowledged=false to preserve any existing timestamp). Propose before applying — show the user the note text and the target type before calling. Use list_promotable_notes to discover candidates. Note: open_item is not a retargetable type here — create open items via log_open_item.",
      inputSchema: {
        id: z.string().describe("Note id (from list_promotable_notes or get_pending_notes)"),
        type: NoteTypeShape.describe("Target type — usually 'standing_rule'"),
        stampAcknowledged: z
          .boolean()
          .default(true)
          .describe(
            "When promoting to standing_rule, stamp lastAcknowledgedAt = NOW (default true). Pass false to keep any existing timestamp untouched.",
          ),
      },
    },
    async ({ id, type, stampAcknowledged }) =>
      safe(async () => {
        const db = await getDb();
        const existing = await db.note.findUniqueOrThrow({ where: { id } });
        const updated = await db.note.update({
          where: { id },
          data: {
            type,
            lastAcknowledgedAt:
              type === "standing_rule" && stampAcknowledged
                ? new Date()
                : existing.lastAcknowledgedAt,
          },
        });
        return {
          id: updated.id,
          fromType: existing.type,
          toType: updated.type,
          lastAcknowledgedAt: updated.lastAcknowledgedAt,
          message: `Note promoted: ${existing.type} → ${updated.type}`,
        };
      }),
  );

  server.registerTool(
    "promote_note_to_goal",
    {
      title: "Promote a note to a goal (someday or dated)",
      description:
        "Create a goal from an existing note and resolve the note in one operation. " +
        "Propose before applying — show the user the proposed objective and goal fields before calling. " +
        "For a full intake interview (benchmarks, feasibility preview, weighted targets) prefer the interview flow ending in create_goal; " +
        "use this tool when the note is already a well-formed aspiration and you want to resolve it in one step. " +
        "list_goals before retrying on any unclear response — duplicates are not auto-prevented. " +
        "Notes: (1) goal creation and note stamping are two separate writes (non-atomic); on an already-resolved note the goal is still created but priorResolved=true is returned and the stamp is skipped. " +
        "(2) Omit targetDate to create a someday goal — no plan scaffolded, no calendar pin, unrated for rarity; that is a fine default for aspirational notes.",
      inputSchema: {
        noteId: z.string().describe("Note id to promote (from list_promotable_notes includeAspirations=true, or get_pending_notes)"),
        objective: z
          .string()
          .min(3)
          .max(200)
          .describe("Coach-distilled objective — NOT the raw note body. Rewrite for clarity and brevity."),
        kind: z.enum(["fitness", "project"]).default("fitness"),
        flavor: z
          .string()
          .optional()
          .describe(
            "Goal flavor key (e.g. 'hike', 'strength', 'running', 'snowboard'). Validated against the flavor preset list; drives the calendar legend. Omit to use the default hike legend.",
          ),
        targetDate: DateKeyShape.optional().describe(
          "Goal target date (yyyy-mm-dd). Usually omitted → someday goal (no plan scaffolded, no calendar pin, unrated for rarity).",
        ),
        targets: z
          .array(GoalTargetSchema)
          .min(1)
          .optional()
          .describe("Readiness targets (weights summing ~1). Omit when not yet quantified."),
        attributionHints: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Canonical exercise names that count as training this goal (exactly as logged — check get_records_summary). Drives the 'trained Nd ago' indicator.",
          ),
        notes: z
          .string()
          .optional()
          .describe(
            "Additional goal notes. Defaults to a provenance line: \"Promoted from <type> note (<date>): \\\"<body slice 140>\\\"\".",
          ),
      },
    },
    async ({ noteId, objective, kind, flavor, targetDate, targets, attributionHints, notes }) =>
      safe(async () => {
        const db = await getDb();
        // C2: look up note first — validate BEFORE creating anything
        const note = await db.note.findUniqueOrThrow({ where: { id: noteId } });

        // C2: already promoted → return early without creating a duplicate
        if (note.resolvedAt && note.resolvedReason?.startsWith("promoted to goal ")) {
          const existingId = note.resolvedReason.replace("promoted to goal ", "").trim();
          return {
            goalId: existingId,
            priorResolved: true,
            message: `Note was already promoted to goal ${existingId}`,
          };
        }

        // D6: validate flavor key → legend preset
        let legend: ReturnType<typeof legendForFlavor> | undefined;
        if (flavor !== undefined) {
          if (!isFlavorKey(flavor)) {
            throw new Error(
              `Unknown flavor key: "${flavor}". Use one of the preset keys (hike, strength, running, snowboard) or omit.`,
            );
          }
          legend = legendForFlavor(flavor) ?? undefined;
        }

        const parsedDate = targetDate ? parseDateInput(targetDate) : null;

        // Default notes: provenance line quoting the source note body
        const resolvedNotes =
          notes ??
          `Promoted from ${note.type} note (${toDateKey(note.date)}): "${note.body.slice(0, 140)}"`;

        // M1: createGoalCore manages its own transaction — cannot nest.
        // Order: create goal FIRST, then stamp note AFTER. The two writes are
        // intentionally non-atomic; a crash between them leaves the note
        // unresolved (benign — C2 will short-circuit on a retry once the goal
        // is stamped, or the coach can re-call to stamp manually).
        const { goal, planId } = await createGoalCore({
          objective,
          targetDate: parsedDate,
          notes: resolvedNotes,
          kind,
          legend: legend ?? undefined,
          targets,
          attributionHints,
        });

        // Stamp note resolved (skip if a race already resolved it)
        let priorResolved = false;
        if (note.resolvedAt) {
          priorResolved = true;
        } else {
          await db.note.update({
            where: { id: noteId },
            data: {
              resolvedAt: new Date(),
              resolvedReason: `promoted to goal ${goal.id}`,
            },
          });
        }

        return {
          goalId: goal.id,
          planId,
          noteId,
          ...(priorResolved ? { priorResolved: true } : {}),
          message: `Goal created from note: ${objective}${parsedDate === null ? " (someday — no plan scaffolded)" : ""}`,
        };
      }),
  );

  server.registerTool(
    "acknowledge_standing_rule",
    {
      title: "Refresh a standing rule's lastAcknowledgedAt",
      description:
        "Stamp lastAcknowledgedAt = NOW on a standing_rule note. Call when you reference a rule in a coaching turn so its freshness signal reflects continued relevance — stale-looking rules are easier to flag for review. No-op for non-rule notes (returns an error). This is bookkeeping, not a side-effect on the user's plan; no propose-before-apply gate.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      safe(async () => {
        const db = await getDb();
        const existing = await db.note.findUniqueOrThrow({ where: { id } });
        if (existing.type !== "standing_rule") {
          throw new Error(
            `Note ${id} is type='${existing.type}', not 'standing_rule'. Use promote_note first if you want to make it a standing rule.`,
          );
        }
        const updated = await db.note.update({
          where: { id },
          data: { lastAcknowledgedAt: new Date() },
        });
        return { id: updated.id, lastAcknowledgedAt: updated.lastAcknowledgedAt };
      }),
  );

  server.registerTool(
    "delete_measurement",
    {
      title: "Delete / remove a body weight / HR / body-fat measurement",
      description:
        "Remove a body measurement (weight, resting HR, body fat %, etc.) by id. " +
        "Use when a measurement was logged in error or with the wrong value. To correct rather than delete, log a new measurement with the right value.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      safe(async () => {
        await deleteMeasurementCore(id); // also cleans ActivityGoalLink rows (#272)
        return { id, message: "Measurement deleted" };
      }),
  );

  // ── delete_body_metric ───────────────────────────────────────────────────────
  // BodyMetric was append-only by accident: log_body_metric wrote rows and
  // nothing in the app could remove one, so a mistyped RHR was permanent and
  // the only available "correction" was to stack another reading on top.
  server.registerTool(
    "delete_body_metric",
    {
      title: "Delete / remove a wearable body-metric reading (RHR, sleep, SpO₂…)",
      description:
        "Remove one or more body-metric readings — resting HR, sleep score, SpO₂, VO₂ max, HRV, or any ad-hoc key. " +
        "Use when a reading was logged in error, with the wrong value, or twice. To correct a reading rather than remove it, use update_body_metric. " +
        "Address readings by id (from get_metric_history points, or get_body_metrics latest.id) — pass ids:[...] to clear several at once. " +
        "Ids that no longer exist are reported in `missing` rather than failing the batch. " +
        "If you don't have ids, pass key + date (and optionally value): when that resolves to exactly one reading it is deleted, and when it matches several the tool returns the candidates with their ids instead of guessing. " +
        "This is for wearable/body metrics only — use delete_measurement for weight/body-fat and delete_metric for project-goal readings.",
      inputSchema: {
        id: z.string().optional().describe("Reading id. Use this or ids or key+date."),
        ids: z
          .array(z.string())
          .optional()
          .describe("Several reading ids to delete in one call."),
        key: z
          .string()
          .optional()
          .describe("Bare metric key — rhr | sleep_score | spo2 | vo2max | hrv | ad-hoc. Requires date."),
        date: z
          .string()
          .optional()
          .describe("yyyy-mm-dd (USER_TZ) or ISO datetime. Required with key."),
        value: z
          .number()
          .optional()
          .describe("Narrow a key+date match to readings with exactly this value."),
      },
    },
    async (input) =>
      safe(async () => {
        const explicit = [
          ...(input.id ? [input.id] : []),
          ...(input.ids ?? []),
        ];

        if (explicit.length > 0) {
          const { deleted, missing } = await deleteBodyMetricsCore(explicit);
          return {
            deleted,
            missing,
            message:
              `Deleted ${deleted.length} reading${deleted.length === 1 ? "" : "s"}` +
              (missing.length > 0 ? ` — ${missing.length} id(s) not found` : ""),
          };
        }

        if (!input.key || !input.date) {
          throw new Error(
            "Pass id / ids, or key + date. Get ids from get_metric_history (points[].id).",
          );
        }

        const key = normalizeMetricKey(input.key);
        const date = parseDateInput(input.date);
        const candidates = await findBodyMetricsOnDay(key, date, input.value);

        if (candidates.length === 0) {
          throw new Error(
            `No ${key} reading found on ${toDateKey(date)}` +
              (input.value != null ? ` with value ${input.value}` : ""),
          );
        }
        if (candidates.length > 1) {
          // Deterministic over clever: several readings match, so hand back the
          // ids and let the caller name the one it means. Multiple readings a
          // day are legitimate (Watch SpO₂ spot-checks) — guessing would delete
          // real data.
          return {
            ambiguous: true,
            candidates,
            message:
              `${candidates.length} ${key} readings on ${toDateKey(date)} match — ` +
              "call again with id (or ids) to say which.",
          };
        }

        const { deleted } = await deleteBodyMetricsCore([candidates[0].id]);
        return { deleted, missing: [], message: "Body metric reading deleted" };
      }),
  );

  // ── update_body_metric ───────────────────────────────────────────────────────
  server.registerTool(
    "update_body_metric",
    {
      title: "Correct a wearable body-metric reading in place",
      description:
        "Edit an existing body-metric reading — resting HR, sleep score, SpO₂, VO₂ max, HRV, ad-hoc keys — by id. " +
        "Use to fix a mistyped value, a wrong unit, the wrong date, or a reading filed under the wrong key, WITHOUT stacking a second reading on top of the bad one. " +
        "Get the id from get_metric_history (points[].id) or get_body_metrics (latest.id). " +
        "Only the fields you pass change; source and the original createdAt are preserved. To remove the reading entirely use delete_body_metric.",
      inputSchema: {
        id: z.string().describe("Reading id from get_metric_history / get_body_metrics."),
        value: z.number().optional().describe("Corrected numeric reading."),
        unit: z.string().optional().describe("Corrected unit, e.g. bpm | % | ml/kg/min."),
        notes: z.string().optional().describe("Replacement notes. Pass \"\" to clear."),
        date: z
          .string()
          .optional()
          .describe("Move the reading to this day — yyyy-mm-dd (USER_TZ) or ISO datetime."),
        key: z
          .string()
          .optional()
          .describe("Re-file under a different bare metric key (e.g. logged as rhr, was hrv)."),
      },
    },
    async (input) =>
      safe(async () => {
        if (input.value !== undefined && !Number.isFinite(input.value)) {
          throw new Error("value must be a finite number");
        }
        const row = await updateBodyMetricCore(input.id, {
          value: input.value,
          unit: input.unit,
          notes: input.notes === "" ? null : input.notes,
          date: input.date ? parseDateInput(input.date) : undefined,
          key: input.key ? normalizeMetricKey(input.key) : undefined,
        });
        return { ...row, message: "Body metric reading updated" };
      }),
  );

  server.registerTool(
    "delete_baseline",
    {
      title: "Delete / remove a fitness test / baseline result",
      description:
        "Remove a baseline test result (1.5-mi run, max pull-ups, etc.) by id. " +
        "Use when the result was logged with the wrong value or for the wrong test. " +
        "Also removes the mirrored exercise from that day's baseline workout (and deletes the workout if it has no exercises left). " +
        "To correct rather than delete, use update_baseline.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      safe(async () => {
        // Core deletes the row + its ActivityGoalLink rows and syncs the day's
        // mirrored baseline workout (#272).
        await deleteBaselineCore(id);
        return { id, message: "Baseline deleted (workout synced)" };
      }),
  );

  server.registerTool(
    "delete_hike",
    {
      title: "Delete / remove / cancel a hike (completed or planned)",
      description:
        "Remove a hike (completed or planned) by id. Use to delete a hike logged in error, or cancel a planned/scheduled hike that's no longer happening. " +
        "Planned hikes that drop off the calendar this way leave no marker; if you want to record that it was skipped, log a journal note instead before deleting.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      safe(async () => {
        // Core captures the date before deletion (for the mirror-override
        // check below) and cleans ActivityGoalLink rows in the same
        // transaction as the row delete (#272).
        const { date } = await deleteHikeCore(id);
        let message = "Hike deleted";
        if (date) {
          const warn = await orphanedOverrideWarning(date);
          if (warn) message += ` — ${warn}`;
        }
        return { id, message };
      }),
  );

  // ── Footage tools ─────────────────────────────────────────────────────────

  server.registerTool(
    "log_footage",
    {
      title: "Tag a footage clip to a day / exercise",
      description:
        "Create a FootageMarker — metadata only, never media bytes. " +
        "Associates a clip (by filename / capturedAt) to a day and optionally an exercise. " +
        "workoutId is resolved automatically from the day's completed workout — " +
        "call this AFTER log_workout so the FK is set. " +
        "exerciseName is canonicalized via the exercise alias map. " +
        "externalRef is stored as-is and NEVER fetched — goaldmine has zero SSRF surface. " +
        "Use get_day_footage to read markers back.",
      inputSchema: {
        date: DateKeyShape,
        label: z
          .string()
          .min(1)
          .describe("Human caption for the clip, e.g. '24-pull-up PR — hero shot'"),
        kind: z
          .enum(["video", "photo"])
          .default("video")
          .describe("Media type: 'video' or 'photo'. Default: video."),
        filename: z
          .string()
          .optional()
          .describe(
            "Original filename, e.g. 'IMG_4412.mov'. Primary match key ClipForge uses to locate the file on disk.",
          ),
        externalRef: z
          .string()
          .optional()
          .describe(
            "Optional URI, cloud link, or ClipForge clip id. " +
            "STORED ONLY — this server never fetches or dereferences this value.",
          ),
        capturedAt: z
          .string()
          .datetime()
          .optional()
          .describe(
            "ISO 8601 datetime for when the clip was shot (camera EXIF / capture timestamp), " +
            "e.g. '2026-06-18T09:15:00.000Z'. Blank if camera metadata unavailable. " +
            "Used as ClipForge disambiguation key when filename collides. Pass verbatim from camera metadata.",
          ),
        exerciseName: z
          .string()
          .optional()
          .describe(
            "Exercise this clip captures, e.g. 'Pull-Up'. Canonicalized via the exercise alias map before storage. " +
            "Omit for whole-day / non-exercise footage.",
          ),
        taskType: z
          .enum(["workout", "hike", "baseline", "other"])
          .optional()
          .describe(
            "What kind of session this clip belongs to. " +
            "Omit when the day is a standard workout day — it will be clear from context.",
          ),
        highlight: z
          .boolean()
          .default(false)
          .describe(
            "Mark this as the hero / featured shot — the clip ClipForge leads the Reel with. " +
            "At most one marker per day should be highlighted, but this is not enforced.",
          ),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const dayStart     = startOfDay(parseDateInput(input.date));
        const workoutId    = await resolveWorkoutIdForDay(dayStart); // footage-core.ts
        const exerciseName = input.exerciseName
          ? canonicalExerciseName(input.exerciseName)
          : null;

        // CRIT-1: guard against Invalid Date from the datetime string
        let capturedAt: Date | null = null;
        if (input.capturedAt) {
          const d = new Date(input.capturedAt);
          capturedAt = isNaN(d.getTime()) ? null : d;
        }

        const marker = await db.footageMarker.create({
          data: {
            date:        dayStart,
            label:       input.label,
            kind:        input.kind ?? "video",
            filename:    input.filename ?? null,
            externalRef: input.externalRef ?? null,
            capturedAt,
            exerciseName,
            taskType:    input.taskType ?? null,
            highlight:   input.highlight ?? false,
            workoutId,
          },
        });

        return { id: marker.id, message: "Footage marker logged" };
      }),
  );

  server.registerTool(
    "get_day_footage",
    {
      title: "Get day structure + footage markers",
      description:
        "Return the ordered day structure (programWeek/Day, goal narrative, exercises with PR flags, taskType) " +
        "plus all FootageMarkers for the given date — the exact shape ClipForge consumes to assemble a Reel. " +
        "Markers are ordered: highlight-first, then capturedAt ascending, then createdAt ascending. " +
        "exercises[] comes from the day's completed workout (orderIndex order); " +
        "isPR=true when the exercise's all-time best was set on this day. " +
        "NOTE: this tool runs a full exercise-summaries scan for PR detection — call once per day, not per marker. " +
        "Use log_footage to add markers; delete_footage to remove them.",
      inputSchema: {
        date: DateKeyShape,
      },
    },
    async ({ date }) =>
      safe(async () => {
        const db = await getDb();
        const dayStart = startOfDay(parseDateInput(date));
        const dayEnd   = endOfDay(dayStart);
        const dateStr  = toDateKey(dayStart);

        // 1. Completed workout + exercises ordered by orderIndex
        const workout = await db.workout.findFirst({
          where: { startedAt: { gte: dayStart, lte: dayEnd }, status: "completed" },
          orderBy: { startedAt: "desc" },
          include: { exercises: { orderBy: { orderIndex: "asc" } } },
        });

        // 2. PR detection — getExerciseSummaries full scan (single-user, acceptable for v1)
        const summaries = await getExerciseSummaries();
        const summaryByName = new Map(summaries.map(s => [s.name, s]));

        // 3. Day context for weekIndex + todayTask
        const r = await resolveDay(dayStart);

        // 4. Narrative-caption goal (#300): the rotation owner under a
        //    Program, legacy focus goal otherwise — the caption names the
        //    goal the day actually served. (The old query's extra
        //    `active: true` belt is covered by invariant: the focus goal
        //    cannot be untracked, and a rotation owner's plan is active.)
        const focusGoal = (await getRotationOwnerGoal()).goal;

        // 5. Footage markers — highlight-first, then capturedAt asc, then createdAt asc
        const rawMarkers = await db.footageMarker.findMany({
          where: { date: { gte: dayStart, lte: dayEnd } },
          orderBy: [
            { highlight: "desc" },
            { capturedAt: "asc" },
            { createdAt: "asc" },
          ],
        });

        // 6. Build exercises[] with canonicalized names + PR flags
        const exercises = (workout?.exercises ?? []).map(ex => {
          const canonical = canonicalExerciseName(ex.name);
          const s         = summaryByName.get(canonical);
          const isPR      = s != null && s.bestDate >= dayStart && s.bestDate <= dayEnd;
          return { name: canonical, order: ex.orderIndex, isPR };
        });

        return {
          date: dateStr,
          day: {
            programWeek: r.weekIndex,
            programDay:  r.rotationDay,
            goal: focusGoal
              ? { objective: focusGoal.objective, kind: focusGoal.kind }
              : null,
            exercises,
            taskType: r.todayTask,
          },
          markers: rawMarkers.map(m => ({
            id:           m.id,
            label:        m.label,
            kind:         m.kind,
            filename:     m.filename,
            externalRef:  m.externalRef,
            capturedAt:   m.capturedAt?.toISOString() ?? null, // ISO string — no Date objects
            exerciseName: m.exerciseName,
            highlight:    m.highlight,
          })),
        };
      }),
  );

  server.registerTool(
    "delete_footage",
    {
      title: "Delete a footage marker",
      description:
        "Remove a FootageMarker by id. " +
        "Use get_day_footage to find marker ids. " +
        "Deletion is permanent — there is no undo.",
      inputSchema: {
        id: z
          .string()
          .describe("FootageMarker id to delete — find via get_day_footage"),
      },
    },
    async ({ id }) =>
      safe(async () => {
        const db = await getDb();
        await db.footageMarker.delete({ where: { id } });
        return { id, message: "Footage marker deleted" };
      }),
  );

  server.registerTool(
    "update_workout",
    {
      title: "Edit a logged workout's header fields",
      description:
        "PATCH-style partial update for an already-logged Workout. " +
        "Only fields you pass are touched: omit a field to leave it unchanged; pass null on a nullable field (title, notes, source, sourceUrl) to clear it. " +
        "Use for fixing a wrong title, rewording the session notes (e.g. correcting framing on a cycling note), changing source attribution, or correcting startedAt drift. " +
        "Does NOT touch exercises or sets — use update_workout_exercise / update_workout_set for those. " +
        "status accepts planned | completed | skipped. Returns the list of fields actually changed.",
      inputSchema: {
        id: z.string(),
        title: z.string().nullish().describe("null clears; omit to leave unchanged."),
        notes: z.string().nullish().describe("null clears; omit to leave unchanged."),
        source: z.string().nullish().describe("e.g. 'manual', 'strong.app', 'claude', 'imported'. null clears."),
        sourceUrl: z.string().nullish(),
        startedAt: z.string().optional().describe("ISO datetime, e.g. 2026-05-02T15:59:00-06:00. Omit to leave unchanged."),
        status: z.enum(["planned", "completed", "skipped"]).optional(),
      },
    },
    async (input) =>
      safe(async () => {
        // ISO validity guard stays in the MCP handler (core receives a Date).
        let startedAt: Date | undefined;
        if (input.startedAt !== undefined) {
          const d = new Date(input.startedAt);
          if (Number.isNaN(d.getTime())) throw new Error(`startedAt is not a valid ISO datetime: ${input.startedAt}`);
          startedAt = d;
        }
        return updateWorkoutCore(input.id, {
          title: input.title,
          notes: input.notes,
          source: input.source,
          sourceUrl: input.sourceUrl,
          startedAt,
          status: input.status,
        });
      }),
  );

  server.registerTool(
    "update_workout_exercise",
    {
      title: "Edit one exercise on a logged workout",
      description:
        "PATCH-style update for a single WorkoutExercise row (one exercise within a logged session). " +
        "Pass the exercise's id (look it up via export_workout with format:'json' or 'markdown' — the default 'strong' format omits ids). Edits name, equipment, notes, or orderIndex. " +
        "Does NOT add or remove exercises and does NOT touch sets — use update_workout_set for set-level edits. " +
        "null clears nullable fields (equipment, notes). Returns the list of fields actually changed.",
      inputSchema: {
        id: z.string(),
        name: z.string().min(1).optional(),
        equipment: z.string().nullish(),
        notes: z.string().nullish(),
        orderIndex: z.number().int().min(0).optional(),
      },
    },
    async (input) =>
      safe(async () => {
        const data: Prisma.WorkoutExerciseUpdateInput = {};
        const updatedFields: string[] = [];
        if (input.name !== undefined) { data.name = input.name; updatedFields.push("name"); }
        if (input.equipment !== undefined) { data.equipment = input.equipment; updatedFields.push("equipment"); }
        if (input.notes !== undefined) { data.notes = input.notes; updatedFields.push("notes"); }
        if (input.orderIndex !== undefined) { data.orderIndex = input.orderIndex; updatedFields.push("orderIndex"); }
        if (updatedFields.length === 0) {
          return { id: input.id, updatedFields, message: "No fields provided — nothing changed." };
        }
        await prisma.workoutExercise.update({ where: { id: input.id }, data });  // non-scoped model — raw prisma is intentional
        return {
          id: input.id,
          updatedFields,
          message: `Exercise updated (changed: ${updatedFields.join(", ")}). Other fields preserved.`,
        };
      }),
  );

  server.registerTool(
    "update_workout_set",
    {
      title: "Edit one set on a logged workout",
      description:
        "PATCH-style update for a single Set row (one set within a logged exercise). " +
        "Pass the set's id (look it up via export_workout with format:'json' or 'markdown' — the default 'strong' format omits ids). Edits setIndex, reps, weightLb, durationSec, distanceMi, rpe, or notes. " +
        "Use to correct a mis-logged rep count, weight, RPE, or annotation without re-logging the whole workout. " +
        "null clears nullable fields (all metric fields and notes). Returns the list of fields actually changed.",
      inputSchema: {
        id: z.string(),
        setIndex: z.number().int().min(0).optional(),
        reps: z.number().int().min(0).nullish(),
        weightLb: z.number().min(0).nullish(),
        durationSec: z.number().min(0).nullish(),
        distanceMi: z.number().min(0).nullish(),
        rpe: z.number().min(0).max(10).nullish(),
        notes: z.string().nullish(),
      },
    },
    async (input) =>
      safe(async () =>
        updateWorkoutSetCore(input.id, {
          setIndex: input.setIndex,
          reps: input.reps,
          weightLb: input.weightLb,
          durationSec: input.durationSec,
          distanceMi: input.distanceMi,
          rpe: input.rpe,
          notes: input.notes,
        }),
      ),
  );

  server.registerTool(
    "workout_ops",
    {
      title: "Atomic structural edits to a logged workout",
      description:
        "Apply a sequence of add/remove operations on a logged Workout in one all-or-nothing transaction. " +
        "Use when you need to fix a logged session by adding a forgotten exercise/set or removing a wrongly-logged one — covers the structural gap left by update_workout / update_workout_exercise / update_workout_set, which only edit existing rows. " +
        "Ops are applied sequentially; any failure rolls the whole batch back, so you never end up with an orphaned exercise that has no sets. " +
        "Op types: " +
        "{op:'addExercise', workoutId, exercise:{name, equipment?, notes?, orderIndex?, sets?:[{setIndex, reps?, weightLb?, durationSec?, distanceMi?, rpe?, notes?}]}} — appends an exercise (orderIndex defaults to max+1) with optional initial sets. " +
        "{op:'removeExercise', exerciseId} — drops one WorkoutExercise (cascade-deletes its sets). " +
        "{op:'addSet', workoutExerciseId, set:{setIndex?, reps?, weightLb?, durationSec?, distanceMi?, rpe?, notes?}} — adds a set (setIndex defaults to max+1). " +
        "{op:'removeSet', setId} — drops one set. " +
        "Look up IDs via export_workout with format:'json' or 'markdown' (the default 'strong' format omits ids). For pure metric edits (changing a rep count, fixing a title), prefer update_workout / update_workout_set — they're simpler and don't need the transaction.",
      inputSchema: {
        ops: z.array(WorkoutOpSchema).min(1).describe("Operations applied in order, atomically."),
        requestId: RequestIdShape,
      },
    },
    async ({ ops, requestId }) =>
      safe(async () =>
        withWriteReceipt("workout_ops", requestId, await getDb(), () => workoutOpsCore(ops)),
      ),
  );

  server.registerTool(
    "delete_workout",
    {
      title: "Delete / remove a logged workout / session",
      description:
        "Permanently remove a Workout row by id. Cascade-deletes its exercises and sets — irreversible, use carefully. " +
        "Common reasons: duplicate import from a Strong paste, accidental log, or a test-data row. " +
        "Records (PRs) recompute from remaining workouts on next read; the deleted session no longer contributes.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) =>
      safe(async () => {
        await deleteWorkoutCore(id);
        return { id, message: "Workout deleted" };
      }),
  );

  server.registerTool(
    "add_goal_reference",
    {
      title: "Attach a URL / link / reference document to a goal",
      description:
        "Append a reference (URL, trail report, route guide, article, pasted doc snippet) to a goal so it persists across coaching turns. " +
        "Use when the user shares a link about their goal — trail conditions, a training article, a race course PDF, equipment guides. " +
        "Optional claudeSummary captures the key takeaway from the reference so future turns don't have to re-fetch. " +
        "Read existing references via get_goal. Update an existing reference's summary via update_goal_reference.",
      inputSchema: {
        goalId: z.string(),
        kind: z.enum(["url", "doc"]),
        value: z.string().min(1),
        label: z.string().optional(),
        claudeSummary: z.string().optional(),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const goal = await db.goal.findUniqueOrThrow({ where: { id: input.goalId } });
        const refs = (Array.isArray(goal.references) ? goal.references : []) as Array<Record<string, unknown>>;
        const next = [
          ...refs,
          {
            id: crypto.randomUUID(),
            kind: input.kind,
            value: input.value,
            label: input.label,
            claudeSummary: input.claudeSummary,
            addedAt: new Date().toISOString(),
          },
        ];
        await db.goal.update({
          where: { id: input.goalId },
          data: { references: next as unknown as Prisma.InputJsonValue },
        });
        return { count: next.length, message: "Reference added" };
      }),
  );

  server.registerTool(
    "update_goal_legend",
    {
      title: "Set or clear a goal's calendar legend",
      description:
        "Replace the goal's legend array (drives the calendar legend AND which icons render in cells). Pass empty array OR omit `legend` to reset to the built-in default. Each entry = { icon, label, kind } where kind ∈ {trained, hike-completed, hike-planned, override, goal-date, baseline}: trained=days a workout exists, hike-completed=logged outdoor day, hike-planned=upcoming hike, override=custom day-level marker, goal-date=the goal's target date pin, baseline=days a baseline test is scheduled (◎N marker). Closed enum; passing a `kind` outside this set fails Zod validation and returns an error envelope — new render conditions need a code change. `icon` is a free-form string (any emoji or character); only `kind` is enumerated.\n\nPreset legends (single-line JSON, pick + adapt to the goal's flavor):\nhike: [{\"icon\":\"●\",\"label\":\"Trained\",\"kind\":\"trained\"},{\"icon\":\"🥾\",\"label\":\"Outdoor day\",\"kind\":\"hike-completed\"},{\"icon\":\"🥾\",\"label\":\"Hike planned\",\"kind\":\"hike-planned\"},{\"icon\":\"⛏️\",\"label\":\"Custom day\",\"kind\":\"override\"},{\"icon\":\"🏔️\",\"label\":\"Goal date\",\"kind\":\"goal-date\"},{\"icon\":\"◎\",\"label\":\"Baseline due\",\"kind\":\"baseline\"}]\nstrength: [{\"icon\":\"●\",\"label\":\"Trained\",\"kind\":\"trained\"},{\"icon\":\"🏋️\",\"label\":\"Heavy day\",\"kind\":\"override\"},{\"icon\":\"🏆\",\"label\":\"Meet day\",\"kind\":\"goal-date\"},{\"icon\":\"◎\",\"label\":\"Baseline due\",\"kind\":\"baseline\"}]\nrunning: [{\"icon\":\"●\",\"label\":\"Trained\",\"kind\":\"trained\"},{\"icon\":\"🏃\",\"label\":\"Long run\",\"kind\":\"override\"},{\"icon\":\"🥇\",\"label\":\"Race day\",\"kind\":\"goal-date\"},{\"icon\":\"◎\",\"label\":\"Baseline due\",\"kind\":\"baseline\"}]\nsnowboard: [{\"icon\":\"●\",\"label\":\"Trained\",\"kind\":\"trained\"},{\"icon\":\"🏂\",\"label\":\"Ride day\",\"kind\":\"override\"},{\"icon\":\"🎿\",\"label\":\"Season opener\",\"kind\":\"goal-date\"},{\"icon\":\"◎\",\"label\":\"Baseline due\",\"kind\":\"baseline\"}]\n\nWhen you create or activate a non-hike goal, propose a goal-appropriate legend immediately. Follow 'Propose before applying' — show the proposed legend, get approval, then call this tool (or pass `legend` directly to create_goal). If the user names a flavor ('use the strength legend'), apply the matching preset without further prompting.",
      inputSchema: {
        goalId: z.string(),
        legend: LegendSchema.optional().describe(
          "Full legend array. Pass empty array or omit to reset to the default legend.",
        ),
      },
    },
    async ({ goalId, legend }) =>
      safe(async () => {
        const db = await getDb();
        const next =
          legend && legend.length > 0
            ? (legend as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull;
        await db.goal.update({
          where: { id: goalId },
          data: { legend: next },
        });
        return {
          message:
            legend && legend.length > 0
              ? `Legend updated (${legend.length} entries)`
              : "Legend reset to default",
        };
      }),
  );

  server.registerTool(
    "create_goal",
    {
      title: "Create a new goal (with optional legend, targets, and attribution hints)",
      description:
        "Create a new Goal. The new goal does NOT automatically become the focus goal unless no other focused goal currently exists, and it does NOT join any Program — under an active Program the day keeps being driven by the Program's rotation-owning goal regardless of focus. To make the new goal drive Today: for Program users, attach it with attach_goal_to_program (or manage Programs via create_program / update_program / set_program_status); for tenants without a Program, use the set_active_goal compat shim (propose-before-switching covenant applies — and mind its blast radius: switching focus into a DIFFERENT Program deactivates the entire current one). Pass `legend` inline to set goal-flavor iconography in the same call (otherwise the calendar uses the default hike-flavored legend until you call update_goal_legend separately). Empty array OR omitting `legend` are equivalent — both leave the goal on the default legend. `targetDate` is optional — omit for a someday goal (no calendar pin, no plan scaffolded, unrated for rarity — that is a fine default). Plan scaffolding for DATED fitness goals is Program-aware: with an ACTIVE Program nothing is auto-scaffolded (the Program owns the rotation — no generic template battery is stamped); with no active Program the legacy generic program-template plan is scaffolded to the target date. Pass `scaffoldPlan` to override either default; the result's `scaffolded` field reports what actually happened. If you receive an unclear response, call list_goals BEFORE retrying — duplicates are not auto-prevented.",
      inputSchema: {
        objective: z.string().min(1).max(200),
        targetDate: DateKeyShape.optional().describe(
          "Goal target date (yyyy-mm-dd, USER_TZ midnight). Omit to create a someday goal with no calendar pin and no plan scaffolded.",
        ),
        notes: z.string().optional(),
        kind: z.enum(["fitness", "project"]).default("fitness").describe(
          "Goal domain; determines which tool pack Claude uses. fitness = workout/hike/baseline tools; project = schedule_item/log_metric/GitHub tools.",
        ),
        copyFromGoalId: z
          .string()
          .optional()
          .describe("Copy targets array from this existing goal (any status)"),
        legend: LegendSchema.optional().describe(
          "Calendar legend; see update_goal_legend description for preset examples by goal flavor",
        ),
        targets: z
          .array(GoalTargetSchema)
          .min(1)
          .optional()
          .describe(
            "Readiness targets captured during the intake interview (weights summing ~1). " +
              "Each target drives a per-target progress bar in compute_readiness. " +
              "Set gating:true on a target to make it a hard gate — score capped at 80 until cleared; also floors the rarity/Reach tier to no easier than 'rare' while the gate is unrated (no data). " +
              "rolling:<slug> metrics are engine-computed session-consistency windows over logged attempt sets " +
              "(params required via the target's `rolling` object; snapshots that can regress — never log them by hand).",
          ),
        coachFeasibility: z
          .object({
            tier: z.enum(RARITY_TIERS),
            rationale: z.string().min(1),
          })
          .optional()
          .describe(
            "Seed the coach feasibility override from the intake interview. " +
              "Stored in the exact set_goal_feasibility shape ({tier, rationale, assessedAt, assessedBy:\"coach\"}). " +
              "Drives the coach-tier badge until the user's numbers override it.",
          ),
        attributionHints: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Canonical exercise names that count as training this goal (exactly as logged — check get_records_summary). " +
              "Drives the 'trained Nd ago' indicator on the goals page and in list_goals/get_goal.",
          ),
        template: z.enum(["career"]).optional().describe(
          "Seed default readiness targets from a curated template when `targets` is omitted. " +
          "'career' = job-hunt/networking pack: cumulative log:applications_sent / log:outreach_messages / " +
          "log:interviews / log:coffee_chats + snapshot log:connections (weights sum 1.0). " +
          "Numbers are starting defaults — interview the user and adapt via update_goal_targets. " +
          "Requires kind='project'; ignored when `targets` is provided. " +
          "Cannot be combined with copyFromGoalId unless explicit targets are provided."
        ),
        scaffoldPlan: z
          .boolean()
          .optional()
          .describe(
            "Override the plan-scaffolding default for a DATED FITNESS goal. Omitted (default): Program-aware — " +
              "tenants with an ACTIVE Program get NO auto-scaffolded plan (the Program owns the rotation; the generic " +
              "program-template baseline battery is never stamped), while tenants with no active Program keep the legacy " +
              "auto-scaffold (generic program-template plan sized to the target date). " +
              "true = force the scaffold even under an active Program; false = suppress it even with no Program. " +
              "Ignored for someday (no targetDate) and project goals — they never scaffold a plan.",
          ),
      },
    },
    async ({ objective, targetDate, notes, kind, copyFromGoalId, legend, targets, coachFeasibility, attributionHints, template, scaffoldPlan }) =>
      safe(async () => {
        const parsedDate = targetDate ? parseDateInput(targetDate) : null;

        // Resolve targets BEFORE any DB write — a template/kind or template/copyFromGoalId
        // mismatch throws here and safe() converts it to a normal tool error; createGoalCore
        // is never reached, so zero goal rows are created (mirrors resolve_open_item's
        // read-check-throw-before-write shape, tools.ts:2887-2917).
        const resolvedTargets = resolveTemplateTargets({ template, targets, kind, copyFromGoalId });
        const seededFromTemplate = template !== undefined && targets === undefined;

        const { goal, planId, scaffolded } = await createGoalCore({
          objective,
          targetDate: parsedDate,
          notes,
          kind,
          copyFromGoalId,
          legend,
          targets: resolvedTargets,
          coachFeasibility,
          attributionHints,
          scaffoldPlan,
        });

        // Non-blocking stack warning — compute after create so the new goal is included.
        let stackWarning: { stackTier: string; message: string } | null = null;
        try {
          const stack = await computeStackRarity();
          if (stack.tier === "legendary") {
            stackWarning = {
              stackTier: "legendary",
              message:
                "Adding this goal pushes the active stack to legendary — near-impossible in the time set. Consider recalibrating dates, pausing a goal, or talking through priorities.",
            };
          } else if (stack.tier === "epic") {
            stackWarning = {
              stackTier: "epic",
              message:
                "Adding this goal pushes the active stack to epic — extremely demanding. Consider recalibrating dates, pausing a goal, or talking through priorities.",
            };
          }
        } catch {
          // Stack warning is advisory — never let it fail the create.
        }

        const baseMsg =
          `Goal created: ${objective}` +
          `${legend && legend.length > 0 ? " (with custom legend)" : ""}` +
          `${seededFromTemplate ? " (seeded from career template)" : ""}`;
        // B7/G7: name the suppression when a DATED FITNESS goal did not
        // scaffold — either the caller said so (scaffoldPlan:false) or the
        // Program-aware default kicked in. Project/someday messages unchanged.
        const suppressedNote =
          parsedDate !== null && kind === "fitness" && !scaffolded
            ? scaffoldPlan === false
              ? " (no plan scaffolded — suppressed by scaffoldPlan:false)"
              : " (no plan auto-scaffolded — an active Program owns the rotation; pass scaffoldPlan:true to force the generic template plan)"
            : "";
        const message = parsedDate === null
          ? `${baseMsg} (someday — no plan scaffolded; add a target date later to scaffold one)`
          : `${baseMsg}${suppressedNote}`;

        return {
          goalId: goal.id,
          planId,
          scaffolded,
          message,
          stackWarning,
        };
      }),
  );

  // --------------------------------------------------------------------------
  // Batch tools. Each wraps N operations in a single Prisma $transaction so
  // the whole batch either commits or rolls back together. Operations run
  // sequentially within the txn, so an op that establishes a precondition
  // (e.g. a baseline decision via apply_day_override) is visible to later ops
  // in the same batch — the audible-with-baselines guard won't re-fire.
  // On any op throwing, the txn rolls back and the response names the index
  // of the failing op plus the underlying error.
  // --------------------------------------------------------------------------

  const MAX_BATCH_SIZE = 50;

  server.registerTool(
    "batch_apply_day_overrides",
    {
      title: "Apply many day overrides atomically (batch / bulk / transactional)",
      description:
        "Apply multiple apply_day_override operations in one all-or-nothing transaction. " +
        "Use for multi-day plans (HelloFresh-style 12-day meal layout, vacation cascade, week-long rest block) where partial application would leave the calendar half-updated. " +
        "Each operation has the same shape as a single apply_day_override call. Operations run sequentially within the transaction: an earlier op's baselineTestNames decision is visible to a later op on the same date, so the audible-with-baselines guard doesn't re-fire mid-batch. " +
        `Max ${MAX_BATCH_SIZE} operations per call. On any failure the entire batch rolls back; the response names the failing index, the date being processed, and the underlying error so you can fix and retry.`,
      inputSchema: {
        operations: z
          .array(ApplyDayOverrideSchema)
          .min(1)
          .max(MAX_BATCH_SIZE)
          .describe("Array of apply_day_override inputs, applied sequentially in one txn."),
      },
    },
    async ({ operations }) =>
      safe(async () => {
        const db = await getDb();
        const program = await getActiveProgram();
        if (!program) throw new Error("No active plan");
        const results = await db.$transaction(async (tx) => {
          const out: ApplyDayOverrideResult[] = [];
          for (let i = 0; i < operations.length; i++) {
            try {
              out.push(await applyDayOverrideCore(tx, program, operations[i]!));
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              throw new Error(
                `batch_apply_day_overrides failed at operation [${i}] (date=${operations[i]!.date}): ${msg}. ` +
                  `Transaction rolled back; no operations applied. Fix this op and retry the batch.`,
              );
            }
          }
          return out;
        });
        return {
          applied: results.length,
          results,
          message: `Batch applied ${results.length} override${results.length === 1 ? "" : "s"} atomically.`,
        };
      }),
  );

  server.registerTool(
    "batch_log_nutrition",
    {
      title: "Log many meals atomically (batch / bulk nutrition entry)",
      description:
        "Log multiple meals in one all-or-nothing transaction. " +
        "Use for bulk meal entry — a full HelloFresh week, prepped meal-prep schedule, or replaying meals from a paper log. " +
        "Each operation has the same shape as a single log_nutrition call (mealType, items[]?, notes?, macros?, date?, savedMealId?, servings?) — saved-meal references resolve inside the transaction with the same scaling/precedence rules as log_nutrition. " +
        `Max ${MAX_BATCH_SIZE} operations per call. On any failure the entire batch rolls back; the response names the failing index and the underlying error.`,
      inputSchema: {
        operations: z
          .array(LogNutritionSchema)
          .min(1)
          .max(MAX_BATCH_SIZE)
          .describe("Array of log_nutrition inputs, applied sequentially in one txn."),
        requestId: RequestIdShape,
      },
    },
    async ({ operations, requestId }) =>
      safe(async () => {
        const db = await getDb();
        return withWriteReceipt("batch_log_nutrition", requestId, db, (storeReceipt) =>
          db.$transaction(async (tx) => {
            const out: { id: string; message: string }[] = [];
            for (let i = 0; i < operations.length; i++) {
              try {
                out.push(await logNutritionCore(tx, operations[i]!));
              } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                throw new Error(
                  `batch_log_nutrition failed at operation [${i}]: ${msg}. ` +
                    `Transaction rolled back; no meals were logged. Fix this op and retry.`,
                );
              }
            }
            const payload = {
              applied: out.length,
              results: out,
              message: `Batch logged ${out.length} meal${out.length === 1 ? "" : "s"} atomically.`,
            };
            // Last op in the tx: the receipt commits atomically with the batch.
            await storeReceipt(tx, payload);
            return payload;
          }),
        );
      }),
  );

  server.registerTool(
    "batch_log_note",
    {
      title: "Log many notes atomically (batch / bulk note entry)",
      description:
        "Log multiple notes in one all-or-nothing transaction. " +
        "Use for bulk note creation — importing a backlog of standing rules, attaching journal entries across many dates, or seeding feedback for a planning session. " +
        "Each operation has the same shape as a single log_note call (body, type?, targetDate?). Types: journal / audible / feedback / standing_rule / review. type='standing_rule' stamps lastAcknowledgedAt for each, same as the single-op tool. " +
        `Max ${MAX_BATCH_SIZE} operations per call. On any failure the entire batch rolls back; the response names the failing index and the underlying error.`,
      inputSchema: {
        operations: z
          .array(LogNoteSchema)
          .min(1)
          .max(MAX_BATCH_SIZE)
          .describe("Array of log_note inputs, applied sequentially in one txn."),
        requestId: RequestIdShape,
      },
    },
    async ({ operations, requestId }) =>
      safe(async () => {
        const db = await getDb();
        return withWriteReceipt("batch_log_note", requestId, db, (storeReceipt) =>
          db.$transaction(async (tx) => {
            const out: { id: string; message: string }[] = [];
            for (let i = 0; i < operations.length; i++) {
              try {
                out.push(await logNoteCore(tx, operations[i]!));
              } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                throw new Error(
                  `batch_log_note failed at operation [${i}]: ${msg}. ` +
                    `Transaction rolled back; no notes were logged. Fix this op and retry.`,
                );
              }
            }
            const payload = {
              applied: out.length,
              results: out,
              message: `Batch logged ${out.length} note${out.length === 1 ? "" : "s"} atomically.`,
            };
            // Last op in the tx: the receipt commits atomically with the batch.
            await storeReceipt(tx, payload);
            return payload;
          }),
        );
      }),
  );

  server.registerTool(
    "acknowledge_lint_finding",
    {
      title: "Acknowledge a lint finding as intentional",
      description:
        "Acknowledge a lint finding as intentional so it moves to lint_plan's `suppressed` list instead of cluttering active findings. " +
        "Acknowledged by the finding's content fingerprint, so if the underlying values change (e.g. the goal date is updated) the acknowledgement stops matching and the finding resurfaces automatically. " +
        "Pass `fingerprint` from lint_plan for precision; omit it and the tool resolves it from the single active finding matching `rule`. " +
        "NOT for fixing a real problem — only for deliberate, reviewed exceptions (e.g. Longs Peak buffer where Goal.targetDate intentionally precedes plan end). " +
        "Reverse with clear_lint_acknowledgement.",
      inputSchema: {
        rule: z
          .string()
          .describe("The lint rule to acknowledge, exactly as it appears in the finding (e.g. 'goal-date-vs-plan-end')."),
        note: z
          .string()
          .min(1)
          .describe("Why this finding is intentional, e.g. 'Longs Peak buffer — goal date intentionally precedes plan end'."),
        fingerprint: z
          .string()
          .optional()
          .describe(
            "Content fingerprint from lint_plan. If omitted, the tool resolves it automatically from the single active finding with this rule. " +
            "Required when more than one active finding shares the same rule.",
          ),
      },
    },
    async ({ rule, note, fingerprint }) =>
      safe(async () => {
        const db = await getDb();
        // Resolve fingerprint if not provided.
        let resolvedFingerprint = fingerprint;
        if (resolvedFingerprint === undefined) {
          const { findings } = await lintActivePlan();
          const matching = findings.filter((f) => f.rule === rule && !f.suppressed);
          if (matching.length === 0) {
            throw new Error(`No active finding with rule '${rule}' to acknowledge.`);
          }
          if (matching.length > 1) {
            throw new Error(
              `Multiple findings with rule '${rule}' — pass the specific fingerprint from lint_plan.`,
            );
          }
          resolvedFingerprint = matching[0].fingerprint ?? fingerprintFinding(rule, matching[0].context);
        }

        // #300: the SAME rotation plan lint_plan runs on — getActiveProgram()
        // (snapshot.id is a Plan id, frozen #277 contract), matching
        // lintActivePlan's own #297 resolution so an ack always lands on the
        // plan whose findings it suppresses.
        const programSnapshot = await getActiveProgram();
        const plan = programSnapshot
          ? await db.plan.findFirst({ where: { id: programSnapshot.id } })
          : null;
        if (!plan) {
          throw new Error(
            "No active rotation plan found — the active Program has no rotation (or no plan is active). Nothing to acknowledge against.",
          );
        }
        const existing: LintAcknowledgement[] = Array.isArray(plan.lintAcknowledgements)
          ? (plan.lintAcknowledgements as LintAcknowledgement[])
          : [];
        const ack: LintAcknowledgement = {
          rule,
          fingerprint: resolvedFingerprint,
          note,
          at: new Date().toISOString(),
        };
        const updated = [...existing, ack];
        await db.plan.update({
          where: { id: plan.id },
          data: { lintAcknowledgements: updated },
        });
        return {
          planId: plan.id,
          message: `Acknowledged lint finding '${rule}' — it will appear in lint_plan's suppressed list.`,
          acknowledgementCount: updated.length,
          fingerprint: resolvedFingerprint,
        };
      }),
  );

  server.registerTool(
    "clear_lint_acknowledgement",
    {
      title: "Remove a lint acknowledgement",
      description:
        "Remove a previously stored lint acknowledgement so the finding resurfaces in lint_plan's active findings. " +
        "Pass `fingerprint` to remove a single precise ack; pass `rule` to remove ALL acks for that rule (e.g. when clearing after a template revision). " +
        "At least one of `rule` or `fingerprint` must be provided.",
      inputSchema: {
        rule: z
          .string()
          .optional()
          .describe("Remove all acknowledgements whose rule matches this value."),
        fingerprint: z
          .string()
          .optional()
          .describe(
            "Remove the single acknowledgement matching this content fingerprint. More precise than rule.",
          ),
      },
    },
    async ({ rule, fingerprint }) =>
      safe(async () => {
        const db = await getDb();
        if (rule === undefined && fingerprint === undefined) {
          throw new Error("Provide at least one of `rule` or `fingerprint`.");
        }
        // #300: same rotation-plan resolution as acknowledge_lint_finding /
        // lintActivePlan above — one source of truth for "the linted plan".
        const programSnapshot = await getActiveProgram();
        const plan = programSnapshot
          ? await db.plan.findFirst({ where: { id: programSnapshot.id } })
          : null;
        if (!plan) {
          throw new Error(
            "No active rotation plan found — the active Program has no rotation (or no plan is active). Nothing to clear.",
          );
        }
        const existing: LintAcknowledgement[] = Array.isArray(plan.lintAcknowledgements)
          ? (plan.lintAcknowledgements as LintAcknowledgement[])
          : [];
        const filtered = existing.filter((ack) => {
          if (fingerprint !== undefined && ack.fingerprint === fingerprint) return false;
          if (fingerprint === undefined && rule !== undefined && ack.rule === rule) return false;
          return true;
        });
        const removed = existing.length - filtered.length;
        await db.plan.update({
          where: { id: plan.id },
          data: { lintAcknowledgements: filtered },
        });
        const label = fingerprint !== undefined ? `fingerprint '${fingerprint}'` : `rule '${rule}'`;
        return {
          planId: plan.id,
          message:
            removed > 0
              ? `Removed ${removed} acknowledgement${removed === 1 ? "" : "s"} for ${label}.`
              : `No matching acknowledgement found for ${label}.`,
          removed,
        };
      }),
  );

  // ── grant_bonus_xp ──────────────────────────────────────────────────────────
  server.registerTool(
    "grant_bonus_xp",
    {
      title: "Grant coach bonus XP",
      description:
        "Award XP for effort the plan doesn't automatically capture — e.g. 'Pushed through on 4h sleep'. " +
        "Appears in the app's XP log (✦ marked). reason is shown verbatim in the app. " +
        "Attribute must be a valid id for the active goal kind (STR|END|MOB|CON for fitness); " +
        "omit for overall-only XP. Amount capped 1–500. " +
        "Per operating rules: propose before applying — share the XP amount, reason, and attribute with " +
        "the user before calling this tool. " +
        "Idempotent on (date, amount, reason): retrying a failed call returns alreadyGranted:true " +
        "with the existing row instead of inserting a duplicate.",
      inputSchema: {
        amount: z.number().int().min(1).max(500).describe("XP to grant (1–500)"),
        reason: z
          .string()
          .min(3)
          .max(300)
          .describe("Why — shown verbatim in the app's XP log"),
        attribute: z
          .string()
          .optional()
          .describe(
            "Attribute id for the current goal's kind — the Program's rotation-owning goal when a Program is active, else the focus goal (e.g. STR|END|MOB|CON for fitness). " +
              "Omit for overall-only XP.",
          ),
        date: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Defaults to today (user TZ). Format: yyyy-mm-dd"),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        // 1. Resolve the pack-gating goal for attribute validation (#300):
        //    rotation owner ?? legacy focus — the SAME composition the XP
        //    engine's own goal-context uses (#299), so a granted attribute is
        //    always valid for the pack the ledger will render it under.
        const goal =
          (await getRotationOwnerGoal()).goal ??
          (await db.goal.findFirst({
            where: { isFocus: true },
            orderBy: { updatedAt: "desc" },
            select: { id: true, kind: true },
          }));
        const pack = rulePackForGoal(goal?.kind ?? "fitness");
        const validIds = pack.attributes.map((a) => a.id);

        if (input.attribute !== undefined) {
          if (!validIds.includes(input.attribute)) {
            throw new Error(
              `Invalid attribute "${input.attribute}" for goal kind "${pack.goalKind}". ` +
                `Valid ids: ${validIds.join(", ")}`,
            );
          }
          if (!goal) {
            throw new Error(
              "No rotation-owning or focused goal to validate the attribute against — omit the attribute field to grant overall-only XP.",
            );
          }
        }

        // 2. Parse date — bare yyyy-mm-dd treated as USER_TZ midnight
        const date = input.date ? parseDateInput(input.date) : startOfDay(new Date());

        // 3. Idempotency check: return existing row rather than inserting a duplicate.
        //    Keyed on (date, amount, reason) — covers the retry case where the coach
        //    re-sends the same bonus on the same day for the same reason.
        const existing = await db.gameBonusXp.findFirst({
          where: { date, amount: input.amount, reason: input.reason },
          select: { id: true, amount: true, reason: true, attribute: true, date: true },
        });
        if (existing) {
          const existingState = await computeGameState();
          return {
            granted: {
              id: existing.id,
              amount: existing.amount,
              reason: existing.reason,
              attribute: existing.attribute,
              dateKey: toDateKey(existing.date),
            },
            newState: {
              level: existingState.level,
              xp: existingState.xp,
              attributes: existingState.attributes.map((a) => ({ id: a.id, level: a.level })),
            },
            alreadyGranted: true,
          };
        }

        // 4. Persist
        const row = await db.gameBonusXp.create({
          data: {
            date,
            amount: input.amount,
            reason: input.reason,
            attribute: input.attribute ?? null,
            source: "coach",
          },
        });

        // 5. Return condensed new state
        const newState = await computeGameState();

        return {
          granted: {
            id: row.id,
            amount: row.amount,
            reason: row.reason,
            attribute: row.attribute,
            dateKey: toDateKey(row.date),
          },
          newState: {
            level: newState.level,
            xp: newState.xp,
            attributes: newState.attributes.map((a) => ({ id: a.id, level: a.level })),
          },
          alreadyGranted: false,
        };
      }),
  );

  // ── update_goal ─────────────────────────────────────────────────────────────
  server.registerTool(
    "update_goal",
    {
      title: "Update a goal's objective, target date, status, or attribution hints",
      description:
        "Partial update — only the fields you pass are changed; omit anything you want to leave unchanged. " +
        "targetDate here is the GOAL pin shown on the calendar (e.g. summit day). " +
        "Setting a targetDate on a goal that has no plan auto-scaffolds a plan from now to that date. " +
        "To shift the plan length / endsOn / plan metadata, follow up with update_plan_metadata after this call. " +
        "Per operating rules: propose the change and get explicit approval before calling. " +
        "status ∈ {active, abandoned} — 'achieved' is rejected here; use complete_goal to mark a goal achieved (it captures the completion snapshot, awards XP, and archives the goal) or reopen_goal to un-achieve one. " +
        "To change which goal drives Today/Calendar use the set_active_goal tool. " +
        "attributionHints: pass an array to set/replace canonical exercise names; pass null to clear; omit to leave unchanged.",
      inputSchema: {
        goalId: z.string().describe("The goal id to update"),
        objective: z
          .string()
          .min(3)
          .max(200)
          .optional()
          .describe("New objective text (min 3 chars)"),
        targetDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "use yyyy-mm-dd")
          .nullable()
          .optional()
          .describe(
            "New goal target date in yyyy-mm-dd (USER_TZ midnight), null to clear (make this a someday goal), or omit to leave unchanged. " +
              "Setting a non-null date on a plan-less goal auto-scaffolds a plan from now to that date. " +
              "Plan length / endsOn cascades go through update_plan_metadata.",
          ),
        status: z
          .enum(["active", "achieved", "abandoned"])
          .optional()
          .describe("Goal lifecycle status"),
        notes: z
          .string()
          .nullable()
          .optional()
          .describe("Free-form goal notes; pass null to clear"),
        attributionHints: z
          .array(z.string().min(1))
          .nullable()
          .optional()
          .describe(
            "Canonical exercise names that count as training this goal (exactly as logged — check get_records_summary). " +
              "Pass an array to set/replace; pass null to clear; omit to leave unchanged. " +
              "Values are canonicalized via the exercise alias map on write.",
          ),
      },
    },
    async (input) =>
      safe(async () => {
        // REQ-010: 'achieved' is redirected to complete_goal/reopen_goal — those
        // cores capture the completion snapshot, award XP, and (un)archive the
        // goal correctly. A bare status write here would leave completedAt/
        // completionSnapshot out of sync with status (see R3's degraded-row guard).
        if (input.status === "achieved") {
          throw new Error(
            "Use complete_goal to mark a goal achieved (it captures the completion snapshot, awards XP, and archives the goal). To un-achieve, use reopen_goal.",
          );
        }

        const db = await getDb();
        const goal = await db.goal.findUnique({
          where: { id: input.goalId },
          select: { id: true, objective: true, targetDate: true, status: true, notes: true },
        });
        if (!goal) throw new Error(`Goal not found: ${input.goalId}`);

        const data: Record<string, unknown> = {};
        if (input.objective !== undefined) data.objective = input.objective;
        if (input.targetDate !== undefined) data.targetDate = input.targetDate ? parseDateInput(input.targetDate) : null;
        if (input.status !== undefined) data.status = input.status;
        if (input.notes !== undefined) data.notes = input.notes;
        // D3 attributionHints: nullable-optional — null clears (Prisma.JsonNull), array replaces.
        // Canonicalized via canonicalExerciseName (same as create_goal / promote_note_to_goal paths).
        if (input.attributionHints !== undefined) {
          data.attributionHints =
            input.attributionHints === null
              ? Prisma.JsonNull
              : input.attributionHints.length === 0
                ? Prisma.JsonNull
                : (input.attributionHints.map((h) => canonicalExerciseName(h)) as unknown as Prisma.InputJsonValue);
        }

        if (Object.keys(data).length === 0) {
          return {
            id: goal.id,
            message: "No fields provided — nothing changed.",
            goal: {
              objective: goal.objective,
              targetDate: goal.targetDate ? toDateKey(goal.targetDate) : null,
              status: goal.status,
            },
          };
        }

        const updated = await db.goal.update({
          where: { id: input.goalId },
          data,
          select: { id: true, objective: true, targetDate: true, status: true },
        });

        // D2 hook: if a non-null targetDate was set, ensure the goal has a plan
        let planScaffolded = false;
        let scaffoldedPlanId: string | null = null;
        if (input.targetDate) {
          const parsedDate = parseDateInput(input.targetDate);
          const ensure = await ensurePlanForGoalCore(input.goalId, parsedDate);
          planScaffolded = ensure.created;
          scaffoldedPlanId = ensure.planId;
        }

        const baseMsg = `Goal updated: ${updated.objective}`;
        const message =
          planScaffolded && scaffoldedPlanId
            ? `${baseMsg} (plan scaffolded → ${updated.targetDate ? toDateKey(updated.targetDate) : ""})`
            : baseMsg;

        return {
          id: updated.id,
          message,
          planScaffolded,
          planId: scaffoldedPlanId,
          goal: {
            objective: updated.objective,
            targetDate: updated.targetDate ? toDateKey(updated.targetDate) : null,
            status: updated.status,
          },
        };
      }),
  );

  // ── complete_goal ────────────────────────────────────────────────────────────
  server.registerTool(
    "complete_goal",
    {
      title: "Complete and archive a goal — the completion ceremony",
      description:
        "Marks a goal 'achieved': freezes a completion snapshot (readiness, per-target start→final, feasibility tier, days elapsed), " +
        "awards goal.achieved XP (derived from weeks-elapsed + targets-met, capped), releases focus, pauses its plan, and archives it off the calendar/Today. " +
        "Reversible via reopen_goal — no confirm flag needed. " +
        "Backdatable: pass date (yyyy-mm-dd, USER_TZ) for the TRUE finish date if it wasn't today — the snapshot is computed as of end of that day and the XP event lands on that dateKey (fully retroactive). " +
        "Per operating rules: propose this before calling — show the user what completing will do (focus release, plan pause, calendar removal) and get explicit approval. " +
        "After a successful call: narrate the ceremony payload (xp.awarded, badgesUnlocked, level change, snapshot highlights); offer to run generate_completion_card for a shareable image; " +
        "if focusReleased is true, remainingActiveGoals lists the candidates — run the set_active_goal propose-before-switching covenant (call list_goals, state what will change, get approval) before picking a new focus, don't assume one. " +
        "Also offer a post-goal retrospective session (now or later) — see log_goal_retrospective.",
      inputSchema: {
        goalId: z.string().describe("Goal to complete"),
        date: z
          .string()
          .optional()
          .describe(
            "Completion date yyyy-mm-dd (USER_TZ). Defaults to today. Backdatable — snapshot computed as of end of that day. " +
              "Not in the future; not before the goal's creation.",
          ),
      },
    },
    async ({ goalId, date }) =>
      safe(async () => {
        // REQ-008/V5 (architecture-v2-revisions.md): the pre/post
        // computeGameStateFresh() diff that used to live here has moved INTO
        // completeGoalCore (goal-completion.ts) — it's the same data the
        // core now freezes onto the completion snapshot's `ceremony` field
        // (best-effort second write; see that file's comments), so this
        // handler just reads the diff off the result instead of computing
        // its own second pair of calls.
        const result = await completeGoalCore(goalId, date ? parseDateInput(date) : undefined);
        const { badgesUnlocked, levelBefore, levelAfter } = result.ceremony;

        const parts = [
          `"${result.goal.objective}" completed — +${result.snapshot.xpAwardedAtCompletion} XP`,
        ];
        if (badgesUnlocked.length > 0) {
          parts.push(`${badgesUnlocked.length} badge${badgesUnlocked.length === 1 ? "" : "s"} unlocked`);
        }
        if (levelAfter > levelBefore) {
          parts.push(`leveled up to ${levelAfter}`);
        }
        const message =
          parts.join(", ") +
          (result.focusReleased
            ? ". Focus released — run the set_active_goal covenant before picking a new one."
            : ".");

        return {
          goal: {
            id: result.goal.id,
            objective: result.goal.objective,
            kind: result.goal.kind,
            status: result.goal.status,
            completedAtDateKey: result.snapshot.completedDateKey,
          },
          snapshot: result.snapshot,
          xp: { awarded: result.snapshot.xpAwardedAtCompletion, ruleId: "goal.achieved" },
          badgesUnlocked,
          levelBefore,
          levelAfter,
          focusReleased: result.focusReleased,
          planDeactivated: result.planDeactivatedIds,
          remainingActiveGoals: result.remainingActiveGoals,
          message,
        };
      }),
  );

  // ── reopen_goal ──────────────────────────────────────────────────────────────
  server.registerTool(
    "reopen_goal",
    {
      title: "Reopen a completed goal (reverses complete_goal)",
      description:
        "Un-achieves a goal: restores status='active', clears completedAt/the completion snapshot (returned here as discardedSnapshot before it's discarded), and re-tracks it (active=true). " +
        "Does NOT restore focus or reactivate its plan — those are independent decisions; follow up with set_active_goal and/or set_plan_active if you want to resume them (hints.latestPlanId names the plan to resume). " +
        "XP/badges from the goal.achieved event disappear automatically on next recompute (fully derived, no persisted counters to fix up). " +
        "The retrospective (if one was logged) is untouched and survives — it's human-authored and independent of completion state.",
      inputSchema: {
        goalId: z.string().describe("Goal to reopen"),
      },
    },
    async ({ goalId }) =>
      safe(async () => {
        const result = await reopenGoalCore(goalId);
        return {
          goal: {
            id: result.goal.id,
            objective: result.goal.objective,
            kind: result.goal.kind,
            status: result.goal.status,
          },
          discardedSnapshot: result.discardedSnapshot,
          hints: result.hints,
        };
      }),
  );

  // ── log_goal_retrospective ───────────────────────────────────────────────────
  server.registerTool(
    "log_goal_retrospective",
    {
      title: "Write or replace a goal's post-completion reflection",
      description:
        "Co-authored post-goal reflection — full-replace (writes the whole reflection; there is no partial patch). Guard: the goal must be status='achieved' (complete it first). " +
        "Flow: gather evidence BEFORE drafting — compare_dates(goal.createdAt → completedAt) for the arc, get_metric_trend/get_exercise_history for the numbers that moved, get_latest_review for standing context. " +
        "Co-draft the reflection WITH the user in their own voice — this is not a coach monologue. Only call this tool after the user has explicitly approved the drafted text (propose-before-applying). " +
        "Survives reopen_goal and re-completion — retrospective is never touched by either core. Returns the previous version (if any) so you can show a diff.",
      inputSchema: {
        goalId: z.string().describe("Goal to attach the reflection to"),
        reflection: z.string().min(1).describe("The reflection narrative, in the user's voice"),
        wins: z.array(z.string()).optional().describe("Concrete wins/highlights from the arc"),
        challenges: z.array(z.string()).optional().describe("What was hard or nearly derailed it"),
        lessons: z.array(z.string()).optional().describe("What the user learned — for next time"),
        nextSteps: z.array(z.string()).optional().describe("Follow-on intentions (a new goal, a habit to keep, etc.)"),
        authoredWith: z
          .enum(["user", "user+coach"])
          .optional()
          .describe("Who wrote this. Defaults 'user+coach' (the usual co-drafted case)."),
      },
    },
    async (input) =>
      safe(async () => {
        const db = await getDb();
        const goal = await db.goal.findUnique({
          where: { id: input.goalId },
          select: { id: true, objective: true, status: true, retrospective: true },
        });
        if (!goal) throw new Error(`Goal not found: ${input.goalId}`);
        if (goal.status !== "achieved") {
          throw new Error(
            "This goal isn't completed yet — complete the goal first (complete_goal), then log the retrospective.",
          );
        }

        const previousRetrospective = parseGoalRetrospective(goal.retrospective);

        const retrospective: GoalRetrospective = {
          version: 1,
          updatedAt: new Date().toISOString(),
          authoredWith: input.authoredWith ?? "user+coach",
          reflection: input.reflection,
          ...(input.wins !== undefined ? { wins: input.wins } : {}),
          ...(input.challenges !== undefined ? { challenges: input.challenges } : {}),
          ...(input.lessons !== undefined ? { lessons: input.lessons } : {}),
          ...(input.nextSteps !== undefined ? { nextSteps: input.nextSteps } : {}),
        };

        await db.goal.update({
          where: { id: input.goalId },
          data: { retrospective: retrospective as unknown as Prisma.InputJsonValue },
        });

        return {
          goal: { id: goal.id, objective: goal.objective },
          retrospective,
          previousRetrospective,
        };
      }),
  );

  // ── delete_goal ─────────────────────────────────────────────────────────────
  server.registerTool(
    "delete_goal",
    {
      title: "Permanently delete a goal and cascade its plan tree",
      description:
        "PERMANENT and irreversible. Cascades: deletes all Plans, PlanRevisions, PlanDayOverrides, " +
        "ScheduledItems, and LogEntries linked to this goal. " +
        "Workouts, measurements, hikes, nutrition logs, notes, and baselines are NOT goal-linked and survive deletion. " +
        "Hikes logged against this goal (goalId = this goal's id) also survive — their goalId is nulled out by the database (onDelete: SetNull) and they are re-attributed to the focus goal at read time. " +
        "(prefer update_goal status='abandoned' for a soft lifecycle end that preserves history) " +
        "Per operating rules: propose the deletion to the user, describe what will be cascaded, " +
        "and get their explicit approval in chat BEFORE calling this tool. " +
        "Pass confirm:true only after the user has approved.",
      inputSchema: {
        goalId: z.string().describe("The goal id to delete"),
        confirm: z
          .boolean()
          .describe(
            "Must be true. Propose the deletion and get the user's explicit approval in chat first. " +
              "Never pass true without user confirmation.",
          ),
      },
    },
    async ({ goalId, confirm }) =>
      safe(async () => {
        const db = await getDb();
        if (confirm !== true) {
          throw new Error(
            "confirm must be true. Propose the deletion to the user first — explain what will be cascaded — " +
              "and get their explicit approval before retrying with confirm:true.",
          );
        }

        const goal = await db.goal.findUnique({
          where: { id: goalId },
          select: { id: true, objective: true },
        });
        if (!goal) throw new Error(`Goal not found: ${goalId}`);

        // Collect cascade counts before delete so the response is informative.
        const [plans, scheduledItems, logEntries] = await Promise.all([
          db.plan.findMany({
            where: { goalId },
            select: {
              id: true,
              _count: { select: { revisions: true, overrides: true } },
            },
          }),
          db.scheduledItem.count({ where: { goalId } }),
          db.logEntry.count({ where: { goalId } }),
        ]);

        const planCount = plans.length;
        const revisionCount = plans.reduce((sum, p) => sum + p._count.revisions, 0);
        const overrideCount = plans.reduce((sum, p) => sum + p._count.overrides, 0);

        // Prisma cascades (onDelete: Cascade) handle the children automatically.
        await db.goal.delete({ where: { id: goalId } });

        return {
          deleted: { id: goal.id, objective: goal.objective },
          cascaded: {
            plans: planCount,
            revisions: revisionCount,
            overrides: overrideCount,
            scheduledItems,
            logEntries,
          },
          message:
            `Goal "${goal.objective}" deleted. Cascaded: ${planCount} plan(s), ` +
            `${revisionCount} revision(s), ${overrideCount} day override(s), ` +
            `${scheduledItems} scheduled item(s), ${logEntries} log entry/entries. ` +
            "Workouts, measurements, hikes, nutrition logs, notes, and baselines were NOT deleted.",
        };
      }),
  );

  server.registerTool(
    "update_goal_reference",
    {
      title: "Write back an ingested summary (or updated label) onto a goal reference",
      description:
        "Write back the distilled takeaway after reading/ingesting a goal reference (URL or doc) the user attached. " +
        "Use after fetching the link's content: store the method/key insights as claudeSummary so future sessions don't re-fetch. " +
        "Read references (and their ids) via get_goal. " +
        "At least one of claudeSummary or label must be supplied — passing neither returns an error.",
      inputSchema: {
        goalId: z.string(),
        referenceId: z
          .string()
          .describe("Reference id from get_goal's references[]"),
        claudeSummary: z
          .string()
          .min(1)
          .max(2000)
          .optional()
          .describe(
            "Distilled takeaway from ingesting the reference — persists across coaching sessions and renders in the app",
          ),
        label: z
          .string()
          .max(120)
          .optional()
          .describe("Optional friendlier display label"),
      },
    },
    async ({ goalId, referenceId, claudeSummary, label }) =>
      safe(async () => {
        const db = await getDb();
        if (!claudeSummary && !label) {
          throw new Error("At least one of claudeSummary or label must be provided.");
        }

        const goal = await db.goal.findUnique({ where: { id: goalId } });
        if (!goal) throw new Error(`Goal not found: ${goalId}`);

        const refs = (
          Array.isArray(goal.references) ? goal.references : []
        ) as Array<Record<string, unknown>>;

        const idx = refs.findIndex((r) => r.id === referenceId);
        if (idx === -1) {
          const available = refs
            .map((r) => `${r.id} (${r.label ?? r.value})`)
            .join(", ");
          throw new Error(
            `Reference id "${referenceId}" not found on goal "${goalId}". ` +
              `Available ids: ${available || "none"}`,
          );
        }

        const updated = { ...refs[idx] };
        if (claudeSummary !== undefined) updated.claudeSummary = claudeSummary;
        if (label !== undefined) updated.label = label;

        const next = [...refs];
        next[idx] = updated;

        await db.goal.update({
          where: { id: goalId },
          data: { references: next as unknown as Prisma.InputJsonValue },
        });

        return {
          id: referenceId,
          message: "Reference updated",
          reference: {
            id: updated.id,
            kind: updated.kind,
            label: updated.label,
            claudeSummary: updated.claudeSummary,
          },
        };
      }),
  );

  // ── set_goal_feasibility ─────────────────────────────────────────────────────
  server.registerTool(
    "set_goal_feasibility",
    {
      title: "Set or clear a coach feasibility override for a goal",
      description:
        "Store or clear a coach-override feasibility tier for a goal. " +
        "Tiers: common → uncommon → rare → epic → legendary (higher = harder; legendary = 'near-impossible in the time set'). " +
        "Pass tier + rationale to override the computed tier. tier REQUIRES rationale — explain why the computed rating is wrong or needs adjustment. " +
        "Omit tier (pass neither tier nor rationale) to clear the override and revert to the computed rating. " +
        "Returns { coach, computed } so you can see both sides immediately. " +
        "Note: an override on a someday goal (no targetDate) is stored but excluded from stack math until the goal gets a targetDate.",
      inputSchema: {
        goalId: z.string().describe("Goal id; use list_goals to discover"),
        tier: z
          .enum(RARITY_TIERS)
          .optional()
          .describe(
            "Coach override tier. Requires rationale. Omit to clear the override.",
          ),
        rationale: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Required when setting tier. Explain why the computed rating needs adjustment.",
          ),
      },
    },
    async ({ goalId, tier, rationale }) =>
      safe(async () => {
        const db = await getDb();
        // Tier requires rationale
        if (tier !== undefined && !rationale) {
          throw new Error(
            "rationale is required when setting a tier — explain why the computed rating needs adjustment.",
          );
        }

        const goal = await db.goal.findUnique({
          where: { id: goalId },
          select: { id: true, targetDate: true, targets: true, kind: true, coachFeasibility: true },
        });
        if (!goal) throw new Error(`Goal not found: ${goalId}`);

        let newCoachFeasibility: Prisma.InputJsonValue | typeof Prisma.JsonNull;
        if (tier === undefined) {
          // Clear override
          newCoachFeasibility = Prisma.JsonNull;
        } else {
          newCoachFeasibility = {
            tier,
            rationale: rationale!,
            assessedAt: new Date().toISOString(),
            assessedBy: "coach",
          };
        }

        await db.goal.update({
          where: { id: goalId },
          data: { coachFeasibility: newCoachFeasibility },
        });

        const updatedRow = await db.goal.findUniqueOrThrow({
          where: { id: goalId },
          select: { coachFeasibility: true },
        });

        const coach = parseCoachFeasibilityLocal(updatedRow.coachFeasibility);
        const computed = await computeGoalFeasibility({
          id: goal.id,
          targetDate: goal.targetDate,
          targets: goal.targets,
          kind: goal.kind,
        });

        return { coach, computed };
      }),
  );

  // ── set_goal_tracked ─────────────────────────────────────────────────────────
  server.registerTool(
    "set_goal_tracked",
    {
      title: "Track or untrack a goal",
      description:
        "Toggle whether a goal is tracked (active). " +
        "tracked=true: goal contributes events to the calendar, goal pill lights up, included in cross-goal conflict detection. " +
        "tracked=false: goal is silenced from the calendar and Today strip. " +
        "Guard: the focus goal cannot be untracked — switch focus to another goal first (error text passes through from the guard). " +
        "Does not affect the goal's plan (use set_plan_active to pause/resume the plan separately). " +
        "(To switch focus, use the set_active_goal MCP compat shim — mind its cross-Program blast radius: switching into a different Program deactivates the entire current one. Program membership itself is managed by the Program pack: create_program / attach_goal_to_program / set_program_status.)",
      inputSchema: {
        goalId: z.string().describe("Goal id; use list_goals to discover"),
        tracked: z.boolean().describe("true = track the goal; false = untrack it"),
      },
    },
    async ({ goalId, tracked }) =>
      safe(async () => {
        const result = await setGoalTrackedCore(goalId, tracked);
        return {
          goalId: result.id,
          active: result.active,
          message: result.active ? "Goal is now tracked" : "Goal is now untracked",
        };
      }),
  );

  // ── set_plan_active ──────────────────────────────────────────────────────────
  server.registerTool(
    "set_plan_active",
    {
      title: "Pause or resume a goal's plan",
      description:
        "Pause (active=false) or resume (active=true) a goal's plan. " +
        "Pause silences the plan's retest and rotation markers — retest checkpoints and prescribed workouts no longer generate day events. " +
        "The goal's target-date marker stays on the calendar (it is a Goal-level field, not a Plan-level field). " +
        "Resume re-activates the most recent plan. " +
        "Guard: the focus goal's plan cannot be paused — switch focus to another goal first (error text passes through from the guard). " +
        "Defensive no-op when resuming a goal that has no plan. " +
        "(To switch focus, use the set_active_goal MCP compat shim — mind its cross-Program blast radius: switching into a different Program deactivates the entire current one. Under a Program, which goal's plan drives the day is a Program concern — manage it via create_program / attach_goal_to_program / set_program_status rather than focus flips.)",
      inputSchema: {
        goalId: z.string().describe("Goal id; use list_goals to discover"),
        active: z
          .boolean()
          .describe("true = resume the plan; false = pause it"),
      },
    },
    async ({ goalId, active }) =>
      safe(async () => {
        const result = await setPlanActiveCore(goalId, active);
        return {
          goalId: result.goalId,
          planId: result.planId,
          active: result.active,
          message: result.active ? "Plan resumed" : "Plan paused",
        };
      }),
  );

  // ── preview_goal_feasibility ─────────────────────────────────────────────────
  server.registerTool(
    "preview_goal_feasibility",
    {
      title: "Preview stack rarity for a hypothetical goal (creates nothing)",
      description:
        "Compute what the stack rarity WOULD BE if a hypothetical goal were added — without creating anything. " +
        "Runs the same math as create_goal's stackWarning, plus returns the hypothetical goal's own per-target feasibility. " +
        "Built for the Phase-3 intake interview: 'If I commit to X by date Y, what does that do to my stack?' " +
        "Tiers: common → uncommon → rare → epic → legendary (higher = harder). " +
        "The hypothetical goal uses norms for a fresh start (no observed history). " +
        "list_goals count is unchanged after this call. " +
        "Targets shape: {metric, label, units, direction, target, weight} — e.g. {metric:'weightLb', label:'Body weight', units:'lb', direction:'decrease', target:155, weight:1}.",
      inputSchema: {
        targets: z
          .array(GoalTargetSchema)
          .min(1)
          .describe(
            "Targets for the hypothetical goal. Same shape as update_goal_targets.",
          ),
        targetDate: DateKeyShape.optional().describe(
          "Optional target date for the hypothetical goal (yyyy-mm-dd). Omit for a someday goal (unrated, excluded from stack math).",
        ),
        kind: z
          .enum(["fitness", "project"])
          .default("fitness")
          .describe("Goal domain; determines which norm pack is used."),
      },
    },
    async ({ targets, targetDate, kind }) =>
      safe(async () => {
        const parsedDate = targetDate ? parseDateInput(targetDate) : null;
        const stack = await computeStackRarity({
          extraGoal: {
            objective: "hypothetical",
            targetDate: parsedDate,
            targets,
            kind,
          },
        });

        // Extract the hypothetical goal's own feasibility from perGoal
        const hypotheticalEntry = stack.perGoal.find((pg) =>
          pg.goalId.startsWith("__preview__"),
        );

        return {
          stackRarity: {
            tier: stack.tier,
            baseTier: stack.baseTier,
            loadBump: stack.loadBump,
            loadBumpReasons: stack.loadBumpReasons,
            datedActiveGoalCount: stack.datedActiveGoalCount,
          },
          hypotheticalGoalFeasibility: hypotheticalEntry?.computed ?? null,
        };
      }),
  );

  // ── generate_recap_card ────────────────────────────────────────────────────
  server.registerTool(
    "generate_recap_card",
    {
      title: "Generate weekly recap card (shareable image + stats)",
      description:
        "Render the week's recap as a share-ready image plus the underlying numbers. " +
        "Defaults to the current goal — the focus goal (or the Program's rotation-owning goal when a Program is active) — and the current week (through today). " +
        'Use for "make my recap card", "weekly recap image", "card for last week". ' +
        "Progress relates to the featured goal's baseline→target metrics. " +
        "Pass goalId for a specific catalogued goal, weekOffset (0=this week, -1=last week) for a different week, " +
        'format for the target surface: "story" 9:16 (default), "post" 4:5 feed post, "square" 1:1.',
      inputSchema: {
        weekOffset: z
          .number()
          .int()
          .min(-26)
          .max(0)
          .default(0)
          .describe("0 = current week through today, -1 = last completed week"),
        goalId: z
          .string()
          .optional()
          .describe(
            "Catalogued goal to feature; defaults to the focus goal (or the Program's rotation-owning goal when a Program is active)",
          ),
        template: z
          .enum(["coal", "parchment"])
          .optional()
          .describe(
            'Visual style variant: "coal" (dark, bold, default) or "parchment" (light, editorial serif)',
          ),
        highlight: z
          .string()
          .optional()
          .describe(
            'Feature one achievement on the card: a candidate id from the returned stats.highlights[] ' +
            '(e.g. "pr:Goblet Squat", "baseline:Plank Max Hold", "hike:<id>", "badge:<id>"), ' +
            'or "custom:<text>" for a free-form callout, ' +
            'or "auto" to use the week\'s top achievement automatically. ' +
            'Omit (or pass "none") for no callout band.',
          ),
        format: z
          .enum(["story", "post", "square"])
          .optional()
          .describe(
            'Output dimensions: "story" 1080×1920 (9:16 Stories, default), ' +
            '"post" 1080×1350 (4:5 Instagram/Facebook feed post), "square" 1080×1080 (1:1 universal feed)',
          ),
      },
    },
    async ({ weekOffset, goalId, template, highlight, format }) => {
      try {
        const recap = await computeWeeklyRecap(new Date(), { weekOffset, goalId });
        const tpl: RecapTemplate = template ?? "coal";
        const fh = resolveHighlight(recap, highlight);
        const res = renderRecapCard(recap, tpl, fh, format ?? "story");
        const buf = Buffer.from(await res.arrayBuffer());
        // stats block includes recap.highlights so Claude can see and choose candidates
        return imageAndJsonResult(buf, recap);
      } catch (e) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    },
  );

  // ── generate_completion_card ────────────────────────────────────────────────
  server.registerTool(
    "generate_completion_card",
    {
      title: "Generate the 'Goal Completed' shareable card (image + stats)",
      description:
        "Render an achieved goal's completion card as a share-ready image plus the frozen snapshot numbers. " +
        "Requires the goal to be status='achieved' with a usable completion snapshot (call complete_goal first). " +
        'Pass template for the visual style: "coal" (dark, default) or "parchment" (light, editorial serif); ' +
        'format for the target surface: "story" 9:16, "post" 4:5 feed post, "square" 1:1 (default "story").',
      inputSchema: {
        goalId: z.string().describe("Achieved goal to render the card for"),
        template: z
          .enum(["coal", "parchment"])
          .optional()
          .describe('Visual style variant: "coal" (dark, bold, default) or "parchment" (light, editorial serif)'),
        format: z
          .enum(["story", "post", "square"])
          .optional()
          .describe(
            'Output dimensions: "story" 1080×1920 (9:16 Stories, default), ' +
              '"post" 1080×1350 (4:5 Instagram/Facebook feed post), "square" 1080×1080 (1:1 universal feed)',
          ),
      },
    },
    async ({ goalId, template, format }) => {
      try {
        const db = await getDb();
        // Leaky-read guard (R "generate_completion_card goal query uses omit: {userId: true}"):
        // this row goes straight into the response's JSON block, so userId must never load.
        const goal = await db.goal.findUnique({
          where: { id: goalId },
          omit: { userId: true },
        });
        if (!goal) return errorResult(`Goal not found: ${goalId}`);
        if (goal.status !== "achieved") {
          return errorResult(
            "This goal is not achieved yet — call complete_goal first, then generate the card.",
          );
        }
        const snapshot = parseCompletionSnapshot(goal.completionSnapshot);
        if (!snapshot) {
          return errorResult(
            "This goal has no usable completion snapshot on file — reopen_goal and re-complete it to capture one.",
          );
        }
        const tpl: RecapTemplate = template ?? "coal";
        const res = renderCompletionCard(snapshot, { objective: goal.objective, kind: goal.kind }, tpl, format ?? "story");
        const buf = Buffer.from(await res.arrayBuffer());
        return imageAndJsonResult(buf, snapshot);
      } catch (e) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    },
  );
}
