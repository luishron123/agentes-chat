/**
 * A file's conversation (ADR 0199; pictures, videos and PDFs too, ADR 0208), the task's (ADR 0145) for a file: a
 * channel of kind `file` of its own, read by whoever reads the file, and one thread in it, whose root
 * (`meta.fileConversation`) stands for the file and is never shown; the conversation is that thread's replies, so
 * posting, mentions, runs, receipts, reactions and the thread's screens are the chat's. A message there may point at
 * what its writer had selected in the file (`meta.liveRef` or `meta.liveRefs`).
 *
 * Kept as a zero-dependency leaf module so message/media helpers (`packages/engine/src/media.ts`) can read
 * `meta.liveRefs` without importing `live/conversation.ts` (which pulls in `artifacts.ts` and `missions.ts`).
 */
export interface FileConversationMeta {
  artifactId: string;
  kind: string;
  title: string;
}

/** `meta.fileConversation` of a file conversation's root, when it reads right. */
export const fileConversationOf = (meta: Record<string, unknown> | null | undefined): FileConversationMeta | null => {
  const v = meta?.fileConversation as Partial<FileConversationMeta> | undefined;
  if (!v || typeof v.artifactId !== "string" || typeof v.kind !== "string" || typeof v.title !== "string") return null;
  return { artifactId: v.artifactId, kind: v.kind, title: v.title };
};

export interface FileConversationRef {
  channelId: string;
  rootId: string;
}

// ── What a message points at ───────────────────────────────────────────────────────────────────────────────────────

/**
 * What a person had selected in the file when they wrote (`meta.liveRef.selection`), as the apps describe it: a range
 * of a sheet, a slide, canvas shapes, a point on the canvas (a comment pinned there, in world units), a quote of a
 * document and its block; on a picture, a video or a PDF (ADR 0208) a mark (a point or an area, in fractions of the
 * picture, the video's frame or the page), the video's moment, the PDF's page, the version it was made on and the
 * two pictures the app took of it.
 */
export interface LiveAskSelection {
  /** How it reads: "Sheet 1!B2:C9", "slide 3", "2 images". */
  label: string;
  sheet?: string;
  range?: string;
  slide?: string;
  shapes?: string[];
  /** A canvas comment's pin, in world units. */
  point?: { x: number; y: number };
  /** A document's quoted words (at most 200 characters). */
  text?: string;
  /** A document's block id. */
  block?: string;
  /** A point (`w` and `h` absent) or an area of a picture, a video's frame or a PDF's page, in fractions (0 to 1). */
  mark?: { x: number; y: number; w?: number; h?: number };
  /** A video's moment, in seconds. */
  time?: number;
  /** A PDF's page, from 1. */
  page?: number;
  /** The file's version the mark was made on. */
  version?: number;
  /** The app's picture of what was marked, readable size (a picture of the file, `putMarkPicture`). */
  crop?: string;
  /** The app's picture of the whole picture, frame or page with the mark drawn, small. */
  frame?: string;
}

/** The longest video a moment points into: a day. */
const MAX_TIME_S = 86_400;
const UUID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A fraction of a side (0 to 1), rounded to a ten-thousandth; null otherwise. */
const fraction = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? Math.round(value * 10_000) / 10_000
    : null;

/** A mark as stored: a point, or an area inside the picture (a side of zero is a point). */
function cleanMark(raw: unknown): LiveAskSelection["mark"] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const m = raw as Record<string, unknown>;
  const x = fraction(m.x);
  const y = fraction(m.y);
  if (x === null || y === null) return undefined;
  const w = fraction(m.w);
  const h = fraction(m.h);
  if (w === null || h === null || w === 0 || h === 0) return { x, y };
  return {
    x,
    y,
    w: Math.min(w, Math.round((1 - x) * 10_000) / 10_000),
    h: Math.min(h, Math.round((1 - y) * 10_000) / 10_000),
  };
}

/** Most selections a single message's `liveRefs` batch may carry (ADR 0199 addendum). */
export const MAX_LIVE_REFS = 20;
/** Longest per-selection comment in a `liveRefs` batch, in characters (ADR 0199 addendum). */
export const MAX_LIVE_REF_COMMENT = 2_000;

/** `meta.liveRef` (or an entry of `meta.liveRefs`): the file a message is about, what was selected and an optional comment. */
export interface LiveRef {
  artifactId: string;
  kind: string;
  title: string;
  selection?: LiveAskSelection;
  /** The person's comment on this selection in a `liveRefs` batch (ADR 0199 addendum). */
  comment?: string;
}

/** One selection (with an optional comment) sent in a message's `liveRefs` batch (ADR 0199 addendum). */
export interface LiveRefCommentInput {
  artifactId: string;
  selection: LiveAskSelection;
  comment?: string;
}

const textOf = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim().slice(0, max).trimEnd() : undefined;

/** Ids the editors use (a sheet's, a slide's, a shape's, a block's): plain and short. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A point's coordinate: a finite number within the canvas's reach, rounded to a tenth. */
const coordinate = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e7 ? Math.round(value * 10) / 10 : null;

/** The selection as stored: known fields only, each cut to its size, ids only where ids go. */
export function cleanSelection(raw: LiveAskSelection | undefined): LiveAskSelection | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const label = textOf(raw.label, 200);
  if (!label) return undefined;
  const out: LiveAskSelection = { label };
  const sheet = textOf(raw.sheet, 100);
  const range = textOf(raw.range, 100);
  const slide = textOf(raw.slide, 100);
  if (sheet) out.sheet = sheet;
  if (range) out.range = range;
  if (slide) out.slide = slide;
  const shapes = Array.isArray(raw.shapes)
    ? raw.shapes.filter((s): s is string => typeof s === "string" && ID.test(s)).slice(0, 200)
    : [];
  if (shapes.length > 0) out.shapes = shapes;
  const point = raw.point && typeof raw.point === "object" ? raw.point : null;
  const x = point ? coordinate(point.x) : null;
  const y = point ? coordinate(point.y) : null;
  if (x !== null && y !== null) out.point = { x, y };
  const text = textOf(raw.text, 200);
  if (text) out.text = text;
  if (typeof raw.block === "string" && ID.test(raw.block)) out.block = raw.block;
  const mark = cleanMark(raw.mark);
  if (mark) out.mark = mark;
  if (typeof raw.time === "number" && Number.isFinite(raw.time) && raw.time >= 0 && raw.time <= MAX_TIME_S) {
    out.time = Math.round(raw.time * 10) / 10;
  }
  if (Number.isInteger(raw.page) && (raw.page as number) >= 1 && (raw.page as number) <= 100_000) out.page = raw.page;
  if (Number.isInteger(raw.version) && (raw.version as number) >= 1) out.version = raw.version;
  if (typeof raw.crop === "string" && UUID_ID.test(raw.crop)) out.crop = raw.crop.toLowerCase();
  if (typeof raw.frame === "string" && UUID_ID.test(raw.frame)) out.frame = raw.frame.toLowerCase();
  return out;
}

/** A comment that points at a place in a picture, a video or a PDF (ADR 0208): it has a pin there. */
export const isPinned = (s: LiveAskSelection | undefined) =>
  Boolean(s && (s.mark || s.time !== undefined || s.page !== undefined));

/** A batch comment as stored when reading `meta.liveRefs`: trimmed, capped, preserving line breaks. */
const cleanStoredComment = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_LIVE_REF_COMMENT).trimEnd() : undefined;
};

/** `meta.liveRef` when it reads right (what the apps and the agent's context read of it); null otherwise. */
export function liveRefOf(meta: Record<string, unknown> | null | undefined): LiveRef | null {
  const raw = meta?.liveRef as Partial<LiveRef> | undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (typeof raw.artifactId !== "string" || typeof raw.kind !== "string") return null;
  const selection = cleanSelection(raw.selection);
  return {
    artifactId: raw.artifactId,
    kind: raw.kind,
    title: typeof raw.title === "string" ? raw.title.slice(0, 200) : "",
    ...(selection ? { selection } : {}),
  };
}

/**
 * `meta.liveRefs` when it reads right (ADR 0199 addendum): several selections in the file, each with an optional
 * comment, in order. Empty array otherwise.
 */
export function liveRefsOf(meta: Record<string, unknown> | null | undefined): LiveRef[] {
  const raw = meta?.liveRefs;
  if (!Array.isArray(raw)) return [];
  const out: LiveRef[] = [];
  for (const item of raw) {
    if (out.length >= MAX_LIVE_REFS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Partial<LiveRef>;
    if (typeof r.artifactId !== "string" || typeof r.kind !== "string") continue;
    const selection = cleanSelection(r.selection);
    if (!selection) continue;
    const comment = cleanStoredComment(r.comment);
    out.push({
      artifactId: r.artifactId,
      kind: r.kind,
      title: typeof r.title === "string" ? r.title.slice(0, 200) : "",
      selection,
      ...(comment ? { comment } : {}),
    });
  }
  return out;
}
