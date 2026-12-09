import { expect, test } from "bun:test";
import { parseMarkdown } from "@agenteschat/ui/markdown";
import { withoutApiKeysKeepingLayout } from "../src/lib/api-key-text";
import { parseMissionCommand } from "../src/lib/missions";
import {
  addChipQuote,
  adoptLooseQuotes,
  chipQuotes,
  chipQuotesIn,
  commandFirst,
  type DraftQuote,
  draftQuotes,
  editChipQuotes,
  forgetQuotes,
  insertQuote,
  keepWaitingQuotes,
  MAX_QUOTES,
  postedQuotes,
  QUOTE_CHARS,
  quotePassage,
  rememberQuote,
  resetWaitingQuotes,
} from "../src/lib/quotes";

const ID = "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e6f";
// A made-up key in Anthropic's shape.
const SECRET = "sk-ant-api03-Zq8xW2pL5mN7vR1tY4uI9oP3aS6dF0gH-jK2lZ8xC5vB1nM4qW7eR9tY2uI6oP0aS3dF";
/** A chip's mark in a draft's text (`inlineQuoteToken`), the `i`th. */
const M = (i: number) =>
  `\u200B\u2003${String.fromCharCode(0xfe00, 0xfe00 + (i >> 4), 0xfe00 + (i & 15))}${"\u2060\u2003".repeat(3)}\u200B`;
/** Adds each passage as a chip with its mark, the draft holding `text`. */
const chipsIn = (key: string, text: string, list: readonly [string, number][], from: DraftQuote["source"]) => {
  for (const [words, i] of list) addChipQuote(key, text, words, from, M(i));
};

test("each chip's passage is kept by its mark; the message takes them in the text's order, at most MAX_QUOTES", () => {
  const key = "chips-test";
  const from = { kind: "message", messageId: ID } as const;
  expect(addChipQuote(key, "", "  Rodar na sexta  ", from, M(1))).toBe(true);
  expect(addChipQuote(key, "", "   ", from, M(2))).toBe(false);
  // The same words twice: two chips, each its own.
  expect(addChipQuote(key, "", "Rodar na sexta", from, M(2))).toBe(true);
  expect(addChipQuote(key, "", "e-mail\nno sábado", from, M(3))).toBe(true);
  expect(chipQuotes(key).map((q) => q.text)).toEqual(["Rodar na sexta", "Rodar na sexta", "e-mail\nno sábado"]);
  // In the order of the marks in the text; one taken out of the text doesn't go.
  const text = `${M(3)} sobre isso ${M(1)} e isso`;
  expect(chipQuotesIn(key, text).map((q) => q.mark)).toEqual([M(3), M(1)]);
  expect(chipQuotesIn(key, text)[0]).toEqual({ text: "e-mail\nno sábado", source: from, mark: M(3) });
  forgetQuotes(key);
  expect(chipQuotes(key)).toEqual([]);
  // MAX_QUOTES chips in the text: no more; one taken out of the text makes room.
  let full = "";
  for (let i = 0; i < MAX_QUOTES; i++) {
    expect(addChipQuote(key, full, `trecho ${i}`, from, M(i + 10))).toBe(true);
    full += M(i + 10);
  }
  expect(addChipQuote(key, full, "um a mais", from, M(99))).toBe(false);
  const less = full.replace(M(10), "");
  expect(addChipQuote(key, less, "um a mais", from, M(99))).toBe(true);
  expect(chipQuotesIn(key, less + M(99)).length).toBe(MAX_QUOTES);
  forgetQuotes(key);
});

test("passages saved beside a draft (before chips) become chips at its start, in order", () => {
  const key = "loose-test";
  const from = { kind: "message", messageId: ID } as const;
  const book = new Map<string, DraftQuote[]>([
    [
      key,
      [
        { text: "primeiro", source: from },
        { text: "segundo", source: from },
      ],
    ],
  ]);
  keepWaitingQuotes("loose-owner", { read: (k) => book.get(k), write: (k, list) => book.set(k, [...list]) });
  let n = 40;
  const text = adoptLooseQuotes(key, "meu comentário", () => M(n++));
  expect(text).toBe(`${M(40)}${M(41)}\nmeu comentário`);
  expect(chipQuotesIn(key, text).map((q) => q.text)).toEqual(["primeiro", "segundo"]);
  // Written down with their marks: once is enough.
  expect(book.get(key)?.map((q) => q.mark)).toEqual([M(40), M(41)]);
  expect(adoptLooseQuotes(key, text, () => M(n++))).toBe(text);
  // An empty draft: only the chips.
  book.set("loose-2", [{ text: "só", source: from }]);
  expect(adoptLooseQuotes("loose-2", "", () => M(50))).toBe(M(50));
  resetWaitingQuotes();
});

test("a quote goes in on lines of its own, the caret on the line under it", () => {
  expect(insertQuote("", 0, "  Rodar na sexta  ")).toEqual({ text: "> Rodar na sexta\n", caret: 17 });
  // After words: a blank line first, so they stay a paragraph of their own.
  const one = insertQuote("Na quinta.", 10, "e-mail no sábado");
  expect(one.text).toBe("Na quinta.\n\n> e-mail no sábado\n");
  expect(one.caret).toBe(one.text.length);
  // Above an earlier comment: the words after the caret start the line under it.
  const above = insertQuote("> a\nNa quinta.", 0, "b");
  expect(above.text).toBe("> b\n> a\nNa quinta.");
  expect(above.caret).toBe(4);
  // A passage of several paragraphs stays one quote.
  expect(insertQuote("", 0, "um\n\n\n\ndois").text).toBe("> um\n>\n> dois\n");
});

test("quotes and comments read as quotes and paragraphs once sent", () => {
  let draft = insertQuote("", 0, "sexta de manhã").text;
  draft += "Na quinta.";
  draft = insertQuote(draft, draft.length, "10h de sábado").text;
  draft += "Segunda, 9h.";
  expect(parseMarkdown(draft, { breaks: true }).map((b) => b.type)).toEqual([
    "quote",
    "paragraph",
    "quote",
    "paragraph",
  ]);
});

test("a long passage is cut; an empty one changes nothing", () => {
  const long = quotePassage("a".repeat(QUOTE_CHARS + 50));
  expect(long.length).toBe(QUOTE_CHARS);
  expect(long.endsWith("…")).toBe(true);
  expect(insertQuote("oi", 2, "   ")).toEqual({ text: "oi", caret: 2 });
});

test("only the quotes still in the draft go, in the order they appear, at most MAX_QUOTES", () => {
  const key = "thread:t1";
  rememberQuote(key, "primeiro", { kind: "message", messageId: ID });
  rememberQuote(key, "apagado", { kind: "message", messageId: ID });
  rememberQuote(key, "do documento", { kind: "file", artifactId: ID });
  const body = "> do documento\nsim\n\n> primeiro\nnão";
  expect(draftQuotes(key, body).map((q) => q.text)).toEqual(["do documento", "primeiro"]);
  for (let i = 0; i < MAX_QUOTES + 5; i++) rememberQuote(key, `trecho ${i}`, { kind: "message", messageId: ID });
  const many = Array.from({ length: MAX_QUOTES + 5 }, (_, i) => `> trecho ${i}\n`).join("\n");
  expect(draftQuotes(key, many)).toHaveLength(MAX_QUOTES);
  forgetQuotes(key);
  expect(draftQuotes(key, body)).toEqual([]);
});

test("what the post carries: each passage with its source's id; a message still on its way is left out", () => {
  expect(
    postedQuotes({
      quotes: [
        { text: "a", source: { kind: "message", messageId: ID } },
        { text: "b", source: { kind: "file", artifactId: ID } },
        { text: "c", source: { kind: "message", messageId: "local-123" } },
      ],
    }),
  ).toEqual([
    { text: "a", messageId: ID },
    { text: "b", artifactId: ID },
  ]);
  expect(postedQuotes(undefined)).toEqual([]);
});

test("words typed starting with a command keep it first, the rest in its order; with none they go as typed", () => {
  const key = "command-test";
  const from = { kind: "message", messageId: ID } as const;
  chipsIn(key, "", [["trecho", 1]], from);
  // The passage's mark as the composer sends it (`expandInlineQuotes`, tested in packages/ui): its quote on lines of
  // its own, the words around it trimmed, blank parts left out.
  const expand = (v: string) =>
    v
      .split(M(1))
      .flatMap((part, i) => (i === 0 ? [part.trim()] : ["> trecho", part.trim()]))
      .filter(Boolean)
      .join("\n\n");
  const strip = (v: string) => v.replaceAll(M(1), "");
  const send = (typed: string) => commandFirst(typed, strip(typed), expand).trim();
  // No chip: the words exactly as typed (a literal "/thread x" in a thread).
  for (const typed of ["/thread x", "/plan x", "/stop agora", "/mission y", "/thread"]) expect(send(typed)).toBe(typed);
  // The command after a chip: first anyway, the rest in the box's order.
  expect(send(`${M(1)} /thread x`)).toBe("/thread\n\n> trecho\n\nx");
  expect(send(`/thread x ${M(1)}`)).toBe("/thread x\n\n> trecho");
  expect(send(`${M(1)}\noi`)).toBe("> trecho\n\noi");
  // The server's test (packages/engine/src/thread-ask.ts): "/thread" at the very start.
  expect(/^\/thread(?:\s+|$)/i.test(send(`${M(1)} /thread dá na quinta?`))).toBe(true);
  expect(send(`${M(1)} /thread`)).toBe("/thread\n\n> trecho");
  // The passages go into the mission's goal.
  expect(parseMissionCommand(send(`${M(1)} /mission revisar o plano`))).toEqual({
    command: "mission",
    arg: "> trecho\n\nrevisar o plano",
  });
  // Not a command: a path, or a word after a slash further in, stays where it was.
  expect(send(`${M(1)} /threads/abc está fora`)).toBe("> trecho\n\n/threads/abc está fora");
  expect(send(`${M(1)} olha /thread`)).toBe("> trecho\n\nolha /thread");
  forgetQuotes(key);
});

test("taking a key out of the chips' passages: one without it stays the very same, one with it keeps its indent", () => {
  const key = "edit-layout";
  const from = { kind: "message", messageId: ID } as const;
  const other = { kind: "message", messageId: "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e70" } as const;
  const code = "const a = 1;\n  if (a) {\n    run(a,   b);\n  }";
  addChipQuote(key, "", code, from, M(61));
  addChipQuote(key, "", `config:\n  token: ${SECRET}\n  url:   x\n    ${SECRET} fim`, other, M(62));
  const [before] = chipQuotes(key);
  editChipQuotes(key, withoutApiKeysKeepingLayout);
  const after = chipQuotes(key);
  expect(after[0]).toBe(before as DraftQuote);
  expect(after[0]?.text).toBe(code);
  expect(after[1]).toEqual({ text: "config:\n  token:\n  url:   x\n    fim", source: other, mark: M(62) });
  // Only a key, or nothing with words left: the passage goes.
  addChipQuote(key, "", `  ${SECRET}  `, from, M(63));
  editChipQuotes(key, withoutApiKeysKeepingLayout);
  expect(chipQuotes(key).map((q) => q.text)).toEqual([code, "config:\n  token:\n  url:   x\n    fim"]);
  forgetQuotes(key);
});

test("taking a key out of a passage of code or symbols keeps what is left; only a blank passage goes", () => {
  const key = "edit-symbols";
  const from = { kind: "message", messageId: ID } as const;
  addChipQuote(key, "", `{ ${SECRET} }`, from, M(64));
  addChipQuote(key, "", `config = {\n  ${SECRET}\n};`, from, M(65));
  addChipQuote(key, "", `${SECRET}\n---`, from, M(66));
  addChipQuote(key, "", `  ${SECRET}  `, from, M(67));
  addChipQuote(key, "", `\n  ${SECRET}\n\n`, from, M(68));
  editChipQuotes(key, withoutApiKeysKeepingLayout);
  expect(chipQuotes(key)).toEqual([
    { text: "{ }", source: from, mark: M(64) },
    { text: "config = {\n\n};", source: from, mark: M(65) },
    { text: "---", source: from, mark: M(66) },
  ]);
  forgetQuotes(key);
});

test("withoutApiKeysKeepingLayout takes only the token: words around it, indent and line breaks stay", () => {
  expect(withoutApiKeysKeepingLayout(`a chave é ${SECRET} e vale`)).toBe("a chave é e vale");
  expect(withoutApiKeysKeepingLayout(`  ${SECRET} depois\n\tlinha`)).toBe("  depois\n\tlinha");
  expect(withoutApiKeysKeepingLayout("sem chave,  dois  espaços\n  recuo  ")).toBe(
    "sem chave,  dois  espaços\n  recuo  ",
  );
});

test("editChipQuotes changes each chip's passage, drops one left empty, and keeps the order", () => {
  const key = "edit-test";
  const from = { kind: "message", messageId: ID } as const;
  addChipQuote(key, "", "a chave é XYZ e vale", from, M(69));
  addChipQuote(key, "", "XYZ", from, M(70));
  addChipQuote(key, "", "nada aqui", from, M(71));
  editChipQuotes(key, (text) => text.replace("XYZ", "").replace(/\s{2,}/g, " "));
  expect(chipQuotes(key).map((q) => q.text)).toEqual(["a chave é e vale", "nada aqui"]);
  forgetQuotes(key);
});
