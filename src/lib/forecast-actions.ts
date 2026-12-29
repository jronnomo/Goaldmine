/* eslint-disable @typescript-eslint/no-unused-vars -- stubs until the write core lands */
"use server";

import type {
  ArchiveForecastResult,
  ForecastRequest,
  RefitForecastResult,
  SaveForecastResult,
} from "@/lib/forecast-types";

const stub = { ok: false as const, code: "unavailable" as const, message: "stub" };

export async function saveWeightForecast(input: ForecastRequest): Promise<SaveForecastResult> {
  return stub;
}

export async function archiveWeightForecast(id: string): Promise<ArchiveForecastResult> {
  return stub;
}

export async function refitWeightForecast(input: {
  asOf?: string;
  refBodyFatPct?: number;
  refWeightLb?: number;
}): Promise<RefitForecastResult> {
  return stub;
}
