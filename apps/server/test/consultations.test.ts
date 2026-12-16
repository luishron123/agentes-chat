import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { insertMessage, openAgentDm, traceHandOff } from "@agenteschat/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";
import { seedDelegation } from "./shifts-seed";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["ok"] }) });
});
afterEach(() => t.close());

type Opened = {
  consultation: { id: string; kind: string; consultedRunId: string | null; status: string; waiting: string | null };
  messages: { id: string; body: string; channelId: string }[];
};

test("an opened question: its part of the agents' DM, to whoever reads the conversation that asked", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId, credentialId } = await seedOrg(owner);
  const infra = (await (
    await owner(`/api/app/organizations/${orgId}/agents`, {
      json: {
        name: "Infra",
        handle: "infra",
        instructions: "Cuida do deploy e dos servidores. Responde rápido.",
        credentialId,
      },
    })
  ).json()) as { id: string };

  // Dev, at work in the channel, asked Infra in their DM; Infra's run answered there.
  const reply = await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
    body: "Vou perguntar ao Infra.",
  });
  const [asker] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId,
      channelId,
      threadRootId: reply.id,
      triggerMessageId: reply.id,
      trigger: "mention",
      hop: 0,
      status: "running",
    })
    .returning();
  const dm = await openAgentDm(t.db, orgId, agentId, infra.id);
  const consultationId = crypto.randomUUID();
  if (!asker) throw new Error("no asking run");
  const question = await insertMessage(t.db, {
    orgId,
    channelId: dm.id,
    author: { type: "agent", agentId, runId: asker.id, hop: 0 },
    body: "Como o staging é publicado?",
    meta: { consultation: { id: consultationId } },
  });
  const [target] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId: infra.id,
      channelId: dm.id,
      threadRootId: question.id,
      triggerMessageId: question.id,
      trigger: "dm",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!target) throw new Error("no consulted run");
  await insertMessage(t.db, {
    orgId,
    channelId: dm.id,
    author: { type: "agent", agentId: infra.id, runId: target.id, hop: 1 },
    body: "Com o deploy.sh, a partir da main.",
  });
  await t.db.insert(schema.agentConsultations).values({
    id: consultationId,
    orgId,
    askerRunId: asker?.id ?? "",
    askerAgentId: agentId,
    targetAgentId: infra.id,
    channelId: dm.id,
    messageId: question.id,
    targetRunId: target?.id ?? null,
    waitId: "w1",
    question: "Como o staging é publicado?",
    chain: [agentId],
    expiresAt: new Date(Date.now() + 60_000),
  });

  const res = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/consultations/${consultationId}`);
  expect(res.status).toBe(200);
  const opened = (await res.json()) as Opened;
  expect(opened.consultation).toMatchObject({
    id: consultationId,
    kind: "question",
    consultedRunId: target?.id,
    status: "open",
    waiting: null,
  });
  expect(opened.messages.map((m) => m.body)).toEqual([
    "Como o staging é publicado?",
    "Com o deploy.sh, a partir da main.",
  ]);
  expect(opened.messages.every((m) => m.channelId === dm.id)).toBe(true);
  // The list carries the consulted run too: its cards in the channel say whom it helps.
  const list = (await (await owner(`/api/app/organizations/${orgId}/channels/${channelId}/consultations`)).json()) as {
    consultations: { id: string; consultedRunId: string | null }[];
  };
  expect(list.consultations[0]).toMatchObject({ id: consultationId, consultedRunId: target?.id });
  // Its part done, Infra waits on what it handed to Dev: the list says so (ADR 0095).
  await t.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, target.id));
  await t.db.insert(schema.agentConsultations).values({
    orgId,
    kind: "note",
    askerRunId: target.id,
    askerAgentId: infra.id,
    targetAgentId: agentId,
    channelId: dm.id,
    messageId: crypto.randomUUID(),
    waitId: "w2",
    question: "Confere o deploy.sh na main.",
    chain: [agentId, infra.id],
    expiresAt: new Date(Date.now() + 60_000),
  });
  const handed = (await (
    await owner(`/api/app/organizations/${orgId}/channels/${channelId}/consultations`)
  ).json()) as { consultations: { id: string; kind: string; waiting: string | null }[] };
  expect(handed.consultations.find((c) => c.id === consultationId)).toMatchObject({
    kind: "question",
    waiting: "agents",
  });
  // A question that wasn't asked from here: not found.
  const missing = `/api/app/organizations/${orgId}/channels/${channelId}/consultations/${crypto.randomUUID()}`;
  const other = await owner(missing);
  expect(other.status).toBe(404);
});

test("a hand-off opens from the DM of the agent it was handed to, where it left its trace", async () => {
  const owner = browser(t);
  const me = ((await (await signUp(owner, "owner@example.com")).json()) as { user: { id: string } }).user;
  const { orgId, channelId, agentId, credentialId } = await seedOrg(owner);
  const infra = (await (
    await owner(`/api/app/organizations/${orgId}/agents`, {
      json: { name: "Infra", handle: "infra", instructions: "Cuida do deploy e dos servidores.", credentialId },
    })
  ).json()) as { id: string };
  // The owner has a DM with Infra: the trace goes only into one they have.
  await owner(`/api/app/organizations/${orgId}/dms`, { json: { agentId: infra.id } });
  // The owner asked Dev in the channel; Dev's run handed it to Infra.
  const asked = await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "person", userId: me.id },
    body: "@dev pede pro Infra publicar o staging",
  });
  const [asker] = await t.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId,
      channelId,
      threadRootId: asked.id,
      triggerMessageId: asked.id,
      trigger: "mention",
      hop: 0,
    })
    .returning();
  if (!asker) throw new Error("no asking run");
  const dm = await openAgentDm(t.db, orgId, agentId, infra.id);
  const note = await insertMessage(t.db, {
    orgId,
    channelId: dm.id,
    author: { type: "agent", agentId, runId: asker.id, hop: 1 },
    body: "Publica o staging a partir da main.",
  });
  const [row] = await t.db
    .insert(schema.agentConsultations)
    .values({
      orgId,
      kind: "note",
      askerRunId: asker.id,
      askerAgentId: agentId,
      targetAgentId: infra.id,
      channelId: dm.id,
      messageId: note.id,
      waitId: "w3",
      question: "Publica o staging a partir da main.",
      chain: [agentId],
      expiresAt: new Date(Date.now() + 60_000),
    })
    .returning();
  if (!row) throw new Error("no hand-off");
  const trace = await traceHandOff(t.db, row);
  expect(trace).not.toBeNull();
  const opened = await owner(`/api/app/organizations/${orgId}/channels/${trace?.channelId}/consultations/${row.id}`);
  expect(opened.status).toBe(200);
  expect(((await opened.json()) as Opened).messages.map((m) => m.body)).toEqual([
    "Publica o staging a partir da main.",
  ]);
  // Another DM of the owner's, with no trace of it: not found.
  const devDm = (await (await owner(`/api/app/organizations/${orgId}/dms`, { json: { agentId } })).json()) as {
    channelId: string;
  };
  expect(
    (await owner(`/api/app/organizations/${orgId}/channels/${devDm.channelId}/consultations/${row.id}`)).status,
  ).toBe(404);
});

for (const home of ["dm", "thread"] as const) {
  test(`a two-level hand-off stays in its ${home} and only readers can open the exchange`, async () => {
    const owner = browser(t);
    await signUp(owner, "organizer@example.com");
    const { orgId, agentId, channelId, credentialId } = await seedOrg(owner);
    const prefix = `/api/app/organizations/${orgId}`;
    const [user] = await t.db.select({ id: schema.users.id }).from(schema.users);
    if (!user) throw new Error("Missing fixture reader");
    const make = async (name: string) => {
      const response = await owner(`${prefix}/agents`, {
        json: { name, handle: name.toLowerCase(), credentialId, model: "claude-sonnet-5-5" },
      });
      return ((await response.json()) as { id: string }).id;
    };
    const { channelId: dm } = (await (await owner(`${prefix}/dms`, { json: { agentId } })).json()) as {
      channelId: string;
    };
    const team = await seedDelegation(t, orgId, user.id, dm, agentId, await make("Otto"), await make("Clara"), home);
    const member = await joinByInvitation(t, owner, orgId, "another@example.com");
    const inbox = `${prefix}/channels/${dm}`;
    const request = `${inbox}/messages${team.threadId ? `?threadId=${team.threadId}` : ""}`;
    const response = await owner(request);
    expect(response.status).toBe(200);
    type Row = { id: string; threadId: string | null; handedWorks?: { handedBy: { consultationId: string } }[] };
    const { messages } = (await response.json()) as { messages: Row[] };
    const handOffs = (row: Row) => row.handedWorks?.map((w) => w.handedBy.consultationId) ?? [];
    if (home === "thread") {
      if (!team.threadId) throw new Error("Missing explicit thread");
      expect(messages[0]?.id).toBe(team.threadId);
      expect(messages.flatMap(handOffs)).toEqual([team.first, team.second]);
      expect(messages.slice(1).some((m) => m.handedWorks?.length)).toBe(false);
    } else {
      expect(team.threadId).toBeNull();
      expect(messages.filter((m) => m.handedWorks?.length).map(handOffs)).toEqual([[team.first], [team.second]]);
    }
    expect(messages.filter((m) => m.id === team.delivery).map((m) => m.threadId)).toEqual([team.threadId]);
    expect((await member(request)).status).toBe(403);
    for (const suffix of ["", "?whole=1"]) {
      const talk = `/consultations/${team.second}${suffix}`;
      const opened = await owner(inbox + talk);
      expect(opened.status).toBe(200);
      const data = (await opened.json()) as Opened;
      expect(data.consultation.id).toBe(team.second);
      expect(data.messages.map((m) => m.body)).toEqual([
        "Confira a capacidade da sala.",
        "A sala comporta seis pessoas.",
      ]);
      expect(data.messages.every((m) => m.channelId !== dm)).toBe(true);
      expect((await member(inbox + talk)).status).toBe(403);
      expect((await owner(`${prefix}/channels/${channelId}${talk}`)).status).toBe(404);
    }
    // The original the reader's copy points to may fall outside this window. A different post
    // with the same words does not replace it or grant access to the missing message.
    await t.db
      .update(schema.messages)
      .set({ meta: { handedReport: { fromMessageId: crypto.randomUUID() } } })
      .where(eq(schema.messages.id, team.delivery));
    const again = (await (await owner(`${inbox}/consultations/${team.second}`)).json()) as Opened;
    expect(again.messages.filter((m) => m.body === "A sala comporta seis pessoas.")).toHaveLength(2);
    expect(again.messages.some((m) => m.id === team.delivery)).toBe(true);
  });
}

test("two named chats and the primary DM can use the same delegation chain without sharing an exchange", async () => {
  const owner = browser(t);
  await signUp(owner, "organizer@example.com");
  const { orgId, agentId, credentialId } = await seedOrg(owner);
  const prefix = `/api/app/organizations/${orgId}`;
  const [user] = await t.db.select({ id: schema.users.id }).from(schema.users);
  if (!user) throw new Error("Missing fixture reader");
  const make = async (name: string) => {
    const result = await owner(`${prefix}/agents`, {
      json: { name, handle: name.toLowerCase(), credentialId, model: "claude-sonnet-5-5" },
    });
    return ((await result.json()) as { id: string }).id;
  };
  const organizer = await make("Otto");
  const reviewer = await make("Clara");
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
  const teams = [];
  for (const id of [main, a, b])
    teams.push(await seedDelegation(t, orgId, user.id, id, agentId, organizer, reviewer, id === a ? "dm" : "thread"));
  for (const team of teams) {
    const base = `${prefix}/channels/${team.channelId}`;
    const url = `${base}/messages${team.threadId ? `?threadId=${team.threadId}` : ""}`;
    const timeline = await owner(url);
    expect(timeline.status).toBe(200);
    const data = (await timeline.json()) as { messages: { id: string; threadId: string | null }[] };
    expect(data.messages.filter((m) => m.id === team.delivery).map((m) => m.threadId)).toEqual([team.threadId]);
    for (const other of teams) {
      const talk = `${base}/consultations/${other.second}?whole=1`;
      const res = await owner(talk);
      if (team === other) {
        expect(res.status).toBe(200);
        expect(((await res.json()) as Opened).messages.map((m) => m.body)).toEqual([
          "Confira a capacidade da sala.",
          "A sala comporta seis pessoas.",
        ]);
      } else {
        expect(res.status).toBe(404);
        expect(JSON.stringify(data)).not.toContain(other.delivery);
      }
      expect([403, 404]).toContain((await member(talk)).status);
    }
  }
}, 30000);
