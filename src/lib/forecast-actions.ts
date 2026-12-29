"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { archiveForecast, saveForecast, toFailure } from "@/lib/forecast-core";
import { loadRefitForm } from "@/lib/forecast-data";
import { ForecastRequestSchema, ForecastShape, normalizeInputs } from "@/lib/forecast-schema";
import {
  ForecastError,
  type ArchiveForecastResult,
  type ForecastRequest,
  type RefitForecastResult,
  type SaveForecastResult,
} from "@/lib/forecast-types";

const RefitSchema = z.object({
  asOf: ForecastShape.asOf,
  refBodyFatPct: ForecastShape.refBodyFatPct,
  refWeightLb: ForecastShape.refWeightLb,
});

const badInput = () => new ForecastError("invalid_input", "Check the numbers and try again.");

function revalidateForecastPages() {
  revalidatePath("/forecast");
  revalidatePath("/history");
  revalidatePath("/progress");
}

export async function saveWeightForecast(input: ForecastRequest): Promise<SaveForecastResult> {
  await getDb(); // outside try: an auth redirect must propagate
  try {
    const parsed = ForecastRequestSchema.safeParse(input);
    if (!parsed.success) throw badInput();
    const { id, startKey, startLabel, replacedId } = await saveForecast(parsed.data);
    revalidateForecastPages();
    return { ok: true, id, startKey, startLabel, replacedId };
  } catch (e) {
    return toFailure(e);
  }
}

export async function archiveWeightForecast(id: string): Promise<ArchiveForecastResult> {
  await getDb();
  try {
    const parsed = z.string().min(1).safeParse(id);
    if (!parsed.success) throw badInput();
    await archiveForecast(parsed.data);
    revalidateForecastPages();
    return { ok: true, id: parsed.data };
  } catch (e) {
    return toFailure(e);
  }
}

export async function refitWeightForecast(input: {
  asOf?: string;
  refBodyFatPct?: number;
  refWeightLb?: number;
}): Promise<RefitForecastResult> {
  await getDb();
  try {
    const parsed = RefitSchema.safeParse(input);
    if (!parsed.success) throw badInput();
    // Only the reference rule of normalizeInputs applies here.
    const { reference } = normalizeInputs({ ...parsed.data, goalWeightLb: 0, dailyKcal: 0 });
    return { ok: true, form: await loadRefitForm({ asOf: parsed.data.asOf, reference }) };
  } catch (e) {
    return toFailure(e);
  }
}
