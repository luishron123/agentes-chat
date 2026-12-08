import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import type { RealtimeEvent } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  type AgentRun,
  endWork,
  insertMessage,
  moveToBackground,
  openDm,
  postPersonMessage,
  updateChannel,
} from "../src";
import { reopenWork } from "../src/works";
import { type Fixture, setup } from "./fixtures";

/**
 * A background work that opened a thread of its own for its updates (ADR 0121, `own_thread`) closes that thread by
 * itself when it ends done with nothing waiting there, as a turn's thread does (ADR 0214), in a channel and in a DM.
 * Anyone's reply reopens it; a failed or stopped work, or one with something still waiting, keeps it open.
 */

setDefaultTimeout(60_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const runs = () => f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
const threadOf = async (rootId: string) =>
  (await f.db.select().from(schema.threads).where(eq(schema.threads.rootMessageId, rootId)))[0];
const fields = (e: RealtimeEvent) => e as unknown as { type: string; threadId?: string | null; change?: string };

/** A run that started on `body` and is working now (its job not run: the test drives it). */
async function working(body: string, channelId = f.general.id, threadId?: string): Promise<AgentRun> {
  const before = new Set((await runs()).map((r) => r.id));
  await postPersonMessage(deps(), f.owner.id, f.org.id, channelId, { body, ...(threadId ? { threadId } : {}) });
  const run = (await runs()).find((r) => !before.has(r.id));
  if (!run) throw new Error("no run started");
  const [started] = await f.db
    .update(schema.agentRuns)
    .set({ status: "running", startedAt: new Date(), heartbeatAt: new Date() })
    .where(eq(schema.agentRuns.id, run.id))
    .returning();
  return started as AgentRun;
}

/** It moves to the background and posts one update in its thread. */
async function inBackground(body: string, channelId = f.general.id, threadId?: string) {
  const run = await working(body, channelId, threadId);
  const out = await moveToBackground(deps(), run.id, { how: "agent", title: "Migrar a cobrança", say: "Vou cuidar." });
  if (!out) throw new Error("not moved");
  const [current] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    threadId: out.work.ownThread ? out.anchor.id : (threadId ?? null),
    author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: run.hop },
    body: "Metade migrada.",
  });
  return { run: current as AgentRun, work: out.work, root: out.anchor.id };
}

const finish = async (run: AgentRun, status: "done" | "failed" | "canceled") => {
  const [ended] = await f.db
    .update(schema.agentRuns)
    .set({ status, finishedAt: new Date() })
    .where(eq(schema.agentRuns.id, run.id))
    .returning();
  return endWork(deps(), ended as AgentRun, status);
};

test("done with nothing waiting: the work's own thread closes by itself, and a person's reply reopens it", async () => {
  f = await setup();
  const events = f.listen(f.general.id);
  const { run, root } = await inBackground("@dev migra a cobrança");
  expect((await threadOf(root))?.state).toBe("open");

  await finish(run, "done");
  expect(await threadOf(root)).toMatchObject({ state: "closed", closedBy: null });
  expect(
    events.map(fields).some((e) => e.type === "thread.updated" && e.threadId === root && e.change === "closed"),
  ).toBe(true);

  await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "valeu", threadId: root });
  expect(await threadOf(root)).toMatchObject({ state: "open", closedAt: null });
});

test("in a DM too", async () => {
  f = await setup();
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const { run, work, root } = await inBackground("migra a cobrança", dm.id);
  expect(work.ownThread).toBe(true);
  await finish(run, "done");
  expect(await threadOf(root)).toMatchObject({ channelId: dm.id, state: "closed", closedBy: null });
});

test("a failed or stopped work keeps its thread open", async () => {
  f = await setup();
  const failed = await inBackground("@dev migra a cobrança");
  await finish(failed.run, "failed");
  expect((await threadOf(failed.root))?.state).toBe("open");

  const stopped = await inBackground("@dev migra os boletos");
  await finish(stopped.run, "canceled");
  expect((await threadOf(stopped.root))?.state).toBe("open");
});

test("something still waiting in the thread keeps it open: another run, an open question, a pending approval", async () => {
  f = await setup();
  const base = (run: AgentRun, root: string) => ({
    orgId: f.org.id,
    agentId: f.agent.id,
    channelId: f.general.id,
    runId: run.id,
    toolUseId: `toolu_${root.slice(0, 8)}`,
  });

  const busy = await inBackground("@dev migra a cobrança");
  const [other] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: busy.root,
      triggerMessageId: busy.root,
      trigger: busy.run.trigger,
      hop: busy.run.hop,
    })
    .returning();
  await finish(busy.run, "done");
  expect((await threadOf(busy.root))?.state).toBe("open");
  await f.db.delete(schema.agentRuns).where(eq(schema.agentRuns.id, other?.id as string));

  const asking = await inBackground("@dev migra os boletos");
  await f.db.insert(schema.agentQuestions).values({
    ...base(asking.run, asking.root),
    threadId: asking.root,
    text: "Migro também os cancelados?",
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  await finish(asking.run, "done");
  expect((await threadOf(asking.root))?.state).toBe("open");

  const approving = await inBackground("@dev migra as faturas");
  await f.db.insert(schema.approvals).values({
    ...base(approving.run, approving.root),
    threadRootId: approving.root,
    tool: "deploy",
    scope: "",
    params: {},
    actionHash: "h",
    title: "Subir a migração",
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  await finish(approving.run, "done");
  expect((await threadOf(approving.root))?.state).toBe("open");
});

test("a work asked inside a thread has no thread of its own: that thread stays as it was", async () => {
  f = await setup();
  const topic = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "fechamento" });
  const { run, work } = await inBackground("@dev migra a cobrança", f.general.id, topic.id);
  expect(work.ownThread).toBe(false);
  await finish(run, "done");
  expect((await threadOf(topic.id))?.state ?? "open").toBe("open");
});

test("a work that goes on again (Continuar) opens the thread it had closed by itself; one a person closed stays", async () => {
  f = await setup();
  const { run, work, root } = await inBackground("@dev migra a cobrança");
  await finish(run, "done");
  expect((await threadOf(root))?.state).toBe("closed");
  const again = await f.db.transaction((tx) => reopenWork(tx, work.id));
  expect(again).toMatchObject({ status: "live", threadReopened: true });
  expect(await threadOf(root)).toMatchObject({ state: "open", closedAt: null });

  await f.db
    .update(schema.threads)
    .set({ state: "closed", closedBy: f.owner.id, closedAt: new Date() })
    .where(eq(schema.threads.rootMessageId, root));
  const later = await f.db.transaction((tx) => reopenWork(tx, work.id));
  expect(later?.threadReopened).toBe(false);
  expect(await threadOf(root)).toMatchObject({ state: "closed", closedBy: f.owner.id });
});

test("a work moved out of a turn that replies in threads reports in that thread, which stays as before", async () => {
  f = await setup();
  await updateChannel(f.db, f.owner.id, f.org.id, f.general.id, { replyInThreads: true });
  const run = await working("@dev migra a cobrança");
  expect(run.replyInThread).toBe(true);
  // Moved to the background, it reports in the thread it was asked in: no thread of its own, nothing closes it.
  const out = await moveToBackground(deps(), run.id, { how: "agent", title: "Migrar", say: "Vou cuidar." });
  expect(out?.work.ownThread).toBe(false);
  const [current] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.id));
  await finish(current as AgentRun, "done");
  expect((await threadOf(run.threadRootId))?.state ?? "open").toBe("open");
});
