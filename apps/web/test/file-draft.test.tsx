import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, renderHook } from "@testing-library/react";
import type { AuthClient } from "@/auth/client";
import { withComposerDraftsSignOut } from "@/hooks/useComposerDraft";
import type { PendingFile } from "@/hooks/useComposerFiles";
import { forgetFileDrafts, useFileDraft } from "@/hooks/useFileDraft";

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
