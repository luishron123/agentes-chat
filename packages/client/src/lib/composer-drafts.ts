import { type DraftQuote, MAX_QUOTES, type QuoteSource, quotePassage } from "./quotes";

/**
 * What a person typed in a conversation's composer and didn't send, kept on this device so switching
 * conversations or reloading doesn't lose it. One book per person (JSON, by conversation key); the app stores it
 * where it likes (`localStorage` on the web). A blank text removes its entry, old entries go after `DRAFT_TTL_MS`,
 * and the book keeps the `MAX_DRAFTS` most recent ones.
 */
export interface ComposerDraft {
  text: string;
  /** When it was last typed (ms). */
  at: number;
  /**
   * The passages quoted ("Citar"), each with the mark of its chip in the text (saved before chips, beside the text:
   * without one): there only when there are some.
   */
  quotes?: DraftQuote[];
}

export type DraftBook = Record<string, ComposerDraft>;

export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_DRAFTS = 100;

/** A chip's mark in a draft's text (`inlineQuoteToken`, `@agenteschat/ui`): invisible characters only. */
const CHIP_MARK = /^\u200B\u2003[\uFE00-\uFE0F]{3}(?:\u2060\u2003){1,24}\u200B$/;

/** Quotes as saved, checked: anything else is dropped; at most `MAX_QUOTES`, each cut to `QUOTE_CHARS`. */
function savedQuotes(raw: unknown): DraftQuote[] {
  if (!Array.isArray(raw)) return [];
  const quotes: DraftQuote[] = [];
  for (const q of raw) {
    if (quotes.length >= MAX_QUOTES) break;
    if (!q || typeof q !== "object") continue;
    const { text, source, mark } = q as { text?: unknown; source?: unknown; mark?: unknown };
    if (typeof text !== "string" || !source || typeof source !== "object") continue;
    const passage = quotePassage(text);
    const s = source as { kind?: unknown; messageId?: unknown; artifactId?: unknown };
    const kept: QuoteSource | null =
      s.kind === "message" && typeof s.messageId === "string"
        ? { kind: "message", messageId: s.messageId }
        : s.kind === "file" && typeof s.artifactId === "string"
          ? { kind: "file", artifactId: s.artifactId }
          : null;
    if (!passage || !kept) continue;
    // A chip's (web composer): its mark finds it in the text, so the same words may be there twice.
    if (typeof mark === "string" && CHIP_MARK.test(mark)) {
      if (!quotes.some((o) => o.mark === mark)) quotes.push({ text: passage, source: kept, mark });
    } else if (!quotes.some((o) => !o.mark && o.text === passage)) quotes.push({ text: passage, source: kept });
  }
  return quotes;
}

/** The conversation a composer writes to: a thread's own, else its channel's (a DM is a channel). */
export const draftKeyOf = (channelId: string, threadId?: string | null) =>
  threadId ? `thread:${threadId}` : `channel:${channelId}`;

/** The book saved as `raw` (nothing, broken or anything else: empty), without expired entries. */
export function readDraftBook(raw: string | null, now: number): DraftBook {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const book: DraftBook = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const { text, at, quotes: rawQuotes } = value as { text?: unknown; at?: unknown; quotes?: unknown };
    if (typeof text !== "string" || typeof at !== "number") continue;
    const quotes = savedQuotes(rawQuotes);
    if (!text.trim() && !quotes.length) continue;
    if (now - at > DRAFT_TTL_MS) continue;
    book[key] = quotes.length ? { text, at, quotes } : { text, at };
  }
  return book;
}

/**
 * The book with `key`'s text set (or removed when blank and nothing is quoted beside it), its quotes kept, trimmed to
 * the most recent `MAX_DRAFTS`.
 */
export function withDraft(book: DraftBook, key: string, text: string, now: number): DraftBook {
  return withEntry(book, key, text, book[key]?.quotes ?? [], now);
}

/** The book with the passages quoted beside `key`'s text set (none: taken out), its text kept. */
export function withDraftQuotes(book: DraftBook, key: string, quotes: readonly DraftQuote[], now: number): DraftBook {
  return withEntry(book, key, book[key]?.text ?? "", savedQuotes(quotes), now);
}

function withEntry(book: DraftBook, key: string, text: string, quotes: DraftQuote[], now: number): DraftBook {
  const next: DraftBook = { ...book };
  if (quotes.length) next[key] = { text, at: now, quotes };
  else if (text.trim()) next[key] = { text, at: now };
  else delete next[key];
  const keys = Object.keys(next);
  if (keys.length <= MAX_DRAFTS) return next;
  const kept = keys.sort((a, b) => (next[b]?.at ?? 0) - (next[a]?.at ?? 0)).slice(0, MAX_DRAFTS);
  return Object.fromEntries(kept.map((k) => [k, next[k] as ComposerDraft]));
}
