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
/**
 * The core of a mark found loose, outside a whole one: an em space carrying an id (exactly three variation selectors,
 * not a fourth), with the pad stuck to it. Variation selectors only mean something after a base character; three in a
 * row after a space are no language's text. The zero width spaces around it may be someone's (Japanese, Thai) and stay.
 */
const STRAY = /\u2003[\uFE00-\uFE0F]{3}(?![\uFE00-\uFE0F])(?:\u2060\u2003){0,24}/g;
const hasStray = (text: string) => /\u2003[\uFE00-\uFE0F]{3}(?![\uFE00-\uFE0F])/.test(text);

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

/**
 * `value` keeping the whole marks `keep` says, without the others nor loose mark cores. Nothing else is taken out by
 * its shape: every other character is someone's. `caret` moves back by what went before it (into a core: its start).
 * Again until nothing changes: a core made by joining the sides goes too, so cleaning twice is cleaning once.
 */
function dropStray(value: string, keep: (token: string) => boolean, caret = 0): { text: string; caret: number } {
  if (!value.includes(EDGE) && !hasStray(value)) return { text: value, caret };
  let text = "";
  let at = 0;
  let moved = caret;
  const cut = (from: number, to: number) => {
    if (from < caret) moved -= Math.min(to, caret) - from;
  };
  const words = (to: number) => {
    const part = value.slice(at, to);
    text += part.replace(STRAY, (core, i: number) => {
      cut(at + i, at + i + core.length);
      return "";
    });
  };
  for (const m of value.matchAll(MARK)) {
    words(m.index);
    if (keep(m[0])) text += m[0];
    else cut(m.index, m.index + m[0].length);
    at = m.index + m[0].length;
  }
  words(value.length);
  return text === value ? { text, caret: moved } : dropStray(text, keep, moved);
}

/** `value` without marks of unknown passages nor loose mark cores (a reload, a paste). */
export function dropLostQuotes(value: string, quotes: ComposerQuotes | undefined): string {
  return dropStray(value, (token) => Boolean(quotes?.[token])).text;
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
 * known passages, `value` as it is (only marks of unknown passages and loose mark cores out).
 */
export function expandInlineQuotes(raw: string, quotes: ComposerQuotes | undefined): string {
  // Cleaned whole first, as a reload does: the box, a reload and the message read the same.
  const value = dropLostQuotes(raw, quotes);
  const ranges = inlineQuoteRanges(value, quotes);
  if (ranges.length === 0) return value;
  const parts: string[] = [];
  let at = 0;
  let afterQuote = false;
  const words = (clean: string) => {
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

/** What the browser knows of an edit: the selection before it (`beforeinput`), the caret after, what it put (`data`). */
export interface QuoteEditHint {
  before?: { start: number; end: number } | null;
  after?: number | null;
  data?: string | null;
}

/**
 * An edit the browser made (`previous` → `next`) that broke a mark (an input method, a phone's keyboard, a drag):
 * what it should have been. Marks are told by where they were, never by the shape of what was typed: words put inside
 * a mark go after it; what is left of a mark cut in part goes, and only that. A loose mark core goes too, from the
 * whole value as a reload would. Where the edit was comes from `hint` when it explains `next` exactly; only without
 * it is it guessed from what both texts share. Null when nothing needs fixing, also when a whole mark came in.
 */
export function protectInlineQuoteEdit(
  previous: string,
  next: string,
  ranges: readonly QuoteRange[],
  hint?: QuoteEditHint,
): { value: string; caret: number } | null {
  if (previous === next) return null;
  const exact = exactChange(previous, next, hint);
  const fixed = ranges.length ? keepMarks(previous, next, ranges, exact) : null;
  const value = fixed?.value ?? next;
  if (!hasStray(value)) return fixed;
  const clean = dropStray(value, () => true, fixed?.caret ?? (exact ?? changeOf(previous, next)).right);
  return clean.text === value ? fixed : { value: clean.text, caret: clean.caret };
}

type Change = { start: number; left: number; right: number };

/** Where an edit starts in both texts, where it ends in `previous` (`left`) and in `next` (`right`), by comparing. */
function changeOf(previous: string, next: string): Change {
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
  let left = previous.length;
  let right = next.length;
  while (left > start && right > start && previous[left - 1] === next[right - 1]) {
    left--;
    right--;
  }
  return { start, left, right };
}

/** The edit as the browser made it: the selection before replaced, or else up to the caret after. Null if neither fits. */
function exactChange(previous: string, next: string, hint: QuoteEditHint | undefined): Change | null {
  const b = hint?.before;
  if (b && 0 <= b.start && b.start <= b.end && b.end <= previous.length) {
    const right = next.length - (previous.length - b.end);
    if (right >= b.start && next.startsWith(previous.slice(0, b.start)) && next.slice(right) === previous.slice(b.end))
      return { start: b.start, left: b.end, right };
  }
  const right = hint?.after;
  if (right == null || right < 0 || right > next.length) return null;
  const left = previous.length - (next.length - right);
  if (left < 0 || previous.slice(left) !== next.slice(right)) return null;
  let start = 0;
  while (start < Math.min(left, right) && previous[start] === next[start]) start++;
  // What the browser says it put ends at the caret: the edit starts there at the latest, even if it looks like before.
  const put = hint?.data;
  if (put && right >= put.length && next.slice(right - put.length, right) === put)
    start = Math.min(start, right - put.length);
  return { start, left, right };
}

function keepMarks(
  previous: string,
  next: string,
  ranges: readonly QuoteRange[],
  exact: Change | null,
): { value: string; caret: number } | null {
  // Guessed only: a mark still whole somewhere in the new text wasn't broken, whatever the comparison makes of it
  // (marks start with a zero width space, so one typed right before a mark looks like typed inside it). Known exactly,
  // a mark is broken by where the edit was, nothing else.
  const broken = exact ? ranges : ranges.filter((r) => !next.includes(r.token));
  if (!broken.length) return null;
  const { start, left, right } = exact ?? changeOf(previous, next);
  // Only added, inside a mark: the mark comes back whole and the words go after it.
  if (start === left) {
    const inside = broken.find((r) => r.start < start && start < r.end);
    if (!inside) return null;
    const added = next.slice(start, right);
    return {
      value: previous.slice(0, inside.end) + added + previous.slice(inside.end),
      caret: inside.end + added.length,
    };
  }
  // Cut in part: what is left of the mark before the change is `previous.slice(r.start, start)` (in `next` at the same
  // place), after it `previous.slice(left, r.end)` (in `next` right after what was put). Those go, by place; what the
  // edit put stays as it is.
  const head = broken.find((r) => r.start < start && start < r.end);
  const tail = broken.find((r) => r.start < left && left < r.end);
  if (!head && !tail) return null;
  const from = head ? head.start : start;
  const to = tail ? right + (tail.end - left) : right;
  const put = next.slice(start, right);
  return { value: next.slice(0, from) + put + next.slice(to), caret: from + put.length };
}
