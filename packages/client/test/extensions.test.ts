import { expect, test } from "bun:test";
import type { ExtensionShelf } from "@agenteschat/extensions";
import { QueryClient } from "@tanstack/react-query";
import { accountWithConcurrentEdits, keepExtensionRevision, syncExtensions } from "../src/api/extensions";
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
  const current = qc.getQueryData<Me>(keys.me);
  const older = {
    ...me,
    organizations: [{ id: "one", name: "One", role: "owner" as const, chatPrefs: { textSize: "sm" as const } }],
  };
  expect(accountWithConcurrentEdits(me, current, older)?.organizations[0]?.chatPrefs).toEqual({
    textSize: "sm",
    extensions: read()?.extensions,
  });
  expect(accountWithConcurrentEdits(current, current, older)).toBe(older);
  expect(accountWithConcurrentEdits(me, current, null)).toBeNull();
  const other = { ...me, user: { ...me.user, id: "other" } };
  expect(accountWithConcurrentEdits(me, current, other)).toBe(other);
  qc.setQueryData(keys.me, null);
  syncExtensions(qc, "one", "first", shelf);
  expect(qc.getQueryData(keys.me)).toBeNull();
  qc.clear();
});
