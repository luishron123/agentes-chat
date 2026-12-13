import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

/** Where index.html's inline script takes each language's file: empty in development, where it preloads nothing. */
export const LOCALE_FILES = "/* LOCALE_FILES */ {}";

/** The language a bundled module is the file of: `packages/i18n/src/en.ts`, `pt-BR.ts` or `locales/<code>.json`. */
export function localeOfModule(id: string): string | null {
  const m = /\/packages\/i18n\/src\/(?:locales\/([\w-]+)\.json|(en|pt-BR)\.ts)$/.exec(id.replaceAll("\\", "/"));
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/**
 * The person's language file loads with the app instead of after it: the built index.html gets each language's file,
 * and its inline script preloads the one it picks, as `savedLocale()` does (src/i18n/index.ts).
 */
export function preloadLocale(): Plugin {
  let base = "/";
  return {
    name: "agentes:preload-locale",
    apply: "build",
    // The JSON plugin has already run. Keep a normal default export with its original file name for the preloader.
    enforce: "post",
    transform(_code, id) {
      if (!id.endsWith(".json") || !localeOfModule(id)) return;
      return { code: packedLocale(readFileSync(id, "utf8")), map: null };
    },
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const files: Record<string, string> = {};
        for (const out of Object.values(ctx.bundle ?? {})) {
          const code = out.type === "chunk" && out.facadeModuleId ? localeOfModule(out.facadeModuleId) : null;
          if (code) files[code] = base + out.fileName;
        }
        return html.replace(LOCALE_FILES, JSON.stringify(files));
      },
    },
  };
}

/**
 * Repeated English keys compress better together, especially when the text uses another alphabet. Keep each
 * dictionary in one download. Both stringify and parse visit the string leaves in property order, including
 * array indexes. A null is unambiguous here because a dictionary has only text leaves.
 */
export function packedLocale(raw: string) {
  const values: string[] = [];
  const shape = JSON.stringify(JSON.parse(raw), (_key, entry) => {
    if (typeof entry === "string") {
      values.push(entry);
      return null;
    }
    if (!entry || typeof entry !== "object") throw new Error("Expected a dictionary with string leaves");
    return entry;
  });
  return `const values=${JSON.stringify(values)};let i=0;export default JSON.parse(${JSON.stringify(shape)},(_,v)=>v===null?values[i++]:v);`;
}
