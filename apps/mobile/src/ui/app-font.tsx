import { useApi } from "@agenteschat/client";
import { type AppFont, SYSTEM_APP_FONT, userFontIdOf } from "@agenteschat/client/lib/chat-look";
import { catalogFont } from "@agenteschat/live";
import { Directory, File, Paths } from "expo-file-system";
import * as Font from "expo-font";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import type { TextStyle } from "react-native";
import { appHeaders, readCookie } from "@/lib/auth";
import { usePlace, useServer } from "@/lib/server";
import { loadCatalogAppFont, loadUserAppFont, resolveAppFontFace, subscribeAppFonts } from "./app-font-loaders";

export {
  catalogAppFaceKey,
  loadCatalogAppFont,
  loadUserAppFont,
  parseFontWeight,
  resetAppFontCache,
  resolveAppFontFace,
} from "./app-font-loaders";

/**
 * App-wide typeface loader & provider for React Native (ADR 0220 addendum):
 * - `undefined`, `"system"`, or outside provider -> `null` (keeps the native system font unchanged).
 * - Catalog id (`"onest"`, `"lexend"`, …) -> fetches `/api/fonts/<id>/static.json` and loads static weights via
 *   `expo-font` under `af-<id>-<weight>[i]`.
 * - `"user:<uuid>"` -> calls `api.userFonts.staticInfo(fontId)`, downloads bytes with the session cookie into
 *   `Paths.cache/app-fonts/<id>.<ext>` (reusing cached bytes when present), and registers `uf-<id>`.
 */

export interface AppFontResolver {
  font: AppFont;
  face: (weight?: TextStyle["fontWeight"], italic?: boolean) => TextStyle | null;
}

const AppFontContext = createContext<AppFontResolver | null>(null);

function cacheFileForUserFont(fontId: string, ext: "ttf" | "otf") {
  const dir = new Directory(Paths.cache, "app-fonts");
  const file = new File(dir, `${fontId}.${ext}`);
  return {
    get uri() {
      return file.uri;
    },
    get exists() {
      return file.exists;
    },
    write(bytes: Uint8Array) {
      if (!dir.exists) dir.create({ intermediates: true });
      file.write(bytes);
    },
  };
}

/** Provides the person's active app-wide font choice across React Native `Text` components. */
export function AppFontProvider({ font, children }: { font: AppFont | undefined; children: ReactNode }) {
  const server = useServer();
  const place = usePlace();
  const api = useApi();
  const [version, bump] = useState(0);

  useEffect(() => {
    if (!font || font === SYSTEM_APP_FONT || !server) return;
    let alive = true;
    const unsubscribe = subscribeAppFonts(() => {
      if (alive) bump((n) => n + 1);
    });
    const userId = userFontIdOf(font);
    if (userId) {
      void loadUserAppFont(server, place, userId, {
        staticInfo: (id) => api.userFonts.staticInfo(id),
        readCookie,
        authHeaders: appHeaders,
        loadAsync: Font.loadAsync,
        cacheFile: cacheFileForUserFont,
      });
    } else if (catalogFont(font)) {
      void loadCatalogAppFont(server, font, { loadAsync: Font.loadAsync });
    }
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [font, server, place, api]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` bumps when async font faces finish loading
  const value = useMemo<AppFontResolver | null>(() => {
    if (!font || font === SYSTEM_APP_FONT) return null;
    return {
      font,
      face: (weight, italic) => resolveAppFontFace(font, weight, italic),
    };
  }, [font, version]);

  return <AppFontContext.Provider value={value}>{children}</AppFontContext.Provider>;
}

/** Returns the active app font resolver, or `null` when using the native system font or outside the provider. */
export const useAppFont = (): AppFontResolver | null => useContext(AppFontContext);
