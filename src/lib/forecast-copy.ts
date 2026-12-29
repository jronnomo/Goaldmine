import type { BacktestSummary, ForecastReason } from "@/lib/weight-forecast-core";
import type {
  DateWindow, ForecastCautionCode, ForecastErrorCode, ForecastFailure, ForecastOutlook,
  ForecastStatus, SpikeView,
} from "@/lib/forecast-types";

export const fmtLb = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

export const noFatMessage = (weightLb: number) =>
  `That body fat reading would leave almost no body fat at ${fmtLb(weightLb)} lb. Check the reading, the weight it was taken at, and your goal.`;

export const LEGEND = { weighIns: "weigh-ins", band: "likely range", avg: "7-day avg (runs a few days behind)", heading: "heading" } as const;
export const READOUT = {
  today: "Today", noWeighIn: "no weigh-in", notLogged: "not logged yet", range: "range",
  inside: "inside", above: "above", below: "below", heading: "heading", middle: "middle",
  avg: "avg", last: "Last weigh-in", week: "Wk",
} as const;

/** Week numbering on the chart and in the weekly table (C9, C10). */
export const WEEK_AXIS = "Week";
export const weekLabel = (n: number) => `Week ${n}`;

export type StatusIcon = "check" | "target" | "ring_dashed" | "pause" | "dot" | "up" | "down";
export type StatusCopy = { title: string; body: string; icon: StatusIcon; tone: "success" | "accent" | "muted" | "foreground"; extra: string[] };

export function statusCopy(
  s: ForecastStatus,
  c: { goalLb: number; kcal: number; heading?: boolean },
): StatusCopy {
  const l = s.latest;
  const w = l ? fmtLb(l.weightLb) : "";
  const range = l ? `${fmtLb(l.lo)} to ${fmtLb(l.hi)}` : "";
  const mk = (title: string, body: string, icon: StatusIcon, tone: StatusCopy["tone"]): StatusCopy => {
    const extra: string[] = [];
    if (s.daysSinceStart < 7) extra.push("Early drops are mostly water, and the 7-day average runs behind them.");
    if (s.counted >= 5) extra.push(`${s.inside} of ${s.counted} weigh-ins inside so far.`);
    return { title, body, icon, tone, extra };
  };
  switch (s.kind) {
    case "goal_reached": return mk(`You reached ${fmtLb(c.goalLb)} lb`, "Your 7-day average is at your goal. This forecast has done its job.", "check", "success");
    case "first_at_goal": return mk(`First weigh-in at ${fmtLb(c.goalLb)} lb`, `Your 7-day average is ${s.avg7Lb === null ? "still catching up" : fmtLb(s.avg7Lb)}. It usually catches up over the next days.`, "target", "accent");
    case "ended": return mk("This forecast has run its course", "Make a new one from where you are now.", "ring_dashed", "muted");
    case "break": return mk("Picking up after a break", "The range was set before the break, so it may not fit now. Your weigh-ins still count.", "pause", "muted");
    case "stale": return mk(l ? `Last weigh-in was ${l.label}` : "No weigh-in lately", "Log one when you're ready and it will be compared with that day's range.", "ring_dashed", "muted");
    case "start_only": return mk("Your forecast starts here", "The next weigh-in is the first one to compare.", "ring_dashed", "muted");
    case "no_weigh_in_today": return mk("No weigh-in yet today",
      (s.todayRange ? `Today's range is ${fmtLb(s.todayRange.lo)} to ${fmtLb(s.todayRange.hi)} lb.` : "") +
      (l?.position ? ` Your last one was ${l.position} its range.` : ""), "ring_dashed", "muted");
    case "inside": return mk("Inside the range today", `${w} lb. The range is ${range}.`, "dot", "accent");
    case "above": return mk("Above the range today", `${w} lb, ${fmtLb(l!.weightLb - l!.hi)} lb over. Some weigh-ins are expected to land outside, and one day is often water or food.`, "up", "foreground");
    case "above_repeated": return mk("Above the range lately", `${s.streak} weigh-ins in a row. ${c.heading ? "The heading line shows where you're going now; a new forecast can use it." : "A new forecast can start from where you are now."}`, "up", "foreground");
    case "below": return mk("Below the range today", `${w} lb, ${fmtLb(l!.lo - l!.weightLb)} lb under. Some weigh-ins are expected to land outside, and one low day is often water.`, "down", "foreground");
    case "below_repeated": return mk("Losing faster than forecast", `${s.streak} weigh-ins in a row. Faster isn't always better. Check you're eating at least the ${c.kcal.toLocaleString("en-US")} you planned.`, "down", "foreground");
  }
}

export function reasonLine(r: ForecastReason): string {
  const have = Math.min(r.have, r.need);
  switch (r.code) {
    case "weigh_in_days": return `Weigh-ins: ${have} of ${r.need} days`;
    case "calorie_days": return `Days with calories logged: ${have} of ${r.need}`;
    case "current_run_weigh_ins": return `Weigh-ins in your current stretch: ${have} of ${r.need}`;
    case "current_run_calorie_days": return `Calorie days in your current stretch: ${have} of ${r.need}`;
    case "runs": return `Stretches of steady logging: ${have} of ${r.need}`;
    case "no_recent_weigh_in": return "A weigh-in in the last few days";
  }
}
export const STRETCH_HELP = "A stretch is at least 5 days of regular weigh-ins and food logs. A new one starts after a break in logging or a quick jump in weight. There's no need to take a break to get one.";

type NoteContext = { goalLb: number; levelOffLb: number };

/** Cautions about a goal or intake. Calm and plain; shown above the goal window. */
export function noteCopy(code: ForecastCautionCode, c: NoteContext): string {
  switch (code) {
    case "very_lean": return "At this goal your estimated body fat would be very low. That is hard to hold, and worth talking over with a doctor or dietitian.";
    case "very_low_goal": return "This goal is well below the lowest weight you've logged, and without a body fat reading there's no estimate of how lean it would be. Worth talking over with a doctor or dietitian.";
    case "below_history": return "This goal is below your lowest logged weight, so the far end leans on research more than on your own history.";
    case "low_kcal": return "Under 1,200 calories a day is very low. You can preview it but not save it. Please talk with a doctor or dietitian before eating this little.";
    case "not_reached": return `At this intake the middle of the range doesn't reach ${fmtLb(c.goalLb)} lb within 18 months. It is near ${fmtLb(c.levelOffLb)} lb by then.`;
  }
}

/** The same sentences the page shows, for MCP's `cautions`. */
export function cautionsFor(o: Pick<ForecastOutlook, "notes" | "goalWeightLb" | "levelOffLb">): string[] {
  return o.notes.map((code) => noteCopy(code, { goalLb: o.goalWeightLb, levelOffLb: o.levelOffLb }));
}

export const UI = {
  needsTitle: "A forecast needs a bit more history.",
  needsBody: "It learns from how your own weight responds. Here's what's left.",
  noDataTitle: "Your forecast starts with a weigh-in.",
  noDataBody: "Log your weight and what you eat with the Log tab. This page shows what's still needed.",
  unavailableTitle: "Forecasts aren't available yet",
  unavailableBody: "Check back shortly. Your weigh-ins are safe.",
  locks: "Saving locks this range so you can compare against it. It won't move.",
  save: "Save forecast", replace: "Replace forecast", replaceArm: "Tap again to replace",
  replaceNote: (from: string) => `This replaces your forecast from ${from}. The old one is archived. Your weigh-ins don't change.`,
  saved: (from: string) => `Forecast saved. The range is locked from ${from}.`,
  replaced: "Forecast replaced. The old one is archived.",
  archive: "Archive forecast", archiveArm: "Tap again to archive",
  archiveNote: "Takes the range off your charts. Your weigh-ins stay.",
  rangeNote: "The range is a likely span, not a promise.",
  noReference: "Add a body fat reading to see estimates.",
  linkNone: "See when you could reach your goal →",
  linkSaved: (title: string) => `${title} · See forecast →`,
  pastStart: (from: string, n: number) => `Uses only what you logged through ${from}. The ${n} weigh-ins since then will be compared with the range, not used to build it.`,
} as const;

export function errorCopy(f: ForecastFailure, replacing: boolean): string {
  const map: Record<ForecastErrorCode, string> = {
    unavailable: UI.unavailableTitle + ".",
    invalid_input: f.message,
    not_enough_data: "There isn't enough history from that start day yet.",
    no_recent_weigh_in: "Log a weigh-in first. The forecast starts from one in the last 3 days.",
    goal_not_below_current: `Pick a goal below ${f.startWeightLb === undefined ? "your current" : fmtLb(f.startWeightLb)} lb. Forecasts only cover losing weight for now.`,
    kcal_too_low: "This is under 1,200 calories a day. You can look, but it can't be saved. For a plan this low, talk with a doctor or dietitian.",
    not_found: "That forecast is no longer there.",
    conflict: "Another save happened at the same time. Reload and check before saving again.",
    save_failed: "That didn't save. Your inputs are still here. Try again.",
  };
  return map[f.code] + (replacing && f.code === "save_failed" ? " Your current forecast is unchanged." : "");
}

/** The chart link row has no goal or calories to hand, so goal titles stay general. */
export function linkTitle(s: ForecastStatus): string {
  if (s.kind === "goal_reached") return "You reached your goal";
  if (s.kind === "first_at_goal") return "First weigh-in at your goal";
  return statusCopy(s, { goalLb: 0, kcal: 0 }).title;
}

/** A date window in words. Never presents one middle date as the answer. */
export function windowText(w: DateWindow): string {
  if (w.p20 === null) return "Not within 18 months";
  if (w.p80 === null) {
    return w.p50 === null ? `From about ${w.p20}, if at all` : `Around ${w.p50}, from ${w.p20}`;
  }
  return w.p20 === w.p80 ? `Around ${w.p20}` : `${w.p20} to ${w.p80}`;
}

export function goalSentence(goalLb: number, w: DateWindow): string {
  const goal = fmtLb(goalLb);
  if (w.p20 !== null && w.p80 !== null) {
    return w.p20 === w.p80
      ? `6 in 10 simulated futures reach ${goal} lb around ${w.p20}.`
      : `6 in 10 simulated futures reach ${goal} lb between ${w.p20} and ${w.p80}.`;
  }
  if (w.p20 !== null && w.p50 !== null) {
    return `Half of simulated futures reach ${goal} lb by ${w.p50}. The fastest 2 in 10 get there by ${w.p20}, and some don't within 18 months.`;
  }
  if (w.p20 !== null) {
    return `2 in 10 simulated futures reach ${goal} lb by ${w.p20}. Some don't reach it within 18 months.`;
  }
  return `Most simulated futures don't reach ${goal} lb within 18 months.`;
}

export const PAGE = {
  title: "Forecast",
  subtitle: "When you could reach your goal weight",
  made: (created: string, start: string) => `Made ${created}, starting from ${start}.`,
  plan: (goalLb: number, kcal: number, bigDays: number) =>
    `Goal ${fmtLb(goalLb)} lb · ${kcal.toLocaleString("en-US")} calories a day${
      bigDays > 0 ? ` · ${bigDays} big ${bigDays === 1 ? "day" : "days"} a month` : ""
    }`,
  heading: (kcal: number) => `The dashed heading line assumes ${kcal.toLocaleString("en-US")} calories a day.`,
  change: "Change this forecast",
  newTitle: "Your plan",
  weighInTitle: "A new forecast needs a fresh weigh-in.",
  weighInBody: "It starts from a recent weigh-in. Here's what's left.",
  goalLabel: "Goal weight (lb)",
  modeKcal: "Calories",
  modeMacros: "Macros",
  kcalLabel: "Calories a day",
  recent: "Your recent average. Change it to try another.",
  protein: "Protein (g)",
  carbs: "Carbs (g)",
  fat: "Fat (g)",
  macroTotal: (kcal: number) => `That is ${kcal.toLocaleString("en-US")} calories a day.`,
  more: "More options",
  bigDays: "Big eating days a month",
  bigDaysHelp: (kcal: number) => `Each counts as about ${kcal.toLocaleString("en-US")} calories, like yours have.`,
  bodyFat: "Body fat (%)",
  bodyFatWeight: "At what weight (lb)",
  bodyFatHelp: "Optional. A reading you trust, with the weight you were then.",
  milestones: "Milestones (lb, separated by spaces)",
  asOf: "Start from",
  needGoal: "Enter a goal weight to see dates.",
  needKcal: "Enter your calories a day to see dates.",
  needMacros: "Enter protein, carbs and fat to see dates.",
  needBoth: "Enter the body fat and the weight together, or leave both empty.",
  between: (label: string, lo: number, hi: number) => `${label}: enter a number from ${lo} to ${hi}.`,
  milestoneHint: (max: number) => `Milestones: up to ${max} weights, separated by spaces.`,
  updating: "Updating…",
  saving: "Saving…",
  archiving: "Archiving…",
  archived: "Forecast archived. Your weigh-ins are still here.",
  result: "What this plan looks like",
  milestonesTitle: "Milestones",
  weeksTitle: "Week by week",
  weeksHelp: "The range and middle at the end of each week, in lb.",
  allWeeks: (n: number) => `Show all ${n} weeks`,
  stepsTitle: "Days per pound",
  stepsHelp: (stepLb: number, hasBodyFat: boolean) =>
    `The number on each bar is the days ${stepLb === 1 ? "that pound" : `each ${stepLb} lb step`} takes. Under it, the weight you reach${
      hasBodyFat ? " and your estimated body fat there" : ""
    }.`,
  stepsPartial: "The faded first bar is only part of a step.",
  stepsNone: "No full step is reached at this intake.",
  bodyFatTitle: "Body fat",
  bodyFatLine: (nowPct: number | null, goalPct: number, lo: number, hi: number) =>
    `${nowPct === null ? "" : `About ${nowPct}% now. `}About ${goalPct}% at your goal${
      lo === hi ? "" : `, and it could be ${lo} to ${hi}%`
    }. These are estimates, not measurements.`,
} as const;

export const SPIKES = {
  title: "What past jumps were made of",
  help: "A quick jump after a break is mostly water and food. Some of it can stay.",
  stayed: (lb: number) => `${fmtLb(Math.round(lb * 10) / 10)} lb stayed`,
  water: (lb: number) => `${fmtLb(Math.round(lb * 10) / 10)} lb water and food`,
  heading: (s: SpikeView) => `${s.startLabel}: up ${fmtLb(Math.round(s.jumpLb * 10) / 10)} lb`,
  back: (s: SpikeView) =>
    s.daysBack !== null
      ? `Back to where you were in ${s.daysBack} ${s.daysBack === 1 ? "day" : "days"}.`
      : "Not back to that weight yet.",
} as const;

export const TRUST = {
  title: "How far to trust this",
  details: "How it works",
  points: [
    "It comes from your own logs: your weigh-ins and the calories you logged.",
    "Early drops are mostly water, so the first week moves faster than the rest.",
    "The leaner you get, the slower each pound comes off.",
    "Part of the forecast assumes body fat can only give up so much energy in a day. That limit rests on one theoretical paper.",
    "Only calories change the result. It assumes you keep training and eating protein about as you have.",
    "Date windows leave out day-to-day scale noise, so the edges of the shaded range cross your goal on slightly different days.",
  ],
  researchTitle: "Research used",
  research: [
    { href: "https://pmc.ncbi.nlm.nih.gov/articles/PMC2376744", name: "Hall 2008", note: "calories per pound depend on body fat" },
    { href: "https://pmc.ncbi.nlm.nih.gov/articles/PMC2376748", name: "Hall 2007", note: "how loss splits into fat and muscle" },
    { href: "https://link.springer.com/article/10.1007/s00421-022-04896-5", name: "Roth 2022", note: "muscle lost by trained dieters" },
    { href: "https://pubmed.ncbi.nlm.nih.gov/26399868/", name: "Müller 2015", note: "how much resting burn falls" },
    { href: "https://pubmed.ncbi.nlm.nih.gov/15615615/", name: "Alpert 2005", note: "the proposed limit on energy from fat" },
    { href: "https://pubmed.ncbi.nlm.nih.gov/29490578/", name: "Mitchell 2018", note: "pace of loss while very lean" },
  ],
} as const;

/** How the engine did on the user's own past stretches. Empty when none could be tested. */
export function backtestLines(b: BacktestSummary): string[] {
  const out: string[] = [];
  const lb = (v: number) => fmtLb(Math.round(v * 10) / 10);
  if (b.day1Mae !== null) {
    out.push(`We hid how your past stretches turned out and forecast them again. From the first day, it missed by ${lb(b.day1Mae)} lb on average.`);
  }
  if (b.day5Mae !== null) out.push(`From the fifth day, it missed by ${lb(b.day5Mae)} lb on average.`);
  if (b.day5Coverage !== null) {
    const inTen = Math.round(b.day5Coverage * 10);
    out.push(`About ${inTen} in 10 of the later weigh-ins landed inside the range${inTen >= 8 ? ", so for you it has run wide" : ""}.`);
  }
  return out;
}
