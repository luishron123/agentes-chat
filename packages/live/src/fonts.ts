/**
 * Fonts in live files (ADR 0220 §1–3): the catalog the server ships, and how a file names a font.
 *
 * A `FontRef` is a catalog id (`inter`), one of the file's own fonts (`asset:<id>`, copied in from the Drive like a
 * picture) or a theme role (`heading`, `body`), which each kind turns into its theme's or the document's own font.
 * Pure data shared by the web, the phone and the server: where the files are served from is the server's business.
 */

export type FontCategory = "sans" | "serif" | "display" | "mono" | "handwriting";

export const FONT_CATEGORIES: readonly FontCategory[] = ["sans", "serif", "display", "mono", "handwriting"];

export type FontScript = "latin" | "latin-ext" | "cyrillic" | "greek" | "vietnamese";

/** A weight as CSS says it, 100 to 900 in steps of 100. */
export type FontWeight = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;

export const FONT_WEIGHTS: readonly FontWeight[] = [100, 200, 300, 400, 500, 600, 700, 800, 900];

export function isFontWeight(value: unknown): value is FontWeight {
  return typeof value === "number" && (FONT_WEIGHTS as readonly number[]).includes(value);
}

/**
 * Vertical alignment metrics of a font (fractions of 1em, from its OS/2 and hhea tables), plus the CSS `--cap-mid`
 * and `--cap-top` offsets in x-heights (`ex`) used to align icons and pictures beside capitals (`tokens.css`).
 */
export interface FontAlignMetrics {
  /** Ascender above the baseline as a fraction of 1em (typographic when `OS/2.USE_TYPO_METRICS` is set, else hhea). */
  ascent: number;
  /** Descender below the baseline as a positive fraction of 1em. */
  descent: number;
  /** Capital letter height (`OS/2.sCapHeight`) as a fraction of 1em. */
  capHeight: number;
  /** Lowercase x-height (`OS/2.sxHeight`) as a fraction of 1em. */
  xHeight: number;
  /** Capitals' middle above the line box's middle, in `ex` (CSS `--cap-mid`). */
  capMid: number;
  /** Capitals' top above the line box's middle, in `ex` (CSS `--cap-top`). */
  capTop: number;
}

const r4 = (n: number) => {
  const v = Math.round(n * 10_000) / 10_000;
  return v === 0 ? 0 : v;
};
const r3 = (n: number) => {
  const v = Math.round(n * 1000) / 1000;
  return v === 0 ? 0 : v;
};

/** Computes `--cap-mid` and `--cap-top` (in `ex`) from a font's normalized vertical metrics (fractions of 1em). */
export function capOffsets(metrics: Pick<FontAlignMetrics, "ascent" | "descent" | "capHeight" | "xHeight">): {
  capMid: number;
  capTop: number;
} {
  const x = metrics.xHeight > 0 ? metrics.xHeight : 0.5;
  const lineMid = (metrics.ascent - metrics.descent) / 2;
  return {
    capMid: r3((metrics.capHeight / 2 - lineMid) / x),
    capTop: r3((metrics.capHeight - lineMid) / x),
  };
}

/** Builds a normalized `FontAlignMetrics` record from raw fractions of 1em. */
export function fontAlignMetrics(raw: {
  ascent: number;
  descent: number;
  capHeight: number;
  xHeight: number;
}): FontAlignMetrics {
  const ascent = r4(raw.ascent);
  const descent = r4(Math.abs(raw.descent));
  const capHeight = r4(raw.capHeight);
  const xHeight = r4(raw.xHeight);
  return { ascent, descent, capHeight, xHeight, ...capOffsets({ ascent, descent, capHeight, xHeight }) };
}

export interface CatalogFont {
  /** Lowercase words joined by "-": how files and tools name it. */
  id: string;
  /** The family's own name, as CSS and office files name it. */
  family: string;
  category: FontCategory;
  /** The weights it draws (variable families: every step their weight axis covers). */
  weights: readonly FontWeight[];
  italic: boolean;
  scripts: readonly FontScript[];
  license: "OFL-1.1" | "Apache-2.0";
  /** Vertical alignment metrics from the family's regular face (OS/2 + hhea). */
  metrics: FontAlignMetrics;
}

/**
 * The 45 families the server ships (ADR 0220 §1): SIL Open Font License 1.1 with no reserved name, Roboto Slab under
 * Apache 2.0, and Source Sans 3 (reserved name "Source"), shipped as its authors' own files. Order: by category, the
 * app's own fonts first.
 */
export const FONT_CATALOG: readonly CatalogFont[] = [
  {
    id: "source-sans-3",
    family: "Source Sans 3",
    category: "sans",
    weights: [200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.0, descent: 0.326, capHeight: 0.66, xHeight: 0.486, capMid: -0.014, capTop: 0.665 },
  },
  {
    id: "onest",
    family: "Onest",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: false,
    scripts: ["latin", "latin-ext", "cyrillic", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.97, descent: 0.305, capHeight: 707 / 1000, xHeight: 0.527, capMid: 0.04, capTop: 0.711 },
  },
  {
    id: "inter",
    family: "Inter",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.9688, descent: 0.2412, capHeight: 0.7275, xHeight: 0.5459, capMid: 0, capTop: 0.666 },
  },
  {
    id: "geist",
    family: "Geist",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.005, descent: 0.295, capHeight: 0.71, xHeight: 0.53, capMid: 0, capTop: 0.67 },
  },
  {
    id: "manrope",
    family: "Manrope",
    category: "sans",
    weights: [200, 300, 400, 500, 600, 700, 800],
    italic: false,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.066, descent: 0.3, capHeight: 0.72, xHeight: 0.54, capMid: -0.043, capTop: 0.624 },
  },
  {
    id: "dm-sans",
    family: "DM Sans",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 0.992, descent: 0.31, capHeight: 0.7, xHeight: 0.526, capMid: 0.017, capTop: 0.683 },
  },
  {
    id: "plus-jakarta-sans",
    family: "Plus Jakarta Sans",
    category: "sans",
    weights: [200, 300, 400, 500, 600, 700, 800],
    italic: true,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.038, descent: 0.222, capHeight: 0.745, xHeight: 0.536, capMid: -0.066, capTop: 0.629 },
  },
  {
    id: "outfit",
    family: "Outfit",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: false,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 1.0, descent: 0.26, capHeight: 0.676, xHeight: 0.46, capMid: -0.07, capTop: 0.665 },
  },
  {
    id: "figtree",
    family: "Figtree",
    category: "sans",
    weights: [300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 0.95, descent: 0.25, capHeight: 0.7, xHeight: 0.5, capMid: 0, capTop: 0.7 },
  },
  {
    id: "work-sans",
    family: "Work Sans",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.93, descent: 0.243, capHeight: 0.66, xHeight: 0.5, capMid: -0.027, capTop: 0.633 },
  },
  {
    id: "roboto",
    family: "Roboto",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.9277, descent: 0.2441, capHeight: 0.7109, xHeight: 0.5283, capMid: 0.026, capTop: 0.699 },
  },
  {
    id: "open-sans",
    family: "Open Sans",
    category: "sans",
    weights: [300, 400, 500, 600, 700, 800],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.0688, descent: 0.293, capHeight: 0.7139, xHeight: 0.5352, capMid: -0.058, capTop: 0.609 },
  },
  {
    id: "montserrat",
    family: "Montserrat",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.968, descent: 0.251, capHeight: 0.7, xHeight: 0.517, capMid: -0.016, capTop: 0.661 },
  },
  {
    id: "poppins",
    family: "Poppins",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 1.05, descent: 0.35, capHeight: 0.698, xHeight: 0.548, capMid: -0.002, capTop: 0.635 },
  },
  {
    id: "nunito",
    family: "Nunito",
    category: "sans",
    weights: [200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.011, descent: 0.353, capHeight: 0.705, xHeight: 0.484, capMid: 0.049, capTop: 0.777 },
  },
  {
    id: "rubik",
    family: "Rubik",
    category: "sans",
    weights: [300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic"],
    license: "OFL-1.1",
    metrics: { ascent: 0.935, descent: 0.25, capHeight: 0.7, xHeight: 0.52, capMid: 0.014, capTop: 0.687 },
  },
  {
    id: "space-grotesk",
    family: "Space Grotesk",
    category: "sans",
    weights: [300, 400, 500, 600, 700],
    italic: false,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.984, descent: 0.292, capHeight: 0.7, xHeight: 0.486, capMid: 0.008, capTop: 0.728 },
  },
  {
    id: "sora",
    family: "Sora",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800],
    italic: false,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 0.97, descent: 0.29, capHeight: 0.73, xHeight: 0.534, capMid: 0.047, capTop: 0.73 },
  },
  {
    id: "instrument-sans",
    family: "Instrument Sans",
    category: "sans",
    weights: [400, 500, 600, 700],
    italic: true,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 0.97, descent: 0.25, capHeight: 0.72, xHeight: 0.51, capMid: 0, capTop: 0.706 },
  },
  {
    id: "lexend",
    family: "Lexend",
    category: "sans",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: false,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.0, descent: 0.25, capHeight: 0.7, xHeight: 0.525, capMid: -0.048, capTop: 0.619 },
  },
  {
    id: "fraunces",
    family: "Fraunces",
    category: "serif",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.978, descent: 0.255, capHeight: 0.7, xHeight: 0.482, capMid: -0.024, capTop: 0.702 },
  },
  {
    id: "source-serif-4",
    family: "Source Serif 4",
    category: "serif",
    weights: [200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.036, descent: 0.335, capHeight: 0.67, xHeight: 0.475, capMid: -0.033, capTop: 0.673 },
  },
  {
    id: "newsreader",
    family: "Newsreader",
    category: "serif",
    weights: [200, 300, 400, 500, 600, 700, 800],
    italic: true,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.735, descent: 0.265, capHeight: 0.67, xHeight: 0.426, capMid: 0.235, capTop: 1.021 },
  },
  {
    id: "eb-garamond",
    family: "EB Garamond",
    category: "serif",
    weights: [400, 500, 600, 700, 800],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.007, descent: 0.298, capHeight: 0.65, xHeight: 0.4, capMid: -0.074, capTop: 0.739 },
  },
  {
    id: "literata",
    family: "Literata",
    category: "serif",
    weights: [200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.177, descent: 0.308, capHeight: 0.7, xHeight: 0.507, capMid: -0.167, capTop: 0.524 },
  },
  {
    id: "crimson-pro",
    family: "Crimson Pro",
    category: "serif",
    weights: [200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.8965, descent: 0.2148, capHeight: 0.5732, xHeight: 0.4199, capMid: -0.129, capTop: 0.553 },
  },
  {
    id: "instrument-serif",
    family: "Instrument Serif",
    category: "serif",
    weights: [400],
    italic: true,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 0.99, descent: 0.31, capHeight: 0.72, xHeight: 0.51, capMid: 0.039, capTop: 0.745 },
  },
  {
    id: "roboto-slab",
    family: "Roboto Slab",
    category: "serif",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: false,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "Apache-2.0",
    metrics: { ascent: 1.0479, descent: 0.271, capHeight: 0.7109, xHeight: 0.5283, capMid: -0.062, capTop: 0.61 },
  },
  {
    id: "funnel-display",
    family: "Funnel Display",
    category: "display",
    weights: [300, 400, 500, 600, 700, 800],
    italic: false,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 1.0, descent: 0.25, capHeight: 0.675, xHeight: 0.5, capMid: -0.075, capTop: 0.6 },
  },
  {
    id: "bricolage-grotesque",
    family: "Bricolage Grotesque",
    category: "display",
    weights: [200, 300, 400, 500, 600, 700, 800],
    italic: false,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.93, descent: 0.27, capHeight: 0.66, xHeight: 0.528, capMid: 0, capTop: 0.625 },
  },
  {
    id: "syne",
    family: "Syne",
    category: "display",
    weights: [400, 500, 600, 700, 800],
    italic: false,
    scripts: ["latin", "latin-ext", "greek"],
    license: "OFL-1.1",
    metrics: { ascent: 0.925, descent: 0.275, capHeight: 0.65, xHeight: 0.5, capMid: 0, capTop: 0.65 },
  },
  {
    id: "anton",
    family: "Anton",
    category: "display",
    weights: [400],
    italic: false,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.1763, descent: 0.3291, capHeight: 0.8594, xHeight: 0.7324, capMid: 0.008, capTop: 0.595 },
  },
  {
    id: "bebas-neue",
    family: "Bebas Neue",
    category: "display",
    weights: [400],
    italic: false,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 0.9, descent: 0.3, capHeight: 0.7, xHeight: 0.7, capMid: 0.071, capTop: 0.571 },
  },
  {
    id: "archivo-black",
    family: "Archivo Black",
    category: "display",
    weights: [400],
    italic: false,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 0.878, descent: 0.21, capHeight: 0.688, xHeight: 0.528, capMid: 0.019, capTop: 0.67 },
  },
  {
    id: "unbounded",
    family: "Unbounded",
    category: "display",
    weights: [200, 300, 400, 500, 600, 700, 800, 900],
    italic: false,
    scripts: ["latin", "latin-ext", "cyrillic", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 0.995, descent: 0.245, capHeight: 0.75, xHeight: 0.566, capMid: 0, capTop: 0.663 },
  },
  {
    id: "oswald",
    family: "Oswald",
    category: "display",
    weights: [200, 300, 400, 500, 600, 700],
    italic: false,
    scripts: ["latin", "latin-ext", "cyrillic", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.193, descent: 0.289, capHeight: 0.81, xHeight: 0.578, capMid: -0.081, capTop: 0.619 },
  },
  {
    id: "doto",
    family: "Doto",
    category: "display",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: false,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 0.95, descent: 0.25, capHeight: 0.7, xHeight: 0.5, capMid: 0, capTop: 0.7 },
  },
  {
    id: "jetbrains-mono",
    family: "JetBrains Mono",
    category: "mono",
    weights: [100, 200, 300, 400, 500, 600, 700, 800],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.02, descent: 0.3, capHeight: 0.73, xHeight: 0.55, capMid: 0.009, capTop: 0.673 },
  },
  {
    id: "martian-mono",
    family: "Martian Mono",
    category: "mono",
    weights: [100, 200, 300, 400, 500, 600, 700, 800],
    italic: false,
    scripts: ["latin", "latin-ext", "cyrillic"],
    license: "OFL-1.1",
    metrics: { ascent: 1.0, descent: 0.2, capHeight: 0.8, xHeight: 0.6, capMid: 0, capTop: 0.667 },
  },
  {
    id: "geist-mono",
    family: "Geist Mono",
    category: "mono",
    weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.005, descent: 0.295, capHeight: 0.71, xHeight: 0.53, capMid: 0, capTop: 0.67 },
  },
  {
    id: "fira-code",
    family: "Fira Code",
    category: "mono",
    weights: [300, 400, 500, 600, 700],
    italic: false,
    scripts: ["latin", "latin-ext", "cyrillic", "greek"],
    license: "OFL-1.1",
    metrics: { ascent: 0.99, descent: 0.322, capHeight: 0.687, xHeight: 0.525, capMid: 0.018, capTop: 0.672 },
  },
  {
    id: "space-mono",
    family: "Space Mono",
    category: "mono",
    weights: [400, 700],
    italic: true,
    scripts: ["latin", "latin-ext", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.12, descent: 0.361, capHeight: 0.7, xHeight: 0.496, capMid: -0.059, capTop: 0.646 },
  },
  {
    id: "dm-mono",
    family: "DM Mono",
    category: "mono",
    weights: [300, 400, 500],
    italic: true,
    scripts: ["latin", "latin-ext"],
    license: "OFL-1.1",
    metrics: { ascent: 0.992, descent: 0.31, capHeight: 0.7, xHeight: 0.496, capMid: 0.018, capTop: 0.724 },
  },
  {
    id: "roboto-mono",
    family: "Roboto Mono",
    category: "mono",
    weights: [100, 200, 300, 400, 500, 600, 700],
    italic: true,
    scripts: ["latin", "latin-ext", "cyrillic", "greek", "vietnamese"],
    license: "OFL-1.1",
    metrics: { ascent: 1.0479, descent: 0.271, capHeight: 0.7109, xHeight: 0.5283, capMid: -0.062, capTop: 0.61 },
  },
  {
    id: "caveat",
    family: "Caveat",
    category: "handwriting",
    weights: [400, 500, 600, 700],
    italic: false,
    scripts: ["latin", "latin-ext", "cyrillic"],
    license: "OFL-1.1",
    metrics: { ascent: 0.96, descent: 0.3, capHeight: 0.61, xHeight: 0.4, capMid: -0.062, capTop: 0.7 },
  },
];

const BY_ID = new Map(FONT_CATALOG.map((font) => [font.id, font]));
const BY_FAMILY = new Map(FONT_CATALOG.map((font) => [font.family.toLowerCase(), font]));

/** A catalog font by id, or undefined. */
export function catalogFont(id: unknown): CatalogFont | undefined {
  return typeof id === "string" ? BY_ID.get(id) : undefined;
}

/** A catalog font by its family name ("Plus Jakarta Sans") or id, ignoring case; how agents and pasted CSS name one. */
export function catalogFontNamed(name: unknown): CatalogFont | undefined {
  if (typeof name !== "string") return undefined;
  const key = name
    .trim()
    .replace(/^["']|["']$/g, "")
    .toLowerCase();
  return BY_FAMILY.get(key) ?? BY_ID.get(key) ?? BY_ID.get(key.replace(/\s+/g, "-"));
}

/** A font a file names: a catalog id, one of its own fonts or a theme role. */
export type FontRef = string;

export type FontRole = "heading" | "body";

const ASSET_REF = /^asset:([A-Za-z0-9_-]{1,64})$/;

export function isFontRole(value: unknown): value is FontRole {
  return value === "heading" || value === "body";
}

/** The asset id a `asset:<id>` ref names, or null. */
export function fontAssetOf(ref: unknown): string | null {
  return typeof ref === "string" ? (ASSET_REF.exec(ref)?.[1] ?? null) : null;
}

export function fontAssetRef(assetId: string): FontRef {
  return `asset:${assetId}`;
}

/** A ref a file may store: a catalog id, `asset:<id>` or a theme role. */
export function isFontRef(value: unknown): value is FontRef {
  return isFontRole(value) || catalogFont(value) !== undefined || fontAssetOf(value) !== null;
}

/** The weight of `font` closest to `weight` (a heavier one on a tie), so a missing weight draws the nearest. */
export function nearestWeight(font: Pick<CatalogFont, "weights">, weight: number): FontWeight {
  let best: FontWeight = font.weights[0] ?? 400;
  for (const w of font.weights) {
    if (
      Math.abs(w - weight) < Math.abs(best - weight) ||
      (Math.abs(w - weight) === Math.abs(best - weight) && w > best)
    )
      best = w;
  }
  return best;
}

/** What each category falls back to while a font loads or where it can't (CSS generic families). */
export const FONT_FALLBACK: Record<FontCategory, string> = {
  sans: "system-ui, sans-serif",
  serif: "Georgia, serif",
  display: "system-ui, sans-serif",
  mono: "ui-monospace, monospace",
  handwriting: "cursive",
};

/**
 * The family name a file's own font is drawn under (`asset:<id>` → "f-<id>"): its real name may be anything a person
 * uploaded, so it never reaches CSS or an office file as typed.
 */
export function assetFontFamily(assetId: string): string {
  return `f-${assetId}`;
}

/** A file's own fonts for its headings and its body (ADR 0220 §3): a deck's over its theme's, a document's. */
export interface FileFonts {
  heading?: FontRef;
  body?: FontRef;
}

/** A file's own fonts as stored (catalog ids or the file's fonts, never a role), or undefined when it has none. */
export function cleanFileFonts(value: unknown): FileFonts | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const out: FileFonts = {};
  if (isFontRef(v.heading) && !isFontRole(v.heading)) out.heading = v.heading;
  if (isFontRef(v.body) && !isFontRole(v.body)) out.body = v.body;
  return out.heading || out.body ? out : undefined;
}

/**
 * App-wide font preference (`ChatPrefs.font`, ADR 0220 addendum): a catalog id (`"onest"`, `"lexend"`, …),
 * `"system"` (Arial/Helvetica/Arimo/sans-serif stack, no download), or a person's own uploaded font (`"user:<uuid>"`).
 */
export type AppFont = string;

/** Default app font when `ChatPrefs.font` is absent. */
export const DEFAULT_APP_FONT = "onest";

/** System sans-serif choice: uses local Arial/Helvetica/Arimo without serving Arial. */
export const SYSTEM_APP_FONT = "system";

/** CSS `font-family` stack for `"system"` (no download). */
export const SYSTEM_FONT_STACK = "Arial, Helvetica, Arimo, sans-serif";

/** Vertical alignment metrics for `"system"` (Arial / Arimo proportions). */
export const SYSTEM_FONT_METRICS: FontAlignMetrics = fontAlignMetrics({
  ascent: 0.9053,
  descent: 0.2119,
  capHeight: 0.7158,
  xHeight: 0.5186,
});

/** Maximum number of custom app fonts a single person may keep. */
export const MAX_USER_FONTS = 10;

const USER_FONT_REF = /^user:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The user font UUID a `user:<uuid>` ref names (lowercased), or null. */
export function userFontIdOf(ref: unknown): string | null {
  return typeof ref === "string" ? (USER_FONT_REF.exec(ref)?.[1]?.toLowerCase() ?? null) : null;
}

/** Builds a `user:<uuid>` app font reference. */
export function userFontRef(fontId: string): AppFont {
  return `user:${fontId.toLowerCase()}`;
}

/**
 * The CSS / React Native family name a person's own app font is drawn under (`user:<id>` → `uf-<id>`): the uploaded
 * file's real family name is untrusted and only shown as text in the picker, never interpolated into CSS.
 */
export function userFontFamily(fontId: string): string {
  return `uf-${fontId.toLowerCase()}`;
}

/** Whether `value` is a syntactically valid app font choice: a catalog id, `"system"`, or `user:<uuid>`. */
export function isAppFont(value: unknown): value is AppFont {
  return value === SYSTEM_APP_FONT || catalogFont(value) !== undefined || userFontIdOf(value) !== null;
}
