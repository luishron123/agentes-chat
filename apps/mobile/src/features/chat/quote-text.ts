import { looksLikeApiKey, withoutApiKeys } from "@agenteschat/client/lib/api-key-text";
import { listedText } from "@agenteschat/client/lib/voice";
import { expandQuotedBlocks, formatMarkdownQuote, quotePlainText, quotePreview } from "@agenteschat/ui/quote-format";
import type { KeyGuardChoice } from "./key-guard";

/** One quoted passage waiting above the mobile composer to be expanded into Markdown on send. */
export interface PendingTextQuote {
  id: string;
  markdown: string;
  preview: string;
}

/** The quotable plain text of a message: for voice messages only the typed caption, never the transcript. */
export function quotedTextOf(body: string, meta?: Record<string, unknown>): string {
  return listedText(body, meta).trim();
}

/** Returns the selected slice of `text` (normalizing reversed bounds), or `""` when empty/whitespace. */
export function selectedQuoteSlice(text: string, start: number, end: number): string {
  const from = Math.max(0, Math.min(start, end));
  const to = Math.min(text.length, Math.max(start, end));
  if (to <= from) return "";
  const slice = text.slice(from, to);
  return slice.trim() ? slice : "";
}

/** Builds a pending quote pill from raw selected text using the shared Markdown blockquote formatter. */
export function createPendingTextQuote(raw: string, id: string): PendingTextQuote | null {
  const markdown = formatMarkdownQuote(raw);
  if (!markdown) return null;
  return { id, markdown, preview: quotePreview(markdown) };
}

/** Expands pending quote pills ahead of the typed message body using the shared formatter. */
export function expandMobileQuotes(quotes: readonly PendingTextQuote[], body: string): string {
  return expandQuotedBlocks(
    quotes.map((q) => q.markdown),
    body,
  );
}

/** Character count of `expandMobileQuotes(quotes, body)` as the server trims and measures it. */
export function expandedQuotesLength(quotedLength: number, body: string): number {
  const trimmed = body.trim().length;
  if (quotedLength <= 0) return trimmed;
  return trimmed > 0 ? quotedLength + 2 + trimmed : quotedLength;
}

/** Removes any key-shaped tokens from pending quote pills, dropping pills that become empty. */
export function redactPendingTextQuotes(quotes: readonly PendingTextQuote[]): PendingTextQuote[] {
  let changed = false;
  const next: PendingTextQuote[] = [];
  for (const q of quotes) {
    if (!looksLikeApiKey(q.markdown)) {
      next.push(q);
      continue;
    }
    changed = true;
    const clean = quotePlainText(withoutApiKeys(q.markdown));
    const updated = clean ? createPendingTextQuote(clean, q.id) : null;
    if (updated) next.push(updated);
  }
  return changed ? next : [...quotes];
}

export type KeyGuardDraftOutcome =
  | { send: string; restoreTyped: null; nextQuotes: readonly PendingTextQuote[] }
  | { send: null; restoreTyped: string; nextQuotes: readonly PendingTextQuote[] };

/**
 * Resolves `KeyGuardSheet` choices when pending quote pills exist above the composer:
 * - `"send"` sends the expanded message and clears pending quote pills;
 * - `"dismiss"` restores only `typed` to the input while keeping quote pills intact (never duplicating `> ...`);
 * - `"remove" | "vault" | "ai"` redacts keys from `typed` (and any quote pill containing a key) without duplicating quotes.
 */
export function resolveKeyGuardDraft(
  choice: KeyGuardChoice | "dismiss",
  typed: string,
  quotes: readonly PendingTextQuote[],
): KeyGuardDraftOutcome {
  if (choice === "send") {
    return {
      send: quotes.length > 0 ? expandMobileQuotes(quotes, typed) : typed,
      restoreTyped: null,
      nextQuotes: [],
    };
  }
  if (choice === "dismiss") {
    return { send: null, restoreTyped: typed, nextQuotes: quotes };
  }
  return {
    send: null,
    restoreTyped: withoutApiKeys(typed),
    nextQuotes: quotes.some((q) => looksLikeApiKey(q.markdown)) ? redactPendingTextQuotes(quotes) : quotes,
  };
}
