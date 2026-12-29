/**
 * forecast-overlay-core: turns a WeightForecastOverlay into what the chart
 * draws and reads out. Pure and client-safe: no clock, no locale. Every date
 * string comes from the server's `labels`, and "today" is `todayIndex`.
 */
import { READOUT, fmtLb, goalSentence } from "@/lib/forecast-copy";
import { bandPosition, dateWindow, roundEdge, weekNumber } from "@/lib/forecast-outlook";
import type { ForecastRange, WeightForecastOverlay } from "@/lib/forecast-types";
import {
  DAY_MS,
  GAP_BREAK_DAYS,
  buildXTicks,
  niceYAxis,
  type AxisTick,
} from "@/lib/weight-chart-core";

export type ForecastRow = {
  i: number;
  t: number;
  label: string;
  weight: number | null; // dots
  avg: number | null; // readout + labels; weighed days only
  trendLine: number | null; // drawn 7-day average
  band: [number, number] | null; // [lo, hi]
  mid: number | null;
  heading: number | null;
};

export type Layers = { mid: boolean; heading: boolean; trend: boolean; dotRadius: number };

/** One 7-day block counted from the start day, clipped to the window. */
export type WeekBlock = { week: number; x1: number; x2: number; shaded: boolean };

export type ForecastChartView = {
  rows: ForecastRow[];
  xDomain: [number, number];
  xTicks: AxisTick[];
  yDomain: [number, number];
  yTicks: number[];
  layers: Layers;
  /** labelRight: the range has passed below the goal by the right edge, so the
   *  room for the goal's label is there rather than among the early weigh-ins. */
  goal: { value: number; onScale: boolean; labelRight: boolean };
  today: number | null; // t, if inside the window
  start: { t: number; weight: number } | null;
  headingEnd: { t: number; value: number } | null;
  /** Now and Forecast only. `ticks` are the week numbers, thinned to fit. */
  weeks: { blocks: WeekBlock[]; ticks: AxisTick[] } | null;
  /** Forecast only: the day the middle of the range reaches the goal. */
  goalMarker: { t: number; week: number } | null;
};

export type Readout = {
  date: string;
  value: string | null;
  avg: string | null;
  detail: string | null;
};

/** Without the week row, a date this near the left edge (as a share of the
 *  width) would run into the lowest weight label. */
const DATE_LABEL_CLEARANCE = 0.09;
/** 90d is only offered when it would cut something off. */
const NINETY_MIN_HISTORY = 95;
const MAX_WEEK_LABELS = 9;
const WEEK_STEPS = [1, 2, 4, 5, 10, 13, 20, 26];

const isNear = (r: ForecastRange) => r === "now" || r === "forecast";
const dayT = (o: WeightForecastOverlay, i: number) => o.t0 + i * DAY_MS;
const firstWeighIn = (o: WeightForecastOverlay) => o.weighIns[0]?.i ?? o.startIndex;

export function availableRanges(o: WeightForecastOverlay): ForecastRange[] {
  const long = o.todayIndex - firstWeighIn(o) > NINETY_MIN_HISTORY;
  return long ? ["now", "forecast", "90d", "all"] : ["now", "forecast", "all"];
}

export function forecastWindow(
  o: WeightForecastOverlay,
  r: ForecastRange,
): { from: number; to: number } {
  const s = o.startIndex;
  const d = o.todayIndex;
  const clamp = (i: number) => Math.min(Math.max(i, 0), o.labels.length - 1);
  if (r === "now") {
    const from = Math.max(0, s - 3, d - 14);
    return { from: clamp(from), to: clamp(from + 28) };
  }
  if (r === "forecast") {
    const { p50, p80 } = o.goalDays;
    const goalEnd = p80 !== null ? s + p80 + 7 : p50 !== null ? s + p50 + 56 : s + 182;
    return { from: clamp(s - 3), to: clamp(Math.max(goalEnd, d + 14, s + 56)) };
  }
  if (r === "90d") return { from: clamp(d - 90), to: clamp(d) };
  return { from: clamp(firstWeighIn(o)), to: clamp(d) };
}

/** The drawn 7-day average on every day, bridging short gaps only. */
function trendByDay(o: WeightForecastOverlay): Map<number, number> {
  const out = new Map<number, number>();
  o.weighIns.forEach((a, k) => {
    out.set(a.i, a.avg);
    const b = o.weighIns[k + 1];
    if (!b || b.i - a.i > GAP_BREAK_DAYS) return;
    for (let i = a.i + 1; i < b.i; i++) {
      out.set(i, a.avg + ((b.avg - a.avg) * (i - a.i)) / (b.i - a.i));
    }
  });
  return out;
}

/** Band values at day i. Drawn from day 1; null outside it. */
function bandAt(o: WeightForecastOverlay, i: number) {
  const k = i - o.startIndex;
  if (k < 1 || k >= o.band.mid.length) return null;
  return { lo: o.band.lo[k]!, mid: o.band.mid[k]!, hi: o.band.hi[k]! };
}

function headingAt(o: WeightForecastOverlay, i: number): number | null {
  if (!o.heading) return null;
  return o.heading.values[i - o.heading.fromIndex] ?? null;
}

function weekBlocks(
  o: WeightForecastOverlay,
  from: number,
  to: number,
): NonNullable<ForecastChartView["weeks"]> {
  const s = o.startIndex;
  const blocks: WeekBlock[] = [];
  const centres: { week: number; i: number }[] = [];
  for (let week = 1; ; week++) {
    // Week 1 also holds the start day. Edges sit halfway between two days.
    const a = week === 1 ? s : s + 7 * (week - 1) + 0.5;
    const b = s + 7 * week + 0.5;
    if (a >= to) break;
    if (b <= from) continue;
    blocks.push({
      week,
      x1: dayT(o, Math.max(a, from)),
      x2: dayT(o, Math.min(b, to)),
      shaded: week % 2 === 1,
    });
    const centre = s + 7 * week - 3;
    // A number hard against the left edge runs into the word "Week".
    if (centre - from >= (to - from) * 0.03 && centre <= to) centres.push({ week, i: centre });
  }
  const step = WEEK_STEPS.find((n) => blocks.length / n <= MAX_WEEK_LABELS) ?? 52;
  return {
    blocks,
    ticks: centres
      .filter((c) => c.week % step === 0)
      .map((c) => ({ t: dayT(o, c.i), label: String(c.week) })),
  };
}

export function buildForecastView(
  o: WeightForecastOverlay,
  r: ForecastRange,
): ForecastChartView {
  const { from, to } = forecastWindow(o, r);
  const near = isNear(r);
  const layers: Layers = {
    mid: near,
    heading: near && o.heading !== null,
    trend: !near,
    dotRadius: r === "now" ? 3 : 2,
  };
  const weighed = new Map(o.weighIns.map((w) => [w.i, w]));
  const trend = trendByDay(o);

  const rows: ForecastRow[] = [];
  for (let i = from; i <= to; i++) {
    const w = weighed.get(i);
    const b = bandAt(o, i);
    rows.push({
      i,
      t: dayT(o, i),
      label: o.labels[i] ?? "",
      weight: w?.weight ?? null,
      avg: w?.avg ?? null,
      trendLine: trend.get(i) ?? null,
      band: b ? [b.lo, b.hi] : null,
      mid: b?.mid ?? null,
      heading: headingAt(o, i),
    });
  }

  const inWindow = (i: number) => i >= from && i <= to;
  const startShown = inWindow(o.startIndex);

  const values: number[] = [];
  for (const row of rows) {
    if (row.band) values.push(...row.band);
    if (row.weight !== null) values.push(row.weight);
    if (layers.heading && row.heading !== null) values.push(row.heading);
    if (layers.trend && row.trendLine !== null) values.push(row.trendLine);
  }
  if (startShown) values.push(o.startWeightLb);
  if (r === "forecast") values.push(o.goalWeightLb);
  const y = niceYAxis(values, r === "now" ? 7 : 5);
  const onScale = o.goalWeightLb >= y.domain[0] && o.goalWeightLb <= y.domain[1];

  let xTicks: AxisTick[];
  if (r === "now") {
    // Every 7th day counted from the start, so dates line up with week ends.
    xTicks = rows
      .filter((row) => (row.i - o.startIndex) % 7 === 0)
      .map((row) => ({ t: row.t, label: row.label }));
  } else {
    xTicks = buildXTicks(
      rows.map((row) => ({ t: row.t, weight: 0, label: row.label })),
      5,
    );
  }
  if (!near) {
    const clear = dayT(o, from) + DATE_LABEL_CLEARANCE * (to - from) * DAY_MS;
    xTicks = xTicks.filter((tick) => tick.t >= clear);
  }

  const lastBand = [...rows].reverse().find((row) => row.band !== null)?.band;
  const labelRight = lastBand !== undefined && lastBand !== null && lastBand[1] < o.goalWeightLb;

  const lastHeading = layers.heading
    ? [...rows].reverse().find((row) => row.heading !== null)
    : undefined;

  const p50 = o.goalDays.p50;
  const goalDay = p50 === null ? null : o.startIndex + p50;

  return {
    rows,
    xDomain: [dayT(o, from), dayT(o, to)],
    xTicks,
    yDomain: y.domain,
    yTicks: y.ticks,
    layers,
    goal: { value: o.goalWeightLb, onScale, labelRight },
    today: inWindow(o.todayIndex) ? dayT(o, o.todayIndex) : null,
    start: startShown ? { t: dayT(o, o.startIndex), weight: o.startWeightLb } : null,
    headingEnd: lastHeading ? { t: lastHeading.t, value: lastHeading.heading! } : null,
    weeks: near ? weekBlocks(o, from, to) : null,
    goalMarker:
      r === "forecast" && p50 !== null && goalDay !== null && inWindow(goalDay) && onScale
        ? { t: dayT(o, goalDay), week: weekNumber(p50) }
        : null,
  };
}

export function dayIndexAt(o: WeightForecastOverlay, t: number): number {
  return Math.round((t - o.t0) / DAY_MS);
}

const lbText = (v: number) => fmtLb(Math.round(v * 10) / 10);
const span = (b: { lo: number; hi: number }) => `${roundEdge(b.lo).toFixed(1)}–${roundEdge(b.hi).toFixed(1)}`;
const positionWord = (w: number, b: { lo: number; hi: number }) =>
  READOUT[bandPosition(w, b.lo, b.hi)];

/** "Wk N · " on days after the start, in the ranges that draw week blocks. */
function weekPrefix(o: WeightForecastOverlay, i: number, r: ForecastRange): string {
  const k = i - o.startIndex;
  return isNear(r) && k >= 1 ? `${READOUT.week} ${weekNumber(k)} · ` : "";
}

export function readoutFor(
  o: WeightForecastOverlay,
  i: number,
  r: ForecastRange,
  units: string,
): Readout {
  const w = o.weighIns.find((x) => x.i === i);
  const b = bandAt(o, i);
  const isToday = i === o.todayIndex;
  const date = weekPrefix(o, i, r) + (isToday ? READOUT.today : (o.labels[i] ?? ""));
  const avg = w && (!isNear(r) || i <= o.startIndex) ? `${READOUT.avg} ${w.avg.toFixed(1)}` : null;

  if (w) {
    return {
      date,
      value: `${lbText(w.weight)} ${units}`,
      avg,
      detail: b ? `${positionWord(w.weight, b)} ${span(b)}` : null,
    };
  }
  if (i > o.todayIndex) {
    const h = headingAt(o, i);
    return {
      date,
      value: b ? `${READOUT.range} ${span(b)}` : null,
      avg: null,
      detail: !b
        ? null
        : h !== null
          ? `${READOUT.heading} ${h.toFixed(1)}`
          : `${READOUT.middle} ${b.mid.toFixed(1)}`,
    };
  }
  return {
    date,
    value: isToday ? READOUT.notLogged : READOUT.noWeighIn,
    avg: null,
    detail: b ? `${READOUT.range} ${span(b)}` : null,
  };
}

/** What the readout row says before anyone touches the chart. */
export function idleReadout(
  o: WeightForecastOverlay,
  r: ForecastRange,
  units: string,
): Readout {
  const last = o.weighIns.at(-1);
  if (!last || last.i === o.todayIndex) return readoutFor(o, o.todayIndex, r, units);
  const b = bandAt(o, last.i);
  return {
    ...readoutFor(o, last.i, r, units),
    date: `${weekPrefix(o, last.i, r)}${READOUT.last} ${o.labels[last.i] ?? ""}`,
    detail: b ? positionWord(last.weight, b) : null,
  };
}

export function chartAriaLabel(o: WeightForecastOverlay, units: string): string {
  const parts = ["Weight forecast chart."];
  const last = o.weighIns.at(-1);
  if (last) {
    const b = bandAt(o, last.i);
    const where = b ? `, ${positionWord(last.weight, b)} its range` : "";
    parts.push(`Latest weigh-in ${lbText(last.weight)} ${units} on ${o.labels[last.i]}${where}.`);
  }
  const today = bandAt(o, o.todayIndex);
  if (today) {
    parts.push(`Today's range is ${today.lo.toFixed(1)} to ${today.hi.toFixed(1)} ${units}.`);
  }
  const goal = `Goal ${fmtLb(o.goalWeightLb)} ${units}`;
  const win = dateWindow(o.goalDays, o.startIndex, o.yearLabels);
  if (win.p20 && win.p80) parts.push(`${goal}, likely between ${win.p20} and ${win.p80}.`);
  else if (win.p50) parts.push(goalSentence(o.goalWeightLb, win));
  else parts.push(`${goal}, not reached in this forecast.`);
  parts.push("The range is a likely span, not a promise.");
  return parts.join(" ");
}
