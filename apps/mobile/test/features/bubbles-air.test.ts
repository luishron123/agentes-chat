import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runPosition } from "@agenteschat/client/lib/chat";
import { CHAT_RHYTHM } from "@agenteschat/client/lib/chat-look";
import { BUBBLE_PAD_V } from "../../src/features/chat/bubble-cap";
import {
  BUBBLE_LEAD,
  BUBBLES_EDGE,
  BUBBLES_END,
  bubbleFaceAt,
  buildRows,
  CHAT_TEXT,
  type ChatRow,
  PAUSE_MS,
  ROW_BODY_INSET,
} from "../../src/features/chat/logic";
import { type Row, visibleTurn } from "../../src/features/chat/screen/rows";
import { chatScreenSource } from "./chat-screen-source";
import { message } from "./fixtures";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");
const at = (hh: number, mm: number, day = 18) => new Date(2026, 10, day, hh, mm).toISOString();
/** The rows as short words: "day" or "day+time" lines, and messages by id. */
const shape = (rows: ChatRow[]) => rows.map((r) => (r.kind === "day" ? (r.at ? "time" : "day") : r.message.id));

describe("a conversation of bubbles breathes", () => {
  test("group bubbles reserve a face column and keep their trailing edge", () => {
    expect(BUBBLES_EDGE).toBe(16);
    expect(BUBBLES_END).toBe(40);
    expect(ROW_BODY_INSET.bubbles.right).toBe(BUBBLES_END);
    expect(ROW_BODY_INSET.bubbles.left).toBe(BUBBLES_EDGE + BUBBLE_LEAD);
    expect(CHAT_TEXT.md.lineHeight + 2 * BUBBLE_PAD_V).toBe(39);
    expect(CHAT_RHYTHM.bubbles.part).toBe(4);
    expect(CHAT_RHYTHM.bubbles.turn).toBe(16);
  });

  test("the avatar moves to the last bubble, independently of the corner shape or reactions", () => {
    expect(bubbleFaceAt("solo", true)).toBe("base");
    expect(bubbleFaceAt("solo", false)).toBe("heading");
    const messages = [
      message({ id: "one" }),
      message({ id: "two", reactions: [{ reaction: "👍", userIds: ["reader"], count: 1 }] }),
      message({ id: "three" }),
    ];
    const turns = buildRows(messages).filter((row) => row.kind === "message");
    expect(turns.map((row) => bubbleFaceAt(runPosition(row.grouped, Boolean(row.continued)), true))).toEqual([
      "space",
      "space",
      "base",
    ]);
  });

  test("an unread marker breaks both facing corners and brings back the speaker on the next row", () => {
    const [first, second, third] = buildRows([
      message({ id: "one" }),
      message({ id: "two" }),
      message({ id: "three" }),
    ]).filter((row) => row.kind === "message");
    if (!first || !second || !third) throw new Error("missing message");
    const split: Row[] = [first, { kind: "unseen", key: "new" }, second, third];
    const rows = split.map(visibleTurn);
    expect(rows[0]).toMatchObject({ grouped: false, continued: false });
    expect(rows[2]).toMatchObject({ grouped: false, above: undefined, continued: true });
    expect(rows[3]).toBe(third);
    expect(first.continued).toBe(true);
    expect(second.grouped).toBe(true);
  });

  test("a group gives each speaker one byline, including an agent after a teammate", () => {
    const people = ["one", "two", "two", "one"].map((id, i) =>
      message({ id: String(i), author: { type: "person", id } }),
    );
    const agent = message({ id: "4", author: { type: "agent", id: "bot" } });
    const rows = buildRows([...people, agent, { ...agent, id: "5" }]).map(visibleTurn);
    expect(rows.flatMap((row) => (row.kind === "message" && !row.grouped ? [row.message.id] : []))).toEqual([
      "0",
      "1",
      "3",
      "4",
    ]);
  });

  test("a time line says when it picks up again: each day's first message and each after a pause", () => {
    const rows = buildRows(
      [
        message({ id: "a", createdAt: at(15, 29) }),
        message({ id: "b", createdAt: at(15, 30), author: { type: "agent", id: "ada" } }),
        // Under the pause: no line.
        message({ id: "c", createdAt: at(15, 40) }),
        // A pause: its line.
        message({ id: "d", createdAt: at(15, 55) }),
        // A new day: one line, with the time.
        message({ id: "e", createdAt: at(9, 2, 19) }),
      ],
      undefined,
      true,
    );
    expect(shape(rows)).toEqual(["time", "a", "b", "c", "time", "d", "time", "e"]);
    // The pause's line keeps its key as messages come (its message's), and nothing groups across it.
    const pause = rows[4];
    expect(pause?.kind === "day" && pause.key).toBe("at-d");
    const d = rows[5];
    expect(d?.kind === "message" && d.grouped).toBe(false);
    expect(PAUSE_MS).toBe(15 * 60_000);
  });

  test("outside bubbles (every message shows its time) only the day's line, as before", () => {
    const rows = buildRows([message({ id: "a", createdAt: at(15, 0) }), message({ id: "b", createdAt: at(17, 0) })]);
    expect(shape(rows)).toEqual(["day", "a", "b"]);
  });

  test("the time line is the day and the time, quieter than a day's, only where messages hold no time", () => {
    const chat = chatScreenSource();
    expect(chat).toContain("const timeLines = timesOnPull(rowLook.style);");
    expect(src("features/chat/look.ts")).toContain(
      'export const timesOnPull = (style: ChatStyle) => style === "bubbles" || style === "compact";',
    );
    expect(chat).toContain("buildRows(list, hidden, timeLines)");
    expect(chat).toContain(
      'dayLine(t("mobile.chat.dayAt", { day: when.day(item.iso), time: when.time(item.iso) }), true)',
    );
    expect(chat).toContain('dayAt: { fontWeight: "400" },');
    expect(chat).toContain("const TIME_LINE_AIR = 6;");
  });

  test("air under the last message, and a capsule that floats narrower at rest and opens with the keyboard", () => {
    const chat = chatScreenSource();
    expect(chat).toContain("listPad: { paddingTop: 8, paddingBottom: LIST_END_AIR },");
    expect(chat).toContain("const LIST_END_AIR = 22;");
    // 16 more on each side with no keyboard, 0 with it open: on its progress, frame by frame.
    expect(chat).toContain("const DOCK_REST = 16;");
    expect(chat).toContain("const restSide = useDerivedValue(() => DOCK_REST * (1 - keyboardAt.progress.get()));");
    expect(chat).toContain("<Animated.View style={capsuleRest}>");
    // The picker over it and the way back to the latest messages (over its last button) move with it.
    expect(chat).toContain("<Animated.View style={[styles.float, floatRest]}");
    expect(chat).toContain("<Animated.View style={[styles.jumpAt, jumpRest]}");
    expect(chat).toContain(
      "const jumpRest = useAnimatedStyle(() => ({ marginRight: DOCK_SIDE + JUMP_END + restSide.get() }));",
    );
  });
});
