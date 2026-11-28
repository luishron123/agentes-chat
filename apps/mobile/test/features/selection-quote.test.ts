import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expandQuotedBlocks, formatMarkdownQuote, quotePreview } from "@agenteschat/ui/quote-format";
import {
  createPendingTextQuote,
  expandMobileQuotes,
  quotedTextOf,
  selectedQuoteSlice,
} from "../../src/features/chat/quote-text";
import { chatScreenSource } from "./chat-screen-source";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

describe("mobile selection quote helpers", () => {
  test("selectedQuoteSlice handles forward, reversed, out-of-bounds and whitespace selections", () => {
    const text = "First line\nSecond line";
    expect(selectedQuoteSlice(text, 0, 5)).toBe("First");
    expect(selectedQuoteSlice(text, 10, 6)).toBe("line");
    expect(selectedQuoteSlice(text, 5, 5)).toBe("");
    expect(selectedQuoteSlice(text, 5, 6)).toBe("");
    expect(selectedQuoteSlice(text, -4, 999)).toBe(text);
  });

  test("quotedTextOf returns typed text and skips voice transcripts", () => {
    expect(quotedTextOf("  Hello @dev  ")).toBe("Hello @dev");
    expect(quotedTextOf("transcribed audio", { voice: { clipId: "v1", durationMs: 4000 } })).toBe("");
    expect(
      quotedTextOf("caption text\n\ntranscribed audio", {
        voice: { clipId: "v1", durationMs: 4000, text: "caption text" },
      }),
    ).toBe("caption text");
  });

  test("formatMarkdownQuote and expandMobileQuotes match the web formatter", () => {
    const q1 = createPendingTextQuote("First line\nSecond line", "q-1");
    const q2 = createPendingTextQuote("```ts\nconst x = 1\n```", "q-2");
    if (!q1 || !q2) throw new Error("expected quotes");
    expect(q1.markdown).toBe("> First line\n> Second line");
    expect(q1.preview).toBe("First line Second line");
    expect(q2.markdown).toBe("> \\```ts\n> const x = 1\n> \\```");
    expect(expandMobileQuotes([q1, q2], "Sounds good @ana")).toBe(
      "> First line\n> Second line\n\n> \\```ts\n> const x = 1\n> \\```\n\nSounds good @ana",
    );
    expect(expandMobileQuotes([q1], "   ")).toBe("> First line\n> Second line");
    expect(expandQuotedBlocks([], "Plain body")).toBe("Plain body");
    expect(formatMarkdownQuote("\n\nHello @everyone\n\n")).toBe("> Hello @everyone");
    expect(quotePreview("> Hello\n> world")).toBe("Hello world");
  });
});

describe("mobile selection quote UI wiring", () => {
  test("messageActionsOf exposes Quote text for both iOS native menu and Android sheet", () => {
    const sheets = src("features/chat/sheets.tsx");
    expect(sheets).toContain('key: "quoteText"');
    expect(sheets).toContain('icon: "quote" as const');
    expect(sheets).toContain('symbol: "text.quote" as const');
    expect(sheets).toContain('label: t("mobile.chat.quoteText")');
  });

  test("QuoteTextSheet uses a read-only selectable TextInput and removable pills above the composer", () => {
    const sheet = src("features/chat/QuoteTextSheet.tsx");
    expect(sheet).toContain("editable={false}");
    expect(sheet).toContain("onSelectionChange=");
    expect(sheet).toContain('t("mobile.chat.quoteSelection")');
    expect(sheet).toContain('t("mobile.chat.quoteWhole")');
    expect(sheet).toContain('t("mobile.chat.removeQuote")');
  });

  test("chat screen wires QuoteTextSheet, QuotePillsBar, and empty-text send when quotes are pending", () => {
    const chat = chatScreenSource();
    expect(chat).toContain("<QuoteTextSheet message={m} onQuote={addTextQuote} />");
    expect(chat).toContain("<QuotePillsBar quotes={textQuotes} onRemove={removeTextQuote} />");
    expect(chat).toContain("expandMobileQuotes(quotesNow, typed)");
    expect(chat).toContain("sendEmpty={pending.length > 0 || textQuotes.length > 0}");
  });
});
