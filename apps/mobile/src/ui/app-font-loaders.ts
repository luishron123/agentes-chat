import { type AppFont, SYSTEM_APP_FONT, userFontFamily, userFontIdOf } from "@agenteschat/client/lib/chat-look";
import { type CatalogFont, catalogFont, nearestWeight } from "@agenteschat/live";
import type { TextStyle } from "react-native";

/**
 * Pure font face resolution and async loader orchestration for React Native (ADR 0220 addendum).
 * Kept free of native runtime imports so unit tests exercise loading, caching and weight mapping directly.
 */

const PREFERRED_KEYS = ["400", "500", "600", "700", "400i", "700i"] as const;

export const loadedAppFaces = new Set<string>();
export const loadedUserAppFonts = new Set<string>();
const catalogStatics = new Map<string, Promise<Record<string, string> | null>>();
const catalogJobs = new Map<string, Promise<void>>();
const userJobs = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

export function subscribeAppFonts(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyLoaded(): void {
  for (const fn of listeners) fn();
}

/** Normalizes React Native `fontWeight` into a numeric weight (100–900). */
export function parseFontWeight(weight?: TextStyle["fontWeight"]): number {
  if (weight === "bold") return 700;
  if (weight === "normal" || weight == null) return 400;
  const parsed = typeof weight === "number" ? weight : Number.parseInt(weight, 10);
  if (!Number.isFinite(parsed)) return 400;
  return Math.min(900, Math.max(100, Math.round(parsed / 100) * 100));
}

/** Registered React Native face name for a catalog family at a weight and slant. */
export function catalogAppFaceKey(
  catalog: CatalogFont,
  weight?: TextStyle["fontWeight"],
  italic?: boolean,
): { key: string; name: string } {
  const w = nearestWeight(catalog, parseFontWeight(weight));
  const slant = Boolean(italic && catalog.italic);
  const key = `${w}${slant ? "i" : ""}`;
  return { key, name: `af-${catalog.id}-${key}` };
}

/** Resolves the `TextStyle` override (`fontFamily`, `fontWeight: "normal"`, `fontStyle: "normal"`) if loaded. */
export function resolveAppFontFace(
  font: AppFont | undefined,
  weight?: TextStyle["fontWeight"],
  italic?: boolean,
  loaded: { faces: ReadonlySet<string>; users: ReadonlySet<string> } = {
    faces: loadedAppFaces,
    users: loadedUserAppFonts,
  },
): TextStyle | null {
  if (!font || font === SYSTEM_APP_FONT) return null;
  const userId = userFontIdOf(font);
  if (userId) {
    if (!loaded.users.has(userId)) return null;
    return { fontFamily: userFontFamily(userId), fontWeight: "normal", fontStyle: "normal" };
  }
  const entry = catalogFont(font);
  if (!entry) return null;
  const { name } = catalogAppFaceKey(entry, weight, italic);
  if (loaded.faces.has(name)) return { fontFamily: name, fontWeight: "normal", fontStyle: "normal" };
  const regular = `af-${entry.id}-400`;
  if (loaded.faces.has(regular)) return { fontFamily: regular, fontWeight: "normal", fontStyle: "normal" };
  return null;
}

export interface CatalogLoaderDeps {
  fetchFn?: typeof fetch;
  loadAsync: (map: Record<string, { uri: string }>) => Promise<void>;
}

/** Fetches static font manifest for a catalog font and loads its faces via `loadAsync`. */
export async function loadCatalogAppFont(server: string, catalogId: string, deps: CatalogLoaderDeps): Promise<void> {
  const entry = catalogFont(catalogId);
  if (!entry || !server) return;
  const fetchFn = deps.fetchFn ?? fetch;
  const cacheKey = `${server}::${entry.id}`;

  let job = catalogJobs.get(cacheKey);
  if (!job) {
    job = (async () => {
      let succeeded = false;
      try {
        let filesPromise = catalogStatics.get(cacheKey);
        if (!filesPromise) {
          filesPromise = fetchFn(`${server}/api/fonts/${entry.id}/static.json`)
            .then((r) => (r.ok ? (r.json() as Promise<{ files?: Record<string, string> }>) : null))
            .then((body) => body?.files ?? null);
          catalogStatics.set(cacheKey, filesPromise);
        }
        const files = await filesPromise;
        if (!files) return;

        const pickedKeys = PREFERRED_KEYS.filter((k) => Boolean(files[k]));
        const keys = pickedKeys.length > 0 ? pickedKeys : Object.keys(files);
        const map: Record<string, { uri: string }> = {};
        let hasValidPath = false;
        for (const k of keys) {
          const path = files[k];
          if (!path) continue;
          hasValidPath = true;
          const name = `af-${entry.id}-${k}`;
          if (!loadedAppFaces.has(name)) {
            map[name] = { uri: `${server}${path}` };
          }
        }
        if (!hasValidPath) return;
        const names = Object.keys(map);
        if (names.length > 0) {
          await deps.loadAsync(map);
          for (const name of names) loadedAppFaces.add(name);
          notifyLoaded();
        }
        succeeded = true;
      } catch {
        // Transient fetch/decode errors must not poison future retries.
      } finally {
        if (!succeeded) {
          catalogStatics.delete(cacheKey);
          catalogJobs.delete(cacheKey);
        }
      }
    })();
    catalogJobs.set(cacheKey, job);
  }
  await job;
}

export interface UserFontLoaderDeps {
  staticInfo: (
    fontId: string,
  ) => Promise<{ files: Record<string, string>; format: "ttf" | "otf" | "woff"; cssFamily: string }>;
  readCookie: (place: string) => Promise<string>;
  authHeaders: (cookie: string) => Record<string, string>;
  fetchFn?: typeof fetch;
  loadAsync: (map: Record<string, { uri: string }>) => Promise<void>;
  cacheFile: (
    fontId: string,
    ext: "ttf" | "otf",
  ) => {
    uri: string;
    exists: boolean;
    write: (bytes: Uint8Array) => void;
  };
}

/** Downloads an authenticated custom user font into cache (if needed) and registers it via `loadAsync`. */
export async function loadUserAppFont(
  server: string,
  place: string,
  fontId: string,
  deps: UserFontLoaderDeps,
): Promise<void> {
  const id = fontId.toLowerCase();
  if (!server || loadedUserAppFonts.has(id)) return;
  const cacheKey = `${place}::${id}`;
  let job = userJobs.get(cacheKey);
  if (!job) {
    job = (async () => {
      let succeeded = false;
      try {
        const info = await deps.staticInfo(id);
        const filePath = info.files["400"] ?? Object.values(info.files)[0];
        if (!filePath) return;
        const ext: "ttf" | "otf" = info.format === "otf" ? "otf" : "ttf";
        const file = deps.cacheFile(id, ext);
        if (!file.exists) {
          const cookie = await deps.readCookie(place);
          const res = await (deps.fetchFn ?? fetch)(`${server}${filePath}`, {
            headers: deps.authHeaders(cookie),
          });
          if (!res.ok) return;
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.byteLength === 0) return;
          file.write(bytes);
        }
        const family = info.cssFamily || userFontFamily(id);
        await deps.loadAsync({ [family]: { uri: file.uri } });
        loadedUserAppFonts.add(id);
        notifyLoaded();
        succeeded = true;
      } catch {
        // Transient network/auth/font-load errors must not poison future retries.
      } finally {
        if (!succeeded) userJobs.delete(cacheKey);
      }
    })();
    userJobs.set(cacheKey, job);
  }
  await job;
}

/** Clears internal caches (for unit tests). */
export function resetAppFontCache(): void {
  loadedAppFaces.clear();
  loadedUserAppFonts.clear();
  catalogStatics.clear();
  catalogJobs.clear();
  userJobs.clear();
}
