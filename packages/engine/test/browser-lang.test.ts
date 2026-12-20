import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { machineScope } from "../src/right-hand-seats";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeAll(async () => {
  f = await setup();
});
afterAll(() => f.close());

test("an agent's browser requests carry its person's language, so its agents on one computer read the same pages", async () => {
  const hub = { status: async () => null, agentsChanged: async () => {} };
  const ctx = { db: f.db, orgId: f.org.id, agentId: f.agent.id };
  await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
  await f.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, f.owner.id));
  expect(await machineScope(hub, ctx, "m1")).toMatchObject({ id: f.agent.id, lang: "pt-BR" });
  // No person who chose a language: the computer's own stays.
  await f.db.update(schema.users).set({ locale: null }).where(eq(schema.users.id, f.owner.id));
  expect(await machineScope(hub, ctx, "m1")).not.toHaveProperty("lang");
});
