# Recommendation ledger: weight forecast

**Report:** [`weight-forecast.md`](./weight-forecast.md) · **PRD:** [`PRD-weight-forecast.md`](../prds/PRD-weight-forecast.md)

IDs are never renumbered. The implementing PR sets each row to `shipped`, `reworked` or `dropped`, with a SHA, a `file:line` or a short reason. **SIGN-OFF** rows question an approved PRD decision and need an answer first.

| ID | Recommendation | Type | Status | Evidence |
|---|---|---|---|---|
| UXR-FCST-01 | One gold line at a time: median in Now and Forecast, 7-day average in 90d and All | layout | proposed | |
| UXR-FCST-02 | Band as a range Area in `--accent-soft` with `--accent` edges, drawn from day 1 | component | proposed | |
| UXR-FCST-03 | Band edges 1 to 1.25 px at .8 to .9 opacity | tuning⚠ | proposed | |
| UXR-FCST-04 | Median solid; heading dashed `--foreground`, from today, labelled "heading" | component | proposed | |
| UXR-FCST-05 | Median 1.75 to 2.25 px, heading about 1.5 px with dash 5 4, goal 1.25 to 2 px | tuning⚠ | proposed | |
| UXR-FCST-06 | Weigh-in dots fully opaque in forecast mode | a11y | proposed | |
| UXR-FCST-07 | Dots r 3 in Now, r 2 elsewhere; start ring r 5; right margin about 50 px | tuning⚠ | proposed | |
| UXR-FCST-08 | Start ring, today line, and goal line; "Goal 175 ↓" when off scale | component | proposed | |
| UXR-FCST-09 | One goal label if forecast and program goals match; otherwise label the second "program goal" | copy | proposed | |
| UXR-FCST-10 | /history headline leads with the latest weigh-in in Now and Forecast | layout | proposed | |
| UXR-FCST-11 | Chips Now, Forecast, 90d, All; Now replaces 30d when a forecast exists | component | proposed | |
| UXR-FCST-12 | Now is a 28-day window from the later of start − 3 and today − 14 | layout | proposed | |
| UXR-FCST-13 | Forecast ends at the latest of p80 + 7, today + 14, start + 56, with rules for null goal days | layout | proposed | |
| UXR-FCST-14 | Opens on Now (/history), All (/progress), Forecast (/forecast) | layout | proposed | |
| UXR-FCST-15 | Chip row of four equal 44 px columns under the plot; legend on its own row | layout | proposed | |
| UXR-FCST-16 | Permanent readout row with idle state and a fixed drop order | component | proposed | |
| UXR-FCST-17 | One row per calendar day, merged across series, so every day can be read | component | proposed | |
| UXR-FCST-18 | Hidden range input for keyboard and screen reader; `accessibilityLayer={false}` in forecast mode | a11y | proposed | |
| UXR-FCST-19 | Status wording table, shape plus words, no red or warning colors | copy | proposed | |
| UXR-FCST-20 | Advice only after 3 to 4 weigh-ins in a row on one side | tuning⚠ | proposed | |
| UXR-FCST-21 | 3 to 7 day gap state, 7-day early note, count shown from 5 to 7 weigh-ins | tuning⚠ | proposed | |
| UXR-FCST-22 | Saved page order: status, chart, milestones, weeks, days per pound, past jumps, trust, change | layout | proposed | |
| UXR-FCST-23 | Unsaved fold: goal, calories or macros, Preview; the rest under "More options" | layout | proposed | |
| UXR-FCST-24 | Goal date always shown as a window, never one date | copy | proposed | |
| UXR-FCST-25 | Number fields and a stepper, no sliders; calories prefilled from the logged average | component | proposed | |
| UXR-FCST-26 | Week table shows 4 rows first | tuning⚠ | proposed | |
| UXR-FCST-27 | Preview then save; `ConfirmButton` two-tap for replace and archive, consequences as visible text | component | proposed | |
| UXR-FCST-28 | Backdated saves state what data was used and keep a "Made / starting from" label | copy | proposed | |
| UXR-FCST-29 | Not-enough-data checklist with counts and a plain definition of a stretch | copy | proposed | |
| UXR-FCST-30 | Zero-row page state; no extra row on chart cards with zero weigh-ins | layout | proposed | |
| UXR-FCST-31 | More row after Trends; `/forecast` lights Progress | layout | proposed | |
| UXR-FCST-32 | More icon: falling line ending in a small ring | decoration⚠ | proposed | |
| UXR-FCST-33 | 44 px link row under the chart on /history and /progress | component | proposed | |
| UXR-FCST-34 | Week blocks as a `<table>`, native `<details>`, 16 px inputs, `role="status"` results | a11y | proposed | |
| UXR-FCST-35 | **SIGN-OFF** Include daily scale noise in the displayed band; the "4 in 10" copy depends on it | component | proposed | |
| UXR-FCST-36 | **SIGN-OFF** Let steady loggers qualify by splitting long runs, or accept one long run with a wider band | component | proposed | |
| UXR-FCST-37 | **SIGN-OFF** Stream and cache the heading; readiness checks run only run detection | component | proposed | |
| UXR-FCST-38 | **SIGN-OFF** Add a break state; hide the heading until the new run has 3 weigh-ins | component | proposed | |
| UXR-FCST-39 | **SIGN-OFF** Goal reached means the 7-day average is at or under goal | component | proposed | |
| UXR-FCST-40 | **SIGN-OFF** Require a weigh-in on the start day and offer the nearest earlier one | component | proposed | |
| UXR-FCST-41 | **SIGN-OFF** Count only weigh-ins after `createdAt` in "inside so far" | component | proposed | |
