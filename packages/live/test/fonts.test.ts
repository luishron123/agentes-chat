import { describe, expect, test } from "bun:test";
import {
  capOffsets,
  catalogFont,
  DEFAULT_APP_FONT,
  FONT_CATALOG,
  fontAlignMetrics,
  isAppFont,
  MAX_USER_FONTS,
  SYSTEM_APP_FONT,
  SYSTEM_FONT_METRICS,
  SYSTEM_FONT_STACK,
  userFontFamily,
  userFontIdOf,
  userFontRef,
} from "../src/fonts";

describe("font catalog and alignment metrics", () => {
  test("includes 45 families including Lexend, each with valid OS/2 alignment metrics", () => {
    expect(FONT_CATALOG.length).toBe(45);
    const lexend = catalogFont("lexend");
    expect(lexend).toBeDefined();
    expect(lexend?.family).toBe("Lexend");
    expect(lexend?.category).toBe("sans");
    expect(lexend?.license).toBe("OFL-1.1");
    expect(lexend?.weights).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900]);
    expect(lexend?.metrics).toMatchObject({
      ascent: 1,
      descent: 0.25,
      capHeight: 0.7,
      xHeight: 0.525,
    });

    for (const font of FONT_CATALOG) {
      const m = font.metrics;
      expect(m.ascent).toBeGreaterThan(0.5);
      expect(m.descent).toBeGreaterThan(0);
      expect(m.capHeight).toBeGreaterThan(0.4);
      expect(m.xHeight).toBeGreaterThan(0.3);
      expect(Number.isFinite(m.capMid)).toBe(true);
      expect(Number.isFinite(m.capTop)).toBe(true);
      expect(capOffsets(m)).toEqual({ capMid: m.capMid, capTop: m.capTop });
    }
  });

  test("Onest metrics match the measured tokens.css offsets (0.04ex, 0.711ex)", () => {
    const onest = catalogFont("onest");
    if (!onest) throw new Error("onest missing from catalog");
    expect(onest.metrics).toEqual({
      ascent: 0.97,
      descent: 0.305,
      capHeight: 707 / 1000,
      xHeight: 0.527,
      capMid: 0.04,
      capTop: 0.711,
    });
    expect(fontAlignMetrics({ ascent: 0.97, descent: -0.305, capHeight: 707 / 1000, xHeight: 0.527 })).toEqual(
      onest.metrics,
    );
  });

  test("app font helpers validate catalog ids, system stack, and user:<uuid> refs", () => {
    expect(DEFAULT_APP_FONT).toBe("onest");
    expect(SYSTEM_APP_FONT).toBe("system");
    expect(SYSTEM_FONT_STACK).toBe("Arial, Helvetica, Arimo, sans-serif");
    expect(SYSTEM_FONT_METRICS.capHeight).toBeGreaterThan(0.6);
    expect(MAX_USER_FONTS).toBe(10);

    const id = "019c1234-5678-7abc-8def-0123456789ab";
    expect(isAppFont("onest")).toBe(true);
    expect(isAppFont("lexend")).toBe(true);
    expect(isAppFont("system")).toBe(true);
    expect(isAppFont(userFontRef(id))).toBe(true);
    expect(userFontIdOf(`user:${id.toUpperCase()}`)).toBe(id);
    expect(userFontFamily(id)).toBe(`uf-${id}`);

    expect(isAppFont("comic-sans")).toBe(false);
    expect(isAppFont("asset:123")).toBe(false);
    expect(isAppFont("user:not-a-uuid")).toBe(false);
    expect(isAppFont("")).toBe(false);
  });
});
