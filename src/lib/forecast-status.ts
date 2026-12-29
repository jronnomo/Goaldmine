// Pure: where the weigh-ins since the start sit against a saved range.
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

function dayKey(firstKey: string, i: number): string {
  const [y, m, d] = firstKey.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + i)).toISOString().slice(0, 10);
}

export function computeStatus(a: {
  history: ForecastHistory;
  startIndex: number;
  createdIndex: number;
  goalWeightLb: number;
  band: ForecastBand;
  brokeSinceStart: boolean;
}): ForecastStatus {
  const { history, startIndex, band, goalWeightLb } = a;
  const today = history.todayIndex;
  const horizon = band.mid.length - 1;

  const position = (i: number, weight: number): BandPosition | null => {
    const k = i - startIndex;
    if (k > horizon) return null;
    return weight < band.lo[k]! ? "below" : weight > band.hi[k]! ? "above" : "inside";
  };

  const since = history.weighIns.filter((w) => w.i > startIndex);
  const last = since.at(-1) ?? null;
  const lastK = last ? Math.min(last.i - startIndex, horizon) : 0;
  const latest = last
    ? {
        key: dayKey(history.firstKey, last.i),
        label: history.yearLabels[last.i] ?? "",
        weightLb: last.weight,
        lo: band.lo[lastK]!,
        hi: band.hi[lastK]!,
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
    if (a.brokeSinceStart && latest?.position === "above") return "break";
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
    todayRange: k >= 1 && k <= horizon ? { lo: band.lo[k]!, hi: band.hi[k]! } : null,
    avg7Lb,
    streak,
    counted,
    inside,
    daysSinceStart: k,
  };
}
