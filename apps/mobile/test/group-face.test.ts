import { expect, test } from "bun:test";
import { groupCells } from "../src/features/shared/group-face";

test("one fills the box and a pair meets at the rounded corners, with equally sized faces", () => {
  expect(groupCells(1, 40)).toEqual({ cell: 40, at: [{ left: 0, top: 0 }], badge: null });
  expect(groupCells(2, 40)).toEqual({
    cell: 22,
    at: [
      { left: 0, top: 0 },
      { left: 18, top: 18 },
    ],
    badge: null,
  });
});

test("the group's extra members get their own corner, clear of both portraits at every size", () => {
  expect(groupCells(2, 40, 2)).toEqual({
    cell: 21,
    at: [
      { left: 0, top: 0 },
      { left: 19, top: 19 },
    ],
    badge: { label: "+2", font: 10, width: 18, height: 16, top: 1 },
  });
  for (const size of [18, 24, 28, 32, 36, 40, 44, 48, 88]) {
    for (const more of [1, 2, 9, 10, 99, 100, 10000]) {
      const { at, cell, badge } = groupCells(2, size, more);
      if (!badge || !at[0] || !at[1]) throw new Error("missing face or count");
      expect(at[0].left + cell).toBeLessThan(size - badge.width);
      expect(badge.top + badge.height).toBeLessThan(at[1].top);
      expect(at[1].top + cell).toBe(size);
      expect(at[1].left + cell).toBe(size);
      expect(badge.label).toBe(more > 99 ? "99+" : `+${more}`);
      expect(badge.font).toBeLessThanOrEqual(badge.height);
    }
  }
});

test("a partial roster still leaves the visible member clear of the count", () => {
  const { at, cell, badge } = groupCells(1, 40, 6);
  expect(at).toHaveLength(1);
  expect(badge?.label).toBe("+6");
  expect(cell + (badge?.width ?? 0)).toBeLessThan(40);
});
