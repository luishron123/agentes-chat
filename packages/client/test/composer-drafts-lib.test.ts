import { expect, test } from "bun:test";
import {
  DRAFT_TTL_MS,
  draftKeyOf,
  MAX_DRAFTS,
  readDraftBook,
  withDraft,
  withDraftQuotes,
} from "../src/lib/composer-drafts";
import { MAX_QUOTES } from "../src/lib/quotes";

const NOW = Date.parse("2026-11-02T12:00:00.000Z");

test("a thread's composer has its own draft; a channel's (or DM's) is the channel's", () => {
  expect(draftKeyOf("c1")).toBe("channel:c1");
  expect(draftKeyOf("c1", null)).toBe("channel:c1");
  expect(draftKeyOf("c1", "t1")).toBe("thread:t1");
});

test("a typed text is kept and read back; a blank one removes the entry", () => {
  let book = withDraft({}, "channel:c1", "half a thought", NOW);
  book = withDraft(book, "thread:t1", "reply", NOW);
  const read = readDraftBook(JSON.stringify(book), NOW + 1000);
  expect(read["channel:c1"]).toEqual({ text: "half a thought", at: NOW });
  expect(read["thread:t1"]?.text).toBe("reply");
  expect(withDraft(read, "channel:c1", "   ", NOW)["channel:c1"]).toBeUndefined();
});

test("nothing, broken JSON or the wrong shape read as an empty book; bad and blank entries are skipped", () => {
  expect(readDraftBook(null, NOW)).toEqual({});
  expect(readDraftBook("{oops", NOW)).toEqual({});
  expect(readDraftBook("[1,2]", NOW)).toEqual({});
  const raw = JSON.stringify({
    a: { text: "ok", at: NOW },
    b: { text: 3, at: NOW },
    c: { text: "  ", at: NOW },
    d: "text",
  });
  expect(Object.keys(readDraftBook(raw, NOW))).toEqual(["a"]);
});

test("old drafts expire", () => {
  const raw = JSON.stringify({
    old: { text: "old", at: NOW - DRAFT_TTL_MS - 1 },
    recent: { text: "new", at: NOW - 1 },
  });
  expect(Object.keys(readDraftBook(raw, NOW))).toEqual(["recent"]);
});

test("the book keeps only the most recent drafts", () => {
  let book = {};
  for (let i = 0; i < MAX_DRAFTS + 5; i++) book = withDraft(book, `channel:${i}`, `text ${i}`, NOW + i);
  const keys = Object.keys(book);
  expect(keys).toHaveLength(MAX_DRAFTS);
  expect(keys).not.toContain("channel:0");
  expect(keys).toContain(`channel:${MAX_DRAFTS + 4}`);
});

test("the passages quoted beside a draft are kept with it, its text untouched; with no words they still keep it", () => {
  const a = { text: "primeiro trecho", source: { kind: "message" as const, messageId: "m1" } };
  const b = { text: "segundo", source: { kind: "file" as const, artifactId: "f1" } };
  let book = withDraft({}, "channel:c1", "Na quinta.", NOW);
  book = withDraftQuotes(book, "channel:c1", [a, b], NOW);
  // Typing again keeps them.
  book = withDraft(book, "channel:c1", "Na quinta, cedo.", NOW);
  let read = readDraftBook(JSON.stringify(book), NOW + 1000);
  expect(read["channel:c1"]).toEqual({ text: "Na quinta, cedo.", at: NOW, quotes: [a, b] });
  // Only quotes, no words: the entry stays; nothing at all: it goes.
  book = withDraft(read, "channel:c1", "", NOW);
  read = readDraftBook(JSON.stringify(book), NOW);
  expect(read["channel:c1"]?.quotes).toEqual([a, b]);
  expect(withDraftQuotes(read, "channel:c1", [], NOW)["channel:c1"]).toBeUndefined();
});

test("a chip's passage keeps its mark, the same words twice as two chips; a mark of anything else is dropped", () => {
  const mark = (i: number) =>
    `\u200B\u2003\uFE00\uFE00${String.fromCharCode(0xfe00 + i)}${"\u2060\u2003".repeat(3)}\u200B`;
  const source = { kind: "message" as const, messageId: "m1" };
  const raw = JSON.stringify({
    "channel:c1": {
      text: `${mark(1)} e ${mark(2)}`,
      at: NOW,
      quotes: [
        { text: "igual", source, mark: mark(1) },
        { text: "igual", source, mark: mark(2) },
        { text: "repetida", source, mark: mark(2) },
        { text: "outra", source, mark: "<b>" },
      ],
    },
  });
  expect(readDraftBook(raw, NOW)["channel:c1"]?.quotes).toEqual([
    { text: "igual", source, mark: mark(1) },
    { text: "igual", source, mark: mark(2) },
    { text: "outra", source },
  ]);
});

test("broken saved quotes never break a draft: bad ones are dropped, at most MAX_QUOTES come back", () => {
  const good = (i: number) => ({ text: `trecho ${i}`, source: { kind: "message", messageId: `m${i}` } });
  const raw = JSON.stringify({
    a: { text: "ok", at: NOW, quotes: "nope" },
    b: { text: "", at: NOW, quotes: [{ text: 3 }, null, { text: "x", source: { kind: "evil" } }] },
    c: { text: "", at: NOW, quotes: Array.from({ length: MAX_QUOTES + 5 }, (_, i) => good(i)) },
  });
  const read = readDraftBook(raw, NOW);
  expect(read.a).toEqual({ text: "ok", at: NOW });
  expect(read.b).toBeUndefined();
  expect(read.c?.quotes?.length).toBe(MAX_QUOTES);
});
