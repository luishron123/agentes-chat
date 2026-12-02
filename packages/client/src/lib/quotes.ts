/**
 * "Citar" on a passage of a message (web): text selected in one message becomes a chip in the conversation's
 * composer, several of them, in the order they were taken. Sending writes each one ahead of what was typed as a
 * Markdown quote ("> " on each line) with a line naming its author and linking the original (`messagePath`), so
 * people and agents read it as any quote, with no new field on the message.
 */

/** One passage taken from a message, waiting in the composer. */
export interface TextQuote {
  /** The chip's own key (the same passage can be taken twice). */
  key: string;
  /** The words as selected. */
  text: string;
  /** Who wrote the message, as the conversation names them. */
  authorName: string;
  /** The original message's link (`messagePath`, with the origin), when known. */
  link?: string;
}

/** The most passages one message carries. */
export const MAX_QUOTES = 10;
/** A chip shows this many characters of its passage, then "…". */
export const QUOTE_CHIP_CHARS = 40;
/** The longest passage kept, so a whole long answer selected stays a quote and not a copy of it. */
export const MAX_QUOTE_CHARS = 4000;

const clip = (text: string, max: number) => {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("").trimEnd()}…` : text;
};

/** The selected words as kept: line ends unified, blank lines around them gone, at most `MAX_QUOTE_CHARS`. */
export function cleanQuoteText(raw: string): string {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clip(text, MAX_QUOTE_CHARS);
}

/** The chip's words: the passage on one line, cut at `QUOTE_CHIP_CHARS` with "…". */
export function quoteChipText(text: string, max = QUOTE_CHIP_CHARS): string {
  return clip(text.replace(/\s+/g, " ").trim(), max);
}

/** The list with `quote` added at its end; unchanged when it is blank or the list is full (`MAX_QUOTES`). */
export function withQuote(list: readonly TextQuote[], quote: TextQuote, max = MAX_QUOTES): TextQuote[] {
  if (!quote.text.trim() || list.length >= max) return [...list];
  return [...list, quote];
}

/** One passage as Markdown: "> " on each of its lines, then "— Ana · <link>". */
export function quoteBlock(quote: Pick<TextQuote, "text" | "authorName" | "link">): string {
  const lines = cleanQuoteText(quote.text)
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"));
  const who = quote.authorName.trim();
  const by = [who, quote.link?.trim()].filter(Boolean).join(" · ");
  return by ? `${lines.join("\n")}\n— ${by}` : lines.join("\n");
}

/**
 * The message's text: each passage as `quoteBlock`, a blank line between them, then what was typed. No passages:
 * the typed text as it is. Nothing typed: the passages alone.
 */
export function composeWithQuotes(quotes: readonly Pick<TextQuote, "text" | "authorName" | "link">[], typed: string) {
  const blocks = quotes.filter((q) => q.text.trim()).map(quoteBlock);
  const words = typed.trim();
  if (blocks.length === 0) return words;
  return words ? `${blocks.join("\n\n")}\n\n${words}` : blocks.join("\n\n");
}
