import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, renderHook } from "@testing-library/react";
import type { AuthClient } from "@/auth/client";
import { readComposerDraft, useComposerDraft, withComposerDraftsSignOut } from "@/hooks/useComposerDraft";

// Signing out forgets what I left unsent in this browser: a text typed right before it is never written back
// (the settle timer, the box closing, the page going away), and what is typed after it is kept as always.

const BOOK = "agentes.drafts.u-walter";

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
const signingOut = (fails = false) =>
  withComposerDraftsSignOut({
    signOut: async () => {
      if (fails) throw new Error("offline");
    },
  } as unknown as AuthClient);
const signOut = async (fails = false) => {
  await act(async () => {
    await signingOut(fails)
      .signOut()
      .catch(() => {});
  });
};
const saved = (key = "channel:eng") => readComposerDraft("u-walter", key)?.text;

test("a text typed right before signing out isn't written back when the box closes or its timer ends", async () => {
  const { result, unmount } = renderHook(() => useComposerDraft("u-walter", "channel:eng"));
  act(() => result.current.set("senha do banco"));
  await signOut();
  unmount();
  expect(localStorage.getItem(BOOK)).toBeNull();
  await wait(500);
  expect(localStorage.getItem(BOOK)).toBeNull();
});

test("a text typed right before signing out isn't written back when the page goes away", async () => {
  const { result } = renderHook(() => useComposerDraft("u-walter", "channel:eng"));
  act(() => result.current.set("senha do banco"));
  await signOut();
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(localStorage.getItem(BOOK)).toBeNull();
  await wait(500);
  expect(localStorage.getItem(BOOK)).toBeNull();
});

test("after signing out, whoever types next in this tab has their text kept", async () => {
  const first = renderHook(() => useComposerDraft("u-walter", "channel:eng"));
  act(() => first.result.current.set("antes de sair"));
  await signOut();
  first.unmount();

  const next = renderHook(() => useComposerDraft("u-walter", "channel:eng"));
  expect(next.result.current.get()).toBe("");
  act(() => next.result.current.set("depois de entrar"));
  await wait(500);
  expect(saved()).toBe("depois de entrar");
  act(() => next.result.current.set("e mais"));
  next.unmount();
  expect(saved()).toBe("e mais");
});

test("a box still open after signing out keeps what is typed in it afterwards", async () => {
  const { result, unmount } = renderHook(() => useComposerDraft("u-walter", "channel:eng"));
  act(() => result.current.set("antes"));
  await signOut();
  act(() => result.current.set("antes, depois"));
  unmount();
  expect(saved()).toBe("antes, depois");
});

test("a sign-out that fails doesn't stop what is typed after it from being kept", async () => {
  const { result, unmount } = renderHook(() => useComposerDraft("u-walter", "channel:eng"));
  act(() => result.current.set("primeira"));
  await signOut(true);
  act(() => result.current.set("primeira, segunda"));
  await wait(500);
  expect(saved()).toBe("primeira, segunda");
  unmount();
  expect(saved()).toBe("primeira, segunda");
});

test("without signing out, closing the box right after typing still writes the text", async () => {
  const { result, unmount } = renderHook(() => useComposerDraft("u-walter", "channel:eng"));
  act(() => result.current.set("rápido"));
  unmount();
  expect(saved()).toBe("rápido");
});
