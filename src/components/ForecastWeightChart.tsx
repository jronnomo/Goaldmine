// ForecastWeightChart: the weight chart once a forecast is saved. The frozen
// range and its middle line, the current heading, weigh-ins, and week blocks
// counted from the start day. All windowing and wording lives in the pure,
// tested `forecast-overlay-core`; this file is the Recharts shell.
//
// Every date string comes from the server (`overlay.labels`) or the core's
// UTC-only ticks, and "today" is `overlay.todayIndex`. Nothing reads a clock.

"use client";

import { useMemo, useState, type KeyboardEvent } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { LEGEND, READOUT, UI, WEEK_AXIS, fmtLb, weekLabel } from "@/lib/forecast-copy";
import {
  availableRanges,
  buildForecastView,
  chartAriaLabel,
  dayIndexAt,
  idleReadout,
  readoutFor,
  type Readout,
} from "@/lib/forecast-overlay-core";
import type { ForecastRange, WeightForecastOverlay } from "@/lib/forecast-types";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";
import { TREND_WINDOW_DAYS } from "@/lib/weight-chart-core";
import type { WeightTarget } from "@/components/WeightChart";

const RANGE_LABEL: Record<ForecastRange, string> = {
  now: "Now",
  forecast: "Forecast",
  "90d": "90d",
  all: "All",
};

type ViewBox = { x?: number; y?: number; width?: number; height?: number };

/** SVG text with a card-coloured halo, so it stays legible over the band. */
function Halo({
  x,
  y,
  children,
  anchor = "start",
  fill = "var(--foreground)",
  weight = 600,
}: {
  x: number;
  y: number;
  children: string;
  anchor?: "start" | "middle" | "end";
  fill?: string;
  weight?: number;
}) {
  return (
    <text
      x={x}
      y={y}
      textAnchor={anchor}
      fontSize={11}
      fontWeight={weight}
      fill={fill}
      stroke="var(--card)"
      strokeWidth={3}
      strokeLinejoin="round"
      paintOrder="stroke"
    >
      {children}
    </text>
  );
}

function StartLabel({ viewBox, text }: { viewBox?: ViewBox; text: string }) {
  const { x = 0, y = 0 } = viewBox ?? {};
  return (
    <Halo x={x} y={y - 9}>
      {text}
    </Halo>
  );
}

function HeadingLabel({ viewBox }: { viewBox?: ViewBox }) {
  const { x = 0, y = 0, width = 0, height = 0 } = viewBox ?? {};
  return (
    <Halo x={x + width + 3} y={y + height / 2 + 4}>
      {LEGEND.heading}
    </Halo>
  );
}

function GoalLabel({
  viewBox,
  text,
  right,
}: {
  viewBox?: ViewBox;
  text: string;
  right: boolean;
}) {
  const { x = 0, y = 0, width = 0 } = viewBox ?? {};
  return (
    <Halo x={right ? x + width - 4 : x + 4} y={y - 5} anchor={right ? "end" : "start"} fill="var(--target)">
      {text}
    </Halo>
  );
}

function TodayLabel({ viewBox }: { viewBox?: ViewBox }) {
  const { x = 0, y = 0 } = viewBox ?? {};
  return (
    <Halo x={x} y={y - 5} anchor="middle" fill="var(--muted)" weight={400}>
      {READOUT.today}
    </Halo>
  );
}

/** "Week 22" beside the foot of the goal marker. */
function GoalWeekLabel({ viewBox, text }: { viewBox?: ViewBox; text: string }) {
  const { x = 0, y = 0, height = 0 } = viewBox ?? {};
  return (
    <Halo x={x - 4} y={y + Math.abs(height) - 6} anchor="end" fill="var(--target)">
      {text}
    </Halo>
  );
}

/** Week numbers under the plot, with "Week" once in the y-axis gutter. */
function WeekTick({
  x = 0,
  y = 0,
  index,
  payload,
  labelByTime,
}: {
  x?: number | string;
  y?: number | string;
  index?: number;
  payload?: { value?: unknown };
  labelByTime: Map<number, string>;
}) {
  return (
    <g fontSize={11} fill="var(--muted)">
      {index === 0 && (
        <text x={2} y={Number(y) + 15}>
          {WEEK_AXIS}
        </text>
      )}
      <text x={Number(x)} y={Number(y) + 15} textAnchor="middle" fill="var(--foreground)">
        {labelByTime.get(Number(payload?.value)) ?? ""}
      </text>
    </g>
  );
}

/** One line above the plot. Whole items drop off the end when space runs out. */
function ReadoutRow({ readout }: { readout: Readout }) {
  return (
    <div
      data-testid="forecast-readout"
      className="flex h-5 flex-wrap items-baseline gap-x-2 overflow-hidden whitespace-nowrap text-[13px] leading-5 tabular-nums"
    >
      <span className="text-[var(--muted)]">{readout.date}</span>
      {readout.value && <span className="font-semibold">{readout.value}</span>}
      {readout.detail && <span className="text-[var(--muted)]">{readout.detail}</span>}
      {readout.avg && <span className="text-[var(--muted)]">{readout.avg}</span>}
    </div>
  );
}

const readoutText = (r: Readout) => [r.date, r.value, r.detail, r.avg].filter(Boolean).join(", ");

function Legend({
  mid,
  heading,
  trend,
}: {
  mid: boolean;
  heading: boolean;
  trend: boolean;
}) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--muted)]">
      <span className="inline-flex items-center gap-1">
        <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--muted)]" />
        {LEGEND.weighIns}
      </span>
      <span className="inline-flex items-center gap-1">
        <span
          aria-hidden="true"
          className="inline-flex h-2.5 w-4 items-center border-y border-[var(--accent)] bg-[var(--accent-soft)]"
        >
          {mid && <span className="h-0.5 w-full bg-[var(--accent)]" />}
        </span>
        {LEGEND.band}
      </span>
      {trend && (
        <span className="inline-flex items-center gap-1">
          <span aria-hidden="true" className="inline-block h-0.5 w-3 rounded-full bg-[var(--accent)]" />
          {LEGEND.avg}
        </span>
      )}
      {heading && (
        <span className="inline-flex items-center gap-1">
          <span aria-hidden="true" className="inline-block w-4 border-t-2 border-dashed border-foreground" />
          {LEGEND.heading}
        </span>
      )}
    </div>
  );
}

export function ForecastWeightChart({
  overlay,
  target,
  units = "lb",
  headline = true,
}: {
  overlay: WeightForecastOverlay;
  target?: WeightTarget | null;
  units?: string;
  headline?: boolean;
}) {
  const reduce = usePrefersReducedMotion();
  // Not keyed on the overlay: a live preview update keeps the chosen range.
  const [range, setRange] = useState<ForecastRange>(overlay.defaultRange);
  const [active, setActive] = useState<number | null>(null);

  const ranges = availableRanges(overlay);
  const activeRange: ForecastRange = ranges.includes(range) ? range : "all";
  const view = useMemo(() => buildForecastView(overlay, activeRange), [overlay, activeRange]);

  const from = view.rows[0]?.i ?? 0;
  const to = view.rows.at(-1)?.i ?? 0;
  const picked = active !== null && active >= from && active <= to ? active : null;
  const readout =
    picked === null
      ? idleReadout(overlay, activeRange, units)
      : readoutFor(overlay, picked, activeRange, units);
  const sliderDay =
    picked ?? Math.min(Math.max(overlay.weighIns.at(-1)?.i ?? overlay.todayIndex, from), to);

  const dateTicks = useMemo(() => new Map(view.xTicks.map((x) => [x.t, x.label])), [view]);
  const weekTicks = useMemo(
    () => new Map((view.weeks?.ticks ?? []).map((x) => [x.t, x.label])),
    [view],
  );

  const pick = (state: { activeLabel?: string | number }) => {
    if (state?.activeLabel != null) setActive(dayIndexAt(overlay, Number(state.activeLabel)));
  };

  const onSliderKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "PageUp" && e.key !== "PageDown") return;
    e.preventDefault();
    const step = e.key === "PageUp" ? 7 : -7;
    setActive(Math.min(Math.max(sliderDay + step, from), to));
  };

  const last = overlay.weighIns.at(-1) ?? null;
  const near = activeRange === "now" || activeRange === "forecast";
  const goalText = `Goal ${fmtLb(overlay.goalWeightLb)}`;
  const programTarget = target && target.value !== overlay.goalWeightLb ? target : null;
  const { layers } = view;
  const [yMin] = view.yDomain;
  const pickedT = picked === null ? null : (view.rows[picked - from]?.t ?? null);
  const pickedRow = picked === null ? null : (view.rows[picked - from] ?? null);
  const pickedY = pickedRow?.weight ?? (layers.mid ? pickedRow?.mid : pickedRow?.trendLine) ?? null;

  return (
    <div>
      {headline && last && (
        <div className="mb-2" data-testid="weight-headline">
          <p className="text-3xl font-semibold tracking-tight">
            {near ? fmtLb(Math.round(last.weight * 10) / 10) : last.avg.toFixed(1)}
            <span className="ml-1 text-base font-normal text-[var(--muted)]">{units}</span>
          </p>
          <p className="mt-0.5 text-xs text-[var(--muted)]">
            {near
              ? `Latest weigh-in · ${overlay.labels[last.i]}`
              : `${TREND_WINDOW_DAYS}-day average · last weigh-in ${fmtLb(Math.round(last.weight * 10) / 10)} on ${overlay.labels[last.i]}`}
          </p>
        </div>
      )}

      <ReadoutRow readout={readout} />

      <div className="relative">
        {/* Keyboard and screen-reader access to every day. */}
        <input
          type="range"
          className="peer sr-only"
          aria-label="Day on the weight chart"
          min={from}
          max={to}
          value={sliderDay}
          aria-valuetext={readoutText(picked === null ? readoutFor(overlay, sliderDay, activeRange, units) : readout)}
          onChange={(e) => setActive(Number(e.target.value))}
          onKeyDown={onSliderKey}
        />
        <div
          // Marks take no pointer events: a touch that starts on a dot would stay
          // bound to that node, and the drag would freeze when a re-render
          // replaces it. The svg itself is the only target.
          className="h-64 select-none rounded-md peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)] [&_.recharts-surface_*]:pointer-events-none"
          // Sideways drags scrub the chart; vertical swipes still scroll the page.
          style={{ touchAction: "pan-y pinch-zoom", WebkitTouchCallout: "none" }}
          role="img"
          aria-label={chartAriaLabel(overlay, units)}
        >
          <div aria-hidden="true" className="h-full w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                key={activeRange}
                data={view.rows}
                margin={{ top: 18, right: 46, left: 0, bottom: 0 }}
                accessibilityLayer={false}
                onMouseMove={pick}
                onTouchStart={pick}
                onTouchMove={pick}
                onClick={pick}
              >
                <CartesianGrid vertical={false} stroke="var(--border)" />
                {view.weeks?.blocks
                  .filter((b) => b.shaded)
                  .map((b) => (
                    <ReferenceArea
                      key={b.week}
                      x1={b.x1}
                      x2={b.x2}
                      fill="var(--border)"
                      // Many thin stripes read as a barcode; fade them.
                      fillOpacity={view.weeks!.blocks.length > 12 ? 0.18 : 0.3}
                      stroke="none"
                      zIndex={-50}
                    />
                  ))}
                {/* Axis 0 (the one every series uses) sits closest to the plot:
                    week numbers when there are any, then the dates below. */}
                {view.weeks && (
                  <XAxis
                    dataKey="t"
                    type="number"
                    scale="time"
                    domain={view.xDomain}
                    ticks={view.weeks.ticks.map((x) => x.t)}
                    tick={(p) => <WeekTick {...p} labelByTime={weekTicks} />}
                    height={21}
                    tickSize={0}
                    tickMargin={2}
                    tickLine={false}
                    axisLine={false}
                    interval={0}
                  />
                )}
                <XAxis
                  xAxisId={view.weeks ? "dates" : 0}
                  dataKey="t"
                  type="number"
                  scale="time"
                  domain={view.xDomain}
                  ticks={view.xTicks.map((x) => x.t)}
                  tickFormatter={(t: number) => dateTicks.get(t) ?? ""}
                  stroke="var(--muted)"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  height={20}
                  tickSize={0}
                  tickMargin={4}
                  interval={0}
                />
                <YAxis
                  domain={view.yDomain}
                  ticks={view.yTicks}
                  interval={0}
                  stroke="var(--muted)"
                  fontSize={12}
                  tickLine={false}
                  axisLine={false}
                  width={34}
                />
                {/* Present for hit-testing only; the readout row does the talking. */}
                <Tooltip content={() => null} cursor={false} isAnimationActive={false} />
                <Area
                  dataKey="band"
                  type="linear"
                  fill="var(--accent-soft)"
                  fillOpacity={1}
                  stroke="var(--accent)"
                  strokeWidth={1.25}
                  strokeOpacity={0.85}
                  connectNulls={false}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
                {view.today !== null && (
                  <ReferenceLine
                    x={view.today}
                    stroke="var(--muted)"
                    strokeWidth={1}
                    label={<TodayLabel />}
                    zIndex={200}
                  />
                )}
                {view.goal.onScale && (
                  <ReferenceLine
                    y={view.goal.value}
                    stroke="var(--target)"
                    strokeWidth={1.5}
                    label={<GoalLabel text={goalText} right={view.goal.labelRight} />}
                    zIndex={200}
                  />
                )}
                {view.goalMarker && (
                  <ReferenceLine
                    segment={[
                      { x: view.goalMarker.t, y: view.goal.value },
                      { x: view.goalMarker.t, y: yMin },
                    ]}
                    stroke="var(--target)"
                    strokeWidth={1.5}
                    label={<GoalWeekLabel text={weekLabel(view.goalMarker.week)} />}
                  />
                )}
                {pickedT !== null && (
                  <ReferenceLine x={pickedT} stroke="var(--foreground)" strokeWidth={1} />
                )}
                {/* A card-coloured casing keeps the dashes visible on a band edge.
                    It goes under the middle line, which must stay visible after today. */}
                {layers.heading && (
                  <Line
                    dataKey="heading"
                    type="linear"
                    stroke="var(--card)"
                    strokeWidth={4}
                    dot={false}
                    activeDot={false}
                    isAnimationActive={false}
                  />
                )}
                {layers.mid && (
                  <Line
                    dataKey="mid"
                    type="linear"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    dot={false}
                    activeDot={false}
                    connectNulls={false}
                    isAnimationActive={!reduce}
                  />
                )}
                {layers.trend && (
                  <Line
                    dataKey="trendLine"
                    type="linear"
                    stroke="var(--accent)"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    dot={false}
                    activeDot={false}
                    connectNulls={false}
                    isAnimationActive={!reduce}
                  />
                )}
                {layers.heading && (
                  <Line
                    dataKey="heading"
                    type="linear"
                    stroke="var(--foreground)"
                    strokeWidth={1.75}
                    strokeDasharray="5 4"
                    dot={false}
                    activeDot={false}
                    isAnimationActive={false}
                  />
                )}
                <Line
                  dataKey="weight"
                  stroke="none"
                  dot={{ r: layers.dotRadius, fill: "var(--muted)", fillOpacity: 1, stroke: "none" }}
                  activeDot={false}
                  isAnimationActive={false}
                  legendType="none"
                />
                {view.start && (
                  <ReferenceDot
                    x={view.start.t}
                    y={view.start.weight}
                    r={5}
                    fill="none"
                    stroke="var(--foreground)"
                    strokeWidth={1.5}
                    label={
                      activeRange === "now" ? (
                        <StartLabel text={`Start ${view.start.weight.toFixed(1)}`} />
                      ) : undefined
                    }
                  />
                )}
                {view.headingEnd && (
                  <ReferenceDot
                    x={view.headingEnd.t}
                    y={view.headingEnd.value}
                    r={0}
                    label={<HeadingLabel />}
                  />
                )}
                {pickedT !== null && pickedY !== null && (
                  <ReferenceDot
                    x={pickedT}
                    y={pickedY}
                    r={5}
                    fill="var(--accent)"
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <Legend mid={layers.mid} heading={layers.heading} trend={layers.trend} />

      <div className="mt-1 grid auto-cols-fr grid-flow-col">
        {ranges.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => {
              setRange(r);
              setActive(null);
            }}
            aria-pressed={r === activeRange}
            data-testid={`forecast-range-${r}`}
            className="group flex min-h-[44px] min-w-11 items-center justify-center px-0.5 focus-visible:outline-none"
          >
            <span
              className={`w-full rounded-full border py-2 text-center text-xs leading-none transition-colors group-focus-visible:ring-2 group-focus-visible:ring-[var(--accent)] ${
                r === activeRange
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-foreground"
                  : "border-[var(--border)] text-[var(--muted)]"
              }`}
            >
              {RANGE_LABEL[r]}
            </span>
          </button>
        ))}
      </div>

      {(!view.goal.onScale || programTarget) && (
        <p className="mt-1.5 text-[11px] text-[var(--muted)]" data-testid="weight-target-marker">
          {!view.goal.onScale && (
            <span className="font-medium text-[var(--target)]">{goalText} ↓</span>
          )}
          {!view.goal.onScale && programTarget && " · "}
          {programTarget && `${fmtLb(programTarget.value)} ${units} program goal`}
        </p>
      )}
      <p className="mt-1.5 text-[11px] text-[var(--muted)]">{UI.rangeNote}</p>
    </div>
  );
}
