// src/lib/mcp/instructions.test.ts
//
// Guards the instructions split (instructions.ts change note 12). claude.ai
// keeps only the first ~4k chars of a server's `instructions`, so the slim
// startup string has a hard budget and the full manual must stay reachable
// through get_coaching_rules.

import { describe, it, expect } from "vitest";
import {
  COACH_INSTRUCTIONS,
  COACHING_RULES,
  COACHING_RULES_VERSION,
} from "@/lib/mcp/instructions";

const SLIM_BUDGET = 3500;

describe("COACH_INSTRUCTIONS (slim server instructions)", () => {
  it(`stays under the ${SLIM_BUDGET}-char budget (claude.ai truncates ~4k)`, () => {
    expect(COACH_INSTRUCTIONS.length).toBeLessThan(SLIM_BUDGET);
  });

  it("sends the coach to get_coaching_rules early, before any detail", () => {
    const idx = COACH_INSTRUCTIONS.indexOf("get_coaching_rules");
    expect(idx).toBeGreaterThan(-1);
    expect(idx).toBeLessThan(800);
  });

  it("names the live manual version (stale-connector tripwire)", () => {
    expect(COACH_INSTRUCTIONS).toContain(`Expected version: ${COACHING_RULES_VERSION}.`);
  });

  it("keeps the rules that must hold before the manual is loaded", () => {
    for (const needle of [
      "get_today_plan",
      "get_session_brief",
      "planJson",
      "explicit approval",
      "confirmProgramSwitch:true",
      "standingRules",
      "out_of_plan",
      "connector URL or token",
    ]) {
      expect(COACH_INSTRUCTIONS).toContain(needle);
    }
  });
});

describe("COACHING_RULES (full manual)", () => {
  it("carries every section that used to be truncated away", () => {
    for (const needle of [
      "Session routing",
      "set_active_goal switches",
      "CRITICAL-THINKING OPERATING PRINCIPLES",
      "9. CONFIDENT *AND* CAREFUL",
      "Operating rules:",
      "13. Standing rules persist",
      "15. Equipment and terrain",
      "Project goal operating rhythm",
      "Career/networking goal operating rhythm",
      "Goal completion ceremony",
    ]) {
      expect(COACHING_RULES).toContain(needle);
    }
  });

  it("is genuinely longer than what the client would keep", () => {
    expect(COACHING_RULES.length).toBeGreaterThan(4000);
  });

  it("version is a 12-hex content hash", () => {
    expect(COACHING_RULES_VERSION).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("docs/server-instructions/goaldmine-rules.md mirror", () => {
  it("contains both constants verbatim (regenerate it in the same commit)", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const doc = readFileSync(
      path.join(process.cwd(), "docs/server-instructions/goaldmine-rules.md"),
      "utf8",
    );
    expect(doc).toContain(COACH_INSTRUCTIONS);
    expect(doc).toContain(COACHING_RULES);
  });
});
