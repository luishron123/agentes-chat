import { and, type Database, eq, gt, inArray, isNull, not, or, schema, sql } from "@agenteschat/db";
import { SheetEngine, spreadsheetToData } from "@agenteschat/live";
import type { DriveLinkMinutes } from "@agenteschat/tokens/files";
import {
  type ArtifactActor,
  type ArtifactDeps,
  artifactFile,
  fileClosedToAgent,
  fileContentType,
  getArtifact,
  isLiveArtifactKind,
  liveSnapshotOf,
  publicLinkFile,
  storedArtifactFile,
} from "./artifacts";
import { recordAudit } from "./audit";
import { driveLinkToken, sha256 } from "./crypto";
import { driveFolderTreeIds, listFolders } from "./drive-folders";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { writeCheckpoint } from "./live/checkpoints";
import { officePreview } from "./live/office";
import { docOf } from "./live/store";
import { officeFormatOf } from "./office";
import { OFFICE_LIMITS } from "./office/limits";
import { can, requireActiveMembership } from "./organizations";

const { artifacts, artifactVersions, drivePublicLinks: links, drivePublicItems: items, liveDocs } = schema;
type Link = typeof links.$inferSelect;
type Agent = Extract<ArtifactActor, { type: "agent" }>;
export type PublicLinkDeps = ArtifactDeps & { secret: string; publicUrl: string };
export interface DriveLinkTarget {
  artifactId?: string | null;
  folderId?: string | null;
}
export const DRIVE_LINK_MAX_MINUTES = 7 * 24 * 60;
const MAX_ITEMS = 5000;
const missing = () => new NotFoundError("This link is unavailable", "drive.link_unavailable");
const tooManyFiles = () => new ValidationError("Share a smaller folder", "drive.too_many_files", { limit: MAX_ITEMS });
const person = (userId: string) => ({ type: "person" as const, userId });
const targetOf = (a: DriveLinkTarget) =>
  a.artifactId
    ? eq(links.artifactId, a.artifactId)
    : a.folderId
      ? eq(links.folderId, a.folderId)
      : and(isNull(links.artifactId), isNull(links.folderId));
const shared = and(isNull(artifacts.channelId), eq(artifacts.share, "everyone"));
const active = (orgId: string) =>
  and(eq(artifacts.orgId, orgId), eq(artifacts.inDrive, true), isNull(artifacts.deletedAt));
const unexpired = () => or(isNull(links.expiresAt), gt(links.expiresAt, new Date()));

/** A manager can copy the same opaque address again. Even a file address carries no name, id or version. */
function linkView(deps: PublicLinkDeps, row: Link) {
  const token = driveLinkToken(deps.secret, row.id);
  if (sha256(token) !== row.tokenHash) return null;
  const origin = deps.publicUrl.replace(/\/$/, "");
  return {
    id: row.id,
    url: `${origin}/s/${token}`,
    viewUrl: `${origin}/api/public-drive/${token}/view`,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

const linkExpiry = (minutes: DriveLinkMinutes) => {
  if (minutes === "never") return null;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > DRIVE_LINK_MAX_MINUTES)
    throw new ValidationError("Choose between one minute and seven days");
  return new Date(Date.now() + minutes * 60_000);
};

async function authorize(deps: ArtifactDeps, userId: string, orgId: string, target: DriveLinkTarget, agent?: Agent) {
  if (target.artifactId && target.folderId) throw new ValidationError("Choose one target");
  const membership = await requireActiveMembership(deps.db, userId, orgId);
  if (target.artifactId) return publicLinkFile(deps, orgId, userId, target.artifactId, agent);
  if (!can(membership, "administrator"))
    throw new ForbiddenError("Only administrators can publish the shared Drive or a folder");
  return null;
}

type Selection = { artifactId: string; version: number; title: string; path: string[] };

/** A collection includes only the shared Drive itself. Conversation files (even public channels),
 * private uploads, new files and later versions never enter it by accident. */
async function selectFiles(deps: ArtifactDeps, userId: string, orgId: string, target: DriveLinkTarget, agent?: Agent) {
  const { db } = deps;
  const file = await authorize(deps, userId, orgId, target, agent);
  if (file) {
    const [live] = isLiveArtifactKind(file.kind)
      ? await db
          .select({ head: liveDocs.headSeq })
          .from(liveDocs)
          .where(and(eq(liveDocs.orgId, orgId), eq(liveDocs.artifactId, file.id)))
      : [];
    return {
      title: file.title,
      live: live?.head ?? null,
      files: [{ artifactId: file.id, version: file.currentVersion, title: file.title, path: [] as string[] }],
    };
  }
  const folders = await listFolders(db, person(userId), orgId);
  const byId = new Map(folders.map((f) => [f.id, f]));
  const root = target.folderId ? byId.get(target.folderId) : null;
  if (target.folderId && !root) throw new NotFoundError("Folder not found");
  const paths = new Map<string, string[]>();
  for (const folder of folders) {
    const path: string[] = [];
    let cursor: string | null = folder.id;
    while (cursor && cursor !== root?.id && path.length <= folders.length) {
      const here = byId.get(cursor);
      if (!here) break;
      path.unshift(here.name);
      cursor = here.parentId;
    }
    if (cursor === (root?.id ?? null)) paths.set(folder.id, path);
  }
  const files: Selection[] = [];
  const rows = await db
    .select({
      artifactId: artifacts.id,
      version: artifacts.currentVersion,
      title: artifacts.title,
      folderId: artifacts.folderId,
    })
    .from(artifacts)
    .where(
      and(
        active(orgId),
        shared,
        root ? inArray(artifacts.folderId, [...paths.keys()]) : undefined,
        agent ? not(fileClosedToAgent(agent.agentId)) : undefined,
      ),
    )
    .orderBy(artifacts.id)
    .limit(MAX_ITEMS + 1);
  for (const row of rows) {
    const path = row.folderId ? paths.get(row.folderId) : root ? undefined : [];
    if (!path) continue;
    files.push({ artifactId: row.artifactId, version: row.version, title: row.title, path });
  }
  // Never offer the first part of an oversized selection as a publishable snapshot.
  return { title: root?.name ?? "Drive", live: null, files: files.length > MAX_ITEMS ? null : files };
}

async function inspect(deps: PublicLinkDeps, userId: string, orgId: string, target: DriveLinkTarget, agent?: Agent) {
  const selection = await selectFiles(deps, userId, orgId, target, agent);
  const [existing] = await deps.db
    .select()
    .from(links)
    .where(and(eq(links.orgId, orgId), targetOf(target), unexpired()));
  const link = existing ? linkView(deps, existing) : null;
  const snapshot = sha256(
    JSON.stringify([orgId, target.artifactId ?? null, target.folderId ?? null, selection, link?.id, link?.expiresAt]),
  );
  return { selection, link, snapshot };
}

/** The signed-in sharing control or a one-off approval sees the size and exact revision it would publish. */
export async function inspectDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  target: DriveLinkTarget,
  agent?: Agent,
) {
  const { selection, link, snapshot } = await inspect(deps, userId, orgId, target, agent);
  if (!selection.files) {
    // A person can still copy, renew or revoke the existing link after the Drive grows.
    if (!link || agent) throw tooManyFiles();
    const count = await deps.db.$count(items, and(eq(items.orgId, orgId), eq(items.linkId, link.id)));
    return { title: selection.title, count, link, snapshot };
  }
  return { title: selection.title, count: selection.files.length, link, snapshot };
}

/** A new address replaces the old one atomically. The preview binds all selected versions, including an
 * individual live file's head, so an approval can never silently publish different material. */
export async function createDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  input: DriveLinkTarget & { minutes: DriveLinkMinutes; snapshot: string },
  agent?: Agent,
) {
  const expiresAt = linkExpiry(input.minutes);
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Database;
    const scope = input.artifactId ?? input.folderId ?? "drive";
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`public:${orgId}:${scope}`}))`);
    const current = { ...deps, db };
    const { selection, snapshot } = await inspect(current, userId, orgId, input, agent);
    if (!selection.files) throw tooManyFiles();
    if (input.snapshot !== snapshot)
      throw new ConflictError("The selection changed. Review it again.", "drive.link_changed");
    if (!selection.files.length) throw new ValidationError("No files to share", "drive.link_empty");
    const single = selection.files[0];
    if (input.artifactId && single && selection.live !== null) {
      const [locked] = await tx
        .select({ head: liveDocs.headSeq })
        .from(liveDocs)
        .where(and(eq(liveDocs.orgId, orgId), eq(liveDocs.artifactId, input.artifactId)))
        .for("update");
      if (locked?.head !== selection.live) throw new ConflictError("File changed", "drive.link_changed");
      single.version = (await writeCheckpoint(current, orgId, input.artifactId)) ?? single.version;
    }
    await tx.delete(links).where(and(eq(links.orgId, orgId), targetOf(input)));
    const id = crypto.randomUUID();
    const tokenHash = sha256(driveLinkToken(deps.secret, id));
    const [link] = await tx
      .insert(links)
      .values({
        id,
        orgId,
        tokenHash,
        createdBy: userId,
        artifactId: input.artifactId,
        folderId: input.folderId,
        expiresAt,
      })
      .returning();
    if (!link) throw new Error("Public link insert failed");
    for (let i = 0; i < selection.files.length; i += 500) {
      await tx.insert(items).values(selection.files.slice(i, i + 500).map((item) => ({ ...item, linkId: id, orgId })));
    }
    await recordAudit(tx, {
      orgId,
      actor: agent ? { type: "agent", id: agent.agentId } : { type: "person", id: userId },
      action: "drive.link_created",
      target: { type: "drive_link", id },
      details: {
        count: selection.files.length,
        minutes: input.minutes,
        artifactId: input.artifactId,
        folderId: input.folderId,
      },
      ...(agent ? { runId: agent.runId, channelId: agent.channelId, onBehalfOfUserId: userId } : {}),
    });
    const view = linkView(deps, link);
    if (!view) throw new Error("Cannot recover the newly created link");
    // Use the same pinned version and media allowlist the recipient will see, even after another upload.
    if (agent && link.artifactId) {
      const { rows } = await resolve(current, driveLinkToken(deps.secret, id));
      const row = rows[0];
      if (!row) throw missing();
      return { ...view, directUrl: new URL(directName(media(row)), view.viewUrl).href };
    }
    return { ...view, directUrl: undefined };
  });
}

/** Extending or shortening keeps the same address and saved contents. An expired address cannot be revived. */
export async function changeDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  id: string,
  minutes: DriveLinkMinutes | null,
) {
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Database;
    const where = and(eq(links.orgId, orgId), eq(links.id, id), unexpired());
    const [link] = await tx.select().from(links).where(where).for("update");
    if (!link) throw missing();
    await authorize({ ...deps, db }, userId, orgId, link);
    const [changed] =
      minutes === null
        ? await tx.delete(links).where(where).returning()
        : await tx
            .update(links)
            .set({ expiresAt: linkExpiry(minutes) })
            .where(where)
            .returning();
    if (!changed) throw missing();
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: minutes === null ? "drive.link_revoked" : "drive.link_updated",
      target: { type: "drive_link", id },
      details: { minutes },
    });
    return minutes === null ? null : linkView(deps, changed);
  });
}

/** Direct media only. All active content and other uploads remain attachments. */
const DIRECT_MEDIA = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"],
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["audio/mp4", "m4a"],
  ["audio/ogg", "ogg"],
]);
const directName = (type: string | null) => (type ? `file.${DIRECT_MEDIA.get(type)}` : "file");
const itemKey = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url");

/** Recheck the author, their access, the link lifetime and each file at every request, including range requests. */
async function resolve(deps: PublicLinkDeps, token: string, key?: string) {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) throw missing();
  const [link] = await deps.db
    .select()
    .from(links)
    .where(and(eq(links.tokenHash, sha256(token)), unexpired()));
  if (!link || driveLinkToken(deps.secret, link.id) !== token) throw missing();
  const { orgId, createdBy } = link;
  await authorize(deps, createdBy, orgId, link);
  if (key && !/^[A-Za-z0-9_-]{22}$/.test(key)) throw missing();
  const id = key ? Buffer.from(key, "base64url").toString("hex") : null;
  const folders = link.folderId ? await driveFolderTreeIds(deps.db, orgId, link.folderId) : null;
  const rows = await deps.db
    .select({
      id: items.id,
      artifactId: items.artifactId,
      version: items.version,
      title: items.title,
      path: items.path,
      kind: artifacts.kind,
      name: artifactVersions.fileName,
      contentType: artifactVersions.contentType,
      size: artifactVersions.size,
    })
    .from(items)
    .innerJoin(artifacts, eq(artifacts.id, items.artifactId))
    .innerJoin(
      artifactVersions,
      and(eq(artifactVersions.artifactId, items.artifactId), eq(artifactVersions.version, items.version)),
    )
    .where(
      and(
        eq(items.linkId, link.id),
        eq(items.orgId, orgId),
        eq(artifactVersions.orgId, orgId),
        active(orgId),
        link.artifactId ? eq(items.artifactId, link.artifactId) : shared,
        folders ? inArray(artifacts.folderId, folders) : undefined,
        id ? eq(items.id, id) : undefined,
      ),
    )
    .orderBy(items.path, items.title, items.id);
  if (!rows.length || (key && rows.some((row) => itemKey(row.id) !== key))) throw missing();
  return { link, rows };
}

type Entry = Awaited<ReturnType<typeof resolve>>["rows"][number];
const media = (r: Entry) => {
  const type = fileContentType(r.name ?? "", r.contentType);
  return r.kind === "file" && DIRECT_MEDIA.has(type) ? type : null;
};
const previewable = (r: Entry) =>
  ["table", "document", "spreadsheet", "diff", "diagram"].includes(r.kind) ||
  (r.kind === "file" && r.size <= OFFICE_LIMITS.inputBytes && Boolean(officeFormatOf(r.name ?? "", r.contentType)));

/** This is the entire anonymous projection. No artifact ids, workspace, actors, channel or storage locations. */
export async function openPublicDrive(deps: PublicLinkDeps, token: string) {
  const { link, rows } = await resolve(deps, token);
  return {
    single: !!link.artifactId,
    expiresAt: link.expiresAt?.toISOString() ?? null,
    files: rows.map((r) => ({
      key: itemKey(r.id),
      title: r.title,
      path: r.path,
      name: r.name,
      kind: r.kind,
      size: r.size,
      media: media(r),
      preview: previewable(r),
    })),
  };
}

export async function publicDriveContent(
  deps: PublicLinkDeps,
  token: string,
  target?: { key: string } | { filename: string },
) {
  const { link, rows } = await resolve(deps, token, target && "key" in target ? target.key : undefined);
  const row = rows[0];
  if (!row) throw missing();
  const inline = media(row);
  // An explicit file address never renders HTML or picks the first item of a collection.
  if (target && "filename" in target && (!link.artifactId || target.filename !== directName(inline))) throw missing();
  // Keep existing short addresses working for media consumers and the viewer.
  if (!target && (!link.artifactId || !inline)) return null;
  const { createdBy, orgId } = link;
  const stored = await storedArtifactFile(deps, createdBy, orgId, row.artifactId, row.version);
  if (stored) return { stored, inline };
  const file = await artifactFile(deps, createdBy, orgId, row.artifactId, { version: row.version });
  return { file, inline: null };
}

export async function publicDrivePreview(deps: PublicLinkDeps, token: string, key: string) {
  const { link, rows } = await resolve(deps, token, key);
  const row = rows[0];
  if (!row || !previewable(row)) throw missing();
  const actor = person(link.createdBy);
  if (row.kind === "file") return officePreview(deps, actor, link.orgId, row.artifactId, row.version);
  if (row.kind === "spreadsheet") {
    const doc = docOf(await liveSnapshotOf(deps, link.orgId, row.artifactId, row.version), []);
    const engine = new SheetEngine(doc);
    try {
      return { kind: "workbook" as const, workbook: spreadsheetToData(doc, engine) };
    } finally {
      engine.destroy();
      doc.destroy();
    }
  }
  const { content } = await getArtifact(deps, actor, link.orgId, row.artifactId, row.version);
  if (content.kind === "table") return { kind: "table" as const, columns: content.columns, rows: content.rows };
  if (content.kind === "document") return { kind: "text" as const, text: content.markdown };
  if (content.kind === "diff")
    return { kind: "text" as const, text: content.files.map((f) => `${f.path}\n${f.patch}`).join("\n\n") };
  if (content.kind === "diagram") return { kind: "text" as const, text: content.mermaid };
  throw missing();
}
