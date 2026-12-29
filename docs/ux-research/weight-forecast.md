# UX research: weight forecast

**PRD:** [`PRD-weight-forecast.md`](../prds/PRD-weight-forecast.md) · **Ledger:** [`weight-forecast-ledger.md`](./weight-forecast-ledger.md) · **Mockup:** [`weight-forecast.html`](./weight-forecast.html) · **Date:** 2026-12-29

Short pass. Every weight, date and calorie figure here is invented. Values marked ⚠ are provisional: check them on a real 390 px screen in both themes before treating them as settled.

## 1. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Layers | One gold line at a time. Near and forecast views: band, solid median, dashed heading, dots, no 7-day average. History views: band, dots, 7-day average, no median or heading. |
| 2 | Range | With a forecast, the chips are **Now, Forecast, 90d, All**. Now is a fixed 28-day window around today. |
| 3 | Readout | A permanent one-line row above the plot, with an idle state. It replaces the touch-only pill in forecast mode. |
| 4 | Status | Describe the latest weigh-in. Suggest action only after 3 to 4 ⚠ in a row on the same side. |
| 5 | Page | Saved: status, then chart. Not saved: inputs, then Preview. |
| 6 | Save | Preview, then save. Two taps only when replacing or archiving. |
| 7 | Not enough data | A have/need checklist, with met items checked. |
| 8 | Entry | More row after Trends, Progress tab lit, one 44 px link row under the chart. |

**Needs an answer before build:** section 11, items 1 to 3. Item 1 decides whether the status copy in section 5 is true.

## 2. Current-state audit

| Finding | Evidence | Effect |
|---|---|---|
| The range window ends at the last reading | `src/lib/weight-chart-core.ts`, `buildWeightSeries` | No room for the future, or for today if nothing is logged |
| The readout needs a weigh-in | `src/components/WeightChart.tsx:119` | Future days and missed days would show nothing |
| The readout appears only while touching | `WeightChart.tsx:315-321` | The daily answer needs a gesture |
| The headline leads with the 7-day average | `WeightChart.tsx:213-233` | A trailing mean runs about 3 days behind. At 0.6 lb a day it reads almost 2 lb high, so a user who is on track looks behind |
| Dots are 70% opaque | `WeightChart.tsx:331` | Over the band they fall to 2.77:1 light and 2.81:1 dark, under the 3:1 minimum |
| Gold and rust have nearly equal lightness | `src/app/globals.css`; 1.16:1 light, 1.35:1 dark | Those two colors can't tell two lines apart |
| The target footer says "reached" on one reading | `WeightChart.tsx:207-209` | It can disagree with the forecast's own goal state |
| "See trends" fills the card's action slot | `src/components/progress/BodyCompositionCard.tsx:84-92` | The forecast link needs another place |

## 3. Chart

### Options compared

```
A. One plot, a range chip per question     B. Two stacked plots
Mar 9 · 183.6 lb · inside 181.9–184.8      whole forecast, 90 px tall
190 |o Start 188.4    |Today               ▒▒▒▒▒▒▒▒▒▒▒______ goal
    |▒▒\▒▒            |                         [today box]
185 |  ▒▒\•▒▒•        |                    ------------------------
    |    •▒\▒▒•▒▒     |                    close-up, 150 px tall
    |       ▒▒▒\▒•▒▒▒▒|- - heading         ▒▒•▒▒•▒▒|- - -
180 |           ▒▒▒▒\▒|▒▒▒▒▒               Mar 2   Mar 9   Mar 16
     Mar 2   Mar 9   Mar 16  Mar 23        [ 90d ] [ All ]
[ Now ] [ Forecast ] [ 90d ] [ All ]
```

**A is the choice.** B needs two scales and two drag areas, and its 150 px close-up gives up the vertical room that makes one pound readable.

### Layers, bottom to top

| z | Layer | Mark | Shown in |
|---|---|---|---|
| 1 | Band, 20th to 80th percentile | Range `Area`, `--accent-soft`, `fillOpacity={1}`; edges `--accent`, 1 to 1.25 px ⚠, opacity .8 to .9 ⚠ | All ranges, from the start day |
| 2 | Goal | Solid `--target` line, 1.25 to 2 px ⚠, labelled "Goal 175". Off scale: "Goal 175 ↓" at the plot's lower left | Forecast; elsewhere the line only if already in the y-range |
| 3 | Frozen median | **Solid** `--accent`, 1.75 to 2.25 px ⚠ | Now, Forecast |
| 4 | 7-day average | Existing line, unchanged | 90d, All |
| 5 | Current heading | **Dashed** `--foreground`, about 1.5 px ⚠, dash 5 4 ⚠, labelled "heading" at its right end; right margin about 50 px ⚠ | Now, Forecast; today onward |
| 6 | Weigh-ins | `--muted` dots, **opaque** in forecast mode; r 3 in Now, r 2 elsewhere ⚠ | All |
| 7 | Today, start | Today: 1 px `--muted` vertical line. Start: hollow `--foreground` ring, r 5 ⚠, labelled "Start 188.4" (label in Now only) | When in the window |

- **Median and heading** differ in four ways besides color: solid or dashed, thick or thin, inside the band from the start or beginning at today, and the heading carries its own label.
- **Band edges are required.** The fill is only 1.21:1 light and 1.27:1 dark against the card. At .8 opacity, an edge is 3.11:1 against the band in light and 4.76:1 in dark. At .75, light fails.
- **The start ring marks the weigh-in**, not the model. It can sit slightly off the median because the median's first value is fitted.
- **Draw the band from day 1.** From day 0 it opens from a point to full width in one day, which makes a visible kink.
- **The average is never compared with the band.** In 90d and All its legend entry becomes "7-day avg (runs a few days behind)".
- **Headline on /history** leads with the latest weigh-in in Now and Forecast.
- **Two goals:** the plot marks the forecast goal. If the forecast goal and the program target match, show one. If they differ, label the second "program goal".
- **Legend** wraps on its own row and lists only visible layers. The band reads "likely range", with the median drawn through its swatch.

### Ranges

| Chip | Left edge | Right edge |
|---|---|---|
| **Now** | Later of (start − 3 days) and (today − 14) | Left edge + 28 days |
| **Forecast** | Start − 3 days | Latest of p80 goal day + 7, today + 14, start + 56 |
| **90d** | Today − 90 | Today |
| **All** | First weigh-in | Today |

- **Now replaces 30d.** Its scale stays the same however long the forecast is. By calculation, one day is about 9 px. One pound is about 16 px during the fast first weeks and 24 px later.
- **Forecast shows shape only.** At 36 weeks a day is about 1 px, so early dots clump together. The status text carries the daily answer there.
- **No combined past-and-future view.** 35 weeks of history plus 36 weeks ahead would squash both.
- **Unreached goal:** if p80 is null, end at p50 + 56 days. If p50 is null too, end at start + 182 days and say "Goal not reached in this forecast". Never pass the stored horizon.
- **Y-axis:** `niceYAxis` over the band, dots and heading inside the window. Up to 7 ticks in Now, 5 elsewhere. Only Forecast forces the goal into view.
- **X-axis:** dates every 7 days in Now, month starts elsewhere. Week numbers belong to the /forecast table.
- **Opens on:** Now on /history, All on /progress (its tiles cover all readings, `WeightChart.tsx:158-160`), Forecast on /forecast.
- **Chip row:** four equal columns, each 44 px tall, under the plot. Hide 90d by the existing span rule.

### Readout

| Day | Text |
|---|---|
| Before the forecast | `Feb 14 · 189.2 lb · avg 189.0` |
| Past, weighed | `Mar 9 · 183.6 lb · inside 181.9–184.8` (or `above`, `below`) |
| Past, not weighed | `Mar 10 · no weigh-in · range 181.5–184.5` |
| Today, weighed | `Today · 183.1 lb · inside 181.2–184.3` |
| Today, not weighed | `Today · not logged yet · range 181.2–184.3` |
| Future | `Apr 20 · range 177.9–182.6 · heading 180.9` (`middle` if there is no heading) |
| Idle | Today's text if logged; otherwise `Last weigh-in Mar 9 · 183.6 lb · inside` |

- **If it doesn't fit,** drop the heading or average first, then "lb", then the range numbers. Never drop the date, the weight or the word inside, above or below.
- **Every calendar day gets a row,** so a drag can land on days without a weigh-in.
- **After the finger lifts,** the last day stays. Tapping a chip returns to idle.

## 4. Technical shape

```mermaid
stateDiagram-v2
    [*] --> NotEnough
    NotEnough --> Ready: all four needs met
    Ready --> Preview: Preview forecast
    Preview --> Ready: inputs changed
    Preview --> Saved: Save forecast
    Saved --> Preview: Change this forecast
    Saved --> Ready: Archive, two taps
```

```ts
type WeightForecastOverlay = {
  calendar: { t0: number; labels: string[] }; // server-formatted, one per day; t = t0 + i * DAY_MS
  todayIndex: number; startIndex: number;     // indexes into calendar
  startWeightLb: number; goalWeightLb: number;
  band: { lo: number[]; mid: number[]; hi: number[] }; // from startIndex, cut at the Forecast right edge
  heading: { fromIndex: number; values: number[] } | null;
  weighInDays: { i: number; weight: number }[];        // day means, keyed by dateKey
  goalDayIndex: { p20: number | null; p50: number | null; p80: number | null };
  defaultRange: "now" | "forecast" | "90d" | "all";
};
```

`t0` is UTC midnight of the first dateKey, so daylight saving can't shift a row.

**Recharts 3.8 behavior, read in the installed source:**
- Tooltip lookup takes the first match at an x value. Merge band, heading and day-snapped weigh-ins into one row per day, or one hides the other.
- Read the scrubbed day from the chart's `activeLabel` on mouse and touch move. The current tooltip content returns nothing without a weight.
- A range `Area` defaults to `fillOpacity` 0.6, which would fade `--accent-soft` further. Use `null`, not `[null, null]`, for days without a band.
- A numeric domain grows to fit its data but won't crop. Slice rows to the window first. Reference lines and dots outside the domain are dropped without warning.
- Dots draw above lines whatever the JSX order, despite the comment at `WeightChart.tsx:322`.
- Compute the 7-day average from raw readings first, then attach it to days, or it will differ from today's chart.

## 5. Status wording

The first matching row wins.

| State | Headline | Supporting line | Icon and token |
|---|---|---|---|
| Goal reached (7-day average) | You reached 175 lb | Your 7-day average is at your goal. This forecast has done its job. | check in ring, `--success` |
| One weigh-in at goal | First weigh-in at 175 lb | Your 7-day average is {avg}. It usually catches up over the next days. | Bullseye, `--accent` |
| Forecast ended (day 540) | This forecast has run its course | Make a new one from where you are now. | dashed ring, `--muted` |
| Break since the start | Picking up after a break | The range was set before the break, so it may not fit now. Your weigh-ins still count. | pause bars, `--muted` |
| 3 to 7 days ⚠ without a weigh-in | Last weigh-in was {Mar 9} | Log one when you're ready and it will be compared with that day's range. | dashed ring, `--muted` |
| **No weigh-in today** | No weigh-in yet today | Today's range is {lo} to {hi} lb. Your last one was {inside} its range. | dashed ring, `--muted` |
| Start day only | Your forecast starts here | The next weigh-in is the first one to compare. | dashed ring, `--muted` |
| **Inside** | Inside the range today | {w} lb. The range is {lo} to {hi}. | dot in ring, `--accent` |
| **Above, once** | Above the range today | {w} lb, {x} over. About 4 in 10 results land outside, and one day is often water or food. | up triangle, `--foreground` |
| Above, repeated | Above the range lately | {n} weigh-ins in a row. The heading line shows where you're going now; a new forecast can use it. | up triangle, `--foreground` |
| **Below, once** | Below the range today | {w} lb, {x} under. About 4 in 10 results land outside, and one low day is often water. | down triangle, `--foreground` |
| **Losing faster, repeated** | Losing faster than forecast | {n} weigh-ins in a row. Faster isn't always better. Check you're eating at least the {1,900} you planned. | down triangle, `--foreground` |

- First 7 days ⚠: add "Early drops are mostly water, and the 7-day average runs behind them."
- From 5 to 7 ⚠ weigh-ins: "{6} of {9} weigh-ins inside so far." No percentage, streak or score.
- No red or warning colors in any state.
- Goal reached is the only state that uses the average. One low weigh-in shouldn't end a forecast.

## 6. /forecast page

```
A. Status first                         B. Date first
+------------------------------------+  +------------------------------------+
| Forecast                           |  | Forecast                           |
| (o) Inside the range today         |  | 175 lb                             |
| {w} lb. The range is {lo} to {hi}. |  | {early date} to {late date}        |
| 175 lb: {date} to {date}           |  | 185 {dates}    180 {dates}         |
| 6 of 9 weigh-ins inside so far     |  |------------------------------------|
|------------------------------------|  | chart                              |
| readout, chart, legend, chips      |  |                                    |
|------------------------------------|  |------------------------------------|
| Milestones                         |  | (o) Inside the range today         |
+------------------------------------+  +------------------------------------+
```

**A is the choice.** The daily question is whether today is normal. The date window hardly changes, and leading with it makes it read as a deadline.

**Once saved**
1. Status, and "6 in 10 simulated futures reach 175 lb between {date} and {date}." Never one date alone.
2. Chart, opening on Forecast. *The fold ends about here.*
3. Milestones (185, 180, 175), each with a date window.
4. Week blocks: first 4 ⚠ open, then "Show all weeks".
5. Days per pound, with estimated body fat under each. Without a reference: "Add a body fat reading to see estimates."
6. Collapsed: "What past jumps were made of".
7. "How far to trust this": "The range is a likely span, not a promise." stays visible, details collapsed.
8. Collapsed: "Change this forecast", the prefilled form, with Archive last.

**Before saving**
1. Above the fold: goal weight, calories or macros, and "Preview forecast".
2. "More options", collapsed: big eating days, body fat reference (% and weight together), milestones, start day.
3. After Preview: the result in the saved order, then Save.

- **Goal not reached:** if p80 is null, "Some futures don't reach it within 18 months." If p50 is null, "At 1,900 a day, this levels off near {x} lb."
- **Inputs:** number fields with units, and a minus/plus stepper for big eating days. A slider can't hit 1,900 reliably with a thumb. Prefill calories from the logged average, labelled "your recent average".
- Results update on Preview, not on each keystroke.

## 7. Save, replace, archive

| Moment | Copy |
|---|---|
| Preview, pending | "Preview forecast", then "Working it out..." |
| Inputs changed after preview | "Inputs changed. Preview again to save." |
| First save | "Save forecast". Above it: "Saving locks this range so you can compare against it. It won't move." |
| Replace | "Replace forecast", then "Tap again to replace". Above it: "This replaces your forecast from {Mar 2}. The old one is archived. Your weigh-ins don't change." |
| Success | "Forecast saved. The range is locked from {Mar 2}." or "Forecast replaced. The old one is archived." |
| Archive | "Archive forecast", then "Tap again to archive". Above it: "Takes the range off your charts. Your weigh-ins stay." |
| Under 1,200 calories | "This is under 1,200 calories a day. You can look, but it can't be saved. For a plan this low, talk with a doctor or dietitian." |
| Goal at or above current weight | "Pick a goal below {188.4} lb. Forecasts only cover losing weight for now." |
| Server error | "That didn't save. Your inputs are still here. Try again." On a replace, add "Your current forecast is unchanged." |

- **Past start day.** Under the date: "Uses only what you logged through {Mar 2}. The {9} weigh-ins since then will be compared with the range, not used to build it." The saved page keeps "Made {Mar 12}, starting from {Mar 2}."
- **Consequences stay as visible text.** `ConfirmButton` disarms after 4 seconds or on blur (`src/components/ConfirmButton.tsx`), so its label can't carry them alone.

## 8. Not enough data

Title: "A forecast needs a bit more history." Body: "It learns from how your own weight responds. Here's what's left."

- "Weigh-ins: {12} of 30 days"
- "Days with calories logged: {9} of 30"
- "Weigh-ins in your current stretch: {1} of 3"
- "Stretches of steady logging: {1} of 3"

Under the last one: "A stretch is at least 5 days of regular weigh-ins and food logs. A new one starts after a break in logging or a quick jump in weight. There's no need to take a break to get one."

- **Zero rows:** "Your forecast starts with a weigh-in." / "Log your weight and what you eat. This page shows what's still needed." Point to the Log tab.
- **Chart card, not ready:** "Forecast: {2} of 4 ready. See what's left →". With zero weigh-ins, add nothing; both cards already have an empty state.

## 9. Getting there

- **More sheet:** "Forecast", sub "When you could reach your goal weight", directly after Trends. Icon: a falling line ending in a small ring, 20 px, 1.5 stroke, matching its neighbors ⚠.
- **Nav:** light **Progress**, like /trends and /compare (`src/components/BottomNav.tsx:58-63`). Don't add it to `MORE_ROUTES` (`:86`).
- **Chart cards:** one full-width row, at least 44 px, under the chart on /history and /progress. "See trends" keeps its place.
  - Saved: "Inside the range today · See forecast →"
  - Ready, none saved: "See when you could reach your goal →"

## 10. Accessibility, principles, scope

**Accessibility**
- Status is always a shape plus words.
- The chart is one labelled image with hidden contents (`WeightChart.tsx:283-284`). Its label must carry status, today's range and the goal window.
- Add a visually hidden range input, "Day on the weight chart": one day per arrow key, 7 per Page Up or Down, with the full readout as `aria-valuetext`. Draw its focus ring on the chart frame.
- Set `accessibilityLayer={false}` in forecast mode, so no focusable SVG sits inside hidden content.
- Week blocks are a real `<table>`. Collapsed sections use native `<details>` with 44 px summaries.
- Input text is 16 px or larger, which stops iOS zooming in. Announce preview and save results with `role="status"`.
- No new motion. The existing reduced-motion guard covers the new series.

| Principle | Decision it drives |
|---|---|
| Loss aversion | One reading outside gets context, not a warning color |
| Overreaction to noise | Advice waits for several in a row |
| Anchoring | A date window, never the middle date alone |
| Goal gradient | Milestones, and have/need counts |
| Fresh start | A break leads to a new forecast, not a failed one |
| Defaults | Calories prefill from the real logged average |

**Files to add:** `src/lib/weight-forecast-chart-core.ts` with tests (`forecastWindow`, `buildForecastRows`, `forecastYAxis`, `forecastXTicks`, `bandPosition`, `readoutParts`, status selection), `src/app/forecast/page.tsx`, a `ForecastBoard` client component.
**Files to change:** `WeightChart.tsx`, `history/page.tsx`, `BodyCompositionCard.tsx` and its loader, `MoreSheet.tsx`, `BottomNav.tsx`.
**Test ids:** `forecast-status`, `forecast-readout`, `forecast-range-now`, `forecast-preview`, `forecast-save`, `forecast-archive`, `forecast-needs`, `forecast-link-row`.
**Size:** medium to large. The chart's forecast mode is the hardest part.

## 11. PRD challenges

These question approved decisions, so each needs sign-off.

1. **The band may leave out scale noise.** The fit assumes 1.3 lb of daily noise (3.1), but the band is defined on predicted level, and status compares it with raw weigh-ins. If the spread in level is 1.0 lb, only 39% of weigh-ins would land inside a correct band, not 60%. *Ask:* add noise to the displayed band. It would then be at least about 2.2 lb wide, and "4 in 10 land outside" would be true. Goal days can stay on the noise-free level, but then the drawn band edges cross the goal on slightly different dates than the text gives. Explain that under "How far to trust this".
2. **Steady loggers never qualify.** Three runs are required, but a run ends only on a jump or a logging gap (3.1). Someone who logs 200 clean days has one run. *Ask:* split long runs into windows, or accept one long run with a wider band.
3. **The heading refit could slow three pages.** It is never stored (3.2), and fit plus ensemble may take 1.5 s on the dev machine (criterion 8). /history and /progress render on every request. *Ask:* render the band and status at once, stream the heading, and cache it by user, day, engine version and a fingerprint of the data. Readiness checks should run only run detection.
4. **A break after saving is undefined.** The band keeps falling, so every later weigh-in reads "above". *Ask:* add a break state, and hide the heading until the new run has 3 weigh-ins.
5. **Goal reached is undefined.** *Ask:* use the 7-day average.
6. **A start day may have no weigh-in,** yet `startWeightLb` is required. *Ask:* require one, and offer the nearest earlier day.
7. **Backdating allows hindsight.** The engine sees only earlier data, but the person choosing the inputs has seen the result. *Ask:* count only weigh-ins after `createdAt` in "inside so far".
8. **Run thresholds are unclear.** Kept runs need 5 days and 4 weigh-ins; the current run needs 3 weigh-ins. State whether a 3-weigh-in current run counts toward the three.
9. **Archived forecasts can't be viewed.** `get_weight_forecast` returns only the active one. That's fine for v1, but the copy must not promise otherwise.

## 12. What the mockup showed

Rendered in headless Chrome at 390 px, light and dark. Not tested on a phone or with real touch.

- **Now works for the daily check.** One pound was about 22 px in the sample. A miss of 0.3 lb only just reads as outside.
- **Median and heading are easy to tell apart in Now**, 12 to 17 px apart. In Forecast they are about 6 px apart at today, so the dash does the work.
- **The heading can land on a band edge** and get lost when the real pace is near that edge. Check this with real shapes.
- The mockup draws the band from day 0 and the start label in both ranges. The table in section 3 is the updated version.

## 13. Check on a real screen ⚠

Band edge width and opacity · median, goal and heading stroke widths · heading dash · dot sizes · start ring size · 3 to 4 in a row before advice · 3 to 7 day gap · 7-day early note · 5 to 7 weigh-ins before the count shows · 4 open week rows · readout fit at 375 px · right margin · More icon.
