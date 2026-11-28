import {
  type LiveRef,
  type LiveSelection,
  MAX_LIVE_REF_COMMENT,
  MAX_LIVE_REFS,
  type TalkKind,
} from "@agenteschat/client";
import { useSyncExternalStore } from "react";
import { selectionKey } from "./logic";

/*
 * What travels between a live file's screen and its conversation's (ADR 0199), which a route can't carry: the part
 * of the file the conversation opens about (the quote over its composer, sent as the next message's `meta.liveRef`),
 * and the part a message's line names, shown when the file's screen is in view again.
 */

const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The quote waiting over each conversation's composer, by its channel. */
const abouts = new Map<string, LiveRef>();

/** The conversation `channelId` opens about this part of its file: its quote over the composer. */
export function setTalkAbout(channelId: string, ref: LiveRef): void {
  abouts.set(channelId, ref);
  changed();
}

/** The quote goes (its × or the message that carried it). */
export function dropTalkAbout(channelId: string): void {
  if (!abouts.delete(channelId)) return;
  changed();
}

export const talkAboutOf = (channelId: string): LiveRef | null => abouts.get(channelId) ?? null;

/** The quote over `channelId`'s composer, live. */
export const useTalkAbout = (channelId: string): LiveRef | null =>
  useSyncExternalStore(subscribe, () => talkAboutOf(channelId));

/** The part of each file to show once its screen is in view, by file. */
const reveals = new Map<string, { selection: LiveSelection; messageId?: string }>();

/** Shows `selection` (a message's line, or its pin) the next time the file's screen is in view. */
export function revealOnOpen(fileId: string, selection: LiveSelection, messageId?: string): void {
  reveals.set(fileId, messageId ? { selection, messageId } : { selection });
  changed();
}

/** What waits to be shown on `fileId`, live: the file's screen takes it once it is in view (`takeReveal`). */
export const useRevealFor = (fileId: string) => useSyncExternalStore(subscribe, () => reveals.get(fileId) ?? null);

export function takeReveal(fileId: string): void {
  if (!reveals.delete(fileId)) return;
  changed();
}

/** One commented passage waiting to go with the next message (`meta.liveRefs`, ADR 0199 addendum). */
export interface PendingLiveComment {
  id: string;
  artifactId: string;
  kind: TalkKind;
  title: string;
  selection: LiveSelection;
  comment: string;
}

const EMPTY_COMMENTS: readonly PendingLiveComment[] = [];
/** Pending commented passages waiting for each file's conversation, keyed by file id. */
const commentsByFile = new Map<string, PendingLiveComment[]>();
let commentSeq = 0;

/** Adds one commented selection to `fileId`'s pending batch; returns false when invalid or at `MAX_LIVE_REFS`. */
export function addTalkComment(
  fileId: string,
  input: { kind: TalkKind; title: string; selection: LiveSelection; comment: string },
): boolean {
  const comment = input.comment.trim();
  if (!fileId || !comment || comment.length > MAX_LIVE_REF_COMMENT) return false;
  const current = commentsByFile.get(fileId) ?? [];
  if (current.length >= MAX_LIVE_REFS) return false;
  commentsByFile.set(fileId, [
    ...current,
    {
      id: `mc-${++commentSeq}`,
      artifactId: fileId,
      kind: input.kind,
      title: input.title,
      selection: input.selection,
      comment,
    },
  ]);
  changed();
  return true;
}

/** Updates one pending comment's text if valid and within `MAX_LIVE_REF_COMMENT`. */
export function updateTalkComment(fileId: string, id: string, raw: string): boolean {
  const comment = raw.trim();
  if (!comment || comment.length > MAX_LIVE_REF_COMMENT) return false;
  const current = commentsByFile.get(fileId);
  if (!current) return false;
  let found = false;
  const next = current.map((item) => {
    if (item.id !== id) return item;
    found = true;
    return { ...item, comment };
  });
  if (!found) return false;
  commentsByFile.set(fileId, next);
  changed();
  return true;
}

/** Removes one pending comment from `fileId`'s batch. */
export function removeTalkComment(fileId: string, id: string): void {
  const current = commentsByFile.get(fileId);
  if (!current) return;
  const next = current.filter((item) => item.id !== id);
  if (next.length === current.length) return;
  if (next.length === 0) commentsByFile.delete(fileId);
  else commentsByFile.set(fileId, next);
  changed();
}

/** Clears all pending comments for `fileId` (after send). */
export function clearTalkComments(fileId: string): void {
  if (!commentsByFile.delete(fileId)) return;
  changed();
}

/** Restores unsent commented passages (e.g. after a failed send or edit), skipping duplicates. */
export function restoreTalkComments(
  fileId: string,
  items: readonly { kind: TalkKind; title: string; selection: LiveSelection; comment: string }[],
): void {
  if (!fileId || items.length === 0) return;
  const current = commentsByFile.get(fileId) ?? [];
  const next = [...current];
  let added = false;
  for (const item of items) {
    if (next.length >= MAX_LIVE_REFS) break;
    const comment = item.comment.trim();
    if (!comment || comment.length > MAX_LIVE_REF_COMMENT) continue;
    const key = selectionKey(item.selection);
    if (next.some((existing) => selectionKey(existing.selection) === key && existing.comment === comment)) {
      continue;
    }
    next.push({
      id: `mc-${++commentSeq}`,
      artifactId: fileId,
      kind: item.kind,
      title: item.title,
      selection: item.selection,
      comment,
    });
    added = true;
  }
  if (!added) return;
  commentsByFile.set(fileId, next);
  changed();
}

/** Removes pending comments matching a retried message so they are not double-sent. */
export function dropMatchingTalkComments(
  fileId: string,
  items: readonly { selection: LiveSelection; comment: string }[],
): void {
  if (!fileId || items.length === 0) return;
  const current = commentsByFile.get(fileId);
  if (!current || current.length === 0) return;
  const next = [...current];
  let changedAny = false;
  for (const item of items) {
    const key = selectionKey(item.selection);
    const trimmed = item.comment.trim();
    const idx = next.findIndex((existing) => selectionKey(existing.selection) === key && existing.comment === trimmed);
    if (idx >= 0) {
      next.splice(idx, 1);
      changedAny = true;
    }
  }
  if (!changedAny) return;
  if (next.length === 0) commentsByFile.delete(fileId);
  else commentsByFile.set(fileId, next);
  changed();
}

export const talkCommentsOf = (fileId: string): readonly PendingLiveComment[] =>
  commentsByFile.get(fileId) ?? EMPTY_COMMENTS;

/** Pending batch comments for `fileId`, live. */
export const useTalkComments = (fileId: string): readonly PendingLiveComment[] =>
  useSyncExternalStore(subscribe, () => talkCommentsOf(fileId));
