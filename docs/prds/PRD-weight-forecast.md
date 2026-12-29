# PRD: Weight forecast

**Author**: Claude (Tech Lead) + founder
**Date**: 2026-12-29
**Status**: Approved
**GitHub Issue**: N/A
**Branch**: `feature/weight-forecast`
**UX-research**: invoked, see `docs/ux-research/weight-forecast.md`

> This repo is public. Never put a real person's weights, calories, body fat or dates of breaks in code, tests, docs or commit messages. Tests use synthetic series only.

## 1. Overview

### 1.1 Problem
The weight chart shows where weight has been. It can't say when a goal will be reached, or whether today's weigh-in is on track. Straight-line estimates are badly wrong: the first days after a break drop fast (glycogen, water, food), then loss slows, and slows more as body fat falls.

### 1.2 Solution
A deterministic engine fits the user's own logged weights and calories, then simulates an ensemble of futures. The user (or coach) saves a forecast at a start point. Its band is frozen. New weigh-ins land inside or outside it, and a thin line shows the current heading. It appears as an overlay on `WeightChart` (/history, /progress) and in full on `/forecast`.

### 1.3 Success criteria
- Back-test on the founder's history (local, uncommitted script): mean absolute miss at most 1.8 lb from day 1 and 1.45 lb from day 5.
- Page, overlay and MCP tools return identical numbers for the same forecast.
- A user without enough history sees a plain explanation and no band.

## 2. User stories
- **US-1 (Must)** User sets goal, daily calories or macros, and saves a forecast.
- **US-2 (Must)** User sees daily weigh-ins against the frozen band on the weight chart.
- **US-3 (Must)** User sees an updated heading line that does not move the band.
- **US-4 (Must)** Coach previews, reads, saves (after approval) and archives forecasts by MCP.
- **US-5 (Should)** User sees week blocks, days per pound, estimated body fat, and what past spikes were made of.
- **US-6 (Must)** New user with little data sees what is still needed.

## 3. Functional requirements

### 3.1 Engine (`src/lib/weight-forecast-core.ts`: pure, client-safe, no clock, locale or Prisma)
Input: `DailyPoint[]` (from `fetchDailyPoints`) up to an as-of day, plus options. Output is deterministic (seeded PRNG, fixed seed).

**Run detection.** Walk days in order. Start a new run at a weigh-in when any of these holds:
- (a) it is at least 4.0 lb above the mean of the previous 3 weigh-ins in the current run (needs at least 2), and the current run started at least 2 days ago;
- (b) more than 7 days have passed since the last weigh-in;
- (c) at least 2 consecutive days without calories immediately precede it;
- (d) there is no run yet.

Reset the 3-weigh-in history at each new run. A run ends the day before the next one, or before the second consecutive day without calories. Trim trailing days with no weigh-in. Keep runs with at least 5 days, 4 weigh-ins, and calories on 80% of days. Missing calories inside a run take the run mean. The last run is the *current* run if it reaches the as-of day (allow 3 trailing days).

**State.** Settled weight F, transient weight G. Day step with intake k:
- `m = M + KS*(F - W0)`
- `F += step(k - m, F)`
- `G = rho*G + a*max(0, k - m - 300)/1000`

Predicted scale weight is F + G, read before that day's intake. `step(e, F)`: `p = FM/(C+FM)`, `ed = p*4280 + (1-p)*824` kcal/lb, `d = e/ed`; if e < 0 and CAP > 0, `d = max(d, -(CAP*FM/4280)/p)`. FM(F) integrates `dFM/dW = FM/(C+FM)` through the body-fat reference. Without a reference: `ed = 3500`, no cap, no body-fat output.

**Fit.** Per run, given (KS, CAP, rho, a, M), solve linear least squares for initial F0 and G0, with weigh-in noise SD 1.3 and prior G0 ~ N(6, 4). F0 inside the path is approximated by the run minimum. Cost is the residual sum of squares including the prior term. Grid: rho .50 to .92 step .06; a 0 to 2.4 step .4; M = 13*W0 plus or minus 450, step 50; KS {9,20,35,50}; CAP {0,31,26,22}; C = 7 while fitting. W0 = median weigh-in. Weights are proportional to `exp(-0.5*(0.6*sum(cost) + ((M-13*W0)/250)^2 + ((a-0.8)/0.6)^2))`.

**Ensemble.** 400 draws: grid cell by weight; (F0, G0) from its Gaussian posterior on the current run with G0 at least 0; rolled to the as-of day; C cycled over {2.5,5,7,7,10,13}; pace multiplier kappa (applies to deficits only) cycled over leave-one-run-out day-5 progress ratios, clamped to [0.3, 1.6]. With fewer than 4 such ratios use {.35,.65,.8,.95,1.5}. Horizon 540 days. Band = 20th, 50th, 80th percentile per day. Goal day = first day a draw reaches the goal; report p20/p50/p80, null beyond the horizon.

**Big eating days** (optional, per month): evenly spaced; intake = mean of the user's logged days above 1.75 times their median (fallback 2.2 times median).

**Enough data:** at least 3 runs, 30 weigh-in days, 30 calorie days, and a current run with at least 3 weigh-ins. Otherwise `{ ok: false, reasons: [{ code, have, need }] }`.

Also exported: `simulate`, `backtest`, `spikeBreakdown` (per break: level before, jump, part that stuck, part that was transient), `daysPerPound`, `bodyFatAt`.

### 3.2 Saved forecast
- Frozen on save: inputs, start day and weight, ensemble summary by day, goal days, engine version. Never recomputed.
- One active forecast per user, enforced in the database. Saving archives the previous one in the same transaction.
- `asOf` may be a past day; only data up to that day is used.
- Status today: weigh-in against the band (`below` means losing faster, `inside`, `above`), and the share of weigh-ins inside.
- Current heading: median path refitted from all data to now, using mean logged calories since the start (at least 5 logged days in the last 14), else the planned calories. Never written to the row.

### 3.3 Out of scope
Notifications, plan changes, gain forecasts (goal at or above current weight is rejected), /trends changes.

## 4. Technical design

### 4.1 Data model
```prisma
model WeightForecast {
  id              String    @id @default(cuid())
  status          String    @default("active") // active | archived
  startDate       DateTime  // USER_TZ midnight
  startWeightLb   Float
  goalWeightLb    Float
  dailyKcal       Int
  proteinG        Int?
  carbsG          Int?
  fatG            Int?
  bigDaysPerMonth Int       @default(0)
  refBodyFatPct   Float?
  refWeightLb     Float?
  milestones      Json?     // number[]
  engineVersion   String
  band            Json      // { lo, mid, hi: number[] }, index = days since start
  goalDays        Json      // { p20, p50, p80: number | null }
  note            String?
  archivedAt      DateTime?
  userId          String?
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt
}
```
Indexes `[userId, status]` and `[userId, startDate]`, plus a raw partial unique index on `userId WHERE status = 'active'`. Additive only. Register in `SCOPED_MODELS` and both verifiers in the same commit. Account deletion must cascade.

### 4.2 MCP tools (new pack `src/lib/mcp/tools/forecast-tools.ts`)
- `preview_weight_forecast` (read): goalWeightLb, dailyKcal or proteinG+carbsG+fatG, bigDaysPerMonth?, refBodyFatPct?+refWeightLb?, asOf?.
- `get_weight_forecast` (read): active forecast, weekly band summary, status, heading, weigh-ins since start. No full daily arrays unless `includeDaily`.
- `save_weight_forecast` (write): same inputs plus milestones?, note?. Its description requires explicit user approval first.
- `archive_weight_forecast` (write): id.

Every read passes `omit: { userId: true }` and has leaky-reads coverage. Dates go through `parseDateInput`. No note text beyond the forecast's own `note`.

### 4.3 Server actions
`saveWeightForecast` and `archiveWeightForecast` share one core with MCP and revalidate `/forecast`, `/history`, `/progress`.

### 4.4 Pages and components
New `/forecast` page (protected by default), More-sheet row and nav lighting; client `ForecastBoard` island; `WeightChart` gains an optional `forecast` prop. Callers without it render exactly as today.

### 4.5 Dates
All through `calendar-core`; labels formatted on the server.

### 4.6 Deferral awareness
N/A: independent of per-day plan state.

### 4.7 Tenancy
All access through `getDb()`.

### 4.8 Dependencies
None new.

## 5. UI/UX
Resolved by `docs/ux-research/weight-forecast.md`. Fixed inputs: 390 px first; band behind weigh-ins; frozen band visually distinct from the heading line; tap targets at least 44 px; sideways drag reads, vertical swipe scrolls; readout never under the finger; both themes; plain-language labels.

## 6. Edge cases
- Zero or little data: requirements list, no overlay.
- Goal at or above current: rejected with a plain message. Goal not reached within the horizon: say so and show the level-off weight.
- Estimated body fat at goal under 9%: "very lean and hard to hold" note. Goal below the lowest logged weight: say the forecast leans on research there.
- Calories under 1200: allowed in preview with a caution; saving requires at least 1200.
- Missed weigh-ins: gaps, no invented points. Two weigh-ins in a day: day mean.
- Start-day data edited later: frozen band unaffected.
- DST: day index by dateKey count, never millisecond division alone.

## 7. Security
Owned model scoped by `getDb()`; Zod on all inputs with sane ranges; no raw SQL outside the migration.

## 8. Acceptance criteria
1. tsc, lint, vitest and build are clean.
2. Migration is additive; `db:verify-owned` and `db:verify-isolation` pass including the new model.
3. Two saves in a row leave exactly one active row.
4. The saved band is byte-identical after new weigh-ins are added.
5. Same inputs give the same output across two runs and across page and MCP.
6. `WeightChart` output is unchanged when `forecast` is absent.
7. Synthetic-user tests: the engine recovers a known simulated trajectory within its band; run-detection cases; insufficient data.
8. Fit plus ensemble under 1.5 s on the dev machine for 250 days.
9. Leaky-reads cases for both read tools.
10. The private back-test script meets 1.3.

## 9. Open questions
Resolved by UX research; recorded there.

## 10. Test plan
Unit suites beside source; MCP curl for all four tools on the dev database; touch test at 390 and 375 px in both themes; iOS Simulator Safari look.

## 10b. Amendments made during the build
These win over the sections above.
- Band edges (lo, hi) include single-weigh-in noise, because daily weigh-ins are compared against them. The middle line and goal days do not.
- One usable run is enough (not 3), so steady loggers qualify. The start is the latest weigh-in on the as-of day or up to 3 days before.
- The initial settled weight is solved to agree with the path. The run-minimum shortcut in 3.1 failed on long runs.
- Learning uses at most the latest 400 days. Big-day intake is the median, not the mean, of big days.
- Saved milestones store their own date windows. Date labels carry a year when it differs from today's.
- "After a break" status needs a real lapse in logging; a jump alone does not count.
- The form updates live, with no Preview button. Now and Forecast ranges show week blocks.
- Production order: migrate the production database, then merge and push, then reconnect the connector.

## 11. Appendix
Research: Hall 2007 (PMC2376748), Hall 2008 (PMC2376744), Roth 2022 (10.1007/s00421-022-04896-5), Müller 2015 (PMID 26399868), Alpert 2005 (PMID 15615615; a single theoretical source, treated as one scenario), Mitchell 2018 (PMID 29490578).
