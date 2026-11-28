const PREVIEW_MAX = 160;
const PREVIEW_SLICE = 1024;

/** Normalizes selected plain text while keeping intentional line breaks for multi-line Markdown blockquotes. */
export function normalizeQuoteSelection(raw: string): string {
  const lines = raw.replace(/\r\n?/g, "\n");
  let start = 0;
  let end = lines.length;
  while (lines[start] === "\n") start++;
  while (end > start && lines[end - 1] === "\n") end--;
  return lines.slice(start, end);
}

/** Format every selected line, including quoted paragraph breaks. Mentions stay as written: the server ignores `>` lines. */
export function formatMarkdownQuote(raw: string): string {
  const text = normalizeQuoteSelection(raw);
  if (!text.trim()) return "";
  return text
    .split("\n")
    .map((line) => `> ${line.replace(/^(\s*)(`{3,}|~{3,})/, "$1\\$2")}`)
    .join("\n");
}

/** Full plain text of a formatted Markdown blockquote without `> ` markers, for assistive technologies. */
export function quotePlainText(markdown: string): string {
  return markdown
    .replace(/^> ?/gm, "")
    .replace(/(^|\n)([ \t]*)\\(?=`{3,}|~{3,})/g, "$1$2")
    .trim();
}

/** Short one-line preview shown inside a quote pill. */
export function quotePreview(markdown: string): string {
  const first = markdown.search(/[^\s>]/);
  if (first < 0) return "";
  const lineStart = first > 0 ? markdown.lastIndexOf("\n", first - 1) + 1 : 0;
  const end = lineStart + PREVIEW_SLICE;
  const truncated = end < markdown.length;
  const raw = truncated ? markdown.slice(lineStart, end).replace(/[\uD800-\uDBFF]$/, "") : markdown.slice(lineStart);
  const text = raw
    .replace(/^> ?/gm, "")
    .replace(/(^|\n)([ \t]*)\\(?=`{3,}|~{3,})/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= PREVIEW_MAX) {
    return truncated && text && /\S/.test(markdown.slice(end)) ? `${text}…` : text;
  }
  const preview = text
    .slice(0, PREVIEW_MAX)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd();
  return `${preview}…`;
}

/** Combines one or more formatted Markdown quote blocks with the message body typed below them. */
export function expandQuotedBlocks(quotes: readonly string[], body: string): string {
  const valid = quotes.map((q) => q.trim()).filter(Boolean);
  if (valid.length === 0) return body;
  const quoted = valid.join("\n\n");
  const trimmed = body.trim();
  return trimmed ? `${quoted}\n\n${trimmed}` : quoted;
}
