import type { UserFont } from "@agenteschat/client";
import { type AppFont, DEFAULT_APP_FONT, SYSTEM_APP_FONT, userFontIdOf } from "@agenteschat/client/lib/chat-look";
import { type CatalogFont, catalogFont, FONT_CATALOG, type FontCategory } from "@agenteschat/live";

export const MOBILE_FONT_MAX_MB = 10;
export const MOBILE_FONT_MAX_BYTES = MOBILE_FONT_MAX_MB * 1024 * 1024;
const FONT_EXT = /\.(ttf|otf|woff)$/i;

export type AppFontCategoryFilter = "all" | FontCategory;

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** Whether a file name has a supported font extension (`.ttf`, `.otf`, `.woff`). */
export function isSupportedFontFile(name: string): boolean {
  return FONT_EXT.test(name.trim());
}

/** MIME type matching a font file's extension. */
export function fontMimeForName(name: string): string {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith(".otf")) return "font/otf";
  if (lower.endsWith(".woff")) return "font/woff";
  return "font/ttf";
}

/** Human-readable name for the active app font preference. */
export function appFontDisplayName(
  font: AppFont | undefined,
  userFonts: readonly UserFont[] | undefined,
  labels: { system: string; customFont: string },
): string {
  const chosen = font ?? DEFAULT_APP_FONT;
  if (chosen === SYSTEM_APP_FONT) return labels.system;
  const userId = userFontIdOf(chosen);
  if (userId) {
    const custom = userFonts?.find((f) => f.id.toLowerCase() === userId);
    return custom ? custom.family : labels.customFont;
  }
  return catalogFont(chosen)?.family ?? catalogFont(DEFAULT_APP_FONT)?.family ?? "Onest";
}

export interface FilteredAppFonts {
  showOnest: boolean;
  showSystem: boolean;
  userFonts: UserFont[];
  catalog: CatalogFont[];
}

/** Filters quick picks, custom user fonts, and the 45-family catalog by search query and category. */
export function filterAppFonts(
  query: string,
  category: AppFontCategoryFilter,
  userFonts: readonly UserFont[],
  labels: {
    defaultTag: string;
    system: string;
    categoryLabel: (cat: FontCategory) => string;
  },
): FilteredAppFonts {
  const q = fold(query.trim());
  const matches = (terms: string[]) => !q || terms.some((term) => fold(term).includes(q));
  const showQuick = category === "all" || category === "sans";
  const onest = catalogFont(DEFAULT_APP_FONT);
  const showOnest = showQuick && matches([onest?.family ?? "Onest", DEFAULT_APP_FONT, labels.defaultTag]);
  const showSystem = showQuick && matches([labels.system, SYSTEM_APP_FONT, "Arial", "Helvetica"]);
  const filteredUser = category === "all" ? userFonts.filter((f) => matches([f.family, f.format, f.style])) : [];
  const filteredCatalog = FONT_CATALOG.filter(
    (f) =>
      f.id !== DEFAULT_APP_FONT &&
      (category === "all" || f.category === category) &&
      matches([f.family, f.id, labels.categoryLabel(f.category)]),
  );
  return {
    showOnest,
    showSystem,
    userFonts: filteredUser,
    catalog: filteredCatalog,
  };
}

export interface PickedFontAsset {
  uri: string;
  name: string;
  size?: number | null;
  mimeType?: string | null;
}

export interface PickFontDeps<TFont> {
  pickDocument: () => Promise<{ canceled: boolean; assets: PickedFontAsset[] | null }>;
  upload: (file: { uri: string; name: string; type: string }) => Promise<TFont>;
  onUploaded: (font: TFont) => void;
  onValidationError: (reason: "notFont" | "tooLarge") => void;
  onError: (err: unknown) => void;
}

/** Picks a font file via the document picker, validates it, uploads it, and reports errors safely. */
export async function pickAndUploadFont<TFont>(deps: PickFontDeps<TFont>): Promise<void> {
  try {
    const res = await deps.pickDocument();
    const asset = res.canceled ? null : res.assets?.[0];
    if (!asset) return;
    if (!isSupportedFontFile(asset.name)) {
      deps.onValidationError("notFont");
      return;
    }
    if (asset.size != null && asset.size > MOBILE_FONT_MAX_BYTES) {
      deps.onValidationError("tooLarge");
      return;
    }
    const font = await deps.upload({
      uri: asset.uri,
      name: asset.name,
      type: asset.mimeType || fontMimeForName(asset.name),
    });
    deps.onUploaded(font);
  } catch (e) {
    deps.onError(e);
  }
}
