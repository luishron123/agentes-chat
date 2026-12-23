import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  activityAudience,
  agentScopeFromDb,
  answerQuestion,
  type Brain,
  type BrainTurn,
  brainSessionId,
  changeAgentConversation,
  consultationsIn,
  createAgent,
  createAgentConversation,
  createArtifact,
  createContextToolSource,
  createIssue,
  createJobHandlers,
  createThreadFromRange,
  digestWaitingOn,
  drainOutbox,
  emptyAgentConversationTrash,
  getArtifact,
  getIssue,
  insertMessage,
  listAgentConversations,
  listApprovals,
  listArtifacts,
  listDms,
  listIssues,
  listMessages,
  listRecents,
  markChannelRead,
  openAgentDm,
  openDm,
  openTaskConversation,
  openTasksBrief,
  postPersonMessage,
  purgeChannel,
  requireChannelAccess,
  type ToolContext,
  teamStatus,
  withPersonFacts,
  writeNotebook,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});
const create = (title = "", requestId = crypto.randomUUID(), actor = f.owner.id) =>
  createAgentConversation(f, actor, f.org.id, { agentId: f.agent.id, title, requestId });
const change = (id: string, action: "trash" | "restore" | "archive", revision = 0, actor = f.owner.id) =>
  changeAgentConversation(f, actor, f.org.id, id, revision, { action });
const read = (id: string, actor = f.owner.id) => listMessages(f.db, actor, f.org.id, id);
const post = (id: string, body: string, clientId = crypto.randomUUID()) =>
  postPersonMessage(f, f.owner.id, f.org.id, id, { body, clientId });

test("principal never changes, retries are idempotent and a second person cannot see a named conversation", async () => {
  f = await setup();
  const other = await addMember(f.db, f.org.id, "member", "alex");
  const main = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const nonce = crypto.randomUUID();
  const [a, retry] = await Promise.all([create("  海  ", nonce), create("  海  ", nonce)]);
  expect(a.channelId).toBe(retry.channelId);
  expect(a.title).toBe("海");
  const b = await create();
  expect(b.number).toBe(2);
  const theirs = await create("海", nonce, other.id);
  expect(theirs.channelId).not.toBe(a.channelId);
  expect((await listAgentConversations(f.db, f.owner.id, f.org.id)).map((c) => c.channelId).sort()).toEqual(
    [a.channelId, b.channelId].sort(),
  );
  expect((await listDms(f.db, f.owner.id, f.org.id)).map((d) => d.channelId)).toEqual([main.id]);
  await expect(read(a.channelId, other.id)).rejects.toThrow();
  await expect(read(theirs.channelId)).rejects.toThrow();
  await expect(change(theirs.channelId, "archive")).rejects.toThrow();
  await expect(change(main.id, "trash")).rejects.toThrow();
  await expect(create("bad\nname")).rejects.toThrow();
  await expect(create("x".repeat(81))).rejects.toThrow();
  expect((await activityAudience(f.db, a.channelId, null)).userIds).toEqual(new Set([f.owner.id]));
  const key = crypto.randomUUID();
  const sent = await post(a.channelId, "ocean-message", key);
  expect((await post(a.channelId, "ocean-message", key)).id).toBe(sent.id);
  await expect(post(b.channelId, "unrelated", key)).rejects.toThrow();
  await expect(
    postPersonMessage(f, f.owner.id, f.org.id, b.channelId, { body: "unrelated", threadId: sent.id }),
  ).rejects.toThrow();
  expect(await read(main.id)).toHaveLength(0);
  expect(await read(b.channelId)).toHaveLength(0);
  expect(await read(a.channelId)).toHaveLength(1);
  expect(await listRecents(f.db, f.owner.id, f.org.id)).toContainEqual(
    expect.objectContaining({ channelId: a.channelId, conversation: { title: a.title, number: a.number } }),
  );
  expect((await listRecents(f.db, other.id, f.org.id)).map((r) => r.channelId)).not.toContain(a.channelId);
  await expect(change(a.channelId, "archive")).rejects.toMatchObject({ code: "conversation.busy" });
  expect((await change(b.channelId, "archive")).state).toBe("archived");
}, 30000);

test("archive is read-only, trash is private and recoverable, stale tabs cannot mutate", async () => {
  f = await setup();
  const a = await create("Alpha");
  const id = a.channelId;
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body: "alpha",
  });
  await expect(change(id, "archive")).rejects.toMatchObject({ code: "conversation.busy" });
  await drainOutbox(f.db, f.handlers);
  const list = async () => (await listAgentConversations(f.db, f.owner.id, f.org.id))[0];
  expect((await list())?.unread).toBe(1);
  await markChannelRead(f.db, f.owner.id, f.org.id, id, new Date(Date.now() + 5));
  expect((await list())?.unread).toBe(0);
  expect(
    (await changeAgentConversation(f, f.owner.id, f.org.id, id, 0, { action: "rename", title: "Bravo" })).title,
  ).toBe("Bravo");
  await expect(change(id, "archive")).rejects.toMatchObject({ code: "conversation.stale" });
  expect((await change(id, "archive", 1)).state).toBe("archived");
  expect((await read(id))[0]?.body).toBe("alpha");
  await expect(post(id, "closed")).rejects.toThrow();
  await expect(requireChannelAccess(f.db, f.owner.id, f.org.id, id)).rejects.toThrow();
  expect((await activityAudience(f.db, id, null)).userIds.size).toBe(0);
  expect((await change(id, "trash", 2)).state).toBe("trash");
  await expect(read(id)).rejects.toThrow();
  expect((await change(id, "restore", 3)).state).toBe("active");
  expect((await read(id))[0]?.body).toBe("alpha");
  await f.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
  expect(await list()).toBeUndefined();
}, 30000);

async function helper(handle = "editor") {
  return createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    {
      name: "Editor",
      handle,
      role: "Editing",
      instructions: "Review the text.",
      credentialId: f.credential.id,
    },
    { model: "claude-sonnet-5-5" },
  );
}

test("identical simultaneous hand-offs to one helper keep questions, replies and reports with the caller, even in reverse", async () => {
  const seen: string[] = [];
  f = await setup({
    askAgent: true,
    askUser: true,
    contextTools: true,
    judge: (kind) => (kind === "note_reply" ? 0.9 : undefined),
    reply: (req) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      const system = systemText(req.system);
      seen.push(`${system}\n${JSON.stringify(req.messages)}`);
      if (system.includes("A private conversation between agents")) {
        const picked = /The person answered: (\w+)/.exec(last);
        if (picked) return { chunks: [`Delivered ${picked[1]}`] };
        return {
          chunks: [],
          toolUses: [
            {
              name: "ask_user",
              input: {
                why: "One choice is needed to finish the task.",
                question: "Which palette?",
                choices: ["ochre", "indigo"],
              },
            },
          ],
        };
      }
      if (last.includes("tool_result") || last.includes("did with the work you handed"))
        return { chunks: ["In progress."] };
      return {
        chunks: [],
        toolUses: [
          {
            name: "tell_agent",
            input: { agent: "@editor", message: "Prepare one sample and ask which palette to use." },
          },
        ],
      };
    },
  });
  const editor = await helper();
  const ordinary = await openDm(f.db, f.owner.id, f.org.id, { agentId: editor.id });
  const a = await create("First"),
    b = await create("Second");
  await post(a.channelId, "Pass the quartzSignal task to @editor.");
  await drainOutbox(f.db, f.handlers);
  await post(b.channelId, "Pass the opalSignal task to @editor.");
  await drainOutbox(f.db, f.handlers);
  const questions = await f.db.select().from(schema.agentQuestions);
  const qa = questions.find((q) => q.channelId === a.channelId);
  const qb = questions.find((q) => q.channelId === b.channelId);
  expect(questions).toHaveLength(2);
  expect(qa?.status).toBe("open");
  expect(qb?.status).toBe("open");
  expect(qa?.runId).not.toBe(qb?.runId);
  const asks = await f.db.select().from(schema.agentConsultations);
  expect(asks).toHaveLength(2);
  expect(asks[0]?.channelId).not.toBe(asks[1]?.channelId);
  const author = (runId?: string | null) => {
    const handoff = asks.find((item) => item.targetRunId === runId);
    if (!handoff || !runId) throw new Error("Missing helper run");
    return { type: "agent" as const, agentId: editor.id, channelId: handoff.channelId, runId };
  };
  const first = author(qa?.runId);
  const second = author(qb?.runId);
  const make = (actor: typeof first, text: string) =>
    createArtifact(f.artifactDeps, actor, f.org.id, {
      title: "Sample",
      content: { kind: "document", markdown: text },
    });
  // The same helper, file title, person and question. Only the originating conversation differs.
  const indigo = await make(second, "indigo-draft");
  const ochre = await make(first, "ochre-draft");
  expect(ochre.channelId).toBe(a.channelId);
  expect(indigo.channelId).toBe(b.channelId);
  for (const [actor, own, other] of [
    [first, ochre, indigo],
    [second, indigo, ochre],
  ] as const) {
    expect((await getArtifact(f.artifactDeps, actor, f.org.id, own.id)).id).toBe(own.id);
    await expect(getArtifact(f.artifactDeps, actor, f.org.id, other.id)).rejects.toThrow();
    expect((await listArtifacts(f.db, actor, f.org.id, { requesterUserId: f.owner.id })).map((row) => row.id)).toEqual([
      own.id,
    ]);
  }
  expect((await consultationsIn(f.db, f.org.id, a.channelId))[0]?.waiting).toBe("input");
  await expect(change(a.channelId, "trash")).rejects.toMatchObject({ code: "conversation.busy" });
  await answerQuestion(f, f.owner.id, f.org.id, qb?.id ?? "", { choice: "indigo" });
  await drainOutbox(f.db, f.handlers);
  expect(
    (await read(b.channelId)).filter((m) => m.author.id === editor.id && m.meta.handedReport).map((m) => m.body),
  ).toEqual(["Delivered indigo"]);
  expect(JSON.stringify(await read(a.channelId))).not.toContain("Delivered indigo");
  await answerQuestion(f, f.owner.id, f.org.id, qa?.id ?? "", { choice: "ochre" });
  await drainOutbox(f.db, f.handlers);
  expect(
    (await read(a.channelId)).filter((m) => m.author.id === editor.id && m.meta.handedReport).map((m) => m.body),
  ).toEqual(["Delivered ochre"]);
  expect(JSON.stringify(await read(b.channelId))).not.toContain("Delivered ochre");
  expect(await read(ordinary.id)).toHaveLength(0);
  expect(seen.some((s) => s.includes("quartzSignal") && s.includes("opalSignal"))).toBe(false);
  expect(seen.some((s) => s.includes("Delivered indigo") && s.includes("The person answered: ochre"))).toBe(false);
}, 30000);

test("the provider, recall tools, notebook, sessions and files stay on the right side of the boundary", async () => {
  f = await setup({ contextTools: true, reply: () => ({ chunks: ["Noted."] }) });
  const primary = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const a = await create("A"),
    b = await create("B");
  const rooms = [primary.id, a.channelId, b.channelId];
  const markers = ["tulipxtaffy", "bronzexsable", "ivoryxclover"];
  await writeNotebook(f.db, {
    orgId: f.org.id,
    agentId: f.agent.id,
    userId: f.owner.id,
    content: "wafflenotebook",
    editedByUserId: f.owner.id,
  });
  const ids: string[] = [];
  const fileIds: string[] = [];
  const calls: string[] = [];
  for (const [i, id] of rooms.entries()) {
    const marker = markers[i] as string;
    ids.push((await post(id, `Keep ${marker} for this conversation.`)).id);
    const file = await createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: marker,
      channelId: id,
      content: { kind: "document", markdown: marker },
    });
    const [view] = await withPersonFacts(f.db, f.owner.id, f.org.id, [file]);
    expect(view?.audience).toEqual({
      kind: "dm",
      with: { type: "agent", id: f.agent.id },
      ...(i ? { named: true } : {}),
    });
    fileIds.push(file.id);
    await drainOutbox(f.db, f.handlers);
  }
  for (const [i, channelId] of rooms.entries()) {
    await post(channelId, "Recap only this task.");
    await drainOutbox(f.db, f.handlers);
    const req = f.provider.calls.filter((c) => c.session).at(-1);
    expect(req?.session).toBe(brainSessionId(f.agent.id, channelId, "model"));
    const full = JSON.stringify([req?.request.system, req?.request.messages]);
    calls.push(full);
    expect(full.includes("wafflenotebook")).toBe(i === 0);
    const [row] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.channelId, channelId));
    if (!row) throw new Error("Expected a completed turn");
    const ctx: ToolContext = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: row.id,
      channelId,
      threadRootId: row.threadRootId,
      triggerMessageId: row.triggerMessageId,
    };
    const tools = await createContextToolSource(f.context).tools(ctx);
    const call = (name: string, input: Record<string, unknown>) =>
      tools.find((t) => t.name === name)?.execute(input, ctx);
    const actor = { type: "agent" as const, agentId: f.agent.id, channelId, runId: row.id };
    const visible = await listArtifacts(f.db, actor, f.org.id, { requesterUserId: f.owner.id });
    for (const [j, marker] of markers.entries()) {
      expect(full.includes(marker)).toBe(i === j);
      expect(visible.some((v) => v.id === fileIds[j])).toBe(i === j);
      const found = await call("search_context", { query: marker });
      expect(found?.content.includes(marker)).toBe(i === j);
      const history = await call("read_conversation", { message: ids[j] });
      expect(history?.content.includes(marker)).toBe(i === j);
      if (i !== j) await expect(getArtifact(f.artifactDeps, actor, f.org.id, fileIds[j] as string)).rejects.toThrow();
    }
  }
  expect(calls).toHaveLength(3);
}, 30000);

test("a question inside a thread returns to exactly that thread, and a range or retry cannot bridge rooms", async () => {
  f = await setup({
    askAgent: true,
    reply: (req) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (systemText(req.system).includes("A private conversation between agents"))
        return { chunks: ["Use slate blue."] };
      if (last.includes("your question to @editor]")) return { chunks: ["Final color: slate blue."] };
      if (last.includes("tool_result")) return { chunks: ["Asked the editor."] };
      if (last.includes("palette"))
        return { chunks: [], toolUses: [{ name: "ask_agent", input: { agent: "@editor", question: "Which blue?" } }] };
      return { chunks: ["Ready."] };
    },
  });
  await helper();
  const a = await create("Design"),
    b = await create("Research");
  const trigger = await post(a.channelId, "Ideas for the cover");
  await drainOutbox(f.db, f.handlers);
  const nonce = crypto.randomUUID();
  const inThread = () =>
    postPersonMessage(f, f.owner.id, f.org.id, a.channelId, {
      body: "Choose a palette",
      clientId: nonce,
      threadId: trigger.id,
    });
  const asked = await inThread();
  await drainOutbox(f.db, f.handlers);
  const thread = await listMessages(f.db, f.owner.id, f.org.id, a.channelId, { threadId: trigger.id });
  expect(thread.filter((m) => m.body === "Final color: slate blue.")).toHaveLength(1);
  expect(thread.at(-1)?.threadId).toBe(trigger.id);
  expect((await read(a.channelId)).filter((m) => m.body.includes("slate blue."))).toHaveLength(0);
  expect(await read(b.channelId)).toHaveLength(0);
  expect((await inThread()).id).toBe(asked.id);
  await expect(post(a.channelId, "Retry in the timeline", nonce)).rejects.toMatchObject({
    code: "message.already_sent",
  });
  const range = {
    orgId: f.org.id,
    firstMessageId: trigger.id,
    lastMessageId: trigger.id,
    contextChannelId: a.channelId,
  };
  await expect(createThreadFromRange(f, f.owner.id, { ...range, channelId: b.channelId })).rejects.toMatchObject({
    code: "thread.context_not_visible",
  });
  const principal = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await expect(createThreadFromRange(f, f.owner.id, { ...range, channelId: principal.id })).rejects.toMatchObject({
    code: "thread.context_not_visible",
  });
  expect((await createThreadFromRange(f, f.owner.id, { ...range, channelId: a.channelId })).channelId).toBe(
    a.channelId,
  );
}, 30000);

test("a computer resumes only its own session and uses the same isolated work folder after an archive and restore", async () => {
  f = await setup();
  const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "Laptop",
    hostname: "fixture",
    os: "darwin",
    arch: "arm64",
    version: "0.13.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/Users/example/work",
    exec: true,
  });
  await f.db.update(schema.agents).set({ machineId, brain: "claude_code" }).where(eq(schema.agents.id, f.agent.id));
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn) {
      seen.push(turn);
      yield { type: "usage", input: 32, output: 5, source: "plan", model: "claude-sonnet-5-5" };
      yield { type: "done", text: "Ready." };
    },
  };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id) => ({
        id,
        orgId: f.org.id,
        name: "Laptop",
        online: true,
        execAllowed: true,
        os: "darwin",
        protocol: MACHINE_PROTOCOL_VERSION,
        executors: { claude: { version: "2.1.300", loggedIn: true }, detectedAt: new Date().toISOString() },
      }),
    },
  });
  const primary = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const a = await create("First"),
    b = await create("Second");
  const rooms = [a.channelId, b.channelId, primary.id, a.channelId, primary.id, b.channelId];
  for (const [i, id] of rooms.entries()) {
    if (i === 3) {
      await change(a.channelId, "archive");
      await change(a.channelId, "restore", 1);
    }
    await post(id, `Process step ${i}.`);
    await drainOutbox(f.db, handlers);
    const turn = seen[i];
    if (!turn) throw new Error("Expected a computer turn");
    expect(turn.channelId).toBe(id);
    expect((await agentScopeFromDb(f.db)(turn)).conversationId).toBe(id === primary.id ? undefined : id);
    if (i >= 3) expect(turn.session).toMatchObject({ id: seen[rooms.indexOf(id)]?.session?.id, resume: true });
    else expect(turn.session?.resume).toBe(false);
  }
  expect(new Set(seen.map((t) => t.session?.id)).size).toBe(3);
}, 30000);

test("a resumable computer task prevents archive and trash until it actually ends", async () => {
  f = await setup();
  const { channelId } = await create();
  const { machineId } = await pairMachine(f, f.owner.id, f.org.id, {
    name: "Laptop",
    hostname: "fixture",
    os: "darwin",
    arch: "arm64",
    version: "0.13.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/Users/example/work",
    exec: true,
  });
  await f.db.insert(schema.machineTasks).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    machineId,
    channelId,
    title: "Build",
    executor: "shell",
    status: "interrupted",
  });
  for (const action of ["archive", "trash"] as const)
    await expect(change(channelId, action)).rejects.toMatchObject({
      code: "conversation.busy",
      params: { reason: "work" },
    });
  expect((await change((await create()).channelId, "archive")).state).toBe("archived");
  await f.db
    .update(schema.machineTasks)
    .set({ endedAt: new Date() })
    .where(eq(schema.machineTasks.channelId, channelId));
  expect((await change(channelId, "archive")).state).toBe("archived");
});

test("calls, decisions and scheduled returns protect only the conversation still in use", async () => {
  f = await setup();
  const { channelId } = await create("One");
  const other = await create("Two");
  const orgId = f.org.id;
  const busy = (reason: string) => ({ code: "conversation.busy", params: { reason } });
  await f.db.insert(schema.calls).values({ channelId, orgId, startedByUserId: f.owner.id });
  await expect(change(channelId, "trash")).rejects.toMatchObject(busy("call"));
  expect((await change(other.channelId, "archive")).state).toBe("archived");
  await f.db
    .update(schema.calls)
    .set({ state: "ended", endedAt: new Date() })
    .where(eq(schema.calls.channelId, channelId));
  await f.db.insert(schema.approvals).values({
    orgId,
    agentId: f.agent.id,
    channelId,
    threadRootId: crypto.randomUUID(),
    toolUseId: "example",
    tool: "review",
    scope: "review:example",
    params: {},
    actionHash: "test",
    title: "Review",
    ownerUserId: f.owner.id,
    expiresAt: new Date(Date.now() + 3600_000),
  });
  await expect(change(channelId, "archive")).rejects.toMatchObject(busy("approval"));
  const waiting = (conversationId?: string | null) =>
    listApprovals(f.db, f.owner.id, orgId, { status: "pending", conversationId });
  expect(await waiting()).toHaveLength(1);
  expect(await waiting(null)).toHaveLength(0);
  expect(await waiting(other.channelId)).toHaveLength(0);
  expect(await waiting(channelId)).toHaveLength(1);
  expect(await digestWaitingOn(f.db, orgId, f.owner.id, new Date())).toHaveLength(0);
  await f.db
    .update(schema.approvals)
    .set({ status: "canceled", decidedAt: new Date() })
    .where(eq(schema.approvals.channelId, channelId));
  const note = await insertMessage(f.db, {
    orgId,
    channelId,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body: "Check again later",
    meta: { notice: { kind: "follow_up", refs: { state: "pending" } } },
  });
  await drainOutbox(f.db, f.handlers);
  await expect(change(channelId, "trash")).rejects.toMatchObject(busy("scheduled"));
  await f.db
    .update(schema.messages)
    .set({ meta: { notice: { kind: "follow_up", refs: { state: "canceled" } } } })
    .where(eq(schema.messages.id, note.id));
  expect((await change(channelId, "archive")).state).toBe("archived");
}, 30000);

test("private board work follows its requester even when a helper makes it in an agents-only room", async () => {
  f = await setup();
  const { db } = f;
  const orgId = f.org.id;
  const me = { type: "person" as const, userId: f.owner.id };
  const other = await addMember(db, orgId, "member", "alex");
  const a = (await create("A")).channelId;
  const b = (await create("B")).channelId;
  const main = (await openDm(db, f.owner.id, orgId, { agentId: f.agent.id })).id;
  const aide = await helper();
  const hand = await openAgentDm(db, orgId, f.agent.id, aide.id, a);
  const actor = (channelId: string, agentId = f.agent.id) => ({ type: "agent" as const, agentId, channelId });
  const jobs = [];
  for (const [channelId, title] of [
    [main, "calendar-green"],
    [a, "article-red"],
    [b, "photos-blue"],
  ] as const) {
    const issue = await createIssue(f, actor(channelId), orgId, {
      title,
      assignees: [{ type: "agent", id: f.agent.id }],
    });
    expect(issue.channelId).toBe(channelId);
    jobs.push(issue);
  }
  const fromHelper = await createIssue(f, actor(hand.id, aide.id), orgId, {
    title: "layout-yellow",
    assignees: [{ type: "agent", id: f.agent.id }],
  });
  expect(fromHelper.channelId).toBe(a);
  expect(fromHelper.audience.mode).toBe("people");
  await expect(getIssue(db, { type: "person", userId: other.id }, orgId, { id: fromHelper.id })).rejects.toThrow();
  await expect(getIssue(db, actor(main), orgId, { id: fromHelper.id })).rejects.toThrow();
  await expect(getIssue(db, actor(b), orgId, { id: fromHelper.id })).rejects.toThrow();
  expect((await getIssue(db, actor(a), orgId, { id: fromHelper.id })).title).toBe("layout-yellow");
  const task = await openTaskConversation(db, me, orgId, fromHelper.id);
  expect((await requireChannelAccess(db, me.userId, orgId, task.channelId)).channel.conversationId).toBe(
    task.channelId,
  );
  await expect(requireChannelAccess(db, other.id, orgId, task.channelId)).rejects.toThrow();
  expect((await getIssue(db, actor(task.channelId), orgId, { id: fromHelper.id })).title).toBe("layout-yellow");
  const nested = await openAgentDm(db, orgId, f.agent.id, aide.id, task.channelId);
  expect(nested.id).not.toBe(hand.id);
  const titles = async (id: string) => (await listIssues(db, actor(id), orgId)).map((t) => t.title).sort();
  expect(await titles(a)).toEqual(["article-red", "layout-yellow"]);
  expect(await titles(b)).toEqual(["photos-blue"]);
  expect(await titles(main)).toEqual(["calendar-green"]);
  expect(await listIssues(db, me, orgId)).toHaveLength(4);
  expect(await listAgentConversations(db, me.userId, orgId)).toHaveLength(2);
  for (const summary of [
    await teamStatus(db, orgId, me.userId),
    await openTasksBrief(db, orgId, f.agent.id, main, true),
  ]) {
    expect(summary).toContain(jobs[0]?.title ?? "missing");
    expect(summary).not.toContain("layout-yellow");
    expect(summary).not.toContain("article-red");
    expect(summary).not.toContain("photos-blue");
  }
}, 30000);

test("emptying the bin checks a whole confirmed snapshot and never crosses people, agents or conversations", async () => {
  f = await setup();
  const { db } = f;
  const orgId = f.org.id;
  const owner = f.owner.id;
  const second = await addMember(db, orgId, "member", "alex");
  const main = await openDm(db, owner, orgId, { agentId: f.agent.id });
  const bot = await helper();
  const outside = await createAgentConversation(f, owner, orgId, { agentId: bot.id, requestId: crypto.randomUUID() });
  const theirs = await create("Title", crypto.randomUUID(), second.id);
  const a = await create("Title");
  const b = await create("Title");
  const archived = await change((await create()).channelId, "archive");
  const active = await create();
  const first = await change(a.channelId, "trash");
  const stale = await change(b.channelId, "trash");
  const other = await change(outside.channelId, "trash");
  const foreign = await change(theirs.channelId, "trash", 0, second.id);
  const empty = (...rooms: { channelId: string; revision: number }[]) =>
    emptyAgentConversationTrash(f, owner, orgId, { agentId: f.agent.id, rooms });
  await expect(empty()).rejects.toThrow();
  await expect(empty(first, first)).rejects.toThrow();
  for (const invalid of [active, archived, foreign, other, { channelId: main.id, revision: 0 }]) {
    await expect(empty(first, invalid)).rejects.toMatchObject({ code: "conversation.stale" });
  }
  await change(b.channelId, "restore", stale.revision);
  const readded = await change(b.channelId, "trash", stale.revision + 1);
  await expect(empty(first, stale)).rejects.toMatchObject({ code: "conversation.stale" });
  const later = await change((await create()).channelId, "trash");
  // A delayed event can land between closing the room and confirming deletion.
  await db.insert(schema.calls).values({ channelId: readded.channelId, orgId, startedByUserId: owner });
  await expect(empty(first, readded)).rejects.toMatchObject({ code: "conversation.busy", params: { reason: "call" } });
  expect(
    (await listAgentConversations(db, owner, orgId)).filter(
      (c) => c.channelId === first.channelId || c.channelId === readded.channelId,
    ),
  ).toHaveLength(2);
  await db
    .update(schema.calls)
    .set({ state: "ended", endedAt: new Date() })
    .where(eq(schema.calls.channelId, readded.channelId));
  expect(await empty(first, readded)).toEqual({ removed: [a.channelId, b.channelId] });
  await expect(empty(first)).rejects.toMatchObject({ code: "conversation.stale" });
  await expect(change(a.channelId, "restore", first.revision)).rejects.toThrow();
  await drainOutbox(db, f.handlers);
  expect(new Set((await listAgentConversations(db, owner, orgId)).map((c) => c.channelId))).toEqual(
    new Set([active.channelId, archived.channelId, later.channelId, other.channelId]),
  );
  expect((await listAgentConversations(db, second.id, orgId))[0]?.channelId).toBe(theirs.channelId);
  expect((await openDm(db, owner, orgId, { agentId: f.agent.id })).id).toBe(main.id);
}, 30000);

test("purge removes the private transcript and helper exchange while the board and Drive keep their original readers", async () => {
  f = await setup();
  const { db } = f;
  const orgId = f.org.id;
  const me = { type: "person" as const, userId: f.owner.id };
  const other = { type: "person" as const, userId: (await addMember(db, orgId, "member", "alex")).id };
  const nonce = crypto.randomUUID();
  const { channelId } = await create("Disposable", nonce);
  const sibling = await create("Keep");
  const aide = await helper();
  const hand = await openAgentDm(db, orgId, f.agent.id, aide.id, channelId);
  const task = await createIssue(f, { type: "agent", agentId: f.agent.id, channelId }, orgId, {
    title: "Private task",
    assignees: [],
  });
  const board = await openTaskConversation(db, me, orgId, task.id);
  const file = await createArtifact(f.artifactDeps, me, orgId, {
    channelId,
    title: "Private document",
    content: { kind: "document", markdown: "Private" },
  });
  for (const id of [channelId, hand.id, sibling.channelId]) {
    await insertMessage(db, {
      orgId,
      channelId: id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "A line",
    });
  }
  await drainOutbox(db, f.handlers);
  const bin = await change(channelId, "trash");
  await emptyAgentConversationTrash(f, me.userId, orgId, { agentId: f.agent.id, rooms: [bin] });
  await expect(read(channelId)).rejects.toThrow();
  await expect(create("Retry", nonce)).rejects.toThrow();
  const jobs = await db
    .select({ kind: schema.outbox.kind, payload: schema.outbox.payload })
    .from(schema.outbox)
    .where(eq(schema.outbox.kind, "conversation.purge"));
  expect(new Set(jobs.map((job) => job.payload.channelId))).toEqual(new Set([channelId, hand.id]));
  await drainOutbox(db, f.handlers);
  for (const id of [channelId, hand.id]) {
    const [tombstone] = await db.select().from(schema.channels).where(eq(schema.channels.id, id));
    expect(tombstone?.deletedAt).toBeTruthy();
    expect(tombstone?.topic).toBe("");
    expect(await db.select().from(schema.messages).where(eq(schema.messages.channelId, id))).toHaveLength(0);
    await purgeChannel(f, orgId, id);
  }
  expect((await read(sibling.channelId))[0]?.body).toBe("A line");
  expect((await listIssues(db, me, orgId)).map((row) => row.id)).toContain(task.id);
  expect((await listIssues(db, other, orgId)).map((row) => row.id)).not.toContain(task.id);
  expect((await getIssue(db, me, orgId, { id: task.id })).title).toBe(task.title);
  await expect(getIssue(db, other, orgId, { id: task.id })).rejects.toThrow();
  expect((await requireChannelAccess(db, me.userId, orgId, board.channelId)).channel.id).toBe(board.channelId);
  expect((await listArtifacts(db, me, orgId)).map((row) => row.id)).toContain(file.id);
  expect((await listArtifacts(db, other, orgId)).map((row) => row.id)).not.toContain(file.id);
  expect((await getArtifact(f.artifactDeps, me, orgId, file.id)).id).toBe(file.id);
  await expect(getArtifact(f.artifactDeps, other, orgId, file.id)).rejects.toThrow();
  await expect(
    getArtifact(f.artifactDeps, { type: "agent", agentId: f.agent.id, channelId: sibling.channelId }, orgId, file.id),
  ).rejects.toThrow();
  await expect(
    createArtifact(f.artifactDeps, me, orgId, {
      channelId,
      title: "No new upload",
      content: { kind: "document", markdown: "Example" },
    }),
  ).rejects.toThrow();
}, 30000);
