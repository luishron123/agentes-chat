/**
 * Quotes inside the composer's text ("Citar"): each passage waits where the caret was, between the words, as a mark
 * of invisible characters in the text box's own value. The box stays a plain native `<textarea>` (caret, selection,
 * undo, input methods and auto-grow are the browser's); the chip is drawn over the room the mark takes
 * (`ComposerQuoteLayer`), and the message sent has each passage as a Markdown quote in that same place
 * (`expandInlineQuotes`).
 *
 * A mark: a zero width space, an em space carrying its id (three variation selectors), more em spaces held together
 * by word joiners (the chip's width), a zero width space. It never breaks across lines, shows nothing of itself, and
 * plain text never has that shape.
 */

/** One passage waiting in the box, by its mark. */
export interface ComposerQuote {
  /** The passage as it is sent (Markdown, with who wrote it and its link). */
  markdown: string;
  /** The chip's words (its start). */
  preview: string;
  /** All of it, shown on hover. */
  full: string;
  /** Read out in its place: who wrote it and what. */
  spoken: string;
}

export type ComposerQuotes = Readonly<Record<string, ComposerQuote>>;

const EDGE = "\u200B";
const ROOM = "\u2003";
const JOIN = "\u2060";
/** Em spaces after the first one, for a chip's width. */
export const MIN_QUOTE_ROOM = 3;
export const MAX_QUOTE_ROOM = 24;
const DEFAULT_ROOM = 10;

/** Any mark, known or not. */
const MARK = /\u200B\u2003[\uFE00-\uFE0F]{3}(?:\u2060\u2003){1,24}\u200B/g;
/** A run of the characters marks are made of. */
const PIECE = /(?:\u200B|\u2060|\u2003|[\uFE00-\uFE0F])+/g;
/**
 * What only a mark has: an em space carrying an id, ids run together, the pad's word joiners and em spaces. A zero
 * width space or a word joiner alone is text someone pasted (Japanese, Thai) and stays.
 */
const SIGN = /\u2003[\uFE00-\uFE0F]|[\uFE00-\uFE0F]{2}|(?:\u2060\u2003){2}/;
const hasShards = (text: string) => SIGN.test(text);
/** `text` without the pieces of broken marks: each run that has a mark's signature, with what is stuck to it. */
const dropShards = (text: string) =>
  text.replace(PIECE, (run) => {
    if (!SIGN.test(run)) return run;
    // One variation selector first belongs to the character before it (an emoji), not to the mark.
    return /^[\uFE00-\uFE0F](?![\uFE00-\uFE0F])/.test(run) ? run.charAt(0) : "";
  });

export interface QuoteRange {
  token: string;
  start: number;
  end: number;
  quote: ComposerQuote;
}

/** The marks of known passages in `value`, in order. */
export function inlineQuoteRanges(value: string, quotes: ComposerQuotes | undefined): QuoteRange[] {
  if (!quotes || !value.includes(EDGE)) return [];
  const out: QuoteRange[] = [];
  for (const m of value.matchAll(MARK)) {
    const quote = quotes[m[0]];
    if (quote) out.push({ token: m[0], start: m.index, end: m.index + m[0].length, quote });
  }
  return out;
}

/** A new mark, `room` em spaces wide, used by no passage and not in `value`. */
export function inlineQuoteToken(value: string, quotes: ComposerQuotes, room = DEFAULT_ROOM): string | undefined {
  const pad = `${JOIN}${ROOM}`.repeat(Math.max(MIN_QUOTE_ROOM, Math.min(MAX_QUOTE_ROOM, Math.round(room))));
  for (let id = 0; id < 0x1000; id++) {
    const ids = String.fromCharCode(0xfe00 + (id >> 8), 0xfe00 + ((id >> 4) & 15), 0xfe00 + (id & 15));
    const token = `${EDGE}${ROOM}${ids}${pad}${EDGE}`;
    if (!quotes[token] && !value.includes(token)) return token;
  }
}

/** Chip parts besides its words (icon, gaps, padding, ×), in px. */
const CHIP_CHROME = 54;
/** Narrow enough for the narrowest box it may end up in (a side panel, a window made smaller after it was put). */
const CHIP_MAX = 200;
const CHIP_MIN = 72;

/**
 * How many em spaces a chip for `preview` takes in `field`: its words' width plus the icon and ×, at most ~200px or
 * 45% of the line, so the mark fits on one line, also once the box gets narrower. A guess without a laid out field (tests, a hidden box).
 */
export function inlineQuoteRoom(field: HTMLTextAreaElement | null | undefined, preview: string): number {
  if (!field?.clientWidth || typeof document === "undefined") return DEFAULT_ROOM;
  const style = getComputedStyle(field);
  const line =
    field.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  if (line <= 0) return DEFAULT_ROOM;
  const pen = document.createElement("canvas").getContext?.("2d");
  let em = Number.parseFloat(style.fontSize) || 15;
  let words = preview.length * 7;
  if (pen) {
    pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    em = pen.measureText(ROOM).width || em;
    pen.font = `${style.fontStyle} 500 12.5px ${style.fontFamily}`;
    // A little over: canvas doesn't apply the font's size adjustment.
    words = pen.measureText(preview).width * 1.1;
  }
  const most = Math.min(CHIP_MAX, Math.max(CHIP_MIN, line * 0.45));
  const width = Math.min(most, Math.max(CHIP_MIN, words + CHIP_CHROME));
  // The first em space carries the id; the rest are the pad.
  return Math.max(MIN_QUOTE_ROOM, Math.min(MAX_QUOTE_ROOM, Math.ceil(width / em) - 1));
}

/** `value` keeping the marks `keep` says, without the others nor pieces of broken marks. */
function sweep(value: string, keep: (token: string) => boolean): string {
  // Every mark has the signature too.
  if (!hasShards(value)) return value;
  let out = "";
  let at = 0;
  for (const m of value.matchAll(MARK)) {
    out += dropShards(value.slice(at, m.index));
    if (keep(m[0])) out += m[0];
    at = m.index + m[0].length;
  }
  return out + dropShards(value.slice(at));
}

/** `value` without marks of unknown passages nor pieces of broken marks (a reload, a paste, an odd edit). */
export function dropLostQuotes(value: string, quotes: ComposerQuotes | undefined): string {
  return sweep(value, (token) => Boolean(quotes?.[token]));
}

/** The typed words alone, every mark out (to look for a pasted key, a command). */
export function withoutQuotes(value: string): string {
  return value.includes(EDGE) ? value.replace(MARK, "") : value;
}

/** A line starting this way would turn into a list, a heading or a quote in Markdown. */
const BLOCK_START = /^(?:[-+*]\s|#{1,6}\s|>|\d{1,9}[.)]\s)/;

/**
 * The message as sent: the words and the passages in the order they are in the box, each passage a Markdown quote
 * block with a blank line around it (a quote takes whole lines). Words written on a chip's line, right after it, that
 * would start a list or a heading on a line of their own keep reading as written; a line's indentation stays. Without
 * known passages, `value` as it is (only stray marks and their pieces out).
 */
export function expandInlineQuotes(value: string, quotes: ComposerQuotes | undefined): string {
  const ranges = inlineQuoteRanges(value, quotes);
  if (ranges.length === 0) return sweep(value, () => false);
  const parts: string[] = [];
  let at = 0;
  let afterQuote = false;
  const words = (raw: string) => {
    const clean = sweep(raw, () => false);
    if (!clean.trim()) return;
    // Only the blanks that separate the words from a quote go: a line's own indentation stays as typed.
    const sameLine = afterQuote && !/^[^\S\n]*\n/.test(clean);
    const text = !afterQuote || sameLine ? clean.trim() : clean.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();
    parts.push(sameLine && BLOCK_START.test(text) ? `\\${text}` : text);
  };
  for (const r of ranges) {
    words(value.slice(at, r.start));
    const block = r.quote.markdown.trim();
    if (block) parts.push(block);
    at = r.end;
    afterQuote = true;
  }
  words(value.slice(at));
  return parts.join("\n\n");
}

/** A caret inside a mark goes to its nearer edge; a range taking part of one takes all of it. */
export function inlineQuoteSelection(ranges: readonly QuoteRange[], start: number, end: number) {
  if (start === end) {
    const inside = ranges.find((r) => r.start < start && start < r.end);
    if (!inside) return { start, end };
    const edge = start - inside.start <= inside.end - start ? inside.start : inside.end;
    return { start: edge, end: edge };
  }
  let from = start;
  let to = end;
  for (const r of ranges) {
    if (r.start < from && from < r.end) from = r.start;
    if (r.start < to && to < r.end) to = r.end;
  }
  return { start: from, end: to };
}

/**
 * An edit the browser made (`previous` → `next`) that broke a mark (an input method, a phone's keyboard, a drag):
 * what it should have been. Words put inside a mark go after it; a mark cut in part goes whole. Null when no mark was
 * broken, also when a new whole mark came in (a passage taken).
 */
export function protectInlineQuoteEdit(
  previous: string,
  next: string,
  ranges: readonly QuoteRange[],
): { value: string; caret: number } | null {
  if (previous === next || (!ranges.length && !hasShards(next))) return null;
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
  let left = previous.length;
  let right = next.length;
  while (left > start && right > start && previous[left - 1] === next[right - 1]) {
    left--;
    right--;
  }
  // Only added, inside a mark (marks share their first characters, so a whole new one put right before another
  // looks like this too: that one is fine as it is).
  if (start === left) {
    const inside = ranges.find((r) => r.start < start && start < r.end);
    const added = next.slice(start, right);
    if (inside && !hasShards(added)) {
      return {
        value: previous.slice(0, inside.end) + added + previous.slice(inside.end),
        caret: inside.end + added.length,
      };
    }
  }
  // The change, widened to whole marks: unchanged characters on both sides, the same in both texts.
  const from = ranges.find((r) => r.start < start && start < r.end)?.start ?? start;
  const to = ranges.find((r) => r.start < left && left < r.end)?.end ?? left;
  const put = next.slice(from, right + (to - left));
  if (!hasShards(put.replace(MARK, ""))) return null;
  const fixed = sweep(put, () => true);
  return { value: previous.slice(0, from) + fixed + previous.slice(to), caret: from + fixed.length };
}
