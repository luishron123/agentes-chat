import { afterEach, beforeEach, expect, test } from "bun:test";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
});
afterEach(() => t.close());

test("extra conversations: only their owner lists, renames, trashes and empties them, each under its own revision", async () => {
  const owner = browser(t);
  await signUp(owner, "organizer@example.com");
  const { orgId, agentId, credentialId } = await seedOrg(owner);
  const prefix = `/api/app/organizations/${orgId}`;
  const make = async (name: string) => {
    const result = await owner(`${prefix}/agents`, {
      json: { name, handle: name.toLowerCase(), credentialId, model: "claude-sonnet-5-5" },
    });
    return ((await result.json()) as { id: string }).id;
  };
  const organizer = await make("Otto");
  const add = async (title: string) => {
    const response = await owner(`${prefix}/agent-conversations`, {
      json: { agentId, title, requestId: crypto.randomUUID() },
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { channelId: string }).channelId;
  };
  const a = await add("Studio");
  const b = await add("Catalog");
  const { channelId: main } = (await (await owner(`${prefix}/dms`, { json: { agentId } })).json()) as {
    channelId: string;
  };
  const names = (await (await owner(`${prefix}/agent-conversations`)).json()) as {
    enabled: boolean;
    conversations: { channelId: string }[];
  };
  expect(names.enabled).toBe(true);
  expect(new Set(names.conversations.map((c) => c.channelId))).toEqual(new Set([a, b]));
  const list = (await (await owner(`${prefix}/dms`)).json()) as { dms: { channelId: string }[] };
  expect(list.dms.filter((d) => [a, b, main].includes(d.channelId)).map((d) => d.channelId)).toEqual([main]);
  const member = await joinByInvitation(t, owner, orgId, "other@example.com");
  const request = `${prefix}/agent-conversations`;
  expect(await (await member(request)).json()).toMatchObject({ conversations: [] });
  expect((await member(`${request}/${a}`, { method: "PATCH", json: { revision: 0, action: "trash" } })).status).toBe(
    404,
  );
  const disposable = await add("Temporary");
  const bin = `${request}/empty-trash`;
  const snapshot = { agentId, rooms: [{ channelId: disposable, revision: 1 }] };
  expect((await owner(bin, { json: snapshot })).status).toBe(409);
  expect(
    (await owner(`${request}/${disposable}`, { method: "PATCH", json: { revision: 0, action: "trash" } })).status,
  ).toBe(200);
  expect((await member(bin, { json: snapshot })).status).toBe(409);
  expect((await owner(bin, { json: { ...snapshot, rooms: [] } })).status).toBe(400);
  expect((await owner(bin, { json: { ...snapshot, agentId: organizer } })).status).toBe(409);
  expect(
    (await owner(bin, { json: { ...snapshot, rooms: [...snapshot.rooms, { channelId: main, revision: 0 }] } })).status,
  ).toBe(409);
  expect(await (await owner(bin, { json: snapshot })).json()).toEqual({ removed: [disposable] });
  expect(
    (await owner(`${request}/${disposable}`, { method: "PATCH", json: { revision: 1, action: "restore" } })).status,
  ).toBe(404);
  const rename = await owner(`${request}/${b}`, {
    method: "PATCH",
    json: { revision: 0, action: "rename", title: "Shots" },
  });
  expect(await rename.json()).toMatchObject({ title: "Shots", revision: 1 });
});
