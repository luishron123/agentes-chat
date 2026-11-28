import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { catalogFont, MAX_USER_FONTS } from "@agenteschat/live";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["ok"] }), env: { ALLOW_SIGNUP: "true" } });
});
afterEach(() => t.close());

const ONEST = new Uint8Array(
  readFileSync(new URL("../../../packages/engine/assets/fonts/Onest-Regular.ttf", import.meta.url)),
);
const ONEST_BOLD = new Uint8Array(
  readFileSync(new URL("../../../packages/engine/assets/fonts/Onest-Bold.ttf", import.meta.url)),
);
const MARTIAN = new Uint8Array(
  readFileSync(new URL("../../../packages/engine/assets/fonts/MartianMono-Regular.ttf", import.meta.url)),
);

/** Makes a distinct valid TTF copy by tweaking an unused trailing byte so its SHA-256 differs. */
function variantTtf(base: Uint8Array, tag: number): Uint8Array {
  const out = new Uint8Array(base.length + 4);
  out.set(base, 0);
  out[base.length] = tag & 0xff;
  out[base.length + 1] = (tag >> 8) & 0xff;
  return out;
}

/** Wraps a valid TTF into a WOFF 1.0 container. */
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
  for (const tbl of tables) total += (tbl.comp.length + 3) & ~3;
  const out = new Uint8Array(total);
  const outView = new DataView(out.buffer);
  out.set([0x77, 0x4f, 0x46, 0x46], 0);
  outView.setUint32(4, flavor);
  outView.setUint32(8, total);
  outView.setUint16(12, numTables);
  outView.setUint32(16, sfnt.length);
  let at = headerLen;
  tables.forEach((tbl, i) => {
    const rec = 44 + i * 20;
    out.set(tbl.tag, rec);
    outView.setUint32(rec + 4, at);
    outView.setUint32(rec + 8, tbl.comp.length);
    outView.setUint32(rec + 12, tbl.orig.length);
    outView.setUint32(rec + 16, tbl.checksum);
    out.set(tbl.comp, at);
    at += (tbl.comp.length + 3) & ~3;
  });
  return out;
}

const formUpload = (bytes: Uint8Array, name: string, type = "font/ttf") => {
  const form = new FormData();
  form.append("file", new File([bytes as Uint8Array<ArrayBuffer>], name, { type }));
  return form;
};

type Me = { organizations: { id: string; chatPrefs?: Record<string, unknown> }[] };
type UserFontView = {
  id: string;
  ref: string;
  cssFamily: string;
  family: string;
  style: string;
  weight: number;
  italic: boolean;
  format: "ttf" | "otf" | "woff";
  size: number;
  metrics: { ascent: number; descent: number; capHeight: number; xHeight: number; capMid: number; capTop: number };
  cssUrl: string;
  fileUrl: string;
  staticUrl: string;
};

async function setUp() {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const prefsOf = async (b: typeof owner) =>
    ((await (await b("/api/app/me")).json()) as Me).organizations.find((o) => o.id === orgId)?.chatPrefs ?? {};
  const setPrefs = (b: typeof owner, json: Record<string, unknown>) =>
    b(`/api/app/organizations/${orgId}/me/chat`, { method: "PUT", json });
  return { owner, orgId, prefsOf, setPrefs };
}

describe("ChatPrefs.font preference", () => {
  test("accepts catalog ids (including lexend) and system, rejects unknown ids", async () => {
    const { owner, prefsOf, setPrefs } = await setUp();
    expect((await prefsOf(owner)).font).toBeUndefined();

    const lexend = await setPrefs(owner, { font: "lexend" });
    expect(lexend.status).toBe(200);
    expect(await lexend.json()).toMatchObject({ font: "lexend" });
    expect((await prefsOf(owner)).font).toBe("lexend");

    const system = await setPrefs(owner, { font: "system" });
    expect(system.status).toBe(200);
    expect((await prefsOf(owner)).font).toBe("system");

    // Allow-list rejects unknown catalog ids and malformed refs while keeping the previous choice.
    expect((await setPrefs(owner, { font: "comic-sans" })).status).toBe(400);
    expect((await setPrefs(owner, { font: "user:not-a-uuid" })).status).toBe(400);
    expect((await setPrefs(owner, { font: "asset:1234" })).status).toBe(400);
    expect((await prefsOf(owner)).font).toBe("system");

    // A nonexistent user:<uuid> is rejected with font.not_yours.
    const missing = await setPrefs(owner, { font: `user:${crypto.randomUUID()}` });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: { code: "font.not_yours" } });
  });
});

describe("custom user fonts", () => {
  test("upload, metrics, deduplication, CSS, file, static.json, Drive import, ownership isolation, and deletion", async () => {
    const { owner, orgId, prefsOf, setPrefs } = await setUp();
    const other = await joinByInvitation(t, owner, orgId, "other@example.com");

    // Unauthenticated requests are refused.
    expect((await t.app.request("/api/app/me/fonts")).status).toBe(401);

    // Upload valid TTF.
    const up = await owner("/api/app/me/fonts", { method: "POST", body: formUpload(ONEST, "Onest-Regular.ttf") });
    expect(up.status).toBe(201);
    const font = (await up.json()) as UserFontView;
    expect(font.family).toBe("Onest");
    expect(font.format).toBe("ttf");
    expect(font.ref).toBe(`user:${font.id}`);
    expect(font.cssFamily).toBe(`uf-${font.id}`);
    const onest = catalogFont("onest");
    if (!onest) throw new Error("onest missing");
    expect(font.metrics).toEqual(onest.metrics);

    // Same bytes deduplicate without creating a second entry.
    const dup = await owner("/api/app/me/fonts", { method: "POST", body: formUpload(ONEST, "copy.ttf") });
    expect(dup.status).toBe(201);
    expect(((await dup.json()) as UserFontView).id).toBe(font.id);

    // List returns the user's fonts and limit.
    const list = (await (await owner("/api/app/me/fonts")).json()) as { fonts: UserFontView[]; limit: number };
    expect(list.limit).toBe(MAX_USER_FONTS);
    expect(list.fonts.map((f) => f.id)).toEqual([font.id]);
    expect(((await (await other("/api/app/me/fonts")).json()) as { fonts: UserFontView[] }).fonts).toEqual([]);

    // Owner can select their own font in ChatPrefs; another person cannot.
    expect((await setPrefs(owner, { font: font.ref })).status).toBe(200);
    expect((await prefsOf(owner)).font).toBe(font.ref);
    const stolen = await setPrefs(other, { font: font.ref });
    expect(stolen.status).toBe(400);
    expect(await stolen.json()).toMatchObject({ error: { code: "font.not_yours" } });

    // Owner reads CSS, file bytes (with ETag/304 + nosniff) and static.json; another person gets 404 on all three.
    const cssRes = await owner(font.cssUrl);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-type")).toContain("text/css");
    expect(cssRes.headers.get("cache-control")).toContain("private");
    const css = await cssRes.text();
    expect(css).toContain(`font-family:"uf-${font.id}"`);
    expect(css).toContain(`url("/api/app/me/fonts/${font.id}/file")`);
    expect(css).toContain('format("truetype")');

    const fileRes = await owner(font.fileUrl);
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers.get("content-type")).toBe("font/ttf");
    expect(fileRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fileRes.headers.get("content-security-policy")).toBe("sandbox");
    const etag = fileRes.headers.get("etag");
    if (!etag) throw new Error("missing etag");
    expect(new Uint8Array(await fileRes.arrayBuffer()).byteLength).toBe(ONEST.byteLength);
    expect((await owner(font.fileUrl, { headers: { "if-none-match": etag } })).status).toBe(304);

    const staticRes = await owner(font.staticUrl);
    expect(staticRes.status).toBe(200);
    expect(await staticRes.json()).toEqual({
      files: { "400": font.fileUrl },
      format: "ttf",
      cssFamily: font.cssFamily,
      metrics: font.metrics,
    });

    // Other user cannot read or delete owner's font.
    expect((await other(font.cssUrl)).status).toBe(404);
    expect((await other(font.fileUrl)).status).toBe(404);
    expect((await other(font.staticUrl)).status).toBe(404);
    expect((await other(`/api/app/me/fonts/${font.id}`, { method: "DELETE" })).status).toBe(404);

    // WOFF upload unwraps to sfnt when static.json URL is requested for mobile.
    const woffBytes = wrapAsWoff(ONEST_BOLD);
    const woffRes = await owner("/api/app/me/fonts", {
      method: "POST",
      body: formUpload(woffBytes, "Onest-Bold.woff", "font/woff"),
    });
    expect(woffRes.status).toBe(201);
    const woffFont = (await woffRes.json()) as UserFontView;
    expect(woffFont.format).toBe("woff");
    const woffStatic = (await (await owner(woffFont.staticUrl)).json()) as { files: Record<string, string> };
    const sfntUrl = Object.values(woffStatic.files)[0];
    if (!sfntUrl) throw new Error("missing sfntUrl");
    expect(sfntUrl).toContain("?format=sfnt");
    const sfntRes = await owner(sfntUrl);
    expect(sfntRes.status).toBe(200);
    expect(sfntRes.headers.get("content-type")).toBe("font/ttf");
    expect(new Uint8Array(await sfntRes.arrayBuffer()).subarray(0, 4)).toEqual(new Uint8Array([0, 1, 0, 0]));

    // Import from Drive: works for readable Drive file, refused for another user's private Drive file.
    const driveUpload = await owner(`/api/app/organizations/${orgId}/artifacts/files`, {
      method: "POST",
      body: formUpload(MARTIAN, "MartianMono-Regular.ttf"),
    });
    expect(driveUpload.status).toBe(201);
    const driveArtifact = (await driveUpload.json()) as { id: string };
    const fromDrive = await owner("/api/app/me/fonts/from-drive", {
      method: "POST",
      json: { orgId, artifactId: driveArtifact.id },
    });
    expect(fromDrive.status).toBe(201);
    const martianFont = (await fromDrive.json()) as UserFontView;
    expect(martianFont.family).toBe("Martian Mono");
    expect(martianFont.metrics.capHeight).toBeGreaterThan(0.7);

    // Private-channel Drive file of owner is invisible to other user; non-member of org gets 403.
    const secretChRes = await owner(`/api/app/organizations/${orgId}/channels`, {
      method: "POST",
      json: { name: "owner-only", visibility: "private" },
    });
    expect(secretChRes.status).toBe(201);
    const secretCh = (await secretChRes.json()) as { id: string };
    const privateForm = formUpload(ONEST_BOLD, "Private.ttf");
    privateForm.append("channelId", secretCh.id);
    const privDrive = await owner(`/api/app/organizations/${orgId}/artifacts/files`, {
      method: "POST",
      body: privateForm,
    });
    expect(privDrive.status).toBe(201);
    const privArtifact = (await privDrive.json()) as { id: string };
    const deniedDrive = await other("/api/app/me/fonts/from-drive", {
      method: "POST",
      json: { orgId, artifactId: privArtifact.id },
    });
    expect(deniedDrive.status).toBe(404);

    const stranger = browser(t);
    await signUp(stranger, "stranger@example.com");
    const outsiderDrive = await stranger("/api/app/me/fonts/from-drive", {
      method: "POST",
      json: { orgId, artifactId: driveArtifact.id },
    });
    expect(outsiderDrive.status).toBe(403);

    // Deleting the active custom font removes it and clears chatPrefs.font back to default (absent).
    const del = await owner(`/api/app/me/fonts/${font.id}`, { method: "DELETE" });
    expect(del.status).toBe(204);
    expect((await owner(font.fileUrl)).status).toBe(404);
    expect((await owner(font.cssUrl)).status).toBe(404);
    expect((await prefsOf(owner)).font).toBeUndefined();
  });

  test("rejects invalid files, oversized files (> 10 MB), and exceeding MAX_USER_FONTS", async () => {
    const { owner } = await setUp();

    // Invalid file bytes.
    const bad = await owner("/api/app/me/fonts", {
      method: "POST",
      body: formUpload(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), "not-a-font.ttf"),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "live.font_invalid" } });

    // Oversized file (> 10 MB).
    const huge = new Uint8Array(10 * 1024 * 1024 + 128);
    huge.set([0, 1, 0, 0], 0);
    const tooBig = await owner("/api/app/me/fonts", {
      method: "POST",
      body: formUpload(huge, "huge.ttf"),
    });
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toMatchObject({ error: { code: "font.too_large" } });

    // Up to MAX_USER_FONTS (10) accepted; 11th rejected with font.limit_reached.
    for (let i = 1; i <= MAX_USER_FONTS; i++) {
      const res = await owner("/api/app/me/fonts", {
        method: "POST",
        body: formUpload(variantTtf(ONEST, i), `font-${i}.ttf`),
      });
      expect(res.status).toBe(201);
    }
    const eleventh = await owner("/api/app/me/fonts", {
      method: "POST",
      body: formUpload(variantTtf(ONEST, 99), "font-11.ttf"),
    });
    expect(eleventh.status).toBe(400);
    expect(await eleventh.json()).toMatchObject({ error: { code: "font.limit_reached", params: { max: 10 } } });
  });

  test("catalog static.json includes alignment metrics (including lexend)", async () => {
    const res = await t.app.request("/api/fonts/lexend/static.json");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      files: Record<string, string>;
      metrics: { capHeight: number; xHeight: number; capMid: number; capTop: number };
    };
    const lexend = catalogFont("lexend");
    if (!lexend) throw new Error("lexend missing");
    expect(body.metrics).toEqual(lexend.metrics);
  });
});
