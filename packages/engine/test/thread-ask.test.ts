import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { createAgentRuns, drainOutbox, getMessage, type Message, openDm, postPersonMessage } from "../src";
import { threadAsk } from "../src/thread-ask";
import { type Fixture, setup } from "./fixtures";

/**
 * "/thread" at the start of a person's message in a channel's main timeline: the agents answer it in the thread under
 * it, for that one message, while the channel keeps replying in the channel.
 */

setDefaultTimeout(60_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const say = (body: string, options: { channelId?: string; threadId?: string } = {}) =>
  postPersonMessage(deps(), f.owner.id, f.org.id, options.channelId ?? f.general.id, {
    body,
    ...(options.threadId ? { threadId: options.threadId } : {}),
  });
const runs = () => f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
const row = async (id: string) => (await f.db.select().from(schema.messages).where(eq(schema.messages.id, id)))[0];
const postsOf = async (agentId = f.agent.id) =>
  (await f.db.select().from(schema.messages).orderBy(schema.messages.createdAt)).filter(
    (m) => m.authorAgentId === agentId,
  );

test("threadAsk takes a leading /thread off the words", () => {
  expect(threadAsk("/thread @dev confere as lojas")).toEqual({ body: "@dev confere as lojas", asked: true });
  expect(threadAsk("  /THREAD\n@dev confere")).toEqual({ body: "@dev confere", asked: true });
  expect(threadAsk("/thread")).toEqual({ body: "", asked: true });
  expect(threadAsk("/threads @dev")).toEqual({ body: "/threads @dev", asked: false });
  expect(threadAsk("@dev /thread confere")).toEqual({ body: "@dev /thread confere", asked: false });
});

test("/thread in a channel that replies in the channel: the reply goes in the thread under the message", async () => {
  f = await setup({ reply: () => ({ chunks: ["Conferi as lojas."] }) });
  const asking = await say("/thread @dev confere as lojas");
  await drainOutbox(f.db, f.handlers);

  expect(await row(asking.id)).toMatchObject({ body: "@dev confere as lojas", threadId: null });
  expect((await row(asking.id))?.meta).toMatchObject({ askThread: true });
  const [run] = await runs();
  expect(run).toMatchObject({ threadRootId: asking.id, triggerMessageId: asking.id, replyInThread: true });
  const [reply] = await postsOf();
  expect(reply).toMatchObject({ body: "Conferi as lojas.", threadId: asking.id });
  const [opened] = await f.db.select().from(schema.threads).where(eq(schema.threads.rootMessageId, asking.id));
  expect(opened?.openedByReplyAt).not.toBeNull();
});

test("without /thread the same channel still answers in the channel", async () => {
  f = await setup({ reply: () => ({ chunks: ["Conferi."] }) });
  await say("@dev confere as lojas");
  await drainOutbox(f.db, f.handlers);

  const [run] = await runs();
  expect(run?.replyInThread).toBe(false);
  const [reply] = await postsOf();
  expect(reply?.threadId).toBeNull();
});

test("/thread joins no run of the agent at work in the channel: it starts its own under the message", async () => {
  f = await setup({ reply: () => ({ chunks: ["Ok."] }) });
  const first = await say("@dev confere as lojas");
  const [working] = await runs();
  expect(working?.status).toBe("queued");
  const second = await say("/thread @dev vê o deploy");

  const all = await runs();
  expect(all.map((r) => [r.triggerMessageId, r.replyInThread])).toEqual([
    [first.id, false],
    [second.id, true],
  ]);
  expect(all[0]?.pendingMessageIds).toEqual([]);
});

test("the router's pick for a /thread message answers under it and joins no run", async () => {
  f = await setup({ reply: () => ({ chunks: ["Ok."] }) });
  await say("@dev confere as lojas");
  const [working] = await runs();
  const asking = await say("/thread e o backup?");
  const message = (await getMessage(f.db, f.org.id, asking.id)) as Message;
  await f.db.transaction((tx) => createAgentRuns(tx, message, [f.agent.id], "router", { joinChannelRun: true }));

  const started = (await runs()).filter((r) => r.triggerMessageId === asking.id);
  expect(started.map((r) => [r.threadRootId, r.replyInThread])).toEqual([[asking.id, true]]);
  expect((await runs()).find((r) => r.id === working?.id)?.pendingMessageIds).toEqual([]);
});

test("in a thread or a DM, /thread is plain words", async () => {
  f = await setup({ reply: () => ({ chunks: ["Ok."] }) });
  const root = await say("@dev confere as lojas");
  await drainOutbox(f.db, f.handlers);
  const inThread = await say("/thread @dev e agora?", { threadId: root.id });
  expect(await row(inThread.id)).toMatchObject({ body: "/thread @dev e agora?", threadId: root.id });

  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const inDm = await say("/thread confere", { channelId: dm.id });
  expect((await row(inDm.id))?.body).toBe("/thread confere");
  const run = (await runs()).find((r) => r.triggerMessageId === inDm.id);
  expect(run?.replyInThread ?? false).toBe(false);
});

test("while a /thread run works, the next request in the channel starts its own run there; a reply in the thread joins", async () => {
  f = await setup({ reply: () => ({ chunks: ["Ok."] }) });
  const first = await say("/thread @dev confere o pedido A");
  const second = await say("@dev responde aqui sobre o pedido B");
  const inThread = await say("@dev e o frete do A?", { threadId: first.id });

  const all = await runs();
  const threadRun = all.find((r) => r.triggerMessageId === first.id);
  expect(threadRun?.pendingMessageIds).toEqual([inThread.id]);
  const channelRun = all.find((r) => r.triggerMessageId === second.id);
  expect(channelRun).toMatchObject({ threadRootId: second.id, replyInThread: false });
});
