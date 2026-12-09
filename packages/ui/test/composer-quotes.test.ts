import { describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import {
  type ComposerQuote,
  type ComposerQuotes,
  dropLostQuotes,
  expandInlineQuotes,
  inlineQuoteRanges,
  inlineQuoteRoom,
  inlineQuoteSelection,
  inlineQuoteToken,
  protectInlineQuoteEdit,
  withoutQuotes,
} from "../src/composer-quotes";

const quote = (text: string, who = "Ada"): ComposerQuote => ({
  markdown: `> ${text}\n— ${who} · https://x.test/m`,
  preview: text,
  full: text,
  spoken: `Citação de ${who}: ${text}`,
});

/** Passages with their marks: `a`, `b`, `c`, in that order. */
function setup() {
  const quotes: Record<string, ComposerQuote> = {};
  const a = inlineQuoteToken("", quotes, 4) as string;
  quotes[a] = quote("citação 1");
  const b = inlineQuoteToken("", quotes, 6) as string;
  quotes[b] = quote("citação 2", "João");
  const c = inlineQuoteToken("", quotes) as string;
  quotes[c] = quote("citação 3");
  return { quotes: quotes as ComposerQuotes, a, b, c };
}

describe("the mark of a quoted passage", () => {
  test("is invisible, one of a kind, and found only when its passage is known", () => {
    const { quotes, a, b, c } = setup();
    expect(new Set([a, b, c]).size).toBe(3);
    for (const t of [a, b, c]) expect(t.trim()).not.toBe("");
    // Nothing a person sees.
    expect(a.replace(/\u200B|\u2003|\u2060|[\uFE00-\uFE0F]/g, "")).toBe("");
    const value = `x ${a} y ${b}`;
    expect(inlineQuoteRanges(value, quotes).map((r) => r.token)).toEqual([a, b]);
    expect(inlineQuoteRanges(value, {})).toEqual([]);
    expect(inlineQuoteRanges(value, undefined)).toEqual([]);
    // A new one is never one in the text nor one listed.
    const d = inlineQuoteToken(value, quotes) as string;
    expect([a, b, c]).not.toContain(d);
  });

  test("its width follows the room asked, within bounds", () => {
    const short = inlineQuoteToken("", {}, 1) as string;
    const long = inlineQuoteToken("", {}, 99) as string;
    expect(short.length).toBeLessThan(long.length);
    expect(short.match(/\u2060/g)).toHaveLength(3);
    expect(long.match(/\u2060/g)).toHaveLength(24);
  });

  test("a chip for a long passage stays narrow enough for a box made narrower later", () => {
    const field = document.createElement("textarea");
    Object.defineProperty(field, "clientWidth", { value: 1200 });
    field.style.fontSize = "15px";
    document.body.append(field);
    try {
      // Em spaces of 15px, the first one carrying the id: about 200px at most, on a wide line too.
      const room = inlineQuoteRoom(field, "um trecho bem comprido de uma mensagem antiga ".repeat(4));
      expect((room + 1) * 15).toBeLessThanOrEqual(215);
      expect(room).toBeGreaterThanOrEqual(3);
    } finally {
      field.remove();
    }
  });
});

describe("the message sent", () => {
  test("a passage in the middle, at the start and at the end goes where it is, with the words around it", () => {
    const { quotes, a, b } = setup();
    const A = quotes[a]?.markdown ?? "";
    const B = quotes[b]?.markdown ?? "";
    expect(expandInlineQuotes(`olha ${a} isso aqui`, quotes)).toBe(`olha\n\n${A}\n\nisso aqui`);
    expect(expandInlineQuotes(`${a} comentário`, quotes)).toBe(`${A}\n\ncomentário`);
    expect(expandInlineQuotes(`comentário ${a}`, quotes)).toBe(`comentário\n\n${A}`);
    expect(expandInlineQuotes(a, quotes)).toBe(A);
    // Rick's own examples.
    expect(expandInlineQuotes(`${a} - comentário, ${b} - comentário`, quotes)).toBe(
      `${A}\n\n\\- comentário,\n\n${B}\n\n\\- comentário`,
    );
  });

  test("two passages on one line, with and without words between them", () => {
    const { quotes, a, b, c } = setup();
    const [A, B, C] = [a, b, c].map((t) => quotes[t]?.markdown);
    expect(expandInlineQuotes(`${a}${b}`, quotes)).toBe(`${A}\n\n${B}`);
    expect(expandInlineQuotes(`${c} continuo escrevendo ${a}, ${b}`, quotes)).toBe(
      `${C}\n\ncontinuo escrevendo\n\n${A}\n\n,\n\n${B}`,
    );
  });

  test("lines typed after a chip keep reading as written; a list on its own line stays a list", () => {
    const { quotes, a } = setup();
    const A = quotes[a]?.markdown ?? "";
    expect(expandInlineQuotes(`${a} # não é título`, quotes)).toBe(`${A}\n\n\\# não é título`);
    expect(expandInlineQuotes(`${a}\n- um\n- dois`, quotes)).toBe(`${A}\n\n- um\n- dois`);
  });

  test("marks of unknown passages and loose mark cores go; without passages the text is as typed", () => {
    const { quotes, a } = setup();
    const lost = inlineQuoteToken("", quotes) as string;
    expect(expandInlineQuotes(`oi ${lost} tchau`, quotes)).toBe("oi  tchau");
    // The core of a pasted piece goes; its zero width space and word joiner may be someone's and stay.
    expect(expandInlineQuotes(`oi ${a.slice(0, 6)} ${a} tchau`, quotes)).toBe(
      `oi \u200B\u2060\n\n${quotes[a]?.markdown}\n\ntchau`,
    );
    expect(expandInlineQuotes("  só texto  ", quotes)).toBe("  só texto  ");
    expect(withoutQuotes(`oi ${a}tchau`)).toBe("oi tchau");
    expect(dropLostQuotes(`oi ${lost}${a} tchau`, quotes)).toBe(`oi ${a} tchau`);
  });
});

describe("text someone typed or pasted stays as it is", () => {
  const ZW = "\u200B";
  const WJ = "\u2060";
  const EM = "\u2003";

  test("a zero width space or a word joiner alone isn't a piece of a mark", () => {
    for (const text of [`日本${ZW}語 teste`, `A${WJ}B`, `A${WJ}${EM}B`, `ภาษา${ZW}ไทย e A${WJ}B`, `❤️${EM}ok`]) {
      expect(dropLostQuotes(text, {})).toBe(text);
      expect(dropLostQuotes(text, undefined)).toBe(text);
      expect(expandInlineQuotes(text, {})).toBe(text);
      expect(withoutQuotes(text)).toBe(text);
    }
  });

  test("with a passage, the words around it keep their zero width spaces", () => {
    const { quotes, a } = setup();
    const value = `日本${ZW}語 ${a} fim${ZW}`;
    expect(dropLostQuotes(value, quotes)).toBe(value);
    expect(expandInlineQuotes(value, quotes)).toBe(`日本${ZW}語\n\n${quotes[a]?.markdown}\n\nfim${ZW}`);
  });

  test("an unknown mark and a loose mark core go; everything else stays", () => {
    const { quotes, a } = setup();
    const lost = inlineQuoteToken("", quotes) as string;
    expect(dropLostQuotes(`日本${ZW}語 ${lost} x`, quotes)).toBe(`日本${ZW}語  x`);
    // The core (em space, three selectors, the pad stuck to it) goes; the zero width space and a lone word joiner stay.
    expect(dropLostQuotes(`日本${ZW}語 ${a.slice(0, 8)} x`, quotes)).toBe(`日本${ZW}語 ${ZW}${WJ} x`);
    // No core: someone's text, as it is.
    const tail = `日本${ZW}語 ${a.slice(5)} x`;
    expect(dropLostQuotes(tail, quotes)).toBe(tail);
    // An emoji's own variation selector right before a piece stays with the emoji.
    expect(dropLostQuotes(`❤️${a.slice(0, 8)}`, quotes)).toBe(`❤️${ZW}${WJ}`);
  });

  test("pieces of a mark pasted without its passage don't reach the message", () => {
    const { a } = setup();
    const piece = a.slice(0, 7);
    expect(expandInlineQuotes(`oi ${piece}tchau`, {})).toBe(`oi ${ZW}tchau`);
    expect(protectInlineQuoteEdit("oi ", `oi ${piece}`, [])).toEqual({ value: `oi ${ZW}`, caret: 4 });
    expect(protectInlineQuoteEdit("oi ", `oi ${ZW}x`, [])).toBeNull();
  });

  test("pasting a zero width space beside a chip keeps the chip and the pasted character", () => {
    const { quotes, a } = setup();
    const value = `ab${a}cd`;
    const ranges = inlineQuoteRanges(value, quotes);
    const at = 2 + a.length;
    expect(protectInlineQuoteEdit(value, `${value.slice(0, at)}日${ZW}本${value.slice(at)}`, ranges)).toBeNull();
    // Right before or right after a chip it stays where it was put.
    expect(protectInlineQuoteEdit(value, `ab${ZW}${a}cd`, ranges)).toBeNull();
    expect(protectInlineQuoteEdit(value, `ab${a}${ZW}cd`, ranges)).toBeNull();
  });

  test("a line's indentation around a chip is sent as typed", () => {
    const { quotes, a } = setup();
    const A = quotes[a]?.markdown ?? "";
    expect(expandInlineQuotes(`Antes  ${a}\n    depois`, quotes)).toBe(`Antes\n\n${A}\n\n    depois`);
    expect(expandInlineQuotes(`${a}\n\n  - item\n    - sub`, quotes)).toBe(`${A}\n\n  - item\n    - sub`);
    expect(expandInlineQuotes(`${a}  comentário  `, quotes)).toBe(`${A}\n\ncomentário`);
  });
});

describe("keeping a mark whole", () => {
  test("a caret inside goes to the nearer edge; a selection takes all of it", () => {
    const { quotes, a } = setup();
    const value = `ab${a}cd`;
    const ranges = inlineQuoteRanges(value, quotes);
    const end = 2 + a.length;
    expect(inlineQuoteSelection(ranges, 3, 3)).toEqual({ start: 2, end: 2 });
    expect(inlineQuoteSelection(ranges, end - 1, end - 1)).toEqual({ start: end, end });
    expect(inlineQuoteSelection(ranges, 1, 4)).toEqual({ start: 1, end });
    expect(inlineQuoteSelection(ranges, 4, end + 1)).toEqual({ start: 2, end: end + 1 });
    expect(inlineQuoteSelection(ranges, 0, 1)).toEqual({ start: 0, end: 1 });
  });

  test("words put inside a mark go after it", () => {
    const { quotes, a } = setup();
    const value = `ab${a}cd`;
    const ranges = inlineQuoteRanges(value, quotes);
    const next = `${value.slice(0, 5)}xy${value.slice(5)}`;
    expect(protectInlineQuoteEdit(value, next, ranges)).toEqual({
      value: `ab${a}xycd`,
      caret: 2 + a.length + 2,
    });
  });

  test("a mark cut in part goes whole; plain edits and whole new marks are left alone", () => {
    const { quotes, a, b } = setup();
    const value = `ab${a}cd`;
    const ranges = inlineQuoteRanges(value, quotes);
    // One character of it deleted (a phone's keyboard): all of it goes.
    const cut = value.slice(0, 2 + a.length - 1) + value.slice(2 + a.length);
    expect(protectInlineQuoteEdit(value, cut, ranges)).toEqual({ value: "abcd", caret: 2 });
    // A word deleted across its edge.
    expect(protectInlineQuoteEdit(value, `ab${a.slice(0, 5)}`, ranges)).toEqual({ value: "ab", caret: 2 });
    // Typing outside, deleting it whole, a new passage put right before or after it.
    expect(protectInlineQuoteEdit(value, `${value}e`, ranges)).toBeNull();
    expect(protectInlineQuoteEdit(value, "abcd", ranges)).toBeNull();
    expect(protectInlineQuoteEdit(value, `ab${b}${a}cd`, ranges)).toBeNull();
    expect(protectInlineQuoteEdit(value, `ab${a}${b}cd`, ranges)).toBeNull();
  });
});

describe("what the reviewer reproduced (#481), exact strings", () => {
  const ZW = "\u200B";
  const WJ = "\u2060";
  const EM = "\u2003";

  test("1. word joiner and em space pairs without a chip stay, in the box, a reload and the message", () => {
    for (const text of [`A${WJ}${EM}${WJ}${EM}B`, `A${EM}\uFE0FB`]) {
      expect(protectInlineQuoteEdit("", text, [])).toBeNull();
      expect(dropLostQuotes(text, {})).toBe(text);
      expect(dropLostQuotes(text, undefined)).toBe(text);
      expect(expandInlineQuotes(text, {})).toBe(text);
    }
  });

  test("2. only the core of each pasted piece goes, the characters stuck to it stay", () => {
    const F = `${ZW}${EM}\uFE00\uFE00\uFE00${WJ}${EM}`;
    const text = `日本${ZW}${F}${WJ}語 ❤️${F}fim`;
    const want = `日本${ZW}${ZW}${WJ}語 ❤️${ZW}fim`;
    expect(dropLostQuotes(text, {})).toBe(want);
    expect(expandInlineQuotes(text, {})).toBe(want);
    expect(protectInlineQuoteEdit("", text, [])).toEqual({ value: want, caret: want.length });
  });

  test("3. a zero width space typed right before or after a chip stays there, also in the message", () => {
    const { quotes, a } = setup();
    const value = `ab${a}CD`;
    const ranges = inlineQuoteRanges(value, quotes);
    const A = quotes[a]?.markdown ?? "";
    for (const typed of [`ab${ZW}${a}CD`, `ab${a}${ZW}CD`]) {
      expect(protectInlineQuoteEdit(value, typed, ranges)).toBeNull();
      expect(dropLostQuotes(typed, quotes)).toBe(typed);
    }
    expect(expandInlineQuotes(`ab${ZW}${a}CD`, quotes)).toBe(`ab${ZW}\n\n${A}\n\nCD`);
    expect(expandInlineQuotes(`ab${a}${ZW}CD`, quotes)).toBe(`${"ab"}\n\n${A}\n\n${ZW}CD`);
  });

  test("4. a chip cut from its start to two characters before its end leaves nothing of it", () => {
    const { quotes, a } = setup();
    const value = `A${a}B`;
    const ranges = inlineQuoteRanges(value, quotes);
    const next = `A${a.slice(-2)}B`;
    expect(protectInlineQuoteEdit(value, next, ranges)).toEqual({ value: "AB", caret: 1 });
    // And from two characters after its start to its end.
    expect(protectInlineQuoteEdit(value, `A${a.slice(0, 2)}B`, ranges)).toEqual({ value: "AB", caret: 1 });
    // Text typed in the same edit stays.
    expect(protectInlineQuoteEdit(value, `Axy${a.slice(-2)}B`, ranges)).toEqual({ value: "AxyB", caret: 3 });
  });

  test("5. pairs typed right after an em space, or together with it, stay as typed", () => {
    expect(protectInlineQuoteEdit(`a${EM}b`, `a${EM}${WJ}${EM}${WJ}${EM}b`, [])).toBeNull();
    expect(protectInlineQuoteEdit("ab", `a${EM}${WJ}${EM}${WJ}${EM}b`, [])).toBeNull();
  });
});

describe("what the reviewer reproduced (#486): the edit as the browser made it", () => {
  const Z = "​";
  const W = "⁠";
  const E = " ";
  const V = "︀";
  /** The box, the reload and the message agree on what is left. */
  const allSay = (raw: string, want: string, quotes: ComposerQuotes = {}) => {
    const box = protectInlineQuoteEdit("", raw, [])?.value ?? raw;
    expect(box).toBe(want);
    expect(dropLostQuotes(raw, quotes)).toBe(want);
    expect(expandInlineQuotes(raw, quotes)).toBe(want);
  };

  test("substituicao-perde-zw: a selection from inside a chip to its end, typed over with x and Z", () => {
    const { quotes, a } = setup();
    const value = `A${a}B`;
    const ranges = inlineQuoteRanges(value, quotes);
    const next = `A${a.slice(0, 5)}x${Z}B`;
    const hint = { before: { start: 6, end: 1 + a.length }, after: 8 };
    expect(protectInlineQuoteEdit(value, next, ranges, hint)).toEqual({ value: `Ax${Z}B`, caret: 3 });
    // Mirror: from its start to inside it, typed over with Z and x.
    const mirror = `A${Z}x${a.slice(5)}B`;
    const back = { before: { start: 1, end: 6 }, after: 3 };
    expect(protectInlineQuoteEdit(value, mirror, ranges, back)).toEqual({ value: `A${Z}xB`, caret: 3 });
  });

  test("corte-com-vizinho-igual: the chip's own last Z goes, the person's Z next to it stays", () => {
    const { quotes, a } = setup();
    const value = `A${a}${Z}B`;
    const ranges = inlineQuoteRanges(value, quotes);
    // Only the chip's last unit deleted, the caret left where it was.
    const next = `A${a.slice(0, -1)}${Z}B`;
    expect(protectInlineQuoteEdit(value, next, ranges, { after: a.length })).toEqual({ value: `A${Z}B`, caret: 1 });
    // Mirror: Delete with the caret before the chip takes its first Z, not the person's one before it.
    const before = `A${Z}${a}B`;
    const cut = `A${Z}${a.slice(1)}B`;
    const at = { before: { start: 2, end: 2 }, after: 2 };
    expect(protectInlineQuoteEdit(before, cut, inlineQuoteRanges(before, quotes), at)).toEqual({
      value: `A${Z}B`,
      caret: 2,
    });
    // Control: Backspace with the caret after the person's Z takes that Z; the chip stays whole.
    const back = { before: { start: a.length + 2, end: a.length + 2 }, after: a.length + 1 };
    expect(protectInlineQuoteEdit(value, `A${a}B`, ranges, back)).toBeNull();
  });

  test("corte-perde-unicode-vizinho: cutting the chip's end or start keeps the person's W", () => {
    const { quotes, a } = setup();
    const value = `A${a}${W}B`;
    const ranges = inlineQuoteRanges(value, quotes);
    const end = a.length - 2;
    const hint = { before: { start: end, end: a.length + 1 }, after: end };
    expect(protectInlineQuoteEdit(value, `A${a.slice(0, -3)}${W}B`, ranges, hint)).toEqual({
      value: `A${W}B`,
      caret: 1,
    });
    // Mirror: the first six units (Z E V V V W) of a chip after a W.
    const other = `A${W}${a}B`;
    const cut = { before: { start: 2, end: 8 }, after: 2 };
    expect(protectInlineQuoteEdit(other, `A${W}${a.slice(6)}B`, inlineQuoteRanges(other, quotes), cut)).toEqual({
      value: `A${W}B`,
      caret: 2,
    });
  });

  test("quatro-seletores: an em space with four variation selectors is someone's text; three go", () => {
    allSay(`A${E}${V.repeat(4)}B`, `A${E}${V.repeat(4)}B`);
    expect(protectInlineQuoteEdit("AB", `A${E}${V.repeat(4)}B`, [], { after: 6 })).toBeNull();
    allSay(`A${E}${V.repeat(3)}B`, "AB");
  });

  test("a loose core is taken from the whole value, as a reload and the message take it", () => {
    // nucleo-antes-de-enchimento: the pair after the core goes with it everywhere.
    const raw = `A${E}${V.repeat(3)}${W}${E}B`;
    allSay(raw, "AB");
    expect(protectInlineQuoteEdit(`A${W}${E}B`, raw, [], { before: { start: 1, end: 1 }, after: 5 })).toEqual({
      value: "AB",
      caret: 1,
    });
    // nucleo-input-exato: a third selector put between two.
    const exact = `A${E}︀︂︁B`;
    allSay(exact, "AB");
    expect(protectInlineQuoteEdit(`A${E}︀︁B`, exact, [], { after: 4 })).toEqual({ value: "AB", caret: 1 });
  });

  test("a hint that doesn't explain the edit is left aside: the comparison of before", () => {
    const { quotes, a } = setup();
    const value = `A${a}B`;
    const ranges = inlineQuoteRanges(value, quotes);
    const next = `A${a.slice(-2)}B`;
    const wrong = { before: { start: 0, end: 0 }, after: 0 };
    expect(protectInlineQuoteEdit(value, next, ranges, wrong)).toEqual(protectInlineQuoteEdit(value, next, ranges));
  });
});

describe("what the reviewer reproduced (#490): what the browser put, and cleaning to the end", () => {
  const Z = "\u200B";
  const W = "\u2060";
  const E = "\u2003";
  const V = "\uFE00";

  test("exec-substituicao-prefixo-igual: a Z put over the chip's first six units, told only by the input's data", () => {
    const { quotes, a } = setup();
    const value = `A${a}B`;
    const ranges = inlineQuoteRanges(value, quotes);
    const next = `A${Z}${a.slice(6)}B`;
    expect(protectInlineQuoteEdit(value, next, ranges, { before: null, after: 2, data: Z })).toEqual({
      value: `A${Z}B`,
      caret: 2,
    });
    // Without the data (no beforeinput either) the Z can't be told from the chip's own: the limit, as before.
    expect(protectInlineQuoteEdit(value, next, ranges, { before: null, after: 2 })).toEqual({ value: "AB", caret: 1 });
  });

  test("data that isn't what is right before the caret is left aside", () => {
    const { quotes, a } = setup();
    const value = `A${a}B`;
    const ranges = inlineQuoteRanges(value, quotes);
    const next = `A${Z}${a.slice(6)}B`;
    const without = protectInlineQuoteEdit(value, next, ranges, { before: null, after: 2 });
    for (const data of ["x", `${Z}${Z}`, `A${Z}x`, ""])
      expect(protectInlineQuoteEdit(value, next, ranges, { before: null, after: 2, data })).toEqual(without);
  });

  test("nucleo-gera-outro-na-recarga: a core the cleaning makes goes too, the same in the box, a reload and the message", () => {
    const raw = `A${E}${V}${V}${E}${V}${V}${V}${W}${E}${V}B`;
    expect(protectInlineQuoteEdit("", raw, [], { after: raw.length })).toEqual({ value: "AB", caret: 2 });
    // The caret right before the B: still right before it.
    expect(protectInlineQuoteEdit("B", raw, [], { after: raw.length - 1 })).toEqual({ value: "AB", caret: 1 });
    expect(protectInlineQuoteEdit("", raw, [])?.value).toBe("AB");
    expect(dropLostQuotes(raw, {})).toBe("AB");
    expect(expandInlineQuotes(raw, {})).toBe("AB");
  });

  test("cleaning twice is cleaning once, and the message reads the same from the raw value or the cleaned one", () => {
    const { quotes, a, b } = setup();
    const F = `${Z}${E}${V}${V}${V}${W}${E}`;
    const raws = [
      `A${E}${V}${V}${E}${V}${V}${V}${W}${E}${V}B`,
      `A${E}${V.repeat(4)}B`,
      `A${E}${V.repeat(3)}B`,
      `A${E}${V.repeat(3)}${W}${E}B`,
      `A${E}\uFE00\uFE02\uFE01B`,
      `日本${Z}${F}${W}語 ❤️${F}fim`,
      `A${W}${E}${W}${E}B`,
      // An unknown chip between a part core and its last selector: taking the chip out joins them.
      `A${E}${V}${V}${b}${V}B ${a} C`,
      `x${E}${V}${E}${V}${V}${V}${V}${V}y`,
    ];
    for (const raw of raws) {
      for (const known of [{}, quotes, { [a]: quotes[a] } as ComposerQuotes]) {
        const once = dropLostQuotes(raw, known);
        expect(dropLostQuotes(once, known)).toBe(once);
        expect(expandInlineQuotes(once, known)).toBe(expandInlineQuotes(raw, known));
      }
      const box = protectInlineQuoteEdit("", raw, [])?.value ?? raw;
      expect(protectInlineQuoteEdit("", box, [])).toBeNull();
    }
    expect(dropLostQuotes(`A${E}${V}${V}${b}${V}B`, { [a]: quotes[a] } as ComposerQuotes)).toBe("AB");
  });
});
