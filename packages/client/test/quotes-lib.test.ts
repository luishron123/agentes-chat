import { expect, test } from "bun:test";
import {
  cleanQuoteText,
  composeWithQuotes,
  MAX_QUOTE_CHARS,
  MAX_QUOTES,
  quoteBlock,
  quoteChipText,
  type TextQuote,
  withQuote,
} from "../src/lib/quotes";

const LINK = "https://chat.example/org/o1/c/c1?m=m1";
const q = (text: string, extra: Partial<TextQuote> = {}): TextQuote => ({
  key: text,
  text,
  authorName: "Ana",
  ...extra,
});

test("each passage is a Markdown quote, then its author and the original's link", () => {
  expect(quoteBlock({ text: "o token expira em 15 minutos", authorName: "Ada", link: LINK })).toBe(
    `> o token expira em 15 minutos\n— Ada · ${LINK}`,
  );
  expect(quoteBlock({ text: "linha um\nlinha dois", authorName: "Ada" })).toBe("> linha um\n> linha dois\n— Ada");
});

test("a blank line inside a passage keeps the quote going", () => {
  expect(quoteBlock({ text: "um\n\ndois", authorName: "Bia" })).toBe("> um\n>\n> dois\n— Bia");
});

test("no author known: the quote alone, or the link alone", () => {
  expect(quoteBlock({ text: "x", authorName: " " })).toBe("> x");
  expect(quoteBlock({ text: "x", authorName: "", link: LINK })).toBe(`> x\n— ${LINK}`);
});

test("passages go first, a blank line between them, then what was typed", () => {
  const text = composeWithQuotes([q("primeiro", { link: LINK }), q("segundo", { authorName: "Bia" })], "  e aí?  ");
  expect(text).toBe(`> primeiro\n— Ana · ${LINK}\n\n> segundo\n— Bia\n\ne aí?`);
});

test("only passages, nothing typed: the message is the passages", () => {
  expect(composeWithQuotes([q("só isso")], "   ")).toBe("> só isso\n— Ana");
});

test("no passages: the typed text as it is", () => {
  expect(composeWithQuotes([], " oi ")).toBe("oi");
  expect(composeWithQuotes([q("  ")], "oi")).toBe("oi");
});

test("the chip shows 40 characters on one line, then …", () => {
  expect(quoteChipText("curto")).toBe("curto");
  expect(quoteChipText("a\n  b")).toBe("a b");
  const long = "x".repeat(60);
  expect(quoteChipText(long)).toBe(`${"x".repeat(40)}…`);
  // An emoji is one character, never cut in half.
  expect(quoteChipText("👍".repeat(41))).toBe(`${"👍".repeat(40)}…`);
});

test("selected text is tidied: line ends, trailing spaces, runs of blank lines, its size", () => {
  expect(cleanQuoteText("  a \r\nb\r\n\n\n\nc  ")).toBe("a\nb\n\nc");
  const huge = cleanQuoteText("y".repeat(MAX_QUOTE_CHARS + 50));
  expect(Array.from(huge)).toHaveLength(MAX_QUOTE_CHARS + 1);
  expect(huge.endsWith("…")).toBe(true);
});

test("passages add up in order, up to the limit; a blank one isn't added", () => {
  let list: TextQuote[] = [];
  list = withQuote(list, q("um"));
  list = withQuote(list, q("dois"));
  list = withQuote(list, q("   "));
  expect(list.map((x) => x.text)).toEqual(["um", "dois"]);
  for (let i = 0; i < 20; i++) list = withQuote(list, q(`n${i}`));
  expect(list).toHaveLength(MAX_QUOTES);
  expect(list[0]?.text).toBe("um");
});
