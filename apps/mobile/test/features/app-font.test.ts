import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { UserFont } from "@agenteschat/client";
import { userFontFamily } from "@agenteschat/client/lib/chat-look";
import { catalogFont } from "@agenteschat/live";
import {
  appFontDisplayName,
  filterAppFonts,
  fontMimeForName,
  isSupportedFontFile,
  pickAndUploadFont,
} from "../../src/features/me/app-font-logic";
import {
  catalogAppFaceKey,
  loadCatalogAppFont,
  loadUserAppFont,
  parseFontWeight,
  resetAppFontCache,
  resolveAppFontFace,
} from "../../src/ui/app-font-loaders";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../", path), "utf8");

const USER_FONT_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CUSTOM_FONT: UserFont = {
  id: USER_FONT_ID,
  ref: `user:${USER_FONT_ID}`,
  cssFamily: `uf-${USER_FONT_ID}`,
  family: "Brand Display",
  style: "Regular",
  weight: 400,
  weightRange: null,
  italic: false,
  format: "woff",
  size: 16_384,
  embedding: "installable",
  metrics: { ascent: 0.96, descent: 0.24, capHeight: 0.72, xHeight: 0.5, capMid: 0.02, capTop: 0.72 },
  cssUrl: `/api/app/me/fonts/${USER_FONT_ID}.css`,
  fileUrl: `/api/app/me/fonts/${USER_FONT_ID}/file`,
  staticUrl: `/api/app/me/fonts/${USER_FONT_ID}/static.json`,
  createdAt: "2026-11-28T12:00:00.000Z",
};

afterEach(() => {
  resetAppFontCache();
});

describe("mobile app font labels and filtering", () => {
  test("resolves display name for Onest, System, catalog fonts, and custom fonts", () => {
    const labels = { system: "Sistema / Arial", customFont: "Fonte própria" };
    expect(appFontDisplayName(undefined, [], labels)).toBe("Onest");
    expect(appFontDisplayName("onest", [], labels)).toBe("Onest");
    expect(appFontDisplayName("system", [], labels)).toBe("Sistema / Arial");
    expect(appFontDisplayName("lexend", [], labels)).toBe("Lexend");
    expect(appFontDisplayName(CUSTOM_FONT.ref, [CUSTOM_FONT], labels)).toBe("Brand Display");
    expect(appFontDisplayName(CUSTOM_FONT.ref, [], labels)).toBe("Fonte própria");
  });

  test("filters catalog, quick picks, and custom fonts by search query and category", () => {
    const labels = {
      defaultTag: "Padrão",
      system: "Sistema / Arial",
      categoryLabel: (c: string) => c,
    };
    const lexendSearch = filterAppFonts("Lexend", "all", [CUSTOM_FONT], labels);
    expect(lexendSearch.showOnest).toBe(false);
    expect(lexendSearch.showSystem).toBe(false);
    expect(lexendSearch.userFonts).toHaveLength(0);
    expect(lexendSearch.catalog.map((f) => f.id)).toEqual(["lexend"]);

    const monoFilter = filterAppFonts("", "mono", [CUSTOM_FONT], labels);
    expect(monoFilter.showOnest).toBe(false);
    expect(monoFilter.showSystem).toBe(false);
    expect(monoFilter.userFonts).toHaveLength(0);
    expect(monoFilter.catalog.length).toBeGreaterThan(0);
    expect(monoFilter.catalog.every((f) => f.category === "mono")).toBe(true);

    const customSearch = filterAppFonts("Brand", "all", [CUSTOM_FONT], labels);
    expect(customSearch.userFonts.map((f) => f.id)).toEqual([USER_FONT_ID]);
  });

  test("validates font extensions and MIME types", () => {
    expect(isSupportedFontFile("MyFont.ttf")).toBe(true);
    expect(isSupportedFontFile("MyFont.OTF")).toBe(true);
    expect(isSupportedFontFile("MyFont.woff")).toBe(true);
    expect(isSupportedFontFile("MyFont.woff2")).toBe(false);
    expect(isSupportedFontFile("image.png")).toBe(false);
    expect(fontMimeForName("A.ttf")).toBe("font/ttf");
    expect(fontMimeForName("A.otf")).toBe("font/otf");
    expect(fontMimeForName("A.woff")).toBe("font/woff");
  });
});

describe("mobile app font loading and face resolution", () => {
  test("system and undefined return null without overrides", () => {
    expect(resolveAppFontFace(undefined, "400", false)).toBeNull();
    expect(resolveAppFontFace("system", "600", false)).toBeNull();
  });

  test("maps weights cleanly and loads catalog fonts from /api/fonts/<id>/static.json", async () => {
    expect(parseFontWeight(undefined)).toBe(400);
    expect(parseFontWeight("bold")).toBe(700);
    expect(parseFontWeight("600")).toBe(600);
    const inter = catalogFont("inter");
    expect(inter).toBeDefined();
    if (inter) {
      expect(catalogAppFaceKey(inter, "600", false)).toEqual({ key: "600", name: "af-inter-600" });
      expect(catalogAppFaceKey(inter, "400", true)).toEqual({ key: "400i", name: "af-inter-400i" });
    }

    const loadedMaps: Record<string, { uri: string }>[] = [];
    const requests: string[] = [];
    await loadCatalogAppFont("https://chat.example.com", "lexend", {
      fetchFn: (async (url: string | URL | Request) => {
        requests.push(String(url));
        return new Response(
          JSON.stringify({
            files: {
              "400": "/api/fonts/v/1/lexend/Lexend-400.ttf",
              "600": "/api/fonts/v/1/lexend/Lexend-600.ttf",
              "700": "/api/fonts/v/1/lexend/Lexend-700.ttf",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch,
      loadAsync: async (map) => {
        loadedMaps.push(map);
      },
    });

    expect(requests).toEqual(["https://chat.example.com/api/fonts/lexend/static.json"]);
    expect(loadedMaps).toEqual([
      {
        "af-lexend-400": { uri: "https://chat.example.com/api/fonts/v/1/lexend/Lexend-400.ttf" },
        "af-lexend-600": { uri: "https://chat.example.com/api/fonts/v/1/lexend/Lexend-600.ttf" },
        "af-lexend-700": { uri: "https://chat.example.com/api/fonts/v/1/lexend/Lexend-700.ttf" },
      },
    ]);
    expect(resolveAppFontFace("lexend", "600", false)).toEqual({
      fontFamily: "af-lexend-600",
      fontWeight: "normal",
      fontStyle: "normal",
    });
    // Regular fallback when 500 wasn't in manifest.
    expect(resolveAppFontFace("lexend", "500", false)).toEqual({
      fontFamily: "af-lexend-400",
      fontWeight: "normal",
      fontStyle: "normal",
    });
  });

  test("downloads authenticated user font into cache once and reuses cached file", async () => {
    const written = new Map<string, Uint8Array>();
    const fetchCalls: { url: string; headers: HeadersInit | undefined }[] = [];
    const loadedMaps: Record<string, { uri: string }>[] = [];

    const deps = {
      staticInfo: async (id: string) => ({
        files: { "400": `/api/app/me/fonts/${id}/file?format=sfnt` },
        format: "woff" as const,
        cssFamily: userFontFamily(id),
      }),
      readCookie: async () => "session=abc123",
      authHeaders: (cookie: string) => ({ "X-Agentes-Client": "mobile", Cookie: cookie }),
      fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
        fetchCalls.push({ url: String(url), headers: init?.headers });
        return new Response(new Uint8Array([0, 1, 0, 0, 9, 8, 7]), { status: 200 });
      }) as unknown as typeof fetch,
      loadAsync: async (map: Record<string, { uri: string }>) => {
        loadedMaps.push(map);
      },
      cacheFile: (fontId: string, ext: "ttf" | "otf") => {
        const uri = `file:///cache/app-fonts/${fontId}.${ext}`;
        return {
          uri,
          get exists() {
            return written.has(uri);
          },
          write(bytes: Uint8Array) {
            written.set(uri, bytes);
          },
        };
      },
    };

    await loadUserAppFont("https://chat.example.com", "place-1", USER_FONT_ID, deps);
    expect(fetchCalls).toEqual([
      {
        url: `https://chat.example.com/api/app/me/fonts/${USER_FONT_ID}/file?format=sfnt`,
        headers: { "X-Agentes-Client": "mobile", Cookie: "session=abc123" },
      },
    ]);
    expect(written.get(`file:///cache/app-fonts/${USER_FONT_ID}.ttf`)).toEqual(new Uint8Array([0, 1, 0, 0, 9, 8, 7]));
    expect(loadedMaps).toEqual([
      { [userFontFamily(USER_FONT_ID)]: { uri: `file:///cache/app-fonts/${USER_FONT_ID}.ttf` } },
    ]);
    expect(resolveAppFontFace(`user:${USER_FONT_ID}`, "700", true)).toEqual({
      fontFamily: userFontFamily(USER_FONT_ID),
      fontWeight: "normal",
      fontStyle: "normal",
    });

    // Reset in-memory loaded set, keep disk cache -> second load skips network fetch.
    resetAppFontCache();
    await loadUserAppFont("https://chat.example.com", "place-1", USER_FONT_ID, deps);
    expect(fetchCalls).toHaveLength(1);
    expect(loadedMaps).toHaveLength(2);
  });

  test("loadCatalogAppFont retries cleanly after HTTP 500, network rejection, or loadAsync failure", async () => {
    let attempt = 0;
    const loadedMaps: Record<string, { uri: string }>[] = [];
    const fetchFn = (async () => {
      attempt += 1;
      if (attempt === 1) return new Response("error", { status: 500 });
      if (attempt === 2) throw new Error("network down");
      return new Response(
        JSON.stringify({
          files: {
            "400": "/api/fonts/v/1/inter/Inter-400.ttf",
            "600": "/api/fonts/v/1/inter/Inter-600.ttf",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    let loadAttempts = 0;
    const loadAsync = async (map: Record<string, { uri: string }>) => {
      loadAttempts += 1;
      if (loadAttempts === 1) throw new Error("decode failed");
      loadedMaps.push(map);
    };

    // Attempt 1: HTTP 500 -> does not cache failure.
    await loadCatalogAppFont("https://chat.example.com", "inter", { fetchFn, loadAsync });
    expect(resolveAppFontFace("inter", "600", false)).toBeNull();

    // Attempt 2: fetch rejects -> does not cache failure.
    await loadCatalogAppFont("https://chat.example.com", "inter", { fetchFn, loadAsync });
    expect(resolveAppFontFace("inter", "600", false)).toBeNull();

    // Attempt 3: static.json succeeds, loadAsync throws -> does not poison catalogJobs.
    await loadCatalogAppFont("https://chat.example.com", "inter", { fetchFn, loadAsync });
    expect(resolveAppFontFace("inter", "600", false)).toBeNull();

    // Attempt 4: succeeds and registers 400 + 600 (mention/semibold) faces.
    await loadCatalogAppFont("https://chat.example.com", "inter", { fetchFn, loadAsync });
    expect(loadedMaps).toHaveLength(1);
    expect(resolveAppFontFace("inter", "600", false)).toEqual({
      fontFamily: "af-inter-600",
      fontWeight: "normal",
      fontStyle: "normal",
    });
  });

  test("loadUserAppFont retries cleanly after staticInfo error, HTTP 500, empty bytes, or network reject", async () => {
    let infoAttempt = 0;
    let fetchAttempt = 0;
    const written = new Map<string, Uint8Array>();
    const loadedMaps: Record<string, { uri: string }>[] = [];

    const deps = {
      staticInfo: async (id: string) => {
        infoAttempt += 1;
        if (infoAttempt === 1) throw new Error("temporary 503");
        return {
          files: infoAttempt === 2 ? {} : { "400": `/api/app/me/fonts/${id}/file` },
          format: "ttf" as const,
          cssFamily: userFontFamily(id),
        };
      },
      readCookie: async () => "session=xyz",
      authHeaders: (cookie: string) => ({ "X-Agentes-Client": "mobile", Cookie: cookie }),
      fetchFn: (async () => {
        fetchAttempt += 1;
        if (fetchAttempt === 1) return new Response("fail", { status: 500 });
        if (fetchAttempt === 2) throw new Error("socket reset");
        if (fetchAttempt === 3) return new Response(new Uint8Array([]), { status: 200 });
        return new Response(new Uint8Array([0, 1, 0, 0, 5]), { status: 200 });
      }) as unknown as typeof fetch,
      loadAsync: async (map: Record<string, { uri: string }>) => {
        loadedMaps.push(map);
      },
      cacheFile: (fontId: string, ext: "ttf" | "otf") => {
        const uri = `file:///cache/app-fonts/${fontId}.${ext}`;
        return {
          uri,
          get exists() {
            return written.has(uri);
          },
          write(bytes: Uint8Array) {
            written.set(uri, bytes);
          },
        };
      },
    };

    // Attempt 1: staticInfo throws; Attempt 2: empty files; Attempt 3: HTTP 500; Attempt 4: fetch throws; Attempt 5: empty bytes.
    for (let i = 0; i < 5; i++) {
      await loadUserAppFont("https://chat.example.com", "place-retry", USER_FONT_ID, deps);
      expect(resolveAppFontFace(`user:${USER_FONT_ID}`, "400", false)).toBeNull();
    }

    // Attempt 6: succeeds.
    await loadUserAppFont("https://chat.example.com", "place-retry", USER_FONT_ID, deps);
    expect(loadedMaps).toHaveLength(1);
    expect(resolveAppFontFace(`user:${USER_FONT_ID}`, "600", false)).toEqual({
      fontFamily: userFontFamily(USER_FONT_ID),
      fontWeight: "normal",
      fontStyle: "normal",
    });
  });

  test("pickAndUploadFont catches DocumentPicker rejections, ignores cancels, and validates files", async () => {
    const errors: unknown[] = [];
    const validations: string[] = [];
    const uploaded: string[] = [];

    // Picker rejects -> caught cleanly, no unhandled rejection.
    await pickAndUploadFont({
      pickDocument: async () => {
        throw new Error("picker unavailable");
      },
      upload: async () => ({ id: "1" }),
      onUploaded: () => uploaded.push("should-not"),
      onValidationError: (r) => validations.push(r),
      onError: (e) => errors.push(e),
    });
    expect(errors).toHaveLength(1);
    expect(uploaded).toHaveLength(0);

    // Picker canceled -> silent return, no error.
    await pickAndUploadFont({
      pickDocument: async () => ({ canceled: true, assets: null }),
      upload: async () => ({ id: "1" }),
      onUploaded: () => uploaded.push("should-not"),
      onValidationError: (r) => validations.push(r),
      onError: (e) => errors.push(e),
    });
    expect(errors).toHaveLength(1);
    expect(validations).toHaveLength(0);

    // Unsupported extension -> validation error without upload.
    await pickAndUploadFont({
      pickDocument: async () => ({
        canceled: false,
        assets: [{ uri: "file:///a.woff2", name: "a.woff2", size: 100 }],
      }),
      upload: async () => ({ id: "1" }),
      onUploaded: () => uploaded.push("should-not"),
      onValidationError: (r) => validations.push(r),
      onError: (e) => errors.push(e),
    });
    expect(validations).toEqual(["notFont"]);

    // Valid font -> uploads and notifies.
    await pickAndUploadFont({
      pickDocument: async () => ({
        canceled: false,
        assets: [{ uri: "file:///Brand.ttf", name: "Brand.ttf", size: 1024 }],
      }),
      upload: async (file) => {
        expect(file.type).toBe("font/ttf");
        return { id: "font-1" };
      },
      onUploaded: (f) => uploaded.push(f.id),
      onValidationError: (r) => validations.push(r),
      onError: (e) => errors.push(e),
    });
    expect(uploaded).toEqual(["font-1"]);
  });
});

describe("mobile wiring", () => {
  test("providers, Text, MentionText/inline refs, ChatLookPage, route, uploadPart, and settings search are wired cleanly", () => {
    expect(src("src/providers/AppProviders.tsx")).toContain("<AppFontProvider font={org?.chatPrefs?.font}>");
    expect(src("src/ui/Text.tsx")).toContain("appFont && own?.fontFamily == null");
    const spans = src("src/features/chat/MessageSpans.tsx");
    expect(spans).toContain('appFont?.face("600", false) ?? styles.bold');
    expect(spans).toContain('appFont?.face("400", false)');
    for (const file of [
      "FileRefText.tsx",
      "IdRefText.tsx",
      "MessageRefText.tsx",
      "ChannelRefText.tsx",
      "LinkPillText.tsx",
    ]) {
      expect(src(`src/features/chat/${file}`)).toContain("useAppFont()?.face(");
    }
    expect(src("src/features/me/ChatLookPage.tsx")).toContain('router.push("/me/app-font" as never)');
    expect(src("src/features/me/AppFontPage.tsx")).toContain("pickAndUploadFont({");
    expect(src("src/features/me/AppFontPage.tsx")).toContain("uploadPart(file)");
    expect(src("app/(app)/(main)/me/app-font.tsx")).toContain("<AppFontPage />");
    expect(src("src/features/settings/settings-search.ts")).toContain('href: "/me/app-font"');
  });
});
