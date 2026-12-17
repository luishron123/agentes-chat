import { expect, test } from "bun:test";
import type { ExtensionShelf } from "@agenteschat/extensions";
import { QueryClient } from "@tanstack/react-query";
import { keepExtensionRevision, syncExtensions } from "../src/api/extensions";
import { keys } from "../src/api/keys";
import type { Me } from "../src/api/types";

test("preference snapshots keep the latest projection across tabs and discard a late response after sign-out", () => {
  const qc = new QueryClient();
  const me: Me = {
    user: { id: "first" } as Me["user"],
    organizations: [
      { id: "one", name: "One", role: "owner", chatPrefs: { textSize: "lg" } },
      { id: "two", name: "Two", role: "owner" },
    ],
  };
  qc.setQueryData(keys.me, me);
  const read = () => qc.getQueryData<Me>(keys.me)?.organizations[0]?.chatPrefs;
  const shelf: ExtensionShelf = { api: 1, revision: 3, builtins: { replies: "disabled" }, packs: [] };
  syncExtensions(qc, "one", "first", shelf);
  expect(read()).toEqual({
    textSize: "lg",
    extensions: { revision: 3, builtins: { replies: "disabled" }, shortcuts: false },
  });
  expect(qc.getQueryData<Me>(keys.me)?.organizations[1]?.chatPrefs).toBeUndefined();
  expect(keepExtensionRevision(read(), { textSize: "sm" })).toEqual({ ...read(), textSize: "sm" });
  syncExtensions(qc, "one", "first", { ...shelf, revision: 1, builtins: {} });
  syncExtensions(qc, "one", "second", { ...shelf, revision: 4, builtins: {} });
  expect(read()?.extensions?.revision).toBe(3);
  qc.setQueryData(keys.me, null);
  syncExtensions(qc, "one", "first", shelf);
  expect(qc.getQueryData(keys.me)).toBeNull();
  qc.clear();
});
