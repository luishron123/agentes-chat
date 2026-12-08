import { expect, test } from "bun:test";
import { parseMarkdown } from "@agenteschat/ui/markdown";
import { parseMissionCommand } from "../src/lib/missions";
import {
  addWaitingQuote,
  draftQuotes,
  dropWaitingQuote,
  editWaitingQuotes,
  forgetQuotes,
  insertQuote,
  MAX_QUOTES,
  postedQuotes,
  QUOTE_CHARS,
  quotePassage,
  rememberQuote,
  waitingQuotes,
  withQuotes,
} from "../src/lib/quotes";

const ID = "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e6f";

test("passages wait beside a draft in order, one taken out by its place, and go first as quote blocks", () => {
  const key = "waiting-test";
  const from = { kind: "message", messageId: ID } as const;
  expect(addWaitingQuote(key, "  Rodar na sexta  ", from)).toBe(true);
  expect(addWaitingQuote(key, "   ", from)).toBe(false);
  expect(addWaitingQuote(key, "Rodar na sexta", from)).toBe(false);
  expect(addWaitingQuote(key, "e-mail\nno sábado", from)).toBe(true);
  expect(addWaitingQuote(key, "o cupom", from)).toBe(true);
  dropWaitingQuote(key, 1);
  expect(waitingQuotes(key).map((q) => q.text)).toEqual(["Rodar na sexta", "o cupom"]);
  expect(withQuotes(waitingQuotes(key), " Na quinta. ")).toBe("> Rodar na sexta\n\n> o cupom\n\nNa quinta.");
  expect(withQuotes([], "só texto")).toBe("só texto");
  expect(withQuotes([{ text: "a\n\nb", source: from }], "")).toBe("> a\n>\n> b");
  for (let i = waitingQuotes(key).length; i < MAX_QUOTES; i++) addWaitingQuote(key, `trecho ${i}`, from);
  expect(addWaitingQuote(key, "um a mais", from)).toBe(false);
  forgetQuotes(key);
  expect(waitingQuotes(key)).toEqual([]);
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

test("a command typed first stays first, the passages after it: /thread and the mission ones still read", () => {
  const from = { kind: "message", messageId: ID } as const;
  const quotes = [{ text: "Rodar na sexta", source: from }];
  const thread = withQuotes(quotes, "/thread dá na quinta?");
  expect(thread).toBe("/thread\n\n> Rodar na sexta\n\ndá na quinta?");
  // The server's test (packages/engine/src/thread-ask.ts): "/thread" at the very start.
  expect(/^\/thread(?:\s+|$)/i.test(thread)).toBe(true);
  expect(withQuotes(quotes, "/thread")).toBe("/thread\n\n> Rodar na sexta");
  expect(parseMissionCommand(withQuotes(quotes, "/mission revisar o plano"))).toEqual({
    command: "mission",
    arg: "> Rodar na sexta\n\nrevisar o plano",
  });
  // Not a command: a path, or a word after a slash further in, keeps the passages first.
  expect(withQuotes(quotes, "/threads/abc está fora")).toBe("> Rodar na sexta\n\n/threads/abc está fora");
  expect(withQuotes(quotes, "olha /thread")).toBe("> Rodar na sexta\n\nolha /thread");
});

test("editWaitingQuotes changes each passage waiting, drops one left empty, and keeps the order", () => {
  const key = "edit-test";
  const from = { kind: "message", messageId: ID } as const;
  addWaitingQuote(key, "a chave é XYZ e vale", from);
  addWaitingQuote(key, "XYZ", from);
  addWaitingQuote(key, "nada aqui", from);
  editWaitingQuotes(key, (text) => text.replace("XYZ", "").replace(/\s{2,}/g, " "));
  expect(waitingQuotes(key).map((q) => q.text)).toEqual(["a chave é e vale", "nada aqui"]);
  forgetQuotes(key);
});
