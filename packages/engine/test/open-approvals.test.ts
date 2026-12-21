import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  addChannelMember,
  approvalClaimCheck,
  approvalContext,
  createAgent,
  createAgentConversation,
  createChannel,
  drainOutbox,
  insertMessage,
  MAX_OPEN_APPROVALS,
  NEW_AGENT_DEFAULTS,
  openApprovalsOf,
  openDm,
  openPersonAgentDm,
  openRequestsBlock,
  postPersonMessage,
  withApprovalSnapshot,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const HOUR = 3_600_000;

/** A card of `agentId` in `channelId` on a message there, asked `hoursAgo`. */
async function card(
  channelId: string,
  title: string,
  options: {
    threadId?: string;
    agentId?: string;
    status?: "pending" | "approved";
    hoursAgo?: number;
    expiresIn?: number;
  } = {},
) {
  const agentId = options.agentId ?? f.agent.id;
  const message = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body: title,
    threadId: options.threadId,
  });
  const [row] = await f.db
    .insert(schema.approvals)
    .values({
      orgId: f.org.id,
      agentId,
      channelId,
      threadRootId: options.threadId ?? message.id,
      messageId: message.id,
      toolUseId: crypto.randomUUID(),
      tool: "github_merge_pull_request",
      scope: "github:write",
      params: {},
      actionHash: crypto.randomUUID(),
      title,
      status: options.status ?? "pending",
      createdAt: new Date(Date.now() - (options.hoursAgo ?? 1) * HOUR),
      expiresAt: new Date(Date.now() + (options.expiresIn ?? 24) * HOUR),
    })
    .returning();
  return { id: row?.id as string, messageId: message.id };
}

test("the agent reads its own pending cards workspace-wide, newest first; others' and private ones stay out", async () => {
  f = await setup();
  const bea = await addMember(f.db, f.org.id, "member", "Bea");
  const here = await createChannel(f.db, f.owner.id, f.org.id, {
    name: "launch",
    visibility: "private",
    members: [{ userId: bea.id }, { agentId: f.agent.id }],
  });
  const closed = await createChannel(f.db, f.owner.id, f.org.id, { name: "finance", visibility: "private" });
  const ops = await createAgent(f.db, f.owner.id, f.org.id, { name: "Ops", handle: "ops" }, NEW_AGENT_DEFAULTS);

  const inHere = await card(here.id, "Merge PR #42 into main", { hoursAgo: 1 });
  await card(f.general.id, "Deploy the docs site", { hoursAgo: 2 });
  // Bea reads this conversation but not that one: what and where stay there.
  await card(closed.id, "Pay the example.com invoice", { hoursAgo: 3 });
  const sealed = await card(here.id, "Send the sealed report", { hoursAgo: 4 });
  await f.db
    .insert(schema.confidentialThreads)
    .values({ orgId: f.org.id, channelId: here.id, rootMessageId: sealed.messageId });
  await card(here.id, "Another agent's card", { agentId: ops.id });
  await card(here.id, "Already approved", { status: "approved" });
  await card(here.id, "Expired", { expiresIn: -1 });

  const cards = await openApprovalsOf(f.db, f.org.id, f.agent.id, here.id);
  expect(cards.map((c) => [c.title, c.shown])).toEqual([
    ["Merge PR #42 into main", true],
    ["Deploy the docs site", true],
    ["Pay the example.com invoice", false],
    ["Send the sealed report", false],
  ]);
  expect(cards[0]?.link).toContain(`/org/${f.org.id}/c/${here.id}?m=${inHere.messageId}`);

  const block = openRequestsBlock([], cards) ?? "";
  expect(block).toContain("# Your open requests");
  expect(block).toContain('- "Merge PR #42 into main" (`github_merge_pull_request`), in #launch (');
  expect(block).toContain('- "Deploy the docs site" (`github_merge_pull_request`), in #general (');
  expect(block).toContain("asked 1 h ago, expires in 24 h");
  expect(block).not.toContain("invoice");
  expect(block).not.toContain("finance");
  expect(block).not.toContain("sealed");
  expect(block.match(/- a card in a private conversation, /g)).toHaveLength(2);
  // No withdraw rule for cards: the agent can't take one back.
  expect(block).not.toContain("withdraw_request");

  // From #finance, whose only reader (the owner) also reads #launch, the card in #launch is described.
  const fromFinance = await openApprovalsOf(f.db, f.org.id, f.agent.id, closed.id);
  expect(fromFinance.find((c) => c.title === "Merge PR #42 into main")?.shown).toBe(true);

  // Where no person reads, a private conversation's card stays undescribed.
  const [agentsDm] = await f.db
    .insert(schema.channels)
    .values({ orgId: f.org.id, name: "agents", kind: "dm", visibility: "private", createdByUserId: f.owner.id })
    .returning();
  if (!agentsDm) throw new Error("no channel");
  await f.db.insert(schema.channelMembers).values([
    { orgId: f.org.id, channelId: agentsDm.id, agentId: f.agent.id },
    { orgId: f.org.id, channelId: agentsDm.id, agentId: ops.id },
  ]);
  const fromAgents = await openApprovalsOf(f.db, f.org.id, f.agent.id, agentsDm.id);
  expect(fromAgents.map((c) => [c.title, c.shown])).toEqual([
    ["Merge PR #42 into main", false],
    ["Deploy the docs site", true],
    ["Pay the example.com invoice", false],
    ["Send the sealed report", false],
  ]);
});

test("an agent's pending cards stay with the extra chat, even with the same agent and owner", async () => {
  f = await setup();
  const primary = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const another = () =>
    createAgentConversation(f, f.owner.id, f.org.id, {
      agentId: f.agent.id,
      requestId: crypto.randomUUID(),
    });
  const a = await another();
  const b = await another();
  await card(primary.id, "Primary", { hoursAgo: 4 });
  await card(a.channelId, "First", { hoursAgo: 3 });
  await card(f.general.id, "General", { hoursAgo: 2 });
  // Newer unrelated cards must not push this chat's own request past the cap.
  for (let i = 0; i < MAX_OPEN_APPROVALS + 1; i++) await card(b.channelId, "Second");
  const titles = async (id: string) => (await openApprovalsOf(f.db, f.org.id, f.agent.id, id)).map((c) => c.title);
  expect(await titles(a.channelId)).toEqual(["First"]);
  expect(await titles(primary.id)).toEqual(["General", "Primary"]);
  expect(await titles(f.general.id)).toEqual(["General", "Primary"]);
  expect(await titles(b.channelId)).toEqual(Array(MAX_OPEN_APPROVALS + 1).fill("Second"));
});

test("a pending approval names the thread and links to the card, with neither detail in a wider conversation", async () => {
  f = await setup();
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  const agentId = f.agent.id;
  const root = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId: f.owner.id },
    body: "A entrega",
  });
  const nested = await card(dm.id, "Publish the update", { threadId: root.id });
  const main = await card(dm.id, "Check the draft");
  const here = openRequestsBlock([], await openApprovalsOf(f.db, f.org.id, agentId, dm.id));
  expect(here).toContain("in a DM thread");
  expect(here).toContain(`/threads/${root.id}?m=${nested.messageId}`);
  expect(here).toContain("in a DM (");
  expect(here).toContain(`/c/${dm.id}?m=${main.messageId}`);
  const other = await addMember(f.db, f.org.id, "member", "Ana");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: other.id });
  const post = await card(f.general.id, "Review the theme");
  const reply = await card(f.general.id, "Publish the theme", { threadId: post.messageId });
  const outside = openRequestsBlock([], await openApprovalsOf(f.db, f.org.id, agentId, f.general.id));
  expect(outside).toContain("in a thread in #general");
  expect(outside).toContain(`/threads/${post.messageId}?m=${reply.messageId}`);
  expect(outside).toContain("a card in a private conversation");
  expect(outside).not.toContain(root.id);
  expect(outside).not.toContain(nested.messageId);
  expect(outside).not.toContain("DM thread");
  expect(outside).not.toContain("Publish the update");
});

test("past the cap the block says older cards wait too", async () => {
  f = await setup();
  for (let i = 0; i < MAX_OPEN_APPROVALS + 2; i++) await card(f.general.id, `Card ${i}`, { hoursAgo: i + 1 });
  const cards = await openApprovalsOf(f.db, f.org.id, f.agent.id, f.general.id);
  expect(cards).toHaveLength(MAX_OPEN_APPROVALS + 1);
  const block = openRequestsBlock([], cards) ?? "";
  expect(block).toContain('"Card 0"');
  expect(block).not.toContain(`"Card ${MAX_OPEN_APPROVALS}"`);
  expect(block).toContain("- and older ones");
  expect(openRequestsBlock([], [])).toBeNull();
});

test("a run with tools reads its pending cards in its prompt", async () => {
  f = await setup({ askUser: true, reply: () => ({ chunks: ["Ok."] }) });
  const elsewhere = await createChannel(f.db, f.owner.id, f.org.id, { name: "deploys" });
  await addChannelMember(f.db, f.owner.id, f.org.id, elsewhere.id, { agentId: f.agent.id });
  await card(elsewhere.id, "Roll back the API to v2");
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev hi" });
  await drainOutbox(f.db, f.handlers);
  const call = f.provider.calls.find((c) => JSON.stringify(c.request.messages).includes("@dev hi"));
  const system = systemText(call?.request.system ?? "");
  expect(system).toContain("# Your open requests");
  expect(system).toContain('- "Roll back the API to v2" (`github_merge_pull_request`), in #deploys (');
});

const place = () => ({ orgId: f.org.id, channelId: f.general.id, agentId: f.agent.id, personId: f.owner.id });
async function shownCard(title: string, agentId = f.agent.id, expiresIn = 24) {
  const c = await card(f.general.id, title, { agentId, expiresIn });
  await f.db.update(schema.approvals).set({ ownerUserId: f.owner.id }).where(eq(schema.approvals.id, c.id));
  await f.db
    .update(schema.messages)
    .set({ meta: { approvalId: c.id } })
    .where(eq(schema.messages.id, c.messageId));
  return c;
}

test("a wait can introduce a new card or retire a deleted one without adding context to ordinary messages", async () => {
  f = await setup();
  const initial = [{ text: "Keep this block", turn: true }];
  const check = () => approvalContext(f.db, place());
  expect(withApprovalSnapshot(initial, await check())).toBe(initial);
  const c = await shownCard("Check draft");
  const resumed = withApprovalSnapshot(initial, await check());
  expect(resumed).toHaveLength(2);
  expect(resumed[1]).toMatchObject({ turn: true, found: true, approvalCheck: true });
  expect(resumed[1]?.text).toContain(c.messageId);
  await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, c.messageId));
  const retired = withApprovalSnapshot(resumed, await check());
  expect(retired).toHaveLength(2);
  expect(retired[0]).toBe(initial[0]);
  expect(retired[1]?.text).toContain("Do not infer consent");
  expect(retired[1]?.text).not.toContain(c.messageId);
  expect(withApprovalSnapshot(initial, null)).toBe(initial);
});

test("a coordinator checks a colleague's card, its audience and the actual decision just before sending", async () => {
  f = await setup();
  const peer = await createAgent(f.db, f.owner.id, f.org.id, { name: "Ops", handle: "ops" }, NEW_AGENT_DEFAULTS);
  const person = await addMember(f.db, f.org.id, "member", "Other");
  const c = await shownCard("Publish the sample", peer.id);
  const draft =
    "A equipe já abriu um **pedido de aprovação**. Assim que você aprovar na aba **Aprovações**, o agente continua.";
  const check = () => approvalClaimCheck(f.db, place(), draft, "Qual é o andamento?");
  const waiting = await approvalContext(f.db, place());
  expect(waiting).toContain("Publish the sample");
  expect(waiting).toContain(`?m=${c.messageId}`);
  expect(await check()).toBeNull();
  const other = { ...place(), personId: person.id };
  expect(await approvalContext(f.db, other)).not.toContain("Publish the sample");
  expect(await approvalClaimCheck(f.db, other, draft, "")).not.toBeNull();
  await f.db
    .update(schema.approvals)
    .set({ status: "approved", decidedAt: new Date() })
    .where(eq(schema.approvals.id, c.id));
  const closed = await approvalContext(f.db, place());
  expect(closed).toContain("No visible approval card pending here");
  expect(closed).toContain("newest first: approved");
  expect(closed).not.toContain("Publish the sample");
  expect((await check())?.nudge).toContain("Do not repeat");
  expect(await f.db.select().from(schema.approvals)).toHaveLength(1);
});

test("a deleted, detached, confidential or expired card is never offered to the coordinator", async () => {
  f = await setup();
  const peer = await createAgent(f.db, f.owner.id, f.org.id, { name: "Ops", handle: "ops" }, NEW_AGENT_DEFAULTS);
  const removed = await shownCard("Removed", peer.id);
  await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, removed.messageId));
  const hidden = await shownCard("Hidden", peer.id);
  await f.db
    .insert(schema.confidentialThreads)
    .values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: hidden.messageId });
  await shownCard("Expired", peer.id, -1);
  const detached = await shownCard("Detached", peer.id);
  await f.db.update(schema.messages).set({ meta: {} }).where(eq(schema.messages.id, detached.messageId));
  const closed = await shownCard("Refused", peer.id);
  await f.db
    .update(schema.approvals)
    .set({ status: "refused", decidedAt: new Date() })
    .where(eq(schema.approvals.id, closed.id));
  const context = await approvalContext(f.db, place());
  expect(context).toContain("No visible approval card pending here");
  expect(context).toContain("expired");
  expect(context).toContain("refused");
  expect(context).not.toContain("?m=");
  expect(context).not.toContain("Hidden");
  expect(
    (await approvalClaimCheck(f.db, place(), "Os dois abriram pedidos de aprovação próprios.", ""))?.fallback,
  ).toContain("Nenhum clique");
});

const postStatus = async () => {
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev como está o andamento?",
  });
  await drainOutbox(f.db, f.handlers);
  return (await f.db.select().from(schema.messages)).filter((m) => m.authorType === "agent").map((m) => m.body);
};

test("a stale delegated status is corrected once, without posting the draft or creating any new request", async () => {
  const corrected = "O rascunho está pronto. Ainda vou conferir o resultado.";
  f = await setup({
    askUser: true,
    reply: (_req, call) => ({
      chunks: [call === 1 ? "Já abriu um **pedido de aprovação**. Clique em Aprovar." : corrected],
    }),
  });
  expect(await postStatus()).toEqual([corrected]);
  expect(f.provider.calls).toHaveLength(2);
  expect(JSON.stringify(f.provider.calls[1]?.request.messages)).toContain(
    "Not posted: your draft claims an approval card",
  );
  expect(await f.db.select().from(schema.approvals)).toHaveLength(0);
  expect(await f.db.select().from(schema.agentQuestions)).toHaveLength(0);
});

test("a repeated claim about a nonexistent card falls back without a loop or a fake click", async () => {
  f = await setup({ askUser: true, reply: () => ({ chunks: ["Clique em **Aprovar**."] }) });
  const posted = await postStatus();
  expect(posted).toHaveLength(1);
  expect(posted[0]).toContain("Nenhum clique");
  expect(posted[0]).not.toContain("Clique em");
  expect(f.provider.calls).toHaveLength(2);
  expect(await f.db.select().from(schema.approvals)).toHaveLength(0);
});

test("ordinary decisions, explanations, quotes and external approvals never need a card query", async () => {
  const db = {
    select() {
      throw new Error("unexpected database read");
    },
  } as unknown as Fixture["db"];
  for (const text of [
    "Você aprova o texto?",
    "Já foi aprovado o pedido.",
    "Não clique em Aprovar.",
    "No GitHub, clique em Aprovar.",
    "Como aprovar na aba Aprovações?",
    "> Clique em Aprovar",
    "Aguardo o seu OK.",
    "This was already approved.",
    "Approve the design?",
  ]) {
    expect(await approvalClaimCheck(db, { orgId: "", agentId: "", channelId: "" }, text, "")).toBeNull();
  }
});

test("one agent's other chat cannot back a claim, and a current card does not validate an old link", async () => {
  f = await setup();
  const aside = await createAgentConversation(f, f.owner.id, f.org.id, {
    agentId: f.agent.id,
    requestId: crypto.randomUUID(),
  });
  const c = await shownCard("General only");
  const elsewhere = { ...place(), channelId: aside.channelId };
  const ask = "Abra a aba e clique em Aprovar.";
  expect(await approvalClaimCheck(f.db, place(), ask, "")).toBeNull();
  expect((await approvalClaimCheck(f.db, elsewhere, ask, ""))?.fallback).toContain("Nenhum clique");
  const context = await approvalContext(f.db, elsewhere);
  expect(context).not.toContain(c.messageId);
  expect(context).not.toContain("General only");
  const live = await shownCard("Other request");
  await f.db.update(schema.approvals).set({ status: "canceled" }).where(eq(schema.approvals.id, c.id));
  const claim = (id: string) =>
    approvalClaimCheck(f.db, place(), `${ask} /org/${f.org.id}/c/${f.general.id}?m=${id}`, "");
  expect(await claim(c.messageId)).not.toBeNull();
  expect(await claim(live.messageId)).toBeNull();
});

test("opening an approval card in a thread gives the coordinator the thread link and no extra action", async () => {
  f = await setup();
  const root = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "Check the sample",
  });
  const peer = await createAgent(f.db, f.owner.id, f.org.id, { name: "Ops", handle: "ops" }, NEW_AGENT_DEFAULTS);
  const c = await shownCard("Sample in thread", peer.id);
  await f.db.update(schema.approvals).set({ threadRootId: root.id }).where(eq(schema.approvals.id, c.id));
  await f.db.update(schema.messages).set({ threadId: root.id }).where(eq(schema.messages.id, c.messageId));
  const context = await approvalContext(f.db, place());
  expect(context).toContain(`/threads/${root.id}?m=${c.messageId}`);
  expect(await approvalClaimCheck(f.db, place(), "Click Approve.", "")).toBeNull();
  await f.db
    .insert(schema.confidentialThreads)
    .values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: root.id });
  expect(await approvalContext(f.db, place())).not.toContain(c.messageId);
});

test("a refused or absent approval is not authorization, even if the checking query fails", async () => {
  f = await setup();
  const message = "O arquivo foi preparado.\n\nAprove o pedido de aprovação.";
  const unknown = await approvalClaimCheck(f.db, { ...place(), channelId: "missing" }, message, "");
  expect(unknown?.fallback).toContain("Não consegui confirmar");
  expect(unknown?.fallback).toContain("O arquivo foi preparado.");
  expect(unknown?.fallback).not.toContain("Aprove o pedido");
  expect(unknown?.fallback).not.toContain("Nenhum clique");
  expect(await f.db.select().from(schema.approvals)).toHaveLength(0);
});

test("a teammate wake sees its own live card without treating the teammate as a decision maker", async () => {
  f = await setup();
  const own = await shownCard("Release fixtures");
  const peer = await createAgent(f.db, f.owner.id, f.org.id, { name: "Ops", handle: "ops" }, NEW_AGENT_DEFAULTS);
  const other = await shownCard("Other private details", peer.id);
  const placeWithoutPerson = { ...place(), personId: null };
  const text = await approvalContext(f.db, placeWithoutPerson);
  expect(text).toContain("Release fixtures");
  expect(text).toContain(own.messageId);
  expect(text).not.toContain(other.messageId);
  expect(text).not.toContain("Other private details");
  expect(text).not.toContain("addressed to the person who wrote");
  expect(await approvalClaimCheck(f.db, placeWithoutPerson, "Clique em Aprovar.", "")).not.toBeNull();
  await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, own.messageId));
  expect(await approvalContext(f.db, placeWithoutPerson)).not.toContain(own.messageId);
});

test("external instructions stay intact and a false card loses only its instruction", async () => {
  f = await setup();
  const external = "No Gerenciador de Anúncios, clique em Aprovar para liberar a campanha.";
  const news = "Os 3 criativos aprovados ontem já estão no Drive.";
  const next = "Aproveite e revise o orçamento.";
  const body = [external, news, next].join("\n\n");
  expect(await approvalClaimCheck(f.db, place(), body, "")).toBeNull();
  const mixed = [
    external,
    `Clique em **Aprovar**. ${news}`,
    next,
    "> Clique em Aprovar",
    "Conferi o prazo. Clique em Aprovar.",
  ].join("\n\n");
  const out = await approvalClaimCheck(f.db, place(), mixed, "");
  expect(out?.fallback).toContain("Nenhum clique");
  for (const kept of [external, news, next, "> Clique em Aprovar", "Conferi o prazo."])
    expect(out?.fallback).toContain(kept);
  expect(out?.fallback).not.toContain("**Aprovar**");
  expect(out?.fallback).not.toContain("prazo. Clique");
  const en = await approvalClaimCheck(f.db, place(), "Click Approve. The approved file is ready.", "");
  expect(en?.fallback).toContain("The approved file is ready.");
});
