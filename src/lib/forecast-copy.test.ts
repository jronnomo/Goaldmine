// forecast-copy: every state has words, none of them blame the user, and date
// windows that cross New Year read unambiguously.

import { describe, it, expect } from "vitest";
import {
  LEGEND,
  READOUT,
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

  it("shows the year it is given when a saved label crosses New Year", () => {
    expect(UI.saved("Jan 4, 2032")).toContain("Jan 4, 2032");
    expect(UI.replaceNote("Dec 29")).toContain("Dec 29");
  });
});
