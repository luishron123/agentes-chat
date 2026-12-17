import { expect, test } from "bun:test";
import { userTopic } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  BUILTIN_IDS,
  BUILTINS,
  extensionPrefs,
  MAX_PACKS,
  type ShortcutPack,
  slotEnabled,
} from "@agenteschat/extensions";
import { applyEdit, editSchema, newerVersion, readPack, readShelf } from "@agenteschat/extensions/schema";
import {
  ConflictError,
  chatPrefsOf,
  createOrganization,
  editExtensions,
  extensionDrivers,
  ForbiddenError,
  getExtensions,
  listMemberships,
  reportedDrivers,
  setChatPrefs,
  ValidationError,
} from "../src";
import { addMember, addUser, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

const pack: ShortcutPack = {
  schemaVersion: 1,
  id: "notes",
  version: "1.9.1",
  name: "Notes",
  actions: [{ id: "summary", label: "Summary", text: "Private note.\n日本語も使えます。" }],
};

test("the closed format rejects executable fields, malformed ids, unsupported versions, control characters and byte overflow", () => {
  const read = (fields: Record<string, unknown>) => readPack(JSON.stringify({ ...pack, ...fields }));
  expect(read({})).toEqual(pack);
  expect(readPack("{invalid")).toBeNull();
  for (const id of [...BUILTIN_IDS, "builtin-files", "../bad", "__proto__", "", "A"]) expect(read({ id })).toBeNull();
  for (const version of ["1", "v1.0.0", "1.0.0-rc", "2.0.01", "1.2.3+x"]) expect(read({ version })).toBeNull();
  const first = pack.actions[0];
  for (const actions of [
    [],
    Array(9).fill(first),
    [first, first],
    [{ ...first, run: "url" }],
    ...["/command", "a\u0000b", "a\u202eb", "\ud800", "\t", " ", "a".repeat(2001)].map((text) => [{ ...first, text }]),
    Array.from({ length: 4 }, (_, i) => ({ ...first, id: `part-${i}`, text: "界".repeat(1000) })),
  ])
    expect(read({ actions })).toBeNull();
  for (const fields of [
    { schemaVersion: 2 },
    { script: "anything" },
    { url: "https://example.com" },
    { permissions: ["read"] },
  ])
    expect(read(fields)).toBeNull();
  expect(newerVersion("1.10.0", "1.9.1")).toBe(true);
  expect(newerVersion("1.10.0-rc", "1.10.0")).toBe(false);
  expect(readShelf({ api: 2 })).toBeNull();
  expect(readShelf(null)).toBeNull();
  expect(chatPrefsOf({ extensionShelf: { api: 2 }, fullMessages: true })).toEqual({ fullMessages: true });
});

test("only the named integration points change and one previous release is retained, including when disabled", () => {
  let shelf = readShelf(undefined);
  if (!shelf) throw Error();
  const apply = (command: unknown) => {
    if (!shelf) throw Error();
    const edit = editSchema.parse({ expectedRevision: shelf.revision, command });
    const result = applyEdit(shelf, edit);
    if ("error" in result) return result.error;
    shelf = result.next;
    return null;
  };
  for (const plugin of BUILTINS) {
    expect(plugin.slots.length).toBeGreaterThan(0);
    expect(plugin.slots.every((slot) => slotEnabled(undefined, slot))).toBe(true);
    for (const state of ["disabled", "removed", "enabled"]) {
      expect(apply({ kind: "builtin", id: plugin.id, state })).toBeNull();
      const prefs = extensionPrefs(shelf);
      for (const other of BUILTINS)
        for (const slot of other.slots)
          expect(slotEnabled(prefs, slot)).toBe(other.id !== plugin.id || state === "enabled");
    }
  }
  expect(apply({ kind: "install", pack })).toBeNull();
  expect(apply({ kind: "install", pack })).toBe("invalid");
  expect(apply({ kind: "update", pack })).toBe("version");
  expect(apply({ kind: "toggle", id: pack.id, enabled: false })).toBeNull();
  for (const version of ["1.10.0", "2.0.0"]) expect(apply({ kind: "update", pack: { ...pack, version } })).toBeNull();
  expect(shelf.packs[0]?.previous?.version).toBe("1.10.0");
  expect(apply({ kind: "rollback", id: pack.id })).toBeNull();
  expect(shelf.packs[0]?.current.version).toBe("1.10.0");
  expect(shelf.packs[0]?.enabled).toBe(false);
  expect(apply({ kind: "rollback", id: pack.id })).toBe("invalid");
  expect(apply({ kind: "remove", id: pack.id })).toBeNull();
  expect(shelf.packs).toHaveLength(0);
  for (let i = 0; i < MAX_PACKS; i++) expect(apply({ kind: "install", pack: { ...pack, id: `pack-${i}` } })).toBeNull();
  expect(apply({ kind: "install", pack })).toBe("limit");
});

test("private shelf is isolated by workspace and member, includes no pack text in events, survives old clients and detects concurrent edits", async () => {
  const f = await setup();
  try {
    const { db, org, owner, pubsub } = f;
    const other = await addMember(db, org.id, "member");
    const stranger = await addUser(db, "outside");
    const { organization: second } = await createOrganization(db, owner.id, { name: "Second" });
    const events: unknown[] = [],
      others: unknown[] = [];
    pubsub.subscribe(userTopic(org.id, owner.id), (e) => events.push(e));
    pubsub.subscribe(userTopic(org.id, other.id), (e) => others.push(e));
    const edit = { expectedRevision: 0, command: { kind: "install", pack } };
    await expect(getExtensions(db, stranger.id, org.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(editExtensions(db, stranger.id, org.id, edit)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(editExtensions(db, owner.id, org.id, { ...edit, userId: other.id })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(
      editExtensions(db, owner.id, org.id, { ...edit, command: { kind: "builtin", id: "cli", state: "removed" } }),
    ).rejects.toBeInstanceOf(ValidationError);
    const attempts = await Promise.allSettled([1, 2].map(() => editExtensions(db, owner.id, org.id, edit, pubsub)));
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(attempts.find((r) => r.status === "rejected")?.reason).toBeInstanceOf(ConflictError);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "chat.prefs",
      chatPrefs: { extensions: { revision: 1, shortcuts: true } },
    });
    expect(others).toHaveLength(0);
    expect(JSON.stringify(events)).not.toContain("Private note");
    await setChatPrefs(db, owner.id, org.id, { ...{ extensionShelf: readShelf(undefined) }, textSize: "lg" });
    const prefs = (await listMemberships(db, owner.id)).find((m) => m.orgId === org.id)?.chatPrefs;
    expect(prefs).toMatchObject({ textSize: "lg", extensions: { revision: 1, shortcuts: true } });
    expect(JSON.stringify(prefs)).not.toContain("Private note");
    expect((await getExtensions(db, owner.id, org.id)).packs[0]?.current).toEqual(pack);
    expect(await getExtensions(db, owner.id, second.id)).toMatchObject({ revision: 0, packs: [] });
    expect(await getExtensions(db, other.id, org.id)).toMatchObject({ revision: 0, packs: [] });
  } finally {
    await f.close();
  }
});

test("driver reports distinguish offline, older and mixed runners, scoped to the caller", async () => {
  expect(reportedDrivers([], true).agy).toBe("offline");
  expect(reportedDrivers([null], true).agy).toBe("unknown");
  expect(reportedDrivers([{ agy: true }, { agy: false }], true).agy).toBe("mixed");
  const f = await setup();
  try {
    const { db, org, owner } = f;
    const other = await addMember(db, org.id, "member");
    const { machineId } = await pairMachine(f, owner.id, org.id);
    await db
      .update(schema.machines)
      .set({ online: true, lastSeenAt: new Date(), executors: { copies: { acp: { agy: true, grok: false } } } })
      .where(eq(schema.machines.id, machineId));
    expect(await extensionDrivers(db, owner.id, org.id)).toEqual({ agy: "configured", grok: "disabled" });
    expect(await extensionDrivers(db, other.id, org.id)).toEqual({ agy: "unknown", grok: "unknown" });
    await db.update(schema.machines).set({ kind: "host" }).where(eq(schema.machines.id, machineId));
    const device = await pairMachine(f, owner.id, org.id, { name: "Laptop" });
    await db
      .update(schema.machines)
      .set({ online: true, lastSeenAt: new Date(), executors: {} })
      .where(eq(schema.machines.id, device.machineId));
    expect(await extensionDrivers(db, owner.id, org.id)).toEqual({
      agy: "configured",
      grok: "disabled",
      computers: { agy: "unknown", grok: "unknown" },
    });
    expect(await extensionDrivers(db, other.id, org.id)).toEqual({ agy: "unknown", grok: "unknown" });
  } finally {
    await f.close();
  }
});
