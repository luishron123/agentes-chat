import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { createChannel, insertMessage, reviewItems } from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(() => f.close());
let n = 0;
const send = (
  body: string,
  channelId = f.general.id,
  runId: string | null = null,
  meta: Record<string, unknown> = {},
) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    body,
    meta,
    author: runId
      ? { type: "agent", agentId: f.agent.id, hop: 1, runId }
      : { type: "agent", agentId: f.agent.id, hop: 1, runId: null, stretchId: null },
    createdAt: new Date(1700000000000 + n++ * 1000),
  });

test("one marked item follows only the same agent's replies to the person's explicit requests", async () => {
  const { id } = await send("first");
  const read = () => reviewItems(f.db, f.owner.id, f.org.id, [id, id]);
  let anchor = id;
  for (let i = 1; i <= 3; i++) {
    const request = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      body: "revise",
      author: { type: "person", userId: f.owner.id },
      meta: { replyTo: { messageId: anchor } },
      createdAt: new Date(1700000000000 + n++ * 1000),
    });
    const runId = crypto.randomUUID();
    await f.db.insert(schema.agentRuns).values({
      id: runId,
      orgId: f.org.id,
      channelId: f.general.id,
      agentId: f.agent.id,
      triggerMessageId: request.id,
      threadRootId: request.id,
      hop: 1,
      trigger: "mention",
      status: "running",
    });
    expect(await read()).toMatchObject([{ sourceId: id, messageId: anchor, working: true }]);
    anchor = (await send(`revision ${i}`, f.general.id, runId)).id;
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, runId));
  }
  await send("unrelated");
  expect(await read()).toMatchObject([{ sourceId: id, messageId: anchor, text: "revision 3", working: false }]);
});
test("ten versions become the last visible one and the same file in a private conversation cannot leak", async () => {
  const other = await addMember(f.db, f.org.id, "member", "other");
  const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "private", visibility: "private" });
  const fileId = crypto.randomUUID();
  const make = (version: number, channel = f.general.id) =>
    send(`v${version}`, channel, null, { artifacts: [{ id: fileId, version }] });
  const first = await make(1);
  for (let i = 2; i <= 10; i++) await make(i);
  const hidden = await make(11, secret.id);
  expect(await reviewItems(f.db, f.owner.id, f.org.id, [first.id])).toMatchObject([{ text: "v10", fileId }]);
  expect(await reviewItems(f.db, other.id, f.org.id, [hidden.id])).toEqual([]);
  await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, first.id));
  expect(await reviewItems(f.db, f.owner.id, f.org.id, [first.id])).toEqual([]);
});
