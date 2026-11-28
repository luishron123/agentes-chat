import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_MESSAGE_LENGTH, tooLongToSend } from "@agenteschat/client/lib/message-length";
import { expandQuotedBlocks, formatMarkdownQuote, quotePreview } from "@agenteschat/ui/quote-format";
import {
  createPendingTextQuote,
  expandedQuotesLength,
  expandMobileQuotes,
  quotedTextOf,
  redactPendingTextQuotes,
  resolveKeyGuardDraft,
  selectedQuoteSlice,
} from "../../src/features/chat/quote-text";
import { chatScreenSource } from "./chat-screen-source";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");
const ANTHROPIC = ["sk", "ant", "api03", "Zq8xW2pL5mN7vR1tY4uI9oP3aS6dF0gH"].join("-");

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
    expect(quotePreview("> First\n>\n> Second")).toBe("First Second");
  });

  test("resolveKeyGuardDraft clears quotes on confirm and never duplicates quotes on dismiss or redaction", () => {
    const cleanQuote = createPendingTextQuote("First line\nSecond line", "q-1");
    if (!cleanQuote) throw new Error("expected cleanQuote");
    const typedWithKey = `Use ${ANTHROPIC} now`;

    // Confirming send expands quotes + typed once and clears pending pills.
    expect(resolveKeyGuardDraft("send", typedWithKey, [cleanQuote])).toEqual({
      send: `> First line\n> Second line\n\n${typedWithKey}`,
      restoreTyped: null,
      nextQuotes: [],
    });

    // Dismissing restores only `typed` to the TextInput and keeps pills intact (no `> ...` duplicated).
    expect(resolveKeyGuardDraft("dismiss", typedWithKey, [cleanQuote])).toEqual({
      send: null,
      restoreTyped: typedWithKey,
      nextQuotes: [cleanQuote],
    });

    // Removing/redacting strips the key from `typed` only and keeps clean quote pills intact.
    expect(resolveKeyGuardDraft("remove", typedWithKey, [cleanQuote])).toEqual({
      send: null,
      restoreTyped: "Use now",
      nextQuotes: [cleanQuote],
    });
    expect(resolveKeyGuardDraft("vault", typedWithKey, [cleanQuote])).toEqual({
      send: null,
      restoreTyped: "Use now",
      nextQuotes: [cleanQuote],
    });
    expect(resolveKeyGuardDraft("ai", typedWithKey, [cleanQuote])).toEqual({
      send: null,
      restoreTyped: "Use now",
      nextQuotes: [cleanQuote],
    });

    // A key inside a pending quote pill itself is redacted from the pill without touching typed text.
    const keyInQuote = createPendingTextQuote(`Header\n${ANTHROPIC}`, "q-2");
    const onlyKeyQuote = createPendingTextQuote(ANTHROPIC, "q-3");
    if (!keyInQuote || !onlyKeyQuote) throw new Error("expected key quotes");
    const redactedPills = redactPendingTextQuotes([cleanQuote, keyInQuote, onlyKeyQuote]);
    expect(redactedPills.map((q) => q.markdown)).toEqual(["> First line\n> Second line", "> Header"]);
    expect(resolveKeyGuardDraft("remove", "keep me", [cleanQuote, keyInQuote, onlyKeyQuote])).toEqual({
      send: null,
      restoreTyped: "keep me",
      nextQuotes: redactedPills,
    });
  });

  test("expandedQuotesLength matches expanded quote + typed length across MAX_MESSAGE_LENGTH", () => {
    const longBody = "a".repeat(MAX_MESSAGE_LENGTH - 10);
    const q = createPendingTextQuote("Short quote", "q-1");
    if (!q) throw new Error("expected quote");
    const quotedLength = expandMobileQuotes([q], "").length;
    const expanded = expandMobileQuotes([q], longBody);
    expect(expandedQuotesLength(quotedLength, longBody)).toBe(expanded.length);
    expect(expandedQuotesLength(quotedLength, `  ${longBody}  `)).toBe(expanded.trim().length);
    expect(tooLongToSend(longBody)).toBe(false);
    expect(expandedQuotesLength(quotedLength, longBody) > MAX_MESSAGE_LENGTH).toBe(true);
    expect(tooLongToSend(expanded)).toBe(true);

    // Oversized quote pills alone (with empty typed input) also exceed MAX_MESSAGE_LENGTH.
    const giantQuote = createPendingTextQuote("x".repeat(MAX_MESSAGE_LENGTH), "q-giant");
    if (!giantQuote) throw new Error("expected giant quote");
    const giantLen = expandMobileQuotes([giantQuote], "").length;
    expect(expandedQuotesLength(giantLen, "")).toBe(giantLen);
    expect(giantLen).toBeGreaterThan(MAX_MESSAGE_LENGTH);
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

  test("QuoteTextSheet uses a read-only selectable TextInput and removable pills with distinct labels", () => {
    const sheet = src("features/chat/QuoteTextSheet.tsx");
    expect(sheet).toContain("editable={false}");
    expect(sheet).toContain("onSelectionChange=");
    expect(sheet).toContain('t("mobile.chat.quoteSelection")');
    expect(sheet).toContain('t("mobile.chat.quoteWhole")');
    expect(sheet).toContain('t("mobile.chat.removeQuote")');
    expect(sheet).toMatch(/\$\{t\("mobile\.chat\.removeQuote"\)\}: \$\{q\.preview\}/);
  });

  test("chat screen wires QuoteTextSheet, QuotePillsBar, key guard with quotes, and long-as-file", () => {
    const chat = chatScreenSource();
    const composer = src("ui/Composer.tsx");
    expect(chat).toContain("<QuoteTextSheet message={m} onQuote={addTextQuote} />");
    expect(chat).toContain("<QuotePillsBar quotes={textQuotes} onRemove={removeTextQuote} />");
    expect(chat).toContain("expandMobileQuotes(quotesNow, typed)");
    expect(chat).toContain("sendEmpty={pending.length > 0 || textQuotes.length > 0}");

    // Both onSend and withVoice route through guardKey(typed, quotesNow, ...) and clear quotes on confirm.
    const guardFn = chat.slice(chat.indexOf("const guardKey = ("), chat.indexOf("const onSend = ("));
    expect(guardFn).toContain("resolveKeyGuardDraft(choice, typed, quotes)");
    expect(guardFn).toContain("if (quotes.length > 0) setTextQuotes([]);");
    expect(guardFn).toContain("{ onClose: () => !picked && back(typed) }");

    const onSendFn = chat.slice(chat.indexOf("const onSend = ("), chat.indexOf("if (pending.length > 0) {"));
    expect(onSendFn).toContain("guardKey(typed, quotesNow, found, (words) => sendFromField(words, how, true))");

    const voiceFn = chat.slice(chat.indexOf("const withVoice = async"), chat.indexOf("const onRecording ="));
    expect(voiceFn).toContain('guardKey(trimmed, quotesNow, found, (words) => sendFromField(words, "join", true))');

    // Length guard and longAsFile include expanded textQuotes and clear them once attached.
    expect(chat).toContain("expandedQuotesLength(quotedLength, typed)");
    expect(chat).toContain("{...(measureLength ? { measureLength } : {})}");
    expect(composer).toContain("const sentLength = measureLength ? measureLength(text) : text.trim().length;");
    expect(composer).toContain("{tooLongText(t, i18n.language, sentLength)}");
    const longFn = chat.slice(chat.indexOf("const longAsFile = ("), chat.indexOf("const uploadOne = async"));
    expect(longFn).toContain("const text = quotesNow.length > 0 ? expandMobileQuotes(quotesNow, typed) : typed;");
    expect(longFn).toContain("file.write(text);");
    expect(longFn).toContain("if (quotesNow.length > 0) setTextQuotes([]);");
  });
});
