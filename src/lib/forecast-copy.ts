import type { ForecastReason } from "@/lib/weight-forecast-core";
import type {
  ForecastCautionCode, ForecastErrorCode, ForecastFailure, ForecastOutlook, ForecastStatus,
} from "@/lib/forecast-types";

export const fmtLb = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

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

export function statusCopy(s: ForecastStatus, c: { goalLb: number; kcal: number }): StatusCopy {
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
    case "above": return mk("Above the range today", `${w} lb, ${fmtLb(l!.weightLb - l!.hi)} over. About 4 in 10 results land outside, and one day is often water or food.`, "up", "foreground");
    case "above_repeated": return mk("Above the range lately", `${s.streak} weigh-ins in a row. The heading line shows where you're going now; a new forecast can use it.`, "up", "foreground");
    case "below": return mk("Below the range today", `${w} lb, ${fmtLb(l!.lo - l!.weightLb)} under. About 4 in 10 results land outside, and one low day is often water.`, "down", "foreground");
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
