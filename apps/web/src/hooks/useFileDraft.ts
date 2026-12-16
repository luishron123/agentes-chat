import { useCallback, useSyncExternalStore } from "react";
import { objectUrls } from "@/lib/object-urls";
import { forgetOnSignOut } from "./useComposerDraft";
import type { PendingFile } from "./useComposerFiles";

/**
 * The files waiting in each conversation's composer (a pasted picture, an attached PDF), kept in this tab's memory by
 * person, conversation and thread: switching conversations and coming back finds them, an upload still going
 * included (it lands in its own conversation's box, wherever the person is).
 * A picture's thumbnail (an object URL) lives as long as the file waits there. Not written to storage: a reload
 * starts without them (the uploads are in the Drive).
 */
const kept = new Map<string, PendingFile[]>();
const listeners = new Map<string, Set<() => void>>();
const NONE: PendingFile[] = [];

function write(name: string, value: PendingFile[]) {
  const before = kept.get(name) ?? NONE;
  if (value === before) return;
  // The preview goes with its file, including a video's still and a PDF's first page.
  const now = new Set(value.flatMap((f) => [f.preview, f.media?.url]));
  for (const f of before) for (const url of [f.preview, f.media?.url]) if (url && !now.has(url)) objectUrls.revoke(url);
  if (value.length > 0) kept.set(name, value);
  else kept.delete(name);
  for (const l of listeners.get(name) ?? []) l();
}

/** Forgets every waiting file (signing out, tests). */
export function forgetFileDrafts() {
  for (const [name] of kept) write(name, NONE);
}
forgetOnSignOut(forgetFileDrafts);

/** Updates one conversation's waiting files, wherever the person is now (an upload finishing after they left). */
export type SetFileDraft = (next: PendingFile[] | ((old: PendingFile[]) => PendingFile[])) => void;

const channelPrefix = (userId: string, channelId: string) => `${userId}:${channelId}:`;

/** Include the conversation's threads even if the upload started in a panel that has since closed. */
export function hasConversationUpload(userId: string, channelId: string) {
  const prefix = channelPrefix(userId, channelId);
  for (const [name, files] of kept)
    if (name.startsWith(prefix) && files.some((f) => f.status === "uploading")) return true;
  return false;
}

export function useFileDraft(userId: string, channelId: string, threadId?: string | null) {
  const name = channelPrefix(userId, channelId) + (threadId ?? "");
  const subscribe = useCallback(
    (changed: () => void) => {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      set.add(changed);
      return () => {
        set.delete(changed);
        if (set.size === 0) listeners.delete(name);
      };
    },
    [name],
  );
  const read = useCallback(() => kept.get(name) ?? NONE, [name]);
  const files = useSyncExternalStore(subscribe, read, read);
  const set: SetFileDraft = useCallback(
    (next) => write(name, typeof next === "function" ? next(kept.get(name) ?? NONE) : next),
    [name],
  );
  return [files, set] as const;
}
