// listSavedMealsLite query shape + createSavedMealFromComposition's returned
// lite row (what the composer prepends so a fresh save shows as a chip).
import { describe, it, expect, vi, beforeEach } from "vitest";

const findMany = vi.fn();
const findFirst = vi.fn();
const create = vi.fn();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db", () => ({
  getDb: async () => ({ savedMeal: { findMany, findFirst, create } }),
}));

import {
  createSavedMealFromComposition,
  listSavedMealsLite,
} from "@/lib/saved-meal-actions";

beforeEach(() => {
  findMany.mockReset().mockResolvedValue([]);
  findFirst.mockReset().mockResolvedValue(null);
  create.mockReset();
});

describe("listSavedMealsLite", () => {
  it("orders most-recently saved first with a generous cap (no name-asc take(8) that hid newer meals)", async () => {
    await listSavedMealsLite();
    const args = findMany.mock.calls[0]![0];
    expect(args.orderBy).toEqual([{ updatedAt: "desc" }, { name: "asc" }]);
    expect(args.take).toBeGreaterThanOrEqual(50);
  });
});

describe("createSavedMealFromComposition", () => {
  it("returns the saved meal in quick-pick (lite) shape", async () => {
    create.mockResolvedValue({
      id: "sm-new",
      name: "Pumpkin Protein Ice Cream",
      items: [{ name: "Pumpkin puree", qty: "1 serving" }],
      macros: { calories: 383, proteinG: 45.4 },
      defaultServings: 1,
    });
    const res = await createSavedMealFromComposition({
      name: "Pumpkin Protein Ice Cream",
      items: [{ name: "Pumpkin puree", qty: "1 serving" }],
      macros: { calories: 383, proteinG: 45.4 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.meal).toEqual({
      id: "sm-new",
      name: "Pumpkin Protein Ice Cream",
      items: [{ name: "Pumpkin puree", qty: "1 serving" }],
      macros: { calories: 383, proteinG: 45.4 },
      defaultServings: 1,
    });
  });
});
