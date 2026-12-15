import { afterEach, describe, expect, test } from "bun:test";
import { asc, eq, schema } from "@agenteschat/db";
import {
  type AgentRun,
  consultationConversation,
  createAgent,
  endWork,
  insertMessage,
  listMessages,
  onConsultedRunFinished,
  openDm,
  postPersonMessage,
  type ToolContext,
} from "../src";
import { startOrJoinRun } from "../src/dispatch";
import { reachOf, settleReach } from "../src/reach";
import { replyThreadOf } from "../src/runs";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const addAgent = (name: string) =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle: name.toLowerCase(), role: "Engineering", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );

/** A run of @dev on the person's top-level message in `channelId`. */
async function devRun(body: string, channelId = f.general.id) {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      stretchId: trigger.id,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

/** Use the actual request path to distinguish an explicit thread from an ordinary hand-off. */
async function askedInThread(body: string) {
  const root = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: `/thread @dev ${body}`,
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, root.id));
  if (!run?.replyInThread) throw new Error("Missing requested thread");
  return run;
}

const ctxOf = (run: AgentRun): ToolContext => ({
  db: f.db,
  orgId: run.orgId,
  agentId: run.agentId,
  runId: run.id,
  channelId: run.channelId,
  threadRootId: run.threadRootId,
  triggerMessageId: run.triggerMessageId,
  replyInThread: run.replyInThread,
});

const call = async (run: AgentRun, name: "tell_agent" | "ask_agent", input: Record<string, unknown>) => {
  if (!f.tools) throw new Error("no tools");
  const out = await f.tools.invoke(ctxOf(await runOf(run.id)), { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
  return out.type === "result" ? out.output : null;
};
const tell = (run: AgentRun, agent: string, message: string, more: Record<string, unknown> = {}) =>
  call(run, "tell_agent", { agent, message, ...more });

const consultations = () =>
  f.db
    .select()
    .from(schema.agentConsultations)
    .orderBy(asc(schema.agentConsultations.createdAt), asc(schema.agentConsultations.id));
const works = () => f.db.select().from(schema.agentWorks).orderBy(asc(schema.agentWorks.startedAt));
const runOf = async (id: string | null | undefined) => {
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, id ?? ""));
  if (!run) throw new Error("no run");
  return run;
};

/** @dev hands the job to @atlas, which hands part of it on to @mila: the chain of one request. */
async function chain() {
  const atlas = await addAgent("Atlas");
  const mila = await addAgent("Mila");
  const dev = await devRun("@dev ship the pricing page");
  await tell(dev, "@atlas", "Ship the pricing page.");
  const toAtlas = (await consultations())[0];
  const atlasRun = await runOf(toAtlas?.targetRunId);
  await tell(atlasRun, "@mila", "Write the pricing page's copy.");
  const toMila = (await consultations()).find((c) => c.askerRunId === atlasRun.id);
  return { atlas, mila, dev, atlasRun, toAtlas, toMila };
}

describe("a hand-off stays where the person asked: the turn and the chain answer in the main conversation", () => {
  test("the turn that hands work on stays in the main timeline, and every work of the chain reports there", async () => {
    f = await setup({ askAgent: true });
    const { dev } = await chain();
    const after = await runOf(dev.id);
    expect(after.replyInThread).toBe(false);
    expect(replyThreadOf(after)).toBeNull();
    const all = await works();
    expect(all).toHaveLength(2);
    for (const w of all) expect(w).toMatchObject({ channelId: f.general.id, handedThreadId: null });
    // Nothing marks the person's message as a hand-off thread.
    const [trigger] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, dev.triggerMessageId));
    expect(trigger?.meta.handOffThread).toBeUndefined();
  });

  test("in a DM with the agent too", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const dev = await devRun("ship the pricing page", dm.id);
    await tell(dev, "@atlas", "Ship the pricing page.");
    expect((await runOf(dev.id)).replyInThread).toBe(false);
    expect((await works())[0]).toMatchObject({ channelId: dm.id, handedThreadId: null });
  });

  for (const place of ["DM", "channel"]) {
    test(`the person's next message in the ${place} is answered in the main conversation, not in a thread`, async () => {
      f = await setup({ askAgent: true });
      await addAgent("Atlas");
      const channel = place === "DM" ? await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }) : f.general;
      const dev = await devRun("@dev ship the pricing page", channel.id);
      await tell(dev, "@atlas", "Ship the pricing page.");
      const next = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, channel.id, {
        body: place === "DM" ? "What is on the calendar?" : "@dev what is on the calendar?",
      });
      // Whether it joins the turn still going or starts one of its own, the answer is in the main timeline.
      const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
      const answering = runs.find((r) => r.triggerMessageId === next.id || r.pendingMessageIds.includes(next.id));
      if (!answering) throw new Error("nobody answers the message");
      expect(replyThreadOf(answering)).toBeNull();
    });
  }

  test("a hand-off that isn't sent (the same note again) leaves the turn where it answers", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    await tell(await devRun("@dev ship the pricing page"), "@atlas", "Ship the pricing page.");
    const again = await devRun("@dev ship the pricing page, please");
    const out = await tell(again, "@atlas", "Ship the pricing page.");
    expect(out?.content).toContain("wasn't sent again");
    expect((await runOf(again.id)).replyInThread).toBe(false);
  });

  test("news only (heads_up) leaves the turn where it answers", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dev = await devRun("@dev tell atlas the deploy finished");
    await tell(dev, "@atlas", "The deploy finished.", { heads_up: true });
    expect((await runOf(dev.id)).replyInThread).toBe(false);
  });

  test("the main timeline shows the hand-off as a line, and the agents' talk opens from there", async () => {
    f = await setup({ askAgent: true });
    const { atlas, dev, toAtlas, toMila } = await chain();
    // The turn says who has it, in the main timeline, as it ends.
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: dev.id, hop: dev.hop },
      body: "Atlas has it.",
    });
    const top = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(top.some((m) => m.threadId)).toBe(false);
    const reply = top.find((m) => m.id === said.id);
    expect(reply?.handedWorks?.map((w) => [w.handedBy?.agentId, w.agentId])).toEqual([[f.agent.id, atlas.id]]);
    // Each exchange of the chain opens from the person's conversation, though its asker answered in the agents' DM.
    for (const c of [toAtlas, toMila])
      expect((await consultationConversation(f.db, f.org.id, f.general.id, c?.id ?? ""))?.consultation.id).toBe(
        c?.id ?? "",
      );
  });
});

describe("one coordinator per job", () => {
  test("tell_agent to an agent a delegate already brought in starts nothing and names the lead", async () => {
    f = await setup({ askAgent: true });
    const { dev, mila } = await chain();
    const before = (await consultations()).length;
    const out = await tell(dev, "@mila", "Write the pricing copy.");
    expect(out?.content).toBe(
      "@mila is already on this job through @atlas, which coordinates it: one agent leads a job, so nothing was sent. What @mila needs from you goes through @atlas. Carry on with your own part.",
    );
    expect(out?.data).toMatchObject({ agentNote: { duplicate: true, agentId: mila.id, through: "atlas" } });
    expect(await consultations()).toHaveLength(before);
  });

  test("a question to that agent still goes: questions make no double work", async () => {
    f = await setup({ askAgent: true });
    const { dev, mila } = await chain();
    const out = await call(dev, "ask_agent", { agent: "@mila", question: "What copy goes on the pricing page?" });
    expect(out?.content).not.toContain("already on this job");
    expect((await consultations()).filter((c) => c.targetAgentId === mila.id && c.kind === "question")).toHaveLength(1);
  });

  test("the lead may not hand work to an agent the one above it already handed work to", async () => {
    f = await setup({ askAgent: true });
    const atlas = await addAgent("Atlas");
    const mila = await addAgent("Mila");
    const dev = await devRun("@dev ship the pricing page");
    // The caller hands to the helper first, then to the lead, in the same turn.
    await tell(dev, "@mila", "Write the pricing page's copy.");
    await tell(dev, "@atlas", "Ship the pricing page.");
    const toAtlas = (await consultations()).find((c) => c.targetAgentId === atlas.id);
    const before = (await consultations()).length;
    const out = await tell(await runOf(toAtlas?.targetRunId), "@mila", "Write the copy for the pricing page.");
    // Dev hears Atlas's reply, so that is where Atlas's need goes.
    expect(out?.content).toContain("Say what you need from @mila in your reply to @dev.");
    expect(out?.data).toMatchObject({ agentNote: { duplicate: true, agentId: mila.id, through: "dev" } });
    expect(await consultations()).toHaveLength(before);
  });

  test("an agent's @mention of an agent a delegate already brought in is that delivery, nothing new", async () => {
    f = await setup({ askAgent: true });
    const { dev, mila, toMila } = await chain();
    // Mila answers the person only through other agents: Dev's @mention of it goes as a note (`settleReach`).
    const bob = await addMember(f.db, f.org.id, "member", "bob");
    await f.db
      .update(schema.agents)
      .set({ ownerUserId: bob.id, audienceMode: "owner" })
      .where(eq(schema.agents.id, mila.id));
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: dev.triggerMessageId,
      author: { type: "agent", agentId: f.agent.id, runId: dev.id, hop: 1 },
      body: "@mila the copy, please.",
    });
    const before = (await consultations()).length;
    await settleReach({ db: f.db, pubsub: f.pubsub }, said, { blocked: [mila.id] });
    expect(await consultations()).toHaveLength(before);
    const [entry] = reachOf(
      (await f.db.select().from(schema.messages).where(eq(schema.messages.id, said.id)))[0]?.meta,
    );
    expect(entry).toMatchObject({ agentId: mila.id, consultationId: toMila?.id });
  });

  test("a later turn of the same agent in that thread is held to it too", async () => {
    f = await setup({ askAgent: true });
    const { dev } = await chain();
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: dev.triggerMessageId,
      author: { type: "person", userId: f.owner.id },
      body: "@dev and the copy?",
    });
    const [later] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: dev.triggerMessageId,
        triggerMessageId: said.id,
        trigger: "mention",
        hop: 1,
        stretchId: said.id,
      })
      .returning();
    if (!later) throw new Error("no run");
    const out = await tell(later, "@mila", "Write the pricing copy.");
    expect(out?.content).toContain("through @atlas");
  });

  test("once the lead's hand-off closed, the agent may be asked again", async () => {
    f = await setup({ askAgent: true });
    const { dev, toMila } = await chain();
    await f.db
      .update(schema.agentConsultations)
      .set({ status: "answered", answer: "Done.", answeredAt: new Date() })
      .where(eq(schema.agentConsultations.id, toMila?.id ?? ""));
    const out = await tell(dev, "@mila", "Now the FAQ copy.");
    expect(out?.content).not.toContain("already on this");
  });
});

describe("a lead still waiting on its helpers", () => {
  test("that finished stays open until they're back: the agent above hears once", async () => {
    f = await setup({ askAgent: true });
    const { toAtlas, atlasRun } = await chain();
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, atlasRun.id));
    await onConsultedRunFinished({ db: f.db, pubsub: f.pubsub }, atlasRun, "done");
    expect((await consultations()).find((c) => c.id === toAtlas?.id)?.status).toBe("open");
  });

  test("that failed still wakes the agent above when the judge sees a step of its own", async () => {
    f = await setup({ askAgent: true, judge: (kind) => (kind === "hand_off_next" ? 0.9 : undefined) });
    const { dev, toAtlas, toMila, atlasRun } = await chain();
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, dev.id));
    const [failed] = await f.db
      .update(schema.agentRuns)
      .set({ status: "failed", error: "provider_error: 529" })
      .where(eq(schema.agentRuns.id, atlasRun.id))
      .returning();
    if (!failed) throw new Error("no run");
    await endWork({ db: f.db, pubsub: f.pubsub }, failed, "failed");
    await onConsultedRunFinished(
      { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
      failed,
      "failed",
      "provider_error: 529",
    );
    const rows = await consultations();
    expect(rows.find((c) => c.id === toAtlas?.id)?.status).toBe("failed");
    expect(rows.find((c) => c.id === toMila?.id)?.status).toBe("open");
    const devRuns = (await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === f.agent.id);
    expect(devRuns).toHaveLength(2);
  });
});

describe("coordination at the boundaries of a job", () => {
  test("a hand-off thread from before the upgrade accepts follow-ups without pulling the main DM into it", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const dev = await devRun("Plan the workshop.", dm.id);
    // Stored by the old hand-off transaction. New deliveries must preserve that existing destination.
    await f.db
      .update(schema.messages)
      .set({ meta: { handOffThread: true } })
      .where(eq(schema.messages.id, dev.triggerMessageId));
    await f.db.update(schema.agentRuns).set({ replyInThread: true }).where(eq(schema.agentRuns.id, dev.id));
    await tell(dev, "@atlas", "Find the room.");
    expect((await works())[0]?.handedThreadId).toBe(dev.triggerMessageId);
    const send = async (body: string, threadId?: string) =>
      f.db.transaction(async (tx) => {
        const message = await insertMessage(tx, {
          orgId: f.org.id,
          channelId: dm.id,
          threadId,
          author: { type: "person", userId: f.owner.id },
          body,
        });
        return startOrJoinRun(tx, message, dev.agentId, "dm");
      });
    expect(await send("For six people.", dev.triggerMessageId)).toEqual({ joined: dev.id });
    expect(await send("Draft the new brief.")).toHaveProperty("created");
  });

  test("a question and a hand-off racing in the main conversation both stay there", async () => {
    f = await setup({ askAgent: true });
    const events = f.listen(f.general.id);
    await addAgent("Atlas");
    await addAgent("Mila");
    const dev = await devRun("@dev prepare the outline");
    await Promise.all([
      call(dev, "ask_agent", { agent: "@mila", question: "Who attends?" }),
      tell(dev, "@atlas", "Draft the outline."),
    ]);
    expect((await runOf(dev.id)).replyInThread).toBe(false);
    expect(events.filter((e) => e.type === "agent.thinking" && e.runId === dev.id)).toHaveLength(0);
    expect(
      events
        .filter((e) => e.type === "agent.consulting" && e.runId === dev.id)
        .map((e) => "threadId" in e && e.threadId),
    ).toEqual([null, null]);
  });

  test("two equal parallel hand-offs from a lead to different helpers start only one job", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    await addAgent("Mila");
    const dev = await devRun("@dev draft the manual");
    await Promise.all([tell(dev, "@atlas", "Draft the manual."), tell(dev, "@mila", "DRAFT THE MANUAL!")]);
    expect(await works()).toHaveLength(1);
    expect((await consultations()).filter((c) => c.closeReason === "delivered")).toHaveLength(1);
  });

  test("two explicit threads handed to one helper by the same person keep distinct work and replies", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const first = await askedInThread("draft the script");
    const second = await askedInThread("check the drawings");
    await tell(first, "@atlas", "Draft the script.");
    await tell(second, "@atlas", "Review the drawings.");
    const [a, b] = await consultations();
    expect(a?.targetRunId).toBeTruthy();
    expect(b?.targetRunId).toBeTruthy();
    expect(b?.targetRunId).not.toBe(a?.targetRunId);
    const all = await works();
    expect(all.map((w) => w.handedThreadId).sort()).toEqual([first.triggerMessageId, second.triggerMessageId].sort());
    for (const request of [first, second]) {
      const [root] = await listMessages(f.db, f.owner.id, f.org.id, request.channelId, {
        threadId: request.triggerMessageId,
      });
      expect(root?.handedWorks?.map((w) => w.homeThreadId)).toEqual([request.triggerMessageId]);
    }
  });
  test("a lead and its delegate handing off concurrently only start one work for the helper", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    const helper = await addAgent("Mila");
    const dev = await devRun("@dev prepare the guide");
    await tell(dev, "@atlas", "Prepare the guide.");
    const atlas = await runOf((await consultations())[0]?.targetRunId);
    const replies = await Promise.all([
      tell(dev, "@mila", "Check the guide for missing details."),
      tell(atlas, "@mila", "Check the guide for omissions."),
    ]);
    const jobs = (await consultations()).filter((c) => c.targetAgentId === helper.id);
    expect(jobs).toHaveLength(1);
    expect(replies.filter((o) => o?.content.includes("already on this job"))).toHaveLength(1);
  });
  test("two agents called by the same message cannot start the same helper twice", async () => {
    f = await setup({ askAgent: true });
    const peer = await addAgent("Atlas");
    const helper = await addAgent("Mila");
    const dev = await devRun("@dev @atlas organize the guide");
    const [other] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: dev.orgId,
        agentId: peer.id,
        channelId: dev.channelId,
        threadRootId: dev.threadRootId,
        triggerMessageId: dev.triggerMessageId,
        trigger: "mention",
        hop: 1,
        stretchId: dev.stretchId,
      })
      .returning();
    if (!other) throw new Error("Missing second lead");
    await Promise.all([tell(dev, "@mila", "Check the outline."), tell(other, "@mila", "Review the outline.")]);
    expect((await consultations()).filter((c) => c.targetAgentId === helper.id)).toHaveLength(1);
  });

  test("two helpers of a common lead cannot give the same third helper a second job on that request", async () => {
    f = await setup({ askAgent: true });
    await addAgent("Atlas");
    await addAgent("Mila");
    const reviewer = await addAgent("Rio");
    const dev = await devRun("@dev prepare the guide");
    await tell(dev, "@atlas", "Prepare the guide.");
    await tell(dev, "@mila", "Prepare its layout.");
    const [a, b] = await consultations();
    await tell(await runOf(a?.targetRunId), "@rio", "Review the guide.");
    const out = await tell(await runOf(b?.targetRunId), "@rio", "Check the guide for omissions.");
    expect((await consultations()).filter((c) => c.targetAgentId === reviewer.id)).toHaveLength(1);
    expect(out?.data).toMatchObject({ agentNote: { duplicate: true, through: "atlas" } });
  });
});
