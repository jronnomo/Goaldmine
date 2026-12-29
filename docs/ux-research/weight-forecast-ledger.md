# Recommendation ledger: weight forecast

**Report:** [`weight-forecast.md`](./weight-forecast.md) · **PRD:** [`PRD-weight-forecast.md`](../prds/PRD-weight-forecast.md)

IDs are never renumbered. The implementing PR sets each row to `shipped`, `reworked` or `dropped`, with a SHA, a `file:line` or a short reason. **SIGN-OFF** rows question an approved PRD decision and need an answer first.

| ID | Recommendation | Type | Status | Evidence |
|---|---|---|---|---|
| UXR-FCST-01 | One gold line at a time: median in Now and Forecast, 7-day average in 90d and All | layout | shipped | `src/lib/forecast-overlay-core.ts:163` |
| UXR-FCST-02 | Band as a range Area in `--accent-soft` with `--accent` edges, drawn from day 1 | component | shipped | `src/components/ForecastWeightChart.tsx:395`; from day 1 `src/lib/forecast-overlay-core.ts:114` |
| UXR-FCST-03 | Band edges 1 to 1.25 px at .8 to .9 opacity | tuning⚠ | shipped | `src/components/ForecastWeightChart.tsx:401` |
| UXR-FCST-04 | Median solid; heading dashed `--foreground`, from today, labelled "heading" | component | shipped | `src/components/ForecastWeightChart.tsx:484`; drawn casing, median, dashes |
| UXR-FCST-05 | Median 1.75 to 2.25 px, heading about 1.5 px with dash 5 4, goal 1.25 to 2 px | tuning⚠ | shipped | `src/components/ForecastWeightChart.tsx:483` |
| UXR-FCST-06 | Weigh-in dots fully opaque in forecast mode | a11y | shipped | `src/components/ForecastWeightChart.tsx:493` |
| UXR-FCST-07 | Dots r 3 in Now, r 2 elsewhere; start ring r 5; right margin about 50 px | tuning⚠ | reworked | Dots and start ring as proposed; right margin 46 px, not 50. `src/components/ForecastWeightChart.tsx:325` |
| UXR-FCST-08 | Start ring, today line, and goal line; "Goal 175 ↓" when off scale | component | shipped | `src/components/ForecastWeightChart.tsx:566` |
| UXR-FCST-09 | One goal label if forecast and program goals match; otherwise label the second "program goal" | copy | reworked | The program goal is named in the footer under the chart, not labelled on the plot. `src/components/ForecastWeightChart.tsx:272` |
| UXR-FCST-10 | /history headline leads with the latest weigh-in in Now and Forecast | layout | shipped | `src/components/ForecastWeightChart.tsx:282` |
| UXR-FCST-11 | Chips Now, Forecast, 90d, All; Now replaces 30d when a forecast exists | component | shipped | `src/lib/forecast-overlay-core.ts:72` |
| UXR-FCST-12 | Now is a 28-day window from the later of start − 3 and today − 14 | layout | shipped | `src/lib/forecast-overlay-core.ts:84` |
| UXR-FCST-13 | Forecast ends at the latest of p80 + 7, today + 14, start + 56, with rules for null goal days | layout | shipped | `src/lib/forecast-overlay-core.ts:88` |
| UXR-FCST-14 | Opens on Now (/history), All (/progress), Forecast (/forecast) | layout | reworked | Partly in the chart, which opens on the range it is handed; the loaders pass Now, All and Forecast. `src/components/ForecastWeightChart.tsx:235` |
| UXR-FCST-15 | Chip row of four equal 44 px columns under the plot; legend on its own row | layout | shipped | `src/components/ForecastWeightChart.tsx:549` |
| UXR-FCST-16 | Permanent readout row with idle state and a fixed drop order | component | reworked | Whole items drop off the end of the row when space runs out, instead of the fixed drop order. `src/components/ForecastWeightChart.tsx:166` |
| UXR-FCST-17 | One row per calendar day, merged across series, so every day can be read | component | shipped | `src/lib/forecast-overlay-core.ts:172` |
| UXR-FCST-18 | Hidden range input for keyboard and screen reader; `accessibilityLayer={false}` in forecast mode | a11y | shipped | `src/components/ForecastWeightChart.tsx:302`, `src/components/ForecastWeightChart.tsx:326` |
| UXR-FCST-19 | Status wording table, shape plus words, no red or warning colors | copy | shipped | `src/lib/forecast-copy.ts:26` |
| UXR-FCST-20 | Advice only after 3 to 4 weigh-ins in a row on one side | tuning⚠ | shipped | Advice from the third in a row. `src/lib/forecast-status.ts:14` |
| UXR-FCST-21 | 3 to 7 day gap state, 7-day early note, count shown from 5 to 7 weigh-ins | tuning⚠ | shipped | 3 days for stale, early note in the first 7 days, count from 5. `src/lib/forecast-status.ts:12`, `src/lib/forecast-copy.ts:36` |
| UXR-FCST-22 | Saved page order: status, chart, milestones, weeks, days per pound, past jumps, trust, change | layout | shipped | `src/components/forecast/ForecastView.tsx:51` |
| UXR-FCST-23 | Unsaved fold: goal, calories or macros, Preview; the rest under "More options" | layout | reworked | No Preview button: results update as you type (ruling R3). `src/components/forecast/ForecastBoard.tsx:32` |
| UXR-FCST-24 | Goal date always shown as a window, never one date | copy | shipped | `src/lib/forecast-copy.ts:138` |
| UXR-FCST-25 | Number fields and a stepper, no sliders; calories prefilled from the logged average | component | reworked | As proposed, plus a macros mode that a saved macro forecast reopens in. `src/components/forecast/ForecastForm.tsx:30` |
| UXR-FCST-26 | Week table shows 4 rows first | tuning⚠ | shipped | `src/components/forecast/ForecastOutlookView.tsx:7` |
| UXR-FCST-27 | Preview then save; `ConfirmButton` two-tap for replace and archive, consequences as visible text | component | reworked | No preview step. Own two-tap button, because a double tap fires `ConfirmButton`. `src/components/forecast/TwoTapButton.tsx` |
| UXR-FCST-28 | Backdated saves state what data was used and keep a "Made / starting from" label | copy | shipped | `src/lib/forecast-copy.ts:106`, `src/lib/forecast-copy.ts:154` |
| UXR-FCST-29 | Not-enough-data checklist with counts and a plain definition of a stretch | copy | reworked | Only unmet needs are listed; the engine returns no met ones. `src/components/forecast/ForecastNeeds.tsx` |
| UXR-FCST-30 | Zero-row page state; no extra row on chart cards with zero weigh-ins | layout | shipped | `src/components/forecast/ForecastView.tsx:17`, `src/app/history/page.tsx:53` |
| UXR-FCST-31 | More row after Trends; `/forecast` lights Progress | layout | shipped | `src/components/MoreSheet.tsx:189`, `src/components/BottomNav.tsx:64` |
| UXR-FCST-32 | More icon: falling line ending in a small ring | decoration⚠ | shipped | `src/components/MoreSheet.tsx:90` |
| UXR-FCST-33 | 44 px link row under the chart on /history and /progress | component | shipped | `src/components/forecast/ForecastLinkRow.tsx` |
| UXR-FCST-34 | Week blocks as a `<table>`, native `<details>`, 16 px inputs, `role="status"` results | a11y | shipped | `src/components/forecast/ForecastOutlookView.tsx:27`, `src/components/forecast/ForecastBoard.tsx:203` |
| UXR-FCST-35 | **SIGN-OFF** Include daily scale noise in the displayed band; the "4 in 10" copy depends on it | component | shipped | Approved (R1): the band includes 1.3 lb of daily noise; goal days do not. `src/lib/weight-forecast-core.ts:923` |
| UXR-FCST-36 | **SIGN-OFF** Let steady loggers qualify by splitting long runs, or accept one long run with a wider band | component | reworked | Ruling R2: one usable stretch is enough, with default pace ratios. `src/lib/weight-forecast-core.ts:32` |
| UXR-FCST-37 | **SIGN-OFF** Stream and cache the heading; readiness checks run only run detection | component | reworked | Ruling C1: no stream or cache; a 400-day fit window and a summary-free heading fit. `src/lib/weight-forecast-core.ts:30` |
| UXR-FCST-38 | **SIGN-OFF** Add a break state; hide the heading until the new run has 3 weigh-ins | component | reworked | Break state needs a real logging lapse, not a jump; the heading falls back to the last day that fitted in the past 7. `src/lib/forecast-status.ts:31`, `src/lib/forecast-data.ts:38` |
| UXR-FCST-39 | **SIGN-OFF** Goal reached means the 7-day average is at or under goal | component | shipped | Ruling R6. `src/lib/forecast-status.ts:112` |
| UXR-FCST-40 | **SIGN-OFF** Require a weigh-in on the start day and offer the nearest earlier one | component | reworked | Ruling R4: the latest weigh-in on the start day or up to 3 days before. `src/lib/weight-forecast-core.ts:1208` |
| UXR-FCST-41 | **SIGN-OFF** Count only weigh-ins after `createdAt` in "inside so far" | component | shipped | Ruling R5: after both the start day and the day it was made. `src/lib/forecast-status.ts:97` |
