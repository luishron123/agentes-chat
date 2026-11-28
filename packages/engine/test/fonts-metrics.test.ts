import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { catalogFont } from "@agenteschat/live";
import { FONT_MAX_BYTES, FontError, fontMetrics, readFont } from "../src/fonts/sfnt";

const ONEST = new Uint8Array(readFileSync(new URL("../assets/fonts/Onest-Regular.ttf", import.meta.url)));

/** Wraps a valid sfnt (TTF/OTF) in a WOFF 1.0 container for testing WOFF unwrapping. */
function wrapAsWoff(sfnt: Uint8Array): Uint8Array {
  const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const flavor = view.getUint32(0);
  const numTables = view.getUint16(4);
  const tables: { tag: Uint8Array; checksum: number; orig: Uint8Array; comp: Uint8Array }[] = [];
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const tag = sfnt.subarray(rec, rec + 4);
    const checksum = view.getUint32(rec + 4);
    const offset = view.getUint32(rec + 8);
    const length = view.getUint32(rec + 12);
    const orig = sfnt.subarray(offset, offset + length);
    const deflated = new Uint8Array(deflateSync(orig));
    const comp = deflated.length < orig.length ? deflated : orig;
    tables.push({ tag, checksum, orig, comp });
  }
  const headerLen = 44 + numTables * 20;
  let total = headerLen;
  for (const t of tables) total += (t.comp.length + 3) & ~3;
  const out = new Uint8Array(total);
  const outView = new DataView(out.buffer);
  out.set([0x77, 0x4f, 0x46, 0x46], 0); // "wOFF"
  outView.setUint32(4, flavor);
  outView.setUint32(8, total);
  outView.setUint16(12, numTables);
  outView.setUint32(16, sfnt.length);
  let at = headerLen;
  tables.forEach((t, i) => {
    const rec = 44 + i * 20;
    out.set(t.tag, rec);
    outView.setUint32(rec + 4, at);
    outView.setUint32(rec + 8, t.comp.length);
    outView.setUint32(rec + 12, t.orig.length);
    outView.setUint32(rec + 16, t.checksum);
    out.set(t.comp, at);
    at += (t.comp.length + 3) & ~3;
  });
  return out;
}

describe("sfnt alignment metrics", () => {
  test("readFont extracts OS/2 capHeight, xHeight and cap offsets matching the catalog for Onest", () => {
    const info = readFont(ONEST);
    const catalog = catalogFont("onest");
    if (!catalog) throw new Error("onest missing");
    expect(info.family).toBe("Onest");
    expect(info.format).toBe("ttf");
    expect(info.metrics).toEqual(catalog.metrics);
    expect(info.metrics.capMid).toBe(0.04);
    expect(info.metrics.capTop).toBe(0.711);

    const m = fontMetrics(info.sfnt);
    expect(m.capHeight).toBe(707);
    expect(m.xHeight).toBe(527);
  });

  test("readFont unwraps WOFF and produces identical metrics", () => {
    const woff = wrapAsWoff(ONEST);
    const info = readFont(woff);
    expect(info.format).toBe("woff");
    expect(info.family).toBe("Onest");
    const catalog = catalogFont("onest");
    if (!catalog) throw new Error("onest missing");
    expect(info.metrics).toEqual(catalog.metrics);
  });

  test("falls back cleanly when OS/2 version is 0 (no sxHeight/sCapHeight fields)", () => {
    const patched = new Uint8Array(ONEST);
    const view = new DataView(patched.buffer);
    const numTables = view.getUint16(4);
    for (let i = 0; i < numTables; i++) {
      const rec = 12 + i * 16;
      const tag = String.fromCharCode(
        patched[rec] ?? 0,
        patched[rec + 1] ?? 0,
        patched[rec + 2] ?? 0,
        patched[rec + 3] ?? 0,
      );
      if (tag === "OS/2") {
        const offset = view.getUint32(rec + 8);
        view.setUint16(offset, 0); // downgrade OS/2 version to 0
      }
    }
    const info = readFont(patched);
    expect(info.metrics.capHeight).toBeGreaterThan(0.6);
    expect(info.metrics.xHeight).toBeGreaterThan(0.4);
    expect(Number.isFinite(info.metrics.capMid)).toBe(true);
    expect(Number.isFinite(info.metrics.capTop)).toBe(true);
  });
});

/** Builds a minimal WOFF 1.0 header with arbitrary table `origLength` values to exercise unwrap bounds. */
function malformedWoff(origLengths: number[]): Uint8Array {
  const headerLen = 44 + origLengths.length * 20;
  const buf = new Uint8Array(headerLen);
  const view = new DataView(buf.buffer);
  buf.set([0x77, 0x4f, 0x46, 0x46], 0); // "wOFF"
  view.setUint32(4, 0x00010000);
  view.setUint32(8, headerLen);
  view.setUint16(12, origLengths.length);
  view.setUint32(16, 12 + origLengths.length * 16);
  origLengths.forEach((origLength, i) => {
    const rec = 44 + i * 20;
    buf.set([0x68, 0x65, 0x61, 0x64], rec); // "head"
    view.setUint32(rec + 4, headerLen);
    view.setUint32(rec + 8, 0);
    view.setUint32(rec + 12, origLength);
  });
  return buf;
}

describe("woff unwrap bounds", () => {
  test("rejects 32-bit sign-bit and max-u32 origLength values with FontError", () => {
    for (const origLengths of [
      [0x80000000],
      [0xffffffff],
      [0x80000000, 0x80000000],
      [16, 0x80000000],
      [0xffffffff, 0x80000000],
      [0x80000000, 0x7fffffff],
      [FONT_MAX_BYTES * 2 + 1, FONT_MAX_BYTES * 2 + 1],
      [FONT_MAX_BYTES * 4, 0],
    ]) {
      let caught: unknown;
      try {
        readFont(malformedWoff(origLengths));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(FontError);
      expect(caught).not.toBeInstanceOf(RangeError);
    }
  });

  test("rejects patched multi-table WOFF when an entry origLength overflows signed 32-bit math", () => {
    for (const badOrigLength of [0x80000000, 0xffffffff]) {
      const patched = wrapAsWoff(ONEST);
      const view = new DataView(patched.buffer, patched.byteOffset, patched.byteLength);
      view.setUint32(44 + 20 + 12, badOrigLength); // second table's origLength
      expect(() => readFont(patched)).toThrow(FontError);
    }
  });
});
