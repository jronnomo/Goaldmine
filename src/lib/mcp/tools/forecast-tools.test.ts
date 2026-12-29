// What the coach is told: the heading carries no goal date, and the tool
// descriptions carry the wording rules. Synthetic data only.

import { describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const flat = (v: number) => Array.from({ length: 541 }, () => v);

const { loadActiveForecast } = vi.hoisted(() => ({ loadActiveForecast: vi.fn() }));

vi.mock("@/lib/db", () => ({ prisma: {}, getDb: vi.fn().mockResolvedValue({}) }));
vi.mock("@/lib/forecast-data", () => ({ loadActiveForecast, loadHistory: vi.fn() }));

import { registerForecastTools } from "@/lib/mcp/tools/forecast-tools";

type Tool = {
  config: { description: string };
  handler: (input: object) => Promise<{ content: { text: string }[] }>;
};

function tools(): Record<string, Tool> {
  const out: Record<string, Tool> = {};
  const server = {
    registerTool: (name: string, config: Tool["config"], handler: Tool["handler"]) => {
      out[name] = { config, handler };
    },
  };
  registerForecastTools(server as unknown as McpServer);
  return out;
}

describe("forecast tools", () => {
  it("returns a heading with no goal date, and positions against rounded edges", async () => {
    const band = { lo: flat(195), mid: flat(197), hi: flat(198.96) };
    loadActiveForecast.mockResolvedValue({
      saved: {
        id: "wf-1", startKey: "2031-03-01", createdKey: "2031-03-01", startWeightLb: 200, note: null,
        engineVersion: "1.0.0", band, inputs: { goalWeightLb: 190 },
      },
      overlay: {
        startIndex: 0, todayIndex: 2, weighIns: [{ i: 2, weight: 199, avg: 199 }],
        heading: { fromIndex: 2, values: flat(180) },
      },
      outlook: {
        goalWeightLb: 190, goalDays: { p20: null, p50: null, p80: null }, milestones: [], weeks: [],
        daysPerPound: [], bodyFat: null, levelOffLb: 197, notes: [],
      },
      status: { kind: "inside", daysSinceStart: 2 },
      headingKcal: 2000,
    });
    const res = await tools().get_weight_forecast!.handler({});
    const { active } = JSON.parse(res.content[0]!.text);
    expect(Object.keys(active.heading).sort()).toEqual(["from", "kcal", "next"]);
    expect(active.weighIns).toEqual([{ date: "2031-03-03", weightLb: 199, lo: 195, hi: 199, position: "inside" }]);
  });

  it("tells the coach how to talk about it", () => {
    const t = tools();
    const get = t.get_weight_forecast!.config.description;
    expect(get).toMatch(/cautions/);
    expect(get).toMatch(/never shame/);
    expect(get).toMatch(/middle-only line with no range.*never quote it as a date/);
    expect(t.save_weight_forecast!.config.description).toMatch(/Resend exactly the asOf, milestones, body fat pair.*macros/);
  });
});
