import { type ComposerDraft, readDraftBook, withDraft, withDraftQuotes } from "@agenteschat/client/lib/composer-drafts";
import { resetWaitingQuotes, type WaitingQuotesKeeper } from "@agenteschat/client/lib/quotes";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AuthClient } from "@/auth/client";
import { STORAGE_KEYS, storage } from "@/lib/storage";

/** How long typing settles before the text is written down (the last change is also written when leaving). */
const SAVE_DELAY_MS = 400;

const bookKey = (userId: string) => `${STORAGE_KEYS.composerDrafts}.${userId}`;

/** The text this person left unsent in a conversation, from this browser's storage. */
export function readComposerDraft(userId: string, key: string): ComposerDraft | undefined {
  return readDraftBook(storage.get(bookKey(userId)), Date.now())[key];
}

/** Writes (or, blank, removes) one entry of this person's book of unsent texts. */
export function writeComposerDraft(userId: string, key: string, text: string) {
  const name = bookKey(userId);
  const next = withDraft(readDraftBook(storage.get(name), Date.now()), key, text, Date.now());
  if (Object.keys(next).length === 0) storage.remove(name);
  else storage.set(name, JSON.stringify(next));
}

/** The passages quoted beside this person's unsent texts ("Citar"), kept in the same book as the words. */
export function composerQuotesKeeper(userId: string): WaitingQuotesKeeper {
  const name = bookKey(userId);
  return {
    read: (key) => readDraftBook(storage.get(name), Date.now())[key]?.quotes,
    write(key, quotes) {
      const next = withDraftQuotes(readDraftBook(storage.get(name), Date.now()), key, quotes, Date.now());
      if (Object.keys(next).length === 0) storage.remove(name);
      else storage.set(name, JSON.stringify(next));
    },
  };
}

/**
 * How many times the unsent texts were forgotten in this tab: a text typed before a forgetting, still waiting to be
 * written down (the settle timer, a composer closing, the page going away), is dropped instead of written back.
 * What is typed after it is written down as always.
 */
let forgotten = 0;
export const draftsForgotten = () => forgotten;

/** Every person's unsent texts in this browser, forgotten on sign-out. */
export function forgetComposerDrafts() {
  forgotten += 1;
  try {
    const prefix = `${STORAGE_KEYS.composerDrafts}.`;
    for (const name of Object.keys(localStorage)) if (name.startsWith(prefix)) storage.remove(name);
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

/**
 * What else signing out forgets, registered by its own module when it loads (`useFileDraft`'s waiting files): this one
 * loads with the app, and importing them here would pull them, and the file viewer, into the first load.
 */
const alsoForget = new Set<() => void>();
export function forgetOnSignOut(forget: () => void) {
  alsoForget.add(forget);
}

/**
 * Signing out forgets every unsent text (and waiting file, and quoted passage held in memory) in this browser too (it
 * may be someone else's next).
 */
export function withComposerDraftsSignOut(auth: AuthClient): AuthClient {
  return {
    ...auth,
    signOut: async () => {
      forgetComposerDrafts();
      resetWaitingQuotes();
      for (const forget of alsoForget) forget();
      await auth.signOut();
    },
  };
}

/** A composer's text as a store: the box reads it (`useDraftText`), what sends it reads it at that moment (`get`). */
export interface DraftStore {
  get(): string;
  set(next: string | ((old: string) => string)): void;
  subscribe(listener: () => void): () => void;
}

/**
 * A composer's text that survives switching conversations and reloading: it starts from `handed` (text another
 * screen gave it, like ⌘K "Pedir a um agente") or what was left unsent here, and every change is written down
 * shortly after typing settles, at once when the conversation closes or the page goes away. Sending clears it the
 * same way, with the text set to "". A store, not state: a key typed draws the box (`useDraftText`), never the
 * conversation that holds it.
 */
export function useComposerDraft(userId: string, key: string, handed?: string): DraftStore {
  const pending = useRef<string | null>(handed ?? null);
  // When the pending text was typed (`draftsForgotten`): one typed before signing out is never written back.
  const pendingSince = useRef(forgotten);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (pending.current === null) return;
    if (pendingSince.current === forgotten) writeComposerDraft(userId, key, pending.current);
    pending.current = null;
  }, [userId, key]);
  const flushNow = useRef(flush);
  flushNow.current = flush;

  const [store] = useState(() => {
    let text = handed ?? readComposerDraft(userId, key)?.text ?? "";
    const listeners = new Set<() => void>();
    return {
      get: () => text,
      set(next: string | ((old: string) => string)) {
        const value = typeof next === "function" ? next(text) : next;
        if (value === text) return;
        text = value;
        pending.current = value;
        pendingSince.current = forgotten;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => flushNow.current(), SAVE_DELAY_MS);
        for (const l of listeners) l();
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });

  // Handed text replaces what was left here: written down at once, like any change.
  useEffect(() => {
    if (pending.current !== null) flush();
  }, [flush]);

  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  return store;
}

/** The text in a draft, for what draws it: a change draws only the caller. */
export const useDraftText = (draft: DraftStore) => useSyncExternalStore(draft.subscribe, draft.get, draft.get);
