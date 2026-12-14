import { describe, expect, test } from "bun:test";
import {
  BAR_ROW,
  BODY_BELOW_ROW,
  FRONT_TILE,
  MEMBER_NAME_TOP,
  MEMBER_RIM,
  MEMBER_TILE,
  MEMBERS_SHOWN,
  memberLayers,
  memberNameWidth,
  memberPosition,
  membersRow,
  membersWidth,
  NAME_PILL,
  nameDropOf,
  nameTopOf,
  openingMembers,
  TAP_FACES,
  TAP_HOLD_MS,
  tapFace,
} from "../../src/features/chat/screen/who-logic";

/*
 * The conversation's header on the phone: who it is with over its name. A channel shows its first members (its count is
 * in the name's line); a DM's agent plays when tapped; the name hangs under iOS's bar and the conversation starts below it.
 */
describe("a channel's members in its header", () => {
  const channel = {
    isMember: true,
    createdByUserId: "founder",
    personIds: ["founder"],
    personCount: 1,
    agentIds: ["agent"],
    agentCount: 1,
  };

  test("a small channel opens with the people and agents already on the row, including me once", () => {
    expect(openingMembers(channel, "me")).toEqual({
      count: 3,
      faces: [
        { type: "person", id: "founder" },
        { type: "person", id: "me" },
        { type: "agent", id: "agent" },
      ],
    });
    const pair = openingMembers({ ...channel, personCount: 0, personIds: [] }, "me");
    expect(pair).toEqual({
      count: 2,
      faces: [
        { type: "person", id: "me" },
        { type: "agent", id: "agent" },
      ],
    });
  });

  test("unknown membership, older servers and partial lists do not invent faces", () => {
    expect(openingMembers({ ...channel, isMember: false }, "me")).toBeUndefined();
    expect(openingMembers({ isMember: true, agentIds: [], agentCount: 0 }, "me")).toBeUndefined();
    expect(openingMembers(channel, null)).toEqual({ count: 3, faces: [] });
    expect(openingMembers({ ...channel, personIds: [] }, "me")).toEqual({ count: 3, faces: [] });
    expect(openingMembers({ ...channel, personCount: 25 }, "me")).toEqual({ count: 27, faces: [] });
  });
  const roster = ["agent", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"];

  test("three faces at most, and no '+N' tile for the rest", () => {
    expect(MEMBERS_SHOWN).toBe(3);
    expect(membersRow(roster)).toEqual(["agent", "p1", "p2"]);
    // A small channel shows everyone.
    expect(membersRow(["agent", "p1"])).toEqual(["agent", "p1"]);
    expect(membersRow([])).toEqual([]);
  });

  test("the group fits the reserved width and one tap target, on whole points, with every face readable", () => {
    for (const [tile, height, oldWidth] of [
      [MEMBER_TILE.ios, 44, 110],
      [MEMBER_TILE.android, 48, 92],
    ] as const) {
      const diameter = tile + 2 * MEMBER_RIM;
      expect(membersWidth(0, tile)).toBe(0);
      expect(membersWidth(3, tile)).toBeLessThanOrEqual(oldWidth);
      for (const count of [1, 2, 3]) {
        const positions = Array.from({ length: count }, (_, i) => memberPosition(i, count, tile));
        expect(positions[0]?.left).toBe(0);
        expect((positions.at(-1)?.left ?? 0) + diameter).toBe(membersWidth(count, tile));
        for (const [i, pos] of positions.entries()) {
          expect(Number.isInteger(pos.left)).toBe(true);
          expect(pos.bottom + diameter).toBeLessThanOrEqual(height);
          const prev = positions[i - 1];
          if (!prev) continue;
          expect(pos.left - prev.left).toBeLessThan(tile);
          expect(pos.left - prev.left - MEMBER_RIM).toBeGreaterThanOrEqual(tile * 0.9);
        }
      }
      const center = memberPosition(1, 3, tile);
      for (const i of [0, 2]) {
        expect(center.zIndex).toBeGreaterThan(memberPosition(i, 3, tile).zIndex);
        expect(center.bottom).toBeGreaterThan(memberPosition(i, 3, tile).bottom);
      }
    }
  });
});

describe("a DM's agent when its body is tapped", () => {
  test("a face per tap, one after another and round again, held a moment", () => {
    expect(TAP_FACES).toEqual(["happy", "wink", "heart", "surprised"]);
    expect([0, 1, 2, 3, 4, 5].map(tapFace)).toEqual(["happy", "wink", "heart", "surprised", "happy", "wink"]);
    expect(tapFace(-1)).toBe("surprised");
    expect(TAP_HOLD_MS).toBeGreaterThanOrEqual(1000);
    expect(TAP_HOLD_MS).toBeLessThanOrEqual(2000);
  });
});

describe("the name under iOS's bar", () => {
  test("only a trio brings the middle face over the name, preserving the two side slots and roster order", () => {
    for (const roster of [[], ["A"], ["A", "B"]]) {
      expect(memberLayers(roster)).toEqual({ back: roster, front: null });
    }
    for (const centre of ["person", "agent"]) {
      const roster = ["left", centre, "right", "extra"];
      const { back, front } = memberLayers(roster);
      expect(back).toEqual(["left", null, "right"]);
      expect(front).toBe(centre);
      expect(roster).toEqual(["left", centre, "right", "extra"]);
    }
  });

  test("the centre sits above the glass without obscuring the title or the two side faces", () => {
    const width = membersWidth(3, MEMBER_TILE.ios);
    const foreground = membersWidth(1, FRONT_TILE);
    expect(foreground).toBe(BAR_ROW);
    const left = (width - foreground) / 2;
    expect(left - MEMBER_RIM).toBeGreaterThan(MEMBER_TILE.ios * 0.85);
    const bottom = BAR_ROW - memberPosition(0, 1, FRONT_TILE).bottom;
    expect(bottom - MEMBER_RIM - MEMBER_NAME_TOP).toBe(3);
    expect(bottom - MEMBER_NAME_TOP).toBeLessThan((NAME_PILL.height - 20) / 2);
  });

  test("the glass overlaps the side faces and leaves a lone face clear", () => {
    const edge = nameTopOf(0, true);
    expect(edge).toBe(MEMBER_NAME_TOP);
    for (const count of [1, 2, 3]) {
      for (let index = 0; index < count; index++) {
        if (count === 3 && index === 1) continue;
        const { bottom } = memberPosition(index, count, MEMBER_TILE.ios);
        const lowerEdge = BAR_ROW - bottom - MEMBER_RIM;
        if (count === 1) expect(lowerEdge).toBeLessThan(edge);
        else expect(lowerEdge - edge).toBe(3);
      }
    }
    for (const available of [96, 200, 270, 700]) {
      const room = memberNameWidth(available);
      expect(room.maxWidth).toBe(available);
      expect(room.minWidth).toBe(Math.min(available, membersWidth(3, MEMBER_TILE.ios) + NAME_PILL.height));
    }
  });

  test("the first message moves up with the channel name, keeping space even in landscape", () => {
    for (const safe of [0, 20, 59, 62]) {
      for (const height of [32, 44, 54, 100]) {
        const bar = safe + height;
        const top = nameTopOf(safe, true);
        expect(top).toBe(nameTopOf(safe) - 9);
        expect(bar + nameDropOf(safe, bar, true)).toBe(Math.max(bar, top + NAME_PILL.height + NAME_PILL.below));
      }
    }
  });

  test("it stands at the body's feet, under the bar's row, whatever the bar's own height", () => {
    // A phone with a 59 status bar: the row is 59 to 103, the body's feet at 107, the pill from there.
    expect(nameTopOf(59)).toBe(59 + BAR_ROW + BODY_BELOW_ROW);
    expect(nameTopOf(59)).toBe(107);
    expect(nameTopOf(0)).toBe(48);
  });

  test("the conversation starts under it, and never above the bar", () => {
    // iOS's bar is 54 under a 59 status bar: the pill ends at 139, the first line 8 under it.
    expect(nameDropOf(59, 113)).toBe(107 + 32 + 8 - 113);
    expect(nameTopOf(59) + NAME_PILL.height + NAME_PILL.below).toBe(113 + nameDropOf(59, 113));
    expect(nameDropOf(59, 400)).toBe(0);
  });
});
