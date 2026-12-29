/* eslint-disable @typescript-eslint/no-unused-vars -- stubs until the data layer lands */
// Server only: shared loader for /history, /progress, /forecast and MCP.
import type { ScopedClient } from "@/lib/db";
import type {
  ActiveForecastView,
  ForecastChartSlot,
  ForecastPageData,
  ForecastRange,
} from "@/lib/forecast-types";

/** Throws on read errors. null = no active forecast. */
export async function loadActiveForecast(
  db: ScopedClient,
  o: { now: Date; defaultRange: ForecastRange },
): Promise<ActiveForecastView | null> {
  return null;
}

/** Never throws for data/table errors (R8). */
export async function loadForecastChartSlot(
  defaultRange: ForecastRange,
): Promise<ForecastChartSlot> {
  return { overlay: null, link: null };
}

export async function loadForecastPageData(): Promise<ForecastPageData> {
  return { state: "unavailable" };
}
