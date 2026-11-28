import { listedText } from "@agenteschat/client/lib/voice";
import { expandQuotedBlocks, formatMarkdownQuote, quotePreview } from "@agenteschat/ui/quote-format";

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
