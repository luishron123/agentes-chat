import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, renderHook } from "@testing-library/react";
import type { AuthClient } from "@/auth/client";
import { withComposerDraftsSignOut } from "@/hooks/useComposerDraft";
import type { PendingFile } from "@/hooks/useComposerFiles";
import { forgetFileDrafts, hasConversationUpload, useFileDraft } from "@/hooks/useFileDraft";
import { objectUrls } from "@/lib/object-urls";

afterEach(() => {
  cleanup();
  forgetFileDrafts();
});

const waiting: PendingFile = { key: "k1", name: "image.png", icon: "image", size: 3, status: "uploading" };

test("signing out forgets the files waiting in a conversation's box, though the box's module loads only with it", async () => {
  const { result } = renderHook(() => useFileDraft("u-ana", "eng"));
  act(() => result.current[1]([waiting]));
  expect(result.current[0]).toEqual([waiting]);
  let signedOut = false;
  const auth = withComposerDraftsSignOut({
    signOut: async () => {
      signedOut = true;
    },
  } as unknown as AuthClient);
  await act(() => auth.signOut());
  expect(signedOut).toBe(true);
  expect(result.current[0]).toEqual([]);
});

test("late uploads, retries and media previews stay with the original draft across conversations and threads", () => {
  const revoked: string[] = [];
  const revoke = objectUrls.revoke;
  objectUrls.revoke = (url) => void revoked.push(url);
  try {
    const { result, rerender } = renderHook(({ id, thread }) => useFileDraft("u-ana", id, thread), {
      initialProps: { id: "one", thread: "t" },
    });
    const video: PendingFile = { ...waiting, name: "clip.mp4", media: { kind: "video", url: "blob:first" } };
    const pdf: PendingFile = { ...waiting, name: "book.pdf", media: { kind: "pdf", url: "blob:second" } };
    const updateFirst = result.current[1];
    act(() => updateFirst([video]));
    rerender({ id: "one", thread: "" });
    expect(result.current[0]).toEqual([]);
    expect(hasConversationUpload("u-ana", "one")).toBeTrue();
    expect(hasConversationUpload("u-ana", "on")).toBeFalse();
    expect(hasConversationUpload("u-ana", "two")).toBeFalse();
    expect(hasConversationUpload("u-bea", "one")).toBeFalse();
    rerender({ id: "two", thread: "" });
    act(() => result.current[1]([pdf]));
    act(() => updateFirst([{ ...video, status: "failed" }]));
    expect(hasConversationUpload("u-ana", "one")).toBeFalse();
    expect(hasConversationUpload("u-ana", "two")).toBeTrue();
    act(() => updateFirst([video]));
    act(() => updateFirst([{ ...video, status: "done" }]));
    expect(result.current[0]).toEqual([pdf]);
    expect(revoked).toEqual([]);
    rerender({ id: "one", thread: "t" });
    expect(result.current[0]).toEqual([{ ...video, status: "done" }]);
    act(() => result.current[1]([]));
    expect(revoked).toEqual(["blob:first"]);
    act(() => forgetFileDrafts());
    expect(revoked).toEqual(["blob:first", "blob:second"]);
    expect(hasConversationUpload("u-ana", "two")).toBeFalse();
  } finally {
    objectUrls.revoke = revoke;
  }
});
