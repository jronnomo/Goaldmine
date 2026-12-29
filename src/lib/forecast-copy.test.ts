// forecast-copy: every state has words, none of them blame the user, and date
// windows that cross New Year read unambiguously.

import { describe, it, expect } from "vitest";
import {
  LEGEND,
  PAGE,
  READOUT,
  SPIKES,
  TRUST,
  backtestLines,
  goalSentence,
  linkTitle,
  windowText,
  STRETCH_HELP,
  UI,
  cautionsFor,
  errorCopy,
  noteCopy,
  reasonLine,
  statusCopy,
  weekLabel,
} from "@/lib/forecast-copy";
import type {
  ForecastCautionCode,
  ForecastErrorCode,
  ForecastStatus,
  ForecastStatusKind,
} from "@/lib/forecast-types";
import type { ReasonCode } from "@/lib/weight-forecast-core";

// Records, so that a new union member fails to compile until it is listed.
const KINDS: Record<ForecastStatusKind, true> = {
  goal_reached: true, first_at_goal: true, ended: true, break: true, stale: true, start_only: true,
  no_weigh_in_today: true, inside: true, above: true, above_repeated: true, below: true,
  below_repeated: true,
};
const NOTES: Record<ForecastCautionCode, true> = {
  very_lean: true, very_low_goal: true, below_history: true, low_kcal: true, not_reached: true,
};
const ERRORS: Record<ForecastErrorCode, true> = {
  unavailable: true, invalid_input: true, not_enough_data: true, no_recent_weigh_in: true,
  goal_not_below_current: true, kcal_too_low: true, not_found: true, conflict: true,
  save_failed: true,
};
const REASONS: Record<ReasonCode, true> = {
  runs: true, weigh_in_days: true, calorie_days: true, current_run_weigh_ins: true,
  current_run_calorie_days: true, no_recent_weigh_in: true,
};

const keys = <K extends string>(r: Record<K, true>) => Object.keys(r) as K[];

const status = (kind: ForecastStatusKind, extra: Partial<ForecastStatus> = {}): ForecastStatus => ({
  kind,
  latest: { key: "2031-03-09", label: "Mar 9", weightLb: 190, lo: 186, hi: 189, position: "above" },
  todayRange: { lo: 186, hi: 189 },
  avg7Lb: 189.4,
  streak: 3,
  counted: 6,
  inside: 4,
  daysSinceStart: 3,
  ...extra,
});

const BLAME = /\b(fail|failed|failure|cheat|cheated|blew|bad|wrong|lazy|slack|guilt|off track|behind schedule|should have|your fault)\b/i;

function everyString(): string[] {
  const out: string[] = [];
  for (const kind of keys(KINDS)) {
    for (const s of [status(kind), status(kind, { latest: null, todayRange: null, avg7Lb: null })]) {
      // These are only reached with a latest weigh-in (start_only and stale come first).
      if (s.latest === null && /above|below|inside|no_weigh_in_today/.test(kind)) continue;
      const c = statusCopy(s, { goalLb: 175, kcal: 1900 });
      out.push(c.title, c.body, ...c.extra);
    }
  }
  for (const code of keys(NOTES)) out.push(noteCopy(code, { goalLb: 175, levelOffLb: 181.25 }));
  for (const code of keys(ERRORS)) {
    out.push(errorCopy({ ok: false, code, message: "Check the numbers." }, true));
  }
  for (const code of keys(REASONS)) out.push(reasonLine({ code, have: 1, need: 3 }));
  out.push(STRETCH_HELP, ...Object.values(LEGEND), ...Object.values(READOUT), weekLabel(3));
  for (const v of Object.values(UI)) {
    out.push(typeof v === "string" ? v : (v as (a: string, b: number) => string)("Mar 9", 3));
  }
  for (const v of Object.values(PAGE)) {
    out.push(typeof v === "string" ? v : (v as (...a: number[]) => string)(3, 1900, 2, 4));
  }
  const spike = { startKey: "2031-03-09", startLabel: "Mar 9", jumpLb: 4.2, stuckLb: 1, transientLb: 3.2, daysBack: null, current: true };
  out.push(SPIKES.title, SPIKES.help, SPIKES.heading(spike), SPIKES.back(spike), SPIKES.stayed(1), SPIKES.water(3.2));
  out.push(TRUST.title, ...TRUST.points, ...TRUST.research.map((r) => `${r.name} ${r.note}`));
  out.push(...backtestLines({ runs: 3, day1Mae: 1.44, day5Mae: 1.1, paceRatios: [], day1Coverage: 0.7, day5Coverage: 0.74 }));
  for (const p20 of ["Mar 9", null]) {
    for (const p80 of ["Jun 2", null]) {
      const w = { p20, p50: p20, p80: p20 === null ? null : p80 };
      out.push(goalSentence(175, { ...w, p50: null, p80: null }));
      out.push(windowText(w), goalSentence(175, w));
    }
  }
  for (const kind of keys(KINDS)) out.push(linkTitle(status(kind)));
  return out;
}

describe("forecast copy", () => {
  it("has non-empty words for every status, note, error and reason", () => {
    for (const text of everyString()) {
      expect(text.trim().length).toBeGreaterThan(0);
      expect(text).not.toMatch(/undefined|null|NaN|\[object/);
    }
  });

  it("never blames the user", () => {
    for (const text of everyString()) expect(text).not.toMatch(BLAME);
  });

  it("does not suggest that anything above the lean threshold is fine", () => {
    expect(noteCopy("very_lean", { goalLb: 175, levelOffLb: 181 })).not.toMatch(/9\s?%|safe|fine|healthy/i);
  });

  it("turns outlook notes into the cautions MCP returns", () => {
    expect(cautionsFor({ notes: ["not_reached"], goalWeightLb: 175, levelOffLb: 181.25 })).toEqual([
      "At this intake the middle of the range doesn't reach 175 lb within 18 months. It is near 181.3 lb by then.",
    ]);
  });

  it("keeps goal titles general on the chart link, which has no goal weight", () => {
    expect(linkTitle(status("goal_reached"))).toBe("You reached your goal");
    expect(linkTitle(status("first_at_goal"))).not.toMatch(/0 lb/);
  });

  it("gives a window, never only the middle date", () => {
    expect(goalSentence(175, { p20: "Mar 9", p50: "Apr 1", p80: "Jun 2" })).toBe(
      "6 in 10 simulated futures reach 175 lb between Mar 9 and Jun 2.",
    );
    expect(windowText({ p20: "Mar 9", p50: null, p80: null })).toContain("if at all");
  });

  it("leads with the middle date when only the late end is open", () => {
    const w = { p20: "Mar 9", p50: "Apr 1", p80: null };
    expect(goalSentence(175, w)).toBe(
      "Half of simulated futures reach 175 lb by Apr 1. The fastest 2 in 10 get there by Mar 9, and some don't within 18 months.",
    );
    expect(windowText(w)).toBe("Around Apr 1, from Mar 9");
  });

  it("shows the year it is given when a saved label crosses New Year", () => {
    expect(UI.saved("Jan 4, 2032")).toContain("Jan 4, 2032");
    expect(UI.replaceNote("Dec 29")).toContain("Dec 29");
  });
});

describe("the above-repeated status", () => {
  it("mentions the heading line only when there is one", () => {
    const s = status("above_repeated");
    expect(statusCopy(s, { goalLb: 175, kcal: 1900, heading: true }).body).toContain("heading line");
    expect(statusCopy(s, { goalLb: 175, kcal: 1900, heading: false }).body).not.toMatch(/heading/i);
  });
});
