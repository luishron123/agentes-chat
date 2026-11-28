import { createHash } from "node:crypto";
import type { BlobStore, PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, eq, schema, sql } from "@agenteschat/db";
import { type FontAlignMetrics, MAX_USER_FONTS, userFontFamily, userFontRef } from "@agenteschat/live";
import { type ArtifactDeps, storedFileOfArtifact } from "./artifacts";
import { UUID } from "./authority";
import { clearDeletedUserFont } from "./chat-prefs";
import { NotFoundError, ValidationError } from "./errors";
import { publishUserEvent } from "./events";
import { FONT_MAX_BYTES, FontError, type FontFormat, fontMediaType, readFont, sniffFont } from "./fonts/sfnt";

const { userFonts } = schema;

const folder = (userId: string) => `user-fonts/${userId}/`;
const sha256Hex = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

/** Maximum font upload size in megabytes, matching `FONT_MAX_BYTES` (ADR 0220 §2). */
export const USER_FONT_MAX_MB = 10;

/** A person's own app font as the API returns it (ADR 0220 addendum). */
export interface UserFont {
  id: string;
  /** Preference value for `ChatPrefs.font` (`user:<id>`). */
  ref: string;
  /** Safe CSS / React Native family name (`uf-<id>`). */
  cssFamily: string;
  /** Family name from the font file (untrusted, display text only). */
  family: string;
  style: string;
  weight: number;
  weightRange: [number, number] | null;
  italic: boolean;
  format: FontFormat;
  size: number;
  embedding: "installable" | "editable" | "preview" | "restricted";
  metrics: FontAlignMetrics;
  cssUrl: string;
  fileUrl: string;
  staticUrl: string;
  createdAt: string;
}

/** Static manifest of a person's own font for the mobile app (mirrors `/api/fonts/<id>/static.json`). */
export interface UserFontStatic {
  files: Record<string, string>;
  format: FontFormat;
  cssFamily: string;
  metrics: FontAlignMetrics;
}

const viewOf = (row: typeof userFonts.$inferSelect): UserFont => ({
  id: row.id,
  ref: userFontRef(row.id),
  cssFamily: userFontFamily(row.id),
  family: row.family,
  style: row.style,
  weight: row.weight,
  weightRange: row.weightRange ?? null,
  italic: row.italic,
  format: row.format,
  size: row.size,
  embedding: row.embedding,
  metrics: row.metrics,
  cssUrl: `/api/app/me/fonts/${row.id}.css`,
  fileUrl: `/api/app/me/fonts/${row.id}/file`,
  staticUrl: `/api/app/me/fonts/${row.id}/static.json`,
  createdAt: row.createdAt.toISOString(),
});

const cssFormat = (format: FontFormat) => (format === "woff" ? "woff" : format === "otf" ? "opentype" : "truetype");

/** Every custom app font belonging to `userId`, ordered by family name then creation time. */
export async function listUserFonts(db: Database, userId: string): Promise<UserFont[]> {
  const rows = await db
    .select()
    .from(userFonts)
    .where(eq(userFonts.userId, userId))
    .orderBy(asc(userFonts.family), asc(userFonts.createdAt));
  return rows.map(viewOf);
}

/**
 * Validates and stores a custom app font for `userId` (`.ttf`, `.otf` or `.woff`, ≤ 10 MB, checked via `readFont`).
 * Uploading the exact same bytes again returns the existing entry without counting twice against `MAX_USER_FONTS`.
 */
export async function addUserFont(
  deps: { db: Database; blobs: BlobStore },
  userId: string,
  bytes: Uint8Array,
): Promise<UserFont> {
  if (bytes.byteLength === 0) {
    throw new ValidationError("This font can't be used: the file is empty", "live.font_invalid");
  }
  if (bytes.byteLength > FONT_MAX_BYTES) {
    throw new ValidationError(`The font is too large (max ${USER_FONT_MAX_MB} MB)`, "font.too_large", {
      max: USER_FONT_MAX_MB,
    });
  }
  let info: ReturnType<typeof readFont>;
  try {
    info = readFont(bytes);
  } catch (error) {
    throw new ValidationError(
      `This font can't be used: ${error instanceof FontError ? error.message : "it couldn't be read"}`,
      "live.font_invalid",
    );
  }
  const sha256 = sha256Hex(bytes);
  const [existing] = await deps.db
    .select()
    .from(userFonts)
    .where(and(eq(userFonts.userId, userId), eq(userFonts.sha256, sha256), eq(userFonts.size, bytes.byteLength)));
  if (existing) return viewOf(existing);

  const [countRow] = await deps.db
    .select({ count: sql<number>`count(*)::int` })
    .from(userFonts)
    .where(eq(userFonts.userId, userId));
  if ((countRow?.count ?? 0) >= MAX_USER_FONTS) {
    throw new ValidationError(`You can keep at most ${MAX_USER_FONTS} custom fonts`, "font.limit_reached", {
      max: MAX_USER_FONTS,
    });
  }

  const id = Bun.randomUUIDv7();
  const blobKey = `${folder(userId)}${id}.${info.format}`;
  const contentType = fontMediaType(info.format);
  await deps.blobs.put(blobKey, bytes, { contentType });
  try {
    const [row] = await deps.db
      .insert(userFonts)
      .values({
        id,
        userId,
        blobKey,
        format: info.format,
        contentType,
        size: bytes.byteLength,
        sha256,
        family: info.family,
        style: info.style,
        weight: info.weight,
        weightRange: info.weightRange ?? null,
        italic: info.italic,
        embedding: info.embedding,
        metrics: info.metrics,
      })
      .returning();
    if (!row) throw new Error("user font insert returned nothing");
    return viewOf(row);
  } catch (error) {
    await deps.blobs.delete(blobKey).catch(() => undefined);
    throw error;
  }
}

/**
 * Copies a font from a workspace's Drive into `userId`'s own app fonts, under the person's read check on the Drive
 * file (`storedFileOfArtifact`, same check as ADR 0220 §2).
 */
export async function addUserFontFromDrive(
  deps: { db: Database; blobs: BlobStore; artifacts: ArtifactDeps },
  userId: string,
  orgId: string,
  artifactId: string,
): Promise<UserFont> {
  const file = await storedFileOfArtifact(deps.artifacts, { type: "person", userId }, orgId, artifactId);
  if (file.size > FONT_MAX_BYTES) {
    throw new ValidationError(`The font is too large (max ${USER_FONT_MAX_MB} MB)`, "font.too_large", {
      max: USER_FONT_MAX_MB,
    });
  }
  const store = await deps.artifacts.blobs.forConfig(orgId, file.storageConfigId);
  const object = await store.get(file.blobKey);
  if (!object) throw new NotFoundError("File not found", "artifact.not_found");
  return addUserFont({ db: deps.db, blobs: deps.blobs }, userId, object.body);
}

/**
 * Removes one of `userId`'s custom fonts, deletes its bytes, and clears `chatPrefs.font` on any workspace where it
 * was active (notifying the person's other devices). Another person's font id answers not found.
 */
export async function removeUserFont(
  deps: { db: Database; blobs: BlobStore; pubsub?: PubSub },
  userId: string,
  fontId: string,
): Promise<void> {
  if (!UUID.test(fontId)) throw new NotFoundError("Font not found", "font.not_found");
  const [removed] = await deps.db
    .delete(userFonts)
    .where(and(eq(userFonts.id, fontId), eq(userFonts.userId, userId)))
    .returning({ id: userFonts.id, blobKey: userFonts.blobKey });
  if (!removed) throw new NotFoundError("Font not found", "font.not_found");
  await deps.blobs.delete(removed.blobKey).catch(() => undefined);
  const affected = await clearDeletedUserFont(deps.db, userId, removed.id);
  for (const { orgId, chatPrefs } of affected) {
    await publishUserEvent(deps.pubsub, orgId, userId, { type: "chat.prefs", chatPrefs });
  }
}

async function ownedFont(db: Database, viewerId: string, fontId: string) {
  if (!UUID.test(fontId)) throw new NotFoundError("Font not found", "font.not_found");
  const [row] = await db
    .select()
    .from(userFonts)
    .where(and(eq(userFonts.id, fontId), eq(userFonts.userId, viewerId)));
  if (!row) throw new NotFoundError("Font not found", "font.not_found");
  return row;
}

/** `@font-face` stylesheet for a person's own font, served only to its owner. */
export async function userFontCss(
  db: Database,
  viewerId: string,
  fontId: string,
): Promise<{ css: string; sha256: string }> {
  const row = await ownedFont(db, viewerId, fontId);
  const weight = row.weightRange ? `${row.weightRange[0]} ${row.weightRange[1]}` : String(row.weight);
  const style = row.italic ? "italic" : "normal";
  const css = `@font-face{font-family:"${userFontFamily(row.id)}";src:url("/api/app/me/fonts/${row.id}/file") format("${cssFormat(row.format)}");font-weight:${weight};font-style:${style};font-display:swap}`;
  return { css, sha256: row.sha256 };
}

/** Static manifest for a person's own font (for React Native `expo-font`), served only to its owner. */
export async function userFontStatic(db: Database, viewerId: string, fontId: string): Promise<UserFontStatic> {
  const row = await ownedFont(db, viewerId, fontId);
  const key = `${row.weight}${row.italic ? "i" : ""}`;
  // React Native (`expo-font`) loads TTF/OTF natively; a WOFF upload is unwrapped to its sfnt on demand.
  const url =
    row.format === "woff" ? `/api/app/me/fonts/${row.id}/file?format=sfnt` : `/api/app/me/fonts/${row.id}/file`;
  return {
    files: { [key]: url },
    format: row.format,
    cssFamily: userFontFamily(row.id),
    metrics: row.metrics,
  };
}

/** Raw font bytes for a person's own font, served only to its owner. */
export async function userFontFile(
  deps: { db: Database; blobs: BlobStore },
  viewerId: string,
  fontId: string,
  options?: { unwrapWoff?: boolean },
): Promise<{ body: Uint8Array; contentType: string; sha256: string }> {
  const row = await ownedFont(deps.db, viewerId, fontId);
  const object = await deps.blobs.get(row.blobKey);
  if (!object) throw new NotFoundError("Font not found", "font.not_found");
  if (options?.unwrapWoff && row.format === "woff") {
    const info = readFont(object.body);
    const sfntFormat = sniffFont(info.sfnt) ?? "ttf";
    return {
      body: info.sfnt,
      contentType: fontMediaType(sfntFormat),
      sha256: `${row.sha256}-sfnt`,
    };
  }
  return { body: object.body, contentType: row.contentType, sha256: row.sha256 };
}
