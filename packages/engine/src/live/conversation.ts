import { and, type Database, type Executor, eq, rowsOf, schema, sql } from "@agenteschat/db";
import { type ArtifactDeps, fileRefOf, type LiveArtifactKind, liveFileAccess } from "../artifacts";
import { caches } from "../cache";
import { NotFoundError, ValidationError } from "../errors";
import { clockOf } from "../format";
import { quietNoticeSql } from "../notices";
import { fileConversationReaderSql } from "../task-access";
import { neutralizeUntrusted, untrustedBlock } from "../untrusted";
import { isMediaKind, type MediaKind, mediaOfType, talkKindOf } from "./media";
import {
  cleanSelection,
  type FileConversationMeta,
  type FileConversationRef,
  fileConversationOf,
  isPinned,
  type LiveAskSelection,
  type LiveRef,
  type LiveRefCommentInput,
  liveRefOf,
  liveRefsOf,
  MAX_LIVE_REF_COMMENT,
  MAX_LIVE_REFS,
} from "./refs";

const { artifacts, channels, channelMembers, messages, users, agents } = schema;

export {
  cleanSelection,
  type FileConversationMeta,
  type FileConversationRef,
  fileConversationOf,
  isPinned,
  type LiveAskSelection,
  type LiveRef,
  type LiveRefCommentInput,
  liveRefOf,
  liveRefsOf,
  MAX_LIVE_REF_COMMENT,
  MAX_LIVE_REFS,
};

/**
 * The `meta.liveRef` of a person's message in a file's conversation: the conversation's own file (any other is
 * refused, `message.live_ref`), its kind and title as stored now, and the selection cleaned.
 */
export async function liveRefFor(
  db: Executor,
  orgId: string,
  channelId: string,
  raw: { artifactId: string; selection?: LiveAskSelection },
): Promise<LiveRef> {
  const file = await fileOfConversation(db, orgId, channelId);
  if (!file || file.id !== raw.artifactId) {
    throw new ValidationError("A message can only point at its own conversation's file", "message.live_ref");
  }
  const selection = cleanSelection(raw.selection);
  const kind = (await talkKindOf(db, file)) ?? file.kind;
  return { artifactId: file.id, kind, title: file.title, ...(selection ? { selection } : {}) };
}

/**
 * The `meta.liveRefs` of a person's message in a file's conversation (ADR 0199 addendum): 1 to `MAX_LIVE_REFS`
 * selections, all pointing at the conversation's own file, each with a valid selection and optional comment up to
 * `MAX_LIVE_REF_COMMENT` characters. Any violation is refused with `message.live_ref`.
 */
export async function liveRefsFor(
  db: Executor,
  orgId: string,
  channelId: string,
  raw: readonly LiveRefCommentInput[],
): Promise<LiveRef[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ValidationError("Send at least one selection in liveRefs", "message.live_ref");
  }
  if (raw.length > MAX_LIVE_REFS) {
    throw new ValidationError(`A message can carry at most ${MAX_LIVE_REFS} selections`, "message.live_ref");
  }
  const file = await fileOfConversation(db, orgId, channelId);
  if (!file) {
    throw new ValidationError("A message can only point at its own conversation's file", "message.live_ref");
  }
  const kind = (await talkKindOf(db, file)) ?? file.kind;
  const out: LiveRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || item.artifactId !== file.id) {
      throw new ValidationError("A message can only point at its own conversation's file", "message.live_ref");
    }
    const selection = cleanSelection(item.selection);
    if (!selection) {
      throw new ValidationError("Each selection in liveRefs needs a label", "message.live_ref");
    }
    let comment: string | undefined;
    if (item.comment !== undefined) {
      if (typeof item.comment !== "string") {
        throw new ValidationError("A selection comment must be text", "message.live_ref");
      }
      const trimmed = item.comment.trim();
      if (trimmed.length > MAX_LIVE_REF_COMMENT) {
        throw new ValidationError(
          `A selection comment can be at most ${MAX_LIVE_REF_COMMENT} characters`,
          "message.live_ref",
        );
      }
      if (trimmed) comment = trimmed;
    }
    out.push({
      artifactId: file.id,
      kind,
      title: file.title,
      selection,
      ...(comment ? { comment } : {}),
    });
  }
  return out;
}

/** A file in words, as the agent reads it. */
const KIND_WORD: Record<string, string> = {
  spreadsheet: "spreadsheet",
  slides: "presentation",
  canvas: "canvas",
  document: "document",
  image: "image",
  video: "video",
  pdf: "PDF",
};
/** The tools that read and change each kind (the agent's own, ADR 0196 §6). */
const KIND_TOOLS: Record<string, { read: string; edit: string }> = {
  spreadsheet: { read: "read_spreadsheet", edit: "edit_spreadsheet" },
  slides: { read: "read_presentation", edit: "edit_presentation" },
  canvas: { read: "read_canvas", edit: "edit_canvas" },
  document: { read: "read_document", edit: "edit_document" },
};
const kindWord = (kind: string) => KIND_WORD[kind] ?? "file";
/** A fraction as a percentage, as the agent reads a mark. */
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

/** Where a comment points in a picture, a video or a PDF, in the agent's words (ADR 0208). */
export function markWords(kind: string, s: LiveAskSelection): string {
  const where = kind === "pdf" ? "of the page" : kind === "video" ? "of the frame" : "of the picture";
  const m = s.mark;
  const mark = !m
    ? ""
    : m.w !== undefined && m.h !== undefined
      ? `an area ${where} from ${pct(m.x)} to ${pct(m.x + m.w)} across and ${pct(m.y)} to ${pct(m.y + m.h)} down`
      : `a point ${where} at ${pct(m.x)} across and ${pct(m.y)} down`;
  return [
    s.page !== undefined ? `page ${s.page}` : "",
    s.time !== undefined ? `the moment ${clockOf(s.time)}` : "",
    mark,
    s.version !== undefined ? `on version ${s.version}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}
/** A sheet's or a slide's id, or an A1 range (`$B$2:C9`), as written; anything else undefined. */
const placeWord = (value: string | undefined) => (value && /^[A-Za-z0-9_$:-]{1,100}$/.test(value) ? value : undefined);
/** A file's title as the agent reads it: people write it, so neutralized as other titles are (`neutralizeUntrusted`). */
const titleWords = (title: string) =>
  neutralizeUntrusted(
    title
      .replace(/["\s]+/g, " ")
      .trim()
      .slice(0, 120),
  ) || "untitled";

/** Safe structural coordinates of a selection (ids, A1 range, pin): client words stay inside `untrustedBlock`. */
function selectionParts(kind: string, s: LiveAskSelection): string[] {
  // A client writes these: outside the block only when they read as an id or an A1 range, so no words of theirs pass
  // for the server's own (the label, outside text, still says the place).
  const range = placeWord(s.range);
  const sheet = placeWord(s.sheet);
  const slide = placeWord(s.slide);
  return [
    range ? `range ${range}${sheet ? ` of sheet id ${sheet}` : ""}` : sheet ? `sheet id ${sheet}` : "",
    slide ? `slide id ${slide}` : "",
    s.shapes?.length ? `shapes ${s.shapes.slice(0, 20).join(", ")}` : "",
    s.point ? `a comment pinned at x ${s.point.x}, y ${s.point.y}` : "",
    s.block ? `block ${s.block}` : "",
    isMediaKind(kind) && isPinned(s) ? markWords(kind, s) : "",
  ].filter(Boolean);
}

/** One selection's outside-text blocks (label, quoted words, optional comment, optional mark pictures). */
function selectionBlocks(s: LiveAskSelection, comment?: string): string {
  const label = untrustedBlock("what the person selected, as their app names it", s.label, 200);
  const quote = s.text ? `\nThe words they selected:\n${untrustedBlock("the file's words", s.text, 200)}` : "";
  const note = comment
    ? `\nTheir comment on it:\n${untrustedBlock("their comment on this selection", comment, MAX_LIVE_REF_COMMENT)}`
    : "";
  // The app's pictures of the place: the agent sees them with one call, as it sees a file (ADR 0208).
  const pictures =
    s.crop || s.frame
      ? `\nTo see the place they marked, call look_at_comment with comment "${s.crop ?? s.frame}".`
      : "";
  return `${label}${quote}${note}${pictures}`;
}

/**
 * What a message points at in its file, as the agent reads it under the message (`attachedLine`): a single selection
 * (`meta.liveRef`) or a numbered list of commented selections (`meta.liveRefs`, ADR 0199 addendum). Quoted words,
 * labels and comments come as outside text (`untrustedBlock`).
 */
export function liveRefLine(meta: Record<string, unknown> | null | undefined): string {
  const out: string[] = [];
  const ref = liveRefOf(meta);
  if (ref) {
    const file = `the ${kindWord(ref.kind)} "${titleWords(ref.title)}" (artifact ${ref.artifactId})`;
    const s = ref.selection;
    if (!s) {
      out.push(`\n(about ${file})`);
    } else {
      const parts = selectionParts(ref.kind, s);
      out.push(
        `\n(about what they selected in ${file}${parts.length ? `: ${parts.join("; ")}` : ""})\n${selectionBlocks(s)}`,
      );
    }
  }
  const refs = liveRefsOf(meta);
  const first = refs[0];
  if (first) {
    const file = `the ${kindWord(first.kind)} "${titleWords(first.title)}" (artifact ${first.artifactId})`;
    const count = refs.length === 1 ? "1 selection" : `${refs.length} selections`;
    const items = refs.flatMap((r, i) => {
      const s = r.selection;
      if (!s) return [];
      const parts = selectionParts(r.kind, s);
      const head = parts.length ? `${i + 1}. (${parts.join("; ")})` : `${i + 1}.`;
      return [`${head}\n${selectionBlocks(s, r.comment)}`];
    });
    if (items.length > 0) out.push(`\n(about ${count} in ${file})\n${items.join("\n")}`);
  }
  return out.join("");
}

// ── The conversation ─────────────────────────────────────────────────────────────────────────────────────────────────

type FileRow = Pick<
  typeof artifacts.$inferSelect,
  | "id"
  | "orgId"
  | "kind"
  | "title"
  | "channelId"
  | "threadId"
  | "createdByType"
  | "createdById"
  | "deletedAt"
  | "currentVersion"
>;

/** The live file whose conversation `channelId` is, or null for any other channel. */
export async function fileOfConversation(db: Executor, orgId: string, channelId: string): Promise<FileRow | null> {
  const [row] = await db
    .select({
      id: artifacts.id,
      orgId: artifacts.orgId,
      kind: artifacts.kind,
      title: artifacts.title,
      channelId: artifacts.channelId,
      threadId: artifacts.threadId,
      createdByType: artifacts.createdByType,
      createdById: artifacts.createdById,
      deletedAt: artifacts.deletedAt,
      currentVersion: artifacts.currentVersion,
    })
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), eq(artifacts.conversationChannelId, channelId)));
  return row ?? null;
}

/**
 * The file's conversation, made on first use: its channel, the root and the agent that made the file as a member.
 * Taken under the file's row lock, so two first uses make one. Only a live file, a picture, a video or a PDF has one.
 */
export async function ensureFileConversation(db: Database, artifactId: string): Promise<FileConversationRef> {
  return db.transaction(async (tx) => {
    const [file] = await tx.select().from(artifacts).where(eq(artifacts.id, artifactId)).for("update");
    if (!file) throw new NotFoundError("Artifact not found", "artifact.not_found");
    if (file.conversationChannelId && file.conversationRootId) {
      return { channelId: file.conversationChannelId, rootId: file.conversationRootId };
    }
    const kind = await talkKindOf(tx, file);
    if (!kind) {
      throw new ValidationError(
        "Only a live file, a picture, a video or a PDF has a conversation of its own",
        "artifact.no_conversation",
      );
    }
    // The maker's account may be gone (deleted): the root and the channel then have no author.
    const creator = file.createdByType === "person" ? await liveUser(tx, file.createdById) : null;
    const [channel] = await tx
      .insert(channels)
      .values({
        orgId: file.orgId,
        // Internal (never listed): unique per workspace.
        name: `file-${file.id}`,
        kind: "file",
        visibility: "private",
        createdByUserId: creator,
      })
      .returning({ id: channels.id });
    if (!channel) throw new Error("channel insert returned nothing");
    // Written directly: the root is never shown, indexed, routed or notified.
    const maker = file.createdByType === "agent" ? await liveAgent(tx, file.createdById) : null;
    const [root] = await tx
      .insert(messages)
      .values({
        createdAt: file.createdAt,
        orgId: file.orgId,
        channelId: channel.id,
        authorType: maker ? "agent" : "person",
        authorUserId: creator,
        authorAgentId: maker,
        body: `File: ${file.title}`.slice(0, 2_000),
        meta: { fileConversation: { artifactId: file.id, kind, title: file.title } },
      })
      .returning({ id: messages.id });
    if (!root) throw new Error("root insert returned nothing");
    await tx
      .update(artifacts)
      .set({ conversationChannelId: channel.id, conversationRootId: root.id })
      .where(eq(artifacts.id, file.id));
    // The agent that made the file is there from the start, to be named and to answer.
    await admitFileAgents(tx, file.orgId, channel.id, { maker: true });
    return { channelId: channel.id, rootId: root.id };
  });
}

async function liveUser(tx: Executor, userId: string) {
  const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));
  return u?.id ?? null;
}

async function liveAgent(tx: Executor, agentId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(agentId)) return null;
  const [a] = await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId));
  return a?.id ?? null;
}

/**
 * The file's conversation for a person who reads the file, made on first use (opening it). Not found for a file
 * they don't read (or one in the trash); refused for a file of a kind with no conversation.
 */
export async function openFileConversation(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
): Promise<FileConversationRef> {
  const access = await liveFileAccess(deps, { type: "person", userId }, orgId, artifactId);
  if (!access) {
    const ref = await fileRefOf(deps.db, userId, orgId, artifactId);
    if (!ref) throw new NotFoundError("Artifact not found", "artifact.not_found");
    // A picture, a video or a PDF (ADR 0208): whoever reads it talks about it, as a live file's readers do.
    if (ref.artifactKind !== "file" || !mediaOfType(ref.contentType)) {
      throw new ValidationError(
        "Only a live file, a picture, a video or a PDF has a conversation of its own",
        "artifact.no_conversation",
      );
    }
    const [row] = await deps.db
      .select({ deletedAt: artifacts.deletedAt })
      .from(artifacts)
      .where(and(eq(artifacts.orgId, orgId), eq(artifacts.id, artifactId)));
    if (!row || row.deletedAt) throw new NotFoundError("Artifact not found", "artifact.not_found");
    return ensureFileConversation(deps.db, artifactId);
  }
  if (access.artifact.deletedAt) throw new NotFoundError("Artifact not found", "artifact.not_found");
  return ensureFileConversation(deps.db, artifactId);
}

/**
 * Agents join a file's conversation as members (so a mention there reaches them like anywhere else) when they may
 * work on the file: the agent that made it (`maker`), by id (the server's own choice), and by current handle (a
 * person's or an agent's mention) when the file is where the agent is too: the Drive itself or shared past its
 * conversation (who mentioned it reads it, and an agent reaches what they reach; a Drive file not shared with
 * everyone is its maker's, who asks, ADR 0157 amendment 2026-11-17), or a conversation the agent is in or a public
 * channel. Mirrors `admitTaskAgents`. Returns the agents added now.
 */
export async function admitFileAgents(
  db: Executor,
  orgId: string,
  channelId: string,
  who: { handles?: string[]; ids?: string[]; maker?: boolean },
): Promise<string[]> {
  const handles = (who.handles ?? []).filter((h) => /^[a-z0-9_-]+$/.test(h));
  const ids = (who.ids ?? []).filter((v) => /^[0-9a-f-]{36}$/i.test(v));
  const maker = who.maker === true;
  if (handles.length === 0 && ids.length === 0 && !maker) return [];
  const rows = rowsOf<{ agent_id: string }>(
    await db.execute(sql`insert into ${channelMembers} (org_id, channel_id, agent_id)
      select a.org_id, ${channelId}::uuid, a.id from ${agents} a
      join ${artifacts} f on f.conversation_channel_id = ${channelId}::uuid and f.org_id = a.org_id
      where a.org_id = ${orgId}::uuid and a.archived_at is null and a.deleted_at is null
        and (a.id = any(${`{${ids.join(",")}}`}::uuid[])
          or (${maker}::boolean and f.created_by_type = 'agent' and f.created_by_id = a.id::text)
          or (a.handle = any(${`{${handles.join(",")}}`}::text[]) and (f.channel_id is null or f.share <> 'conversation'
            or exists (select 1 from ${channelMembers} am where am.channel_id = f.channel_id and am.agent_id = a.id)
            or exists (select 1 from ${channels} ac where ac.id = f.channel_id and ac.visibility = 'public'
              and ac.kind = 'channel'))))
      on conflict do nothing
      returning agent_id`),
  );
  if (rows.length > 0) caches.channelMembers.delete(`${orgId}:${channelId}`);
  // Its search reaches the conversation it's in now (`agentSearchChannels`).
  for (const r of rows) caches.scopes.deletePrefix(`${orgId}:${r.agent_id}:visible`);
  return rows.map((r) => r.agent_id);
}

/** Of `userIds`, who reads the conversation `channelId` of a live file now (`fileConversationReaderSql`). */
export async function fileReadersAmong(db: Executor, channelId: string, userIds: readonly string[]) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`select u.id from ${users} u where u.id = any(${`{${ids.join(",")}}`}::text[])
      and ${fileConversationReaderSql(sql`${channelId}::uuid`, sql`u.id`)}`),
  );
  return rows.map((r) => r.id);
}

// ── What the file's page shows of it ─────────────────────────────────────────────────────────────────────────────────

/** What a file's page and card show of its conversation: its replies, who took part, an agent at work now. */
export interface FileConversationSummary extends FileConversationRef {
  count: number;
  lastAt: string | null;
  /** The first ones to write, oldest first (at most 5). */
  participants: { type: "person" | "agent"; id: string }[];
  working: boolean;
}

const LIVE_RUN = sql`('queued', 'running', 'waiting_approval', 'waiting_input')`;

/** The conversations of these files that have one, in one query (a page of the Drive), by file id. */
export async function fileConversationSummaries(
  db: Executor,
  orgId: string,
  artifactIds: readonly string[],
): Promise<Map<string, FileConversationSummary>> {
  const out = new Map<string, FileConversationSummary>();
  const ids = [...new Set(artifactIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
  if (ids.length === 0) return out;
  const shown = sql`m.org_id = f.org_id and m.channel_id = f.conversation_channel_id
    and m.thread_id = f.conversation_root_id and m.deleted_at is null and not ${quietNoticeSql(sql`m.meta`)}`;
  const found = rowsOf<{
    id: string;
    channel_id: string;
    root_id: string;
    count: number | string;
    last_at: Date | string | null;
    participants: { type: "person" | "agent"; id: string }[] | string | null;
    working: boolean | string;
  }>(
    await db.execute(sql`select f.id, f.conversation_channel_id as channel_id, f.conversation_root_id as root_id,
        s.count, s.last_at,
        (select coalesce(json_agg(json_build_object('type', p.author_type, 'id', p.who) order by p.first), '[]')
          from (select m.author_type, coalesce(m.author_user_id, m.author_agent_id::text) as who,
              min(m.created_at) as first
            from ${messages} m where ${shown} and coalesce(m.author_user_id, m.author_agent_id::text) is not null
            group by 1, 2 order by min(m.created_at) limit 5) p) as participants,
        exists (select 1 from ${schema.agentRuns} r where r.org_id = f.org_id
          and r.channel_id = f.conversation_channel_id and r.status in ${LIVE_RUN}) as working
      from ${artifacts} f
      cross join lateral (select count(*)::int as count, max(m.created_at) as last_at from ${messages} m
        where ${shown}) s
      where f.org_id = ${orgId}::uuid and f.id = any(${`{${ids.join(",")}}`}::uuid[])
        and f.conversation_channel_id is not null and f.conversation_root_id is not null`),
  );
  for (const r of found) {
    out.set(r.id, {
      channelId: r.channel_id,
      rootId: r.root_id,
      count: Number(r.count),
      lastAt: r.last_at === null ? null : new Date(r.last_at).toISOString(),
      participants: typeof r.participants === "string" ? JSON.parse(r.participants) : (r.participants ?? []),
      working: r.working === true || r.working === "t",
    });
  }
  return out;
}

// ── The agent's context ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The block a run in a file's conversation gets (ADR 0199): the file in focus, read from the artifact now, and that
 * its tools act on it without an id. What each message points at comes under it (`liveRefLine`).
 */
export async function fileConversationBrief(
  db: Executor,
  orgId: string,
  rootMeta: Record<string, unknown> | null | undefined,
  agentId: string,
): Promise<string | null> {
  const ref = fileConversationOf(rootMeta);
  if (!ref) return null;
  const [file] = await db
    .select({
      id: artifacts.id,
      kind: artifacts.kind,
      title: artifacts.title,
      createdByType: artifacts.createdByType,
      createdById: artifacts.createdById,
      deletedAt: artifacts.deletedAt,
    })
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), eq(artifacts.id, ref.artifactId)));
  if (!file) return null;
  const mine = file.createdByType === "agent" && file.createdById === agentId;
  if (isMediaKind(ref.kind)) return mediaBrief(ref.kind, file, mine);
  const word = kindWord(file.kind);
  const tools = KIND_TOOLS[file.kind];
  return [
    `# This conversation: the ${word} "${titleWords(file.title)}"`,
    `This is the conversation of the live ${word} "${titleWords(file.title)}" (artifact ${file.id}), the file in focus here${mine ? ", which you made" : ""}. Everyone who reads the file reads and writes here, and your replies land here, next to the file.`,
    file.deletedAt
      ? "The file is in the Drive's trash now: say so if asked to change it; a person can restore it."
      : tools
        ? `Read it with \`${tools.read}\` before you answer about it, and change it with \`${tools.edit}\`: here both act on this file when you name no other. People see your changes as you make them.`
        : "",
    'A message may say what its writer had selected in the file ("about what they selected", or a numbered list of selections with a comment on each): that is what it is about.',
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The brief of a picture's, a video's or a PDF's conversation (ADR 0208): the file, how to see it, and the comments
 * that point at a place in it (a numbered pin), which the agent sees, makes and resolves with its own tools.
 */
function mediaBrief(
  kind: MediaKind,
  file: { id: string; title: string; deletedAt: Date | null },
  mine: boolean,
): string {
  const word = kindWord(kind);
  const title = titleWords(file.title);
  const place =
    kind === "image"
      ? "an area or a point of it"
      : kind === "video"
        ? "a moment of it (and maybe an area of that frame)"
        : "a page of it (and maybe an area of that page)";
  return [
    `# This conversation: the ${word} "${title}"`,
    `This is the conversation of the ${word} "${title}" (artifact ${file.id}), the file in focus here${mine ? ", which you made" : ""}. Everyone who reads the file reads and writes here, and your replies land here, next to the file.`,
    file.deletedAt
      ? "The file is in the Drive's trash now: say so if asked about it; a person can restore it."
      : kind === "video"
        ? "No AI here watches videos: what you see of it is what people mark (the frame at that moment, with `look_at_comment`)."
        : `See the whole ${word} with \`read_artifact\`.`,
    `People comment on ${place}: each such comment has a numbered pin on the file, and its message says where it points. \`look_at_comment\` shows you the pictures their app took of that place (what they marked, and the whole with the mark drawn): look before you answer about it.`,
    `To point at a place yourself, use \`comment_on_file\`: it posts your words with a pin there, as your answer. When what a comment asked is done, mark it with \`resolve_comment\` (its pin leaves the file; the comment stays here).`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The live file of the conversation a run is in, for its tools' default (ADR 0199): null outside one. */
export async function conversationFileId(
  db: Executor,
  orgId: string,
  channelId: string,
  kind?: LiveArtifactKind,
): Promise<string | null> {
  const file = await fileOfConversation(db, orgId, channelId);
  if (!file || file.deletedAt || (kind && file.kind !== kind)) return null;
  return file.id;
}
