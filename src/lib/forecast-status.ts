// Pure: where the weigh-ins since the start sit against a saved range.
import { bandPosition, roundEdge } from "@/lib/forecast-outlook";
import type { DailyPoint } from "@/lib/trends-core";
import type { ForecastBand } from "@/lib/weight-forecast-core";
import type {
  BandPosition,
  ForecastHistory,
  ForecastStatus,
  ForecastStatusKind,
} from "@/lib/forecast-types";

const STALE_AFTER_DAYS = 3;
const START_ONLY_DAYS = 3;
const REPEAT_COUNT = 3;
const LAPSE_KCAL_DAYS = 2; // consecutive days without calories
const LAPSE_WEIGH_IN_DAYS = 3; // more than this many days without a weigh-in
const LAPSE_RECENT_DAYS = 14;

const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

function dayKey(firstKey: string, i: number): string {
  const [y, m, d] = firstKey.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + i)).toISOString().slice(0, 10);
}

/**
 * Did logging really lapse after the start, ending in the last two weeks? A
 * jump on the scale alone does not count. Today is still being logged, and a
 * weigh-in gap only counts once a weigh-in has ended it.
 */
export function lapsedRecently(
  points: readonly DailyPoint[],
  startKey: string,
  todayKey: string,
): boolean {
  const today = dayDiff(startKey, todayKey);
  const recent = (k: number) => today - k <= LAPSE_RECENT_DAYS;
  const byDay = new Map(points.map((p) => [dayDiff(startKey, p.dateKey), p]));

  let unlogged = 0;
  for (let k = 1; k < today; k++) {
    unlogged = (byDay.get(k)?.kcal ?? null) === null ? unlogged + 1 : 0;
    if (unlogged >= LAPSE_KCAL_DAYS && recent(k)) return true;
  }

  let last = 0; // the forecast starts from a weigh-in
  for (let k = 1; k <= today; k++) {
    if ((byDay.get(k)?.weight ?? null) === null) continue;
    if (k - last - 1 > LAPSE_WEIGH_IN_DAYS && recent(k)) return true;
    last = k;
  }
  return false;
}

export function computeStatus(a: {
  history: ForecastHistory;
  startIndex: number;
  createdIndex: number;
  goalWeightLb: number;
  band: ForecastBand;
  lapsed: boolean; // see lapsedRecently
}): ForecastStatus {
  const { history, startIndex, band, goalWeightLb } = a;
  const today = history.todayIndex;
  const horizon = band.mid.length - 1;

  const position = (i: number, weight: number): BandPosition | null => {
    const k = i - startIndex;
    if (k > horizon) return null;
    return bandPosition(weight, band.lo[k]!, band.hi[k]!);
  };

  const since = history.weighIns.filter((w) => w.i > startIndex);
  const last = since.at(-1) ?? null;
  const lastK = last ? Math.min(last.i - startIndex, horizon) : 0;
  const latest = last
    ? {
        key: dayKey(history.firstKey, last.i),
        label: history.yearLabels[last.i] ?? "",
        weightLb: last.weight,
        lo: roundEdge(band.lo[lastK]!),
        hi: roundEdge(band.hi[lastK]!),
        position: position(last.i, last.weight),
      }
    : null;

  let streak = 0;
  if (latest && latest.position !== null && latest.position !== "inside") {
    for (let j = since.length - 1; j >= 0; j--) {
      if (position(since[j]!.i, since[j]!.weight) !== latest.position) break;
      streak++;
    }
  }

  // Only weigh-ins after both the start day and the day the forecast was made
  // are a fair test of it; earlier ones were known when it was built.
  const countFrom = Math.max(startIndex, a.createdIndex);
  let counted = 0;
  let inside = 0;
  for (const w of since) {
    if (w.i <= countFrom) continue;
    const p = position(w.i, w.weight);
    if (p === null) continue;
    counted++;
    if (p === "inside") inside++;
  }

  const k = today - startIndex;
  const avg7Lb = last ? Math.round(last.avg * 10) / 10 : null;

  const kind = ((): ForecastStatusKind => {
    if (last && last.avg <= goalWeightLb) return "goal_reached";
    if (last && last.weight <= goalWeightLb) return "first_at_goal";
    if (k > horizon) return "ended";
    if (a.lapsed && latest?.position === "above") return "break";
    if (!last && k < START_ONLY_DAYS) return "start_only";
    if (today - (last?.i ?? startIndex) >= STALE_AFTER_DAYS) return "stale";
    if (last?.i !== today) return "no_weigh_in_today";
    const p = latest!.position;
    if (p === "above") return streak >= REPEAT_COUNT ? "above_repeated" : "above";
    if (p === "below") return streak >= REPEAT_COUNT ? "below_repeated" : "below";
    return "inside";
  })();

  return {
    kind,
    latest,
    todayRange: k >= 1 && k <= horizon ? { lo: roundEdge(band.lo[k]!), hi: roundEdge(band.hi[k]!) } : null,
    avg7Lb,
    streak,
    counted,
    inside,
    daysSinceStart: k,
  };
}
