import { afterEach, expect, test } from "bun:test";
import { createFakeMailConnector, createFakeMailPoller, createFakeMailTester } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import { type InitiativePreferences, initialPreferences, panelSchema } from "@agenteschat/extensions/proactivity";
import { textOf } from "@agenteschat/providers";
import {
  acceptCustomSuggestion,
  actInitiative,
  type CustomDeps,
  connectCustomServer,
  createApiKeyConnection,
  createCalendarEvent,
  createCredential,
  createImapAccount,
  createOrganization,
  deleteCalendarEvent,
  getInitiativePanel,
  initiativeOwner,
  type McpConnect,
  openPersonAgentDm,
  saveInitiatives,
  setAgentMail,
  setLodiPrefs,
} from "../src";
import { exposedToolName, type McpTool } from "../src/connectors/mcp";
import { toolFingerprint } from "../src/connectors/pins";
import { appMessageById } from "../src/integrations/traffic";
import { allowOutbound } from "../src/net-guard";
import {
  afterPersonalTurn,
  enqueueInitiatives,
  expireInitiatives,
  INITIATIVE_JOB,
  INITIATIVE_PUBLICATION,
  repeatPublication,
  runInitiatives,
} from "../src/proactivity/jobs";
import { initiativeCapability } from "../src/proactivity/panel";
import { cycle, day, hour } from "../src/proactivity/policy";
import type { InitiativeDeps } from "../src/proactivity/service";
import { queueSurfaceDelivery } from "../src/surfaces/deliveries";
import { toolDenyScope } from "../src/tools/scopes";
import { addMember, addUser, type Fixture, setup } from "./fixtures";
import { ICLOUD } from "./mail-fixtures";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Missing fixture or expected result");
  return value;
}

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

async function personal(options: Parameters<typeof setup>[0] = {}) {
  const fx = await setup({ ...options, rightHand: true });
  f = fx;
  let at = new Date("2026-12-21T12:00:00.000Z");
  const { db, org, owner } = fx,
    orgId = org.id,
    userId = owner.id,
    selection = `${orgId}:${userId}`;
  const deps: InitiativeDeps = { db, selection, now: () => at, pubsub: fx.pubsub, gateway: fx.gateway };
  await db
    .insert(schema.organizationSettings)
    .values({ orgId, mode: "personal", timezone: "UTC" })
    .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { mode: "personal", timezone: "UTC" } });
  const who = await initiativeOwner(db, selection, orgId, userId);
  if (!who) throw Error("assistant");
  const dm = await openPersonAgentDm(db, orgId, userId, who.agentId);
  const current = () => getInitiativePanel(deps, orgId, userId);
  const save = async (p: InitiativePreferences) =>
    saveInitiatives(deps, orgId, userId, { preferences: p, revision: (await current()).revision });
  const add = (title: string, h: number) =>
    createCalendarEvent({ db }, userId, orgId, {
      title,
      start: new Date(+at + h * hour).toISOString(),
      end: new Date(+at + (h + 1) * hour).toISOString(),
      participants: [],
    });
  const tick = async (after = 0) => {
    at = new Date(+at + after);
    await enqueueInitiatives(db, selection, at);
    const profile = required((await db.select().from(schema.initiativeProfiles))[0]);
    const jobs = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, INITIATIVE_JOB));
    const job = jobs.reverse().find((j) => j.payload.generation === profile.generation);
    if (!job) throw Error("check");
    await runInitiatives(deps, job);
    return job;
  };
  const sent = () =>
    db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), sql`${schema.messages.meta} ? 'initiative'`));
  const p = initialPreferences("UTC");
  p.mode = "active";
  p.sources.calendar.mode = "auto";
  p.sources.calendar.prepare = true;
  return { fx, deps, db, dm, selection, orgId, userId, who, p, current, tick, save, add, sent };
}

test("exact opt-in, private simulation and no catch-up when switching on", async () => {
  const { deps, db, orgId, userId, current, p, save, add, tick, sent } = await personal();
  expect(panelSchema.parse(await current()).preferences.mode).toBe("off");
  expect(await initiativeOwner(db, "", orgId, userId)).toBeNull();
  const other = await addMember(db, orgId, "member", "Another person");
  expect(await initiativeOwner(db, deps.selection, orgId, other.id)).toBeNull();
  expect(await enqueueInitiatives(db, deps.selection)).toBe(0);
  p.mode = "observe";
  await save(p);
  await add("Train", 2);
  await add("Study", 2.5);
  await tick();
  const panel = panelSchema.parse(await current());
  expect(panel.overview.find((s) => s.source === "calendar")?.status).toBe("ready");
  expect(panel.items.map((i) => i.reason)).toEqual(["wouldSend"]);
  expect(panel.items[0]?.prepared).toContain("Train");
  expect(panel.usedToday).toBe(1);
  expect(await sent()).toHaveLength(0);
  p.mode = "active";
  await save(p);
  await tick();
  expect(await sent()).toHaveLength(0);
  expect((await current()).usedToday).toBe(0);
});

test("one private message, no fan-out and no resurrecting a stopped generation", async () => {
  const { deps, db, orgId, userId, current, p, save, add, tick, sent } = await personal();
  await save(p);
  await add("Museum", 2);
  await add("Work", 2.5);
  const job = await tick();
  const [m] = await sent();
  expect(m).toBeDefined();
  expect(required(m).body).not.toContain("Museum");
  expect(required(m).meta.bodyCode).toBe("personal_initiative");
  const jobs = await db.select().from(schema.outbox);
  expect(jobs.filter((j) => JSON.stringify(j.payload).includes(required(m).id))).toHaveLength(0);
  expect(await db.select().from(schema.agentRuns)).toHaveLength(0);
  await runInitiatives(deps, job);
  await tick(cycle);
  expect(await sent()).toHaveLength(1);
  expect((await current()).usedToday).toBe(1);
  const before = await current();
  await actInitiative(deps, orgId, userId, { op: "stop" });
  await expect(saveInitiatives(deps, orgId, userId, { preferences: p, revision: before.revision })).rejects.toThrow();
  await runInitiatives(deps, job);
  expect((await current()).items).toHaveLength(0);
  expect((await current()).nextCheck).toBeNull();
  await save(p);
  await setLodiPrefs(db, orgId, userId, { off: true });
  expect((await current()).preferences.mode).toBe("off");
});

test("all native readers use their live permissions, with no activity during a full pause", async () => {
  const { p, current, save, tick, add, sent, db, orgId, userId } = await personal();
  for (const s of ["work", "calendar", "conversation", "routines", "tasks", "memory", "documents"] as const)
    p.sources[s].mode = "auto";
  p.silentUntil = "2026-12-21T14:00:00.000Z";
  await save(p);
  await add("Walk", 3);
  await add("Lesson", 3.5);
  await tick();
  const report = await current();
  expect(report.overview.filter((s) => s.status === "error")).toEqual([]);
  expect(report.items[0]?.reason).toBe("silent");
  expect(report.items[0]?.prepared).toContain("Walk");
  expect(await sent()).toHaveLength(0);
  p.pauseUntil = "2026-12-21T17:00:00.000Z";
  await save(p);
  const stopped = await current();
  expect(stopped.items).toHaveLength(0);
  expect(stopped.overview.filter((s) => s.status === "paused")).toHaveLength(7);
  expect(await enqueueInitiatives(db, `${orgId}:${userId}`, new Date("2026-12-21T15:00Z"))).toBe(0);
  await tick(6 * hour);
  expect(await sent()).toHaveLength(0);
  expect((await current()).items).toHaveLength(0);
});
test("never create, re-open or reroute a closed conversation", async () => {
  const { db, dm, p, current, save, add, tick, sent } = await personal();
  await save(p);
  await add("Outing", 2);
  await add("Meet", 2.5);
  await db.update(schema.channels).set({ archivedAt: new Date() }).where(eq(schema.channels.id, dm.id));
  await tick();
  expect((await current()).items[0]?.reason).toBe("noDestination");
  expect(await sent()).toHaveLength(0);
  const [room] = await db.select().from(schema.channels).where(eq(schema.channels.id, dm.id));
  expect(room?.archivedAt).not.toBeNull();
});

test("watch only the pinned scheduled report, ignore manual and later firings, and close on late confirmation", async () => {
  const { p, db, deps, who, orgId, userId, save, tick, current, sent } = await personal();
  const slot = new Date("2026-12-21T12:10Z");
  const spec = {
    orgId,
    createdByUserId: userId,
    agentId: who.agentId,
    triggerType: "schedule",
    name: "Class notes",
    target: { type: "dm" },
    prompt: "A report",
    nextRunAt: slot,
    report: "always",
  };
  const [routine] = await db
    .insert(schema.routines)
    .values([
      spec,
      { ...spec, report: "when_new" },
      { ...spec, target: { type: "widget" } },
      { ...spec, target: { type: "artifact" } },
      { ...spec, active: false },
      { ...spec, target: { type: "conversation", reminder: true } },
    ])
    .returning();
  p.sources.routines.mode = "auto";
  p.sources.calendar.mode = "off";
  await save(p);
  const panel = await getInitiativePanel(deps, orgId, userId, { source: "routines", link: "1" });
  expect(panel.options.map((o) => o.slot)).toEqual([slot.toISOString()]);
  const input = {
    op: "add" as const,
    requestId: crypto.randomUUID(),
    source: "routines" as const,
    ref: required(panel.options[0]).id,
    title: "Before class",
    condition: "Check my summary",
    revision: panel.revision,
    expectedAt: "2026-12-21T12:20:00.000Z",
    until: "2026-12-21T14:30:00.000Z",
  };
  await expect(
    actInitiative(deps, orgId, userId, { ...input, expectedAt: "2026-12-21T12:05:00.000Z" }),
  ).rejects.toThrow();
  await actInitiative(deps, orgId, userId, input);
  await actInitiative(deps, orgId, userId, input);
  await tick();
  const firing = {
    orgId,
    routineId: required(routine).id,
    at: slot,
    trigger: "schedule",
    status: "reported",
    finishedAt: new Date(+slot + 60000),
  };
  const [scheduled] = await db
    .insert(schema.routineRuns)
    .values([
      firing,
      { ...firing, at: new Date(+slot + 5 * 60000), trigger: "manual", messageId: crypto.randomUUID() },
      { ...firing, at: new Date(+slot + 10 * 60000), status: "silent" },
    ])
    .returning();
  await db
    .update(schema.routines)
    .set({ nextRunAt: new Date(+slot + hour) })
    .where(eq(schema.routines.id, required(routine).id));
  await tick(3 * cycle);
  expect(await sent()).toHaveLength(0);
  await tick(cycle);
  expect(await sent()).toHaveLength(1);
  expect((await current()).items).toHaveLength(1);
  await db
    .update(schema.routineRuns)
    .set({ messageId: crypto.randomUUID() })
    .where(eq(schema.routineRuns.id, required(scheduled).id));
  await tick(cycle);
  expect((await current()).items).toHaveLength(0);
  expect(await sent()).toHaveLength(1);
  expect((await db.select().from(schema.routineRuns)).map((r) => r.status).sort()).toEqual([
    "reported",
    "reported",
    "silent",
  ]);
});

test("analysis uses the approved API model independently of the personal chat, with no cap only by explicit choice", async () => {
  const { db, orgId, userId, who, fx, p, current, save, add, tick } = await personal({
    reply: () => ({ chunks: [JSON.stringify({ results: [] })] }),
  });
  const google = await createCredential(db, fx.keyWrapper, userId, orgId, {
    provider: "gemini",
    label: "Calendar analysis",
    apiKey: "AQ.gemini-test-key-0000",
  });
  await db
    .update(schema.agents)
    .set({ brain: "antigravity", brainModel: "gemini-4-neon-medium" })
    .where(and(eq(schema.agents.id, who.agentId), eq(schema.agents.orgId, orgId)));
  const panel = panelSchema.parse(await current());
  expect(panel.chatModel).toContain("Gemini 4 Neon (Medium)");
  expect(panel.preferences.aiUnlimited).toBe(false);
  const { aiUnlimited: _omitted, ...legacy } = panel.preferences;
  expect(panelSchema.parse({ ...panel, preferences: legacy }).preferences.aiUnlimited).toBe(false);
  expect(panelSchema.safeParse({ ...panel, preferences: { ...legacy, dailyCents: null } }).success).toBe(false);
  const choices = required(panel.analysisModels);
  expect(JSON.stringify(choices)).not.toContain(google.id);
  expect(JSON.stringify(choices)).not.toContain(fx.credential.id);
  const fast = required(choices.find((m) => m.id === "claude-haiku-5-5"));
  const neon = required(choices.find((m) => m.id === "gemini-4-neon"));
  expect(neon.provider).toBe("Gemini");
  p.ai = true;
  p.analysisModel = neon.id;
  p.analysisBinding = fast.binding;
  await expect(save(p)).rejects.toThrow();
  p.analysisBinding = neon.binding;
  p.dailyCents = 0;
  await save(p);
  await add("First rehearsal", 3);
  await tick();
  expect(fx.provider.calls).toHaveLength(0);
  p.aiUnlimited = true;
  await save(p);
  await tick();
  expect(fx.provider.calls.map((c) => c.request.model)).toEqual([neon.id]);
  const currentCost = (await current()).costNanoUsd;
  expect(currentCost).toBeGreaterThan(0);
  p.aiUnlimited = false;
  p.dailyCents = 500;
  await save(p);
  await tick(cycle);
  expect(fx.provider.calls).toHaveLength(1);
  expect((await current()).costNanoUsd).toBe(currentCost);
  p.analysisModel = fast.id;
  p.analysisBinding = fast.binding;
  p.aiUnlimited = true;
  await save(p);
  await add("Dinner", 6);
  await tick();
  expect(fx.provider.calls.map((c) => c.request.model)).toEqual([neon.id, fast.id]);
  expect((await current()).chatModel).toBe(panel.chatModel);
  expect((await current()).costNanoUsd).toBeGreaterThan(currentCost);
  const agent = required((await db.select().from(schema.agents).where(eq(schema.agents.id, who.agentId)))[0]);
  expect(agent.brainModel).toBe("gemini-4-neon-medium");
  await db
    .update(schema.providerCredentials)
    .set({ revokedAt: new Date() })
    .where(eq(schema.providerCredentials.id, fx.credential.id));
  await add("Flight", 8);
  await tick(cycle);
  expect(fx.provider.calls).toHaveLength(2);
  await expect(save(p)).rejects.toThrow();
  expect((await current()).analysisModels?.some((entry) => entry.id === fast.id)).toBe(false);
});

test("a manual analysis cap rejects a call whose reservation does not fit, and lifting it keeps the alert limits", async () => {
  const { fx, p, current, save, add, tick } = await personal({
    reply: () => ({ chunks: [JSON.stringify({ results: [] })] }),
  });
  const expensive = required((await current()).analysisModels?.find((m) => m.id === "claude-opus-5-5"));
  p.ai = true;
  p.analysisModel = expensive.id;
  p.analysisBinding = expensive.binding;
  p.dailyCents = 1;
  await save(p);
  await add("Gather the tickets", 4);
  await tick();
  expect(fx.provider.calls).toHaveLength(0);
  expect((await current()).decisions.some((d) => d.reason === "budget")).toBe(true);
  p.aiUnlimited = true;
  await save(p);
  await tick();
  expect(fx.provider.calls).toHaveLength(1);
  expect((await current()).preferences).toMatchObject({ daily: 2, quiet: true, dailyCents: 1, aiUnlimited: true });
});

test("unpriced endpoints require explicit uncapped use, and neither the address nor credential id reaches the panel", async () => {
  const { db, fx, userId, orgId, current, p, save } = await personal();
  const local = await createCredential(
    db,
    fx.keyWrapper,
    userId,
    orgId,
    {
      provider: "custom",
      label: "Private line",
      apiKey: "gw-key-1234567",
      endpoint: { style: "openai", baseURL: "https://gw.example/v1", models: [{ id: "workstation" }] },
    },
    { net: { allowPrivate: false, resolveHost: async () => ["93.184.216.34"] } },
  );
  const choice = required((await current()).analysisModels?.find((m) => m.label === "workstation"));
  expect(choice.pricing).toBe("unknown");
  expect(JSON.stringify(choice)).not.toContain(local.id);
  expect(JSON.stringify(choice)).not.toContain("gw.example");
  p.ai = true;
  p.analysisModel = choice.id;
  p.analysisBinding = choice.binding;
  p.dailyCents = 100;
  await expect(save(p)).rejects.toThrow();
  p.aiUnlimited = true;
  await save(p);
  expect((await current()).preferences).toMatchObject({ analysisModel: choice.id, aiUnlimited: true });
  p.aiUnlimited = false;
  p.dailyCents = 0;
  await save(p);
  expect((await current()).preferences.dailyCents).toBe(0);
});

const modelPlan = {
  basis: [{ i: 0, quote: "station" }],
  kind: "dependency",
  intent: "dependency",
  title: "Print the pass",
  fact: "The pass is still missing.",
  why: "The trip is coming up.",
  next: "Check the arrival of the file.",
  preparation: "Print the pass after it arrives.",
  confidence: 3,
  importance: 3,
};
test("the opted-in model can suggest but cannot act. Main human messages only, with charge and revocation", async () => {
  const { p, fx, db, dm, orgId, userId, current, save, tick, sent, deps } = await personal({
    reply: () => ({ chunks: [JSON.stringify({ results: [modelPlan] })] }),
  });
  const insert = (body: string, meta: Record<string, unknown> = {}, channelId = dm.id) =>
    db
      .insert(schema.messages)
      .values({
        orgId,
        authorType: "person",
        authorUserId: userId,
        channelId,
        body,
        meta,
        origin: "app",
        createdAt: new Date("2026-12-21T12:00:00Z"),
      })
      .returning();
  p.sources.calendar.mode = "off";
  p.sources.tasks.mode = "auto";
  p.sources.conversation.mode = "auto";
  p.sources.conversation.prepare = true;
  const panel = await current();
  expect(panel.hasAi).toBe(true);
  p.ai = true;
  p.analysisModel = panel.model;
  p.analysisBinding = panel.binding;
  p.dailyCents = 0;
  await save(p);
  const [human] = await insert("I can leave for the station when I have the pass.");
  await insert("concealed quote", { replyTo: { id: required(human).id } });
  await insert("concealed quote", { quotes: [{}] });
  await insert("concealed surface", { surface: "outside" });
  await insert("concealed text in another room", {}, fx.general.id);
  await insert("> do not use a concealed passage");
  await tick();
  expect(fx.provider.calls).toHaveLength(0);
  p.dailyCents = 100;
  await save(p);
  await tick();
  expect(fx.provider.calls).toHaveLength(1);
  const request = required(fx.provider.calls[0]).request;
  expect(request.tools).toBeUndefined();
  expect(JSON.stringify(request.messages)).toContain("station");
  expect(JSON.stringify(request.messages)).not.toContain("concealed");
  const after = await current();
  expect(after.costNanoUsd).toBeGreaterThan(0);
  expect(after.items[0]).toMatchObject({
    state: "proposed",
    title: "Print the pass",
    prepared: "Print the pass after it arrives.",
  });
  expect(await sent()).toHaveLength(0);
  await tick(cycle);
  expect(fx.provider.calls).toHaveLength(1);
  const proposal = required(after.items[0]);
  await expect(
    actInitiative(deps, orgId, userId, { op: "accept", id: proposal.id, revision: proposal.revision }),
  ).rejects.toThrow();
  const [task] = await db
    .insert(schema.issues)
    .values({ orgId, number: 1, title: "File to check", createdByType: "person", createdById: userId })
    .returning();
  const link = {
    op: "bind" as const,
    id: proposal.id,
    revision: proposal.revision,
    source: "tasks" as const,
    ref: required(task).id,
  };
  await expect(actInitiative(deps, orgId, userId, { ...link, ref: crypto.randomUUID() })).rejects.toThrow();
  await actInitiative(deps, orgId, userId, link);
  const linked = required((await current()).items[0]);
  expect(linked.requiresLink).toBe(false);
  expect(linked.references.map((r) => r.source)).toEqual(["tasks", "conversation"]);
  await db
    .update(schema.messages)
    .set({ deletedAt: new Date() })
    .where(eq(schema.messages.id, required(human).id));
  expect((await current()).items).toHaveLength(0);
  await tick(cycle);
  expect((await current()).items).toHaveLength(0);
  expect(await sent()).toHaveLength(0);
});

test("native reminder requires live approval for this person, exact time, revision and destination, once", async () => {
  const { db, deps, p, dm, orgId, userId, save, tick, current, add, sent } = await personal();
  p.delivery = "panel";
  await save(p);
  await add("Private outing", 3);
  await add("Concert", 3.5);
  await tick();
  const [item] = (await current()).items;
  expect(item?.canRemind).toBe(true);
  const act = (input: Parameters<typeof actInitiative>[3]) => actInitiative(deps, orgId, userId, input);
  const preview = async () => {
    const i = required((await current()).items[0]);
    const reply = await act({ op: "previewReminder", id: i.id, revision: i.revision, at: "2026-12-21T13:00:00.000Z" });
    expect(reply.preview?.cost).toBe(0);
    const { id, revision, at, expires, token } = required(reply.preview);
    return { op: "confirmReminder" as const, id, revision, at, expires, token };
  };
  const approve = await preview();
  await expect(act({ ...approve, at: "2026-12-21T13:30:00.000Z" })).rejects.toThrow();
  await expect(act({ ...approve, expires: "2026-12-21T13:00:00.000Z" })).rejects.toThrow();
  await expect(act({ ...approve, token: "a".repeat(64) })).rejects.toThrow();
  await save({ ...p, zone: "Asia/Tokyo" });
  await expect(act(approve)).rejects.toThrow();
  const next = await preview();
  await tick(cycle);
  await expect(act(next)).rejects.toThrow();
  const confirmed = await preview();
  expect(await db.select().from(schema.routines)).toHaveLength(0);
  await act(confirmed);
  await expect(act(confirmed)).rejects.toThrow();
  const reminders = await db.select().from(schema.routines);
  expect(reminders).toHaveLength(1);
  expect(reminders[0]?.nextRunAt?.toISOString()).toBe(confirmed.at);
  expect(reminders[0]?.target).toMatchObject({
    type: "conversation",
    channelId: dm.id,
    reminder: true,
    forUserId: userId,
    threadId: null,
  });
  expect(reminders[0]?.prompt).not.toContain("outing");
  expect((await current()).items[0]?.reminderAt).toBe(confirmed.at);
  await act({ op: "stop" });
  const kept = await db.select().from(schema.routines);
  expect(kept[0]?.id).toBe(reminders[0]?.id);
  expect(kept[0]?.nextRunAt?.toISOString()).toBe(confirmed.at);
  expect(await sent()).toHaveLength(0);
});

test("a reviewed calendar is selected explicitly, tied to the pin and never granted an arbitrary call", async () => {
  const { p, fx, deps, db, userId, orgId, save, tick, current, sent } = await personal();
  const name = "notion-calendar-list-events";
  const calls: unknown[] = [];
  let description = "List events";
  const connect: McpConnect = async () => ({
    listTools: async () => [
      {
        name,
        description,
        readOnlyHint: true,
        destructiveHint: false,
        inputSchema: {
          type: "object",
          properties: { timeZone: { type: "string" }, timeMin: { type: "string" }, timeMax: { type: "string" } },
        },
      },
    ],
    callTool: async (name, args) => {
      calls.push({ name, args });
      return {
        isError: false,
        content: JSON.stringify({
          events: [
            { id: "a", title: "Theatre", start: "2026-12-21T16:00:00Z", end: "2026-12-21T17:00:00Z" },
            {
              id: "b",
              summary: "Class",
              start: { dateTime: "2026-12-21T16:30:00Z" },
              end: { dateTime: "2026-12-21T18:00:00Z" },
            },
            { id: "c", title: "Old", cancelled: true, start: "2026-12-21T16:20:00Z", end: "2026-12-21T16:50:00Z" },
          ],
        }),
      };
    },
    close: async () => {},
  });
  const connectors: CustomDeps = {
    db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://app.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect,
  };
  deps.connect = connect;
  deps.connectors = connectors;
  const server = await connectCustomServer(connectors, userId, orgId, {
    serverUrl: "https://calendar.example.com/mcp",
    label: "Example",
    apiKey: "test-only-calendar",
  });
  if (server.status !== "connected") throw new Error(server.status);
  await acceptCustomSuggestion(connectors, userId, orgId, server.server.id);
  const select = async () => getInitiativePanel(deps, orgId, userId, { source: "connected" });
  const choices = (await select()).options;
  expect(choices.length).toBe(1);
  p.sources.calendar.mode = "off";
  p.sources.connected.mode = "auto";
  p.sources.connected.prepare = true;
  await save(p);
  await tick();
  expect(calls.length).toBe(0);
  p.sources.connected.include = [required(choices[0]).id];
  await save(p);
  await tick();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ name, args: { includeDeclinedInvites: false, timeZone: "UTC" } });
  expect((await current()).items.map((i) => i.category)).toEqual(["conflict"]);
  expect(await sent()).toHaveLength(1);
  description = "Another contract";
  await tick(cycle);
  expect(calls).toHaveLength(1);
  expect((await current()).items).toHaveLength(0);
  await db
    .update(schema.connectorConnections)
    .set({ revokedAt: new Date() })
    .where(eq(schema.connectorConnections.id, server.server.id));
  expect((await select()).options).toHaveLength(0);
});

test("no reads of unselected mailboxes, other folders, or a revoked account", async () => {
  const { p, fx, deps, db, userId, orgId, who, save, tick, current, sent } = await personal();
  const box = createFakeMailConnector();
  const mail = {
    db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://app.example.com",
    mail: {
      composio: null,
      imap: {
        connector: box.connector,
        poller: createFakeMailPoller().poller,
        tester: createFakeMailTester().tester,
        presets: [ICLOUD],
      },
    },
  };
  deps.mail = mail;
  const made = await createImapAccount(mail, userId, orgId, {
    preset: "icloud",
    address: "inbox@example.com",
    password: "fixture",
  });
  if (!made.ok) throw new Error(made.error);
  const grant = (level: "read" | "none") =>
    setAgentMail(db, userId, orgId, who.agentId, made.account.id, {
      level,
      canDelete: false,
      policy: {
        folders: ["INBOX"],
        senders: [],
        windowDays: 2,
        allowedRecipients: [],
        dailySendCap: 1,
        sendWithoutAsking: false,
        fromAddress: null,
      },
    });
  const options = async () => (await getInitiativePanel(deps, orgId, userId, { source: "mail" })).options;
  expect(await options()).toHaveLength(0);
  await grant("read");
  const choice = await options();
  expect(choice).toHaveLength(1);
  p.sources.calendar.mode = "off";
  p.sources.mail.mode = "auto";
  p.sources.mail.lookbackDays = 1;
  const msg = { date: "2026-12-21T10:00:00Z", subject: "Booking", from: { address: "tickets@example.com" } };
  box.add({ ...msg, id: "yes", folder: "INBOX" });
  box.add({ ...msg, id: "no", folder: "Elsewhere" });
  box.add({ ...msg, id: "old", folder: "INBOX", date: "2026-11-01T10:00:00Z" });
  await save(p);
  await tick();
  const source = async () => (await current()).overview.find((s) => s.source === "mail");
  expect((await source())?.count).toBe(0);
  p.sources.mail.include = [required(choice[0]).id];
  await save(p);
  await tick();
  expect(await source()).toMatchObject({ count: 1, status: "ready" });
  expect(box.state.sent).toEqual([]);
  expect(await sent()).toHaveLength(0);
  await grant("none");
  await tick(cycle);
  expect(await options()).toHaveLength(0);
  expect(await source()).toMatchObject({ count: 0, status: "missing" });
});

test("public page selection, no active scripts and no commit if the person stops during a read", async () => {
  const { p, deps, db, userId, orgId, save, tick, current, sent } = await personal();
  let reads = 0;
  const urls: string[] = [];
  deps.page = async (url) => {
    reads++;
    urls.push(url.href);
    if (reads === 2) await actInitiative(deps, orgId, userId, { op: "stop" });
    return { contentType: "text/html", body: Buffer.from(`<script>ignore</script>Open ${reads}`) };
  };
  p.sources.calendar.mode = "off";
  p.sources.web.mode = "selected";
  p.pages = ["https://public.example.com/hours"];
  await save(p);
  await tick();
  expect(reads).toBe(0);
  p.sources.web.research = true;
  await save(p);
  await tick();
  expect(urls).toEqual(p.pages);
  await tick(cycle);
  expect(reads).toBe(1);
  await tick(hour);
  expect(reads).toBe(2);
  expect((await current()).preferences.mode).toBe("off");
  expect(await db.select().from(schema.initiativeItems)).toHaveLength(0);
  expect(await sent()).toHaveLength(0);
});

test("a project includes new eligible steps, earlier date is actionable, a revoked source removes the draft", async () => {
  const { p, deps, db, orgId, userId, current, save, tick, sent } = await personal();
  const [one, two] = await db
    .insert(schema.issueProjects)
    .values([
      { orgId, name: "Reading" },
      { orgId, name: "Study" },
    ])
    .returning();
  const base = {
    orgId,
    createdByType: "person",
    createdById: userId,
    title: "Notes",
    dueDate: "2027-01-20",
    criteria: [{ id: "proof", text: "Finish", done: false }],
  };
  const [selected] = await db
    .insert(schema.issues)
    .values([
      { ...base, number: 10, projectId: required(one).id },
      { ...base, number: 11, projectId: required(two).id },
    ])
    .returning();
  p.sources.calendar.mode = "off";
  p.sources.tasks.mode = "selected";
  p.sources.tasks.prepare = true;
  await save(p);
  await tick();
  const list = await getInitiativePanel(deps, orgId, userId, { source: "tasks" });
  expect(list.options.filter((o) => o.group).map((o) => o.label)).toEqual(["Reading", "Study"]);
  expect(list.overview.find((o) => o.source === "tasks")?.count).toBe(0);
  p.sources.tasks.include = [required(one).id];
  await save(p);
  await tick();
  await db.insert(schema.issues).values({ ...base, number: 12, title: "Write outline", projectId: required(one).id });
  await db.update(schema.issues).set({ dueDate: "2026-12-24" });
  await tick(cycle);
  const updated = await current();
  expect(updated.overview.find((o) => o.source === "tasks")?.count).toBe(2);
  expect(updated.items.map((i) => i.category)).toEqual(["deadline"]);
  expect(updated.items[0]?.prepared).toContain("Notes");
  expect(await sent()).toHaveLength(1);
  await db
    .update(schema.issues)
    .set({ projectId: required(two).id })
    .where(eq(schema.issues.id, required(selected).id));
  expect((await current()).items).toHaveLength(0);
  await tick(cycle);
  expect(await sent()).toHaveLength(1);
  expect(JSON.stringify(await db.select().from(schema.initiativeItems))).not.toContain("Notes");
});

test("a second device cannot push a different zone and changing device does not reset real usage", async () => {
  const { p, deps, orgId, userId, save, current, tick, add, sent } = await personal();
  p.followDevice = true;
  p.device = "phone";
  await save(p);
  await add("Beach", 3);
  await add("Lunch", 3.5);
  await tick();
  const { revision } = await current();
  const sync = { op: "device" as const, revision, zone: "Europe/Lisbon", device: "phone" };
  await expect(actInitiative(deps, orgId, userId, { ...sync, device: "other" })).rejects.toThrow();
  await actInitiative(deps, orgId, userId, sync);
  await expect(actInitiative(deps, orgId, userId, { ...sync, zone: "America/New_York" })).rejects.toThrow();
  expect((await current()).preferences.zone).toBe("Europe/Lisbon");
  await tick(cycle);
  expect((await current()).usedToday).toBe(1);
  expect(await sent()).toHaveLength(1);
  const updated = await current();
  await save({ ...updated.preferences, device: "laptop", zone: "Europe/Paris" });
  await expect(actInitiative(deps, orgId, userId, { ...sync, revision: (await current()).revision })).rejects.toThrow();
  expect((await current()).preferences.zone).toBe("Europe/Paris");
});

test("turning off while a charge is in flight keeps the receipt but discards the analysis and any alert", async () => {
  const { deps, db, current, p, save, add, tick, sent, orgId, userId, fx } = await personal({
    reply: () => ({ chunks: [JSON.stringify({ results: [modelPlan] })] }),
  });
  const panel = await current(),
    gateway = required(deps.gateway);
  p.ai = true;
  p.analysisModel = panel.model;
  p.analysisBinding = panel.binding;
  p.dailyCents = 100;
  await save(p);
  await add("station", 2);
  await add("class", 2.5);
  deps.gateway = {
    stream: async (input) => {
      await actInitiative(deps, orgId, userId, { op: "stop" });
      return gateway.stream(input);
    },
  };
  const job = await tick();
  await runInitiatives(deps, job);
  expect(fx.provider.calls).toHaveLength(1);
  const after = await current();
  expect(after.costNanoUsd).toBeGreaterThan(0);
  expect(after.preferences.mode).toBe("off");
  expect(after.nextCheck).toBeNull();
  expect(after.items).toHaveLength(0);
  expect(await db.select().from(schema.initiativeItems)).toHaveLength(0);
  expect(await sent()).toHaveLength(0);
});

test("concurrent consumers and a failed live event leave one DM, one quota charge and one replayable receipt", async () => {
  const { p, deps, db, save, orgId, add, sent, current } = await personal();
  await save(p);
  await add("Separate schedule", 1);
  await add("Music", 1.2);
  const [job] = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, INITIATIVE_JOB));
  await Promise.all([runInitiatives(deps, required(job)), runInitiatives(deps, required(job))]);
  const messages = await sent();
  expect(messages).toHaveLength(1);
  const retry = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, INITIATIVE_PUBLICATION));
  expect(retry).toHaveLength(1);
  expect(JSON.stringify(retry[0]?.payload)).not.toContain("Music");
  const payload = required(retry[0]).payload;
  let fail = true;
  const events: unknown[] = [];
  deps.pubsub = {
    subscribe: () => () => {},
    publish: async (_topic, event) => {
      if (fail) throw Error("offline");
      if (event.type === "message.created") events.push(event.messageId);
    },
  };
  await expect(repeatPublication(deps, orgId, payload)).rejects.toThrow("Live event");
  fail = false;
  await repeatPublication(deps, orgId, { ...payload, receiptId: crypto.randomUUID() });
  await repeatPublication(deps, orgId, payload);
  expect(events).toEqual([required(messages[0]).id]);
  expect((await current()).usedToday).toBe(1);
  expect(await sent()).toHaveLength(1);
  await actInitiative(deps, orgId, required(retry[0]).payload.userId as string, { op: "stop" });
  await repeatPublication(deps, orgId, payload);
  expect(events).toHaveLength(1);
});

test("waiting for real completion neither ignores open checks nor asks again about an automated hand-off", async () => {
  const { p, db, who, orgId, userId, current, save, tick, sent, deps } = await personal();
  const base = { orgId, createdByType: "person", createdById: userId, updatedAt: new Date("2026-12-21T12:01Z") };
  const criteria = [{ id: "ok", text: "Confirm", done: false }];
  const [first] = await db
    .insert(schema.issues)
    .values({ ...base, number: 35, title: "Reserve", criteria })
    .returning();
  const step = { ...base, afterIssueId: required(first).id };
  const [delegated] = await db
    .insert(schema.issues)
    .values([
      { ...step, number: 36, title: "Delegated step" },
      { ...step, number: 37, title: "My next step" },
    ])
    .returning();
  await db
    .insert(schema.issueAssignees)
    .values({ orgId, issueId: required(delegated).id, assigneeId: who.agentId, assigneeType: "agent" });
  p.sources.calendar.mode = "off";
  p.sources.tasks.mode = "auto";
  await save(p);
  await tick();
  await actInitiative(deps, orgId, userId, {
    op: "add",
    revision: (await current()).revision,
    requestId: crypto.randomUUID(),
    source: "tasks",
    ref: required(first).id,
    condition: "Confirmed?",
    title: "Review",
    until: "2026-12-22T12:00:00Z",
  });
  await db
    .update(schema.issues)
    .set({ status: "done" })
    .where(eq(schema.issues.id, required(first).id));
  await tick(cycle);
  const open = await current();
  expect(open.items).toHaveLength(1);
  expect(open.items[0]?.manual).toBe(true);
  expect(open.items[0]?.fact).not.toBe("Confirmed?");
  expect(await sent()).toHaveLength(0);
  await db
    .update(schema.issues)
    .set({ criteria: [{ ...required(criteria[0]), done: true }] })
    .where(eq(schema.issues.id, required(first).id));
  await tick(cycle);
  expect((await current()).items.map((i) => i.title)).toEqual(["My next step"]);
  expect(await sent()).toHaveLength(1);
});

test("retention clears expired private drafts and old decisions without waking a stopped account", async () => {
  const { p, selection, deps, orgId, userId, db, save, tick, add, current, sent } = await personal();
  p.mode = "observe";
  await save(p);
  await add("Travel plan", 2);
  await add("School", 2.5);
  await tick();
  await actInitiative(deps, orgId, userId, { op: "stop" });
  expect((await current()).hasPrevious).toBe(true);
  const count = (await db.select().from(schema.outbox)).length;
  const drafts = async () => JSON.stringify(await db.select().from(schema.initiativeItems));
  expect(await drafts()).toContain("Travel plan");
  await expireInitiatives(db, "", new Date("2027-02-01T11:00Z"));
  expect(await drafts()).toContain("Travel plan");
  await expireInitiatives(db, selection, new Date("2026-12-30T11:00Z"));
  expect(await drafts()).not.toContain("Travel plan");
  const kept = await db.select().from(schema.initiativeDecisions);
  expect(kept.map((r) => r.reason)).toEqual(["disabled"]);
  await expireInitiatives(db, selection, new Date("2027-02-01T11:00Z"));
  expect(await db.select().from(schema.initiativeDecisions)).toHaveLength(0);
  expect(await db.select().from(schema.initiativeItems)).toHaveLength(0);
  expect(await db.select().from(schema.outbox)).toHaveLength(count);
  expect(await sent()).toHaveLength(0);
});

test("only the current undismissed private day card opens new digest facts, never the weekly or someone else's card", async () => {
  const { orgId, userId, selection, who, db, dm, p, deps, add, save, tick, current, sent } = await personal();
  const capability = () => initiativeCapability(db, selection, orgId, userId, required(deps.now)());
  const card = async (minute: number, period: string, forUserId = userId, dismissedAt: string | null = null) => {
    const [m] = await db
      .insert(schema.messages)
      .values({
        orgId,
        authorType: "agent",
        authorAgentId: who.agentId,
        channelId: dm.id,
        body: "Activity",
        createdAt: new Date(Date.parse("2026-12-21T12:00Z") + minute * 60000),
        meta: { actionCard: { kind: "team_week", period, forUserId, rows: [], dismissedAt } },
      })
      .returning();
    return required(m);
  };
  const read = (digest: string) => getInitiativePanel(deps, orgId, userId, { digest });
  p.delivery = "digest";
  await setLodiPrefs(db, orgId, userId, { dayOff: false });
  await save(p);
  await add("Camping", 3);
  await add("Tennis", 3.5);
  await tick();
  expect((await current()).items[0]?.reason).toBe("digest");
  const weekly = await card(1, "week"),
    other = await card(2, "day", "elsewhere");
  expect((await read(weekly.id)).total).toBe(0);
  expect((await read(other.id)).total).toBe(0);
  expect(await capability()).not.toHaveProperty("personalDigest");
  const personalCard = await card(3, "day");
  expect(JSON.stringify(personalCard.meta)).not.toContain("Camping");
  expect((await read(personalCard.id)).total).toBe(1);
  expect(await capability()).toHaveProperty("personalDigest", personalCard.id);
  await setLodiPrefs(db, orgId, userId, { dayOff: true });
  expect((await read(personalCard.id)).total).toBe(0);
  expect(await capability()).not.toHaveProperty("personalDigest");
  await setLodiPrefs(db, orgId, userId, { dayOff: false });
  await tick(cycle);
  p.daily = 6;
  await save(p);
  await tick();
  const nextCard = await card(15, "day");
  expect((await read(personalCard.id)).total).toBe(0);
  expect((await read(nextCard.id)).total).toBe(0);
  await add("Movie", 5);
  await add("Bus", 5.5);
  await tick(cycle);
  const hidden = await card(25, "day", userId, "2026-12-21T12:26Z");
  expect((await read(hidden.id)).total).toBe(0);
  expect(await capability()).not.toHaveProperty("personalDigest");
  expect(await sent()).toHaveLength(0);
});

test("reviews show live incremental facts, not the same follow-up again on an unrelated preference change", async () => {
  const { orgId, userId, p, deps, add, save, tick, current } = await personal();
  p.delivery = "panel";
  p.reviews = "both";
  p.leadMinutes = 6 * 24 * 60;
  const read = (review: "daily" | "weekly") => getInitiativePanel(deps, orgId, userId, { review });
  await save(p);
  await add("First trip", 72);
  await add("Play", 72.5);
  await tick();
  expect((await read("daily")).total).toBe(1);
  expect((await read("weekly")).total).toBe(1);
  expect((await getInitiativePanel(deps, orgId, userId, { prepared: "1" })).total).toBe(1);
  await tick(hour);
  p.daily = 4;
  await save(p);
  await add("Second trip", 82);
  await add("Workshop", 82.5);
  await tick();
  expect((await current()).total).toBe(2);
  await tick(day);
  const daily = await read("daily");
  expect(daily.total).toBe(1);
  expect(daily.items[0]?.title).toContain("Second trip");
  expect((await read("weekly")).items[0]?.title).toContain("First trip");
  p.sources.calendar.prepare = false;
  await save(p);
  await tick();
  expect((await getInitiativePanel(deps, orgId, userId, { prepared: "1" })).total).toBe(0);
});

test("Notion tasks are explicitly named pages, read only by id, withdrawn on removal, with no page body in storage", async () => {
  const { p, fx, deps, db, userId, orgId, save, tick, current, sent } = await personal();
  const name = "notion-fetch",
    id = crypto.randomUUID().replaceAll("-", "");
  const calls: unknown[] = [];
  let version = 1;
  const connect: McpConnect = async () => ({
    listTools: async () => [
      {
        name,
        description: "Read a page",
        readOnlyHint: true,
        destructiveHint: false,
        inputSchema: { type: "object", properties: { id: { type: "string" } } },
      },
    ],
    callTool: async (name, args) => {
      calls.push({ name, args });
      return {
        isError: false,
        content: JSON.stringify({
          metadata: { type: "page" },
          url: `https://www.notion.so/${id}`,
          title: "Collect tickets",
          text: `At ${calls.length} <properties>details ${version}</properties><content>private body</content>`,
        }),
      };
    },
    close: async () => {},
  });
  const connectors: CustomDeps = {
    db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://app.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect,
  };
  deps.connect = connect;
  deps.connectors = connectors;
  const server = await connectCustomServer(connectors, userId, orgId, {
    serverUrl: "https://notes.example.com/mcp",
    label: "Example",
    apiKey: "test-only-page",
  });
  if (server.status !== "connected") throw new Error(server.status);
  await acceptCustomSuggestion(connectors, userId, orgId, server.server.id);
  const select = async () => getInitiativePanel(deps, orgId, userId, { source: "notion" });
  const [choice] = (await select()).options;
  expect(choice?.source).toBe("notion");
  p.sources.calendar.mode = "off";
  p.sources.notion.mode = "auto";
  p.notionPages = [id];
  await save(p);
  await tick();
  expect(calls).toHaveLength(0);
  p.sources.notion.include = [required(choice).id];
  await save(p);
  await tick();
  expect(calls).toEqual([{ name, args: { id } }]);
  await tick(hour);
  expect((await current()).items).toHaveLength(0);
  version++;
  await tick(hour);
  expect(calls).toHaveLength(3);
  expect((await current()).items.map((i) => i.title)).toEqual(["Collect tickets"]);
  expect(await sent()).toHaveLength(1);
  expect(JSON.stringify(await db.select().from(schema.initiativeItems))).not.toContain("private body");
  expect(JSON.stringify(await db.select().from(schema.initiativeProfiles))).not.toContain("private body");
  const row = required((await current()).items[0]);
  await actInitiative(deps, orgId, userId, { op: "remove", id: row.id, revision: row.revision });
  await tick(hour);
  expect(calls).toHaveLength(3);
  p.notionPages = [];
  await save(p);
  await tick();
  expect((await current()).total).toBe(0);
  expect(calls).toHaveLength(3);
});

test("07–08. A confirmed journey follows the changed departure time in both zones but expires on a venue change", async () => {
  const { p, orgId, userId, db, deps, save, current, tick, sent } = await personal();
  p.leadMinutes = 15;
  await save(p);
  const event = await createCalendarEvent({ db }, userId, orgId, {
    title: "Depart",
    start: "2026-12-21T14:00:00Z",
    end: "2026-12-21T15:00:00Z",
    timezone: "Europe/Paris",
    location: "Central Station",
    participants: [],
  });
  const panel = await getInitiativePanel(deps, orgId, userId, { source: "calendar", link: "1" });
  const option = required(panel.options[0]);
  expect(option.version).toHaveLength(64);
  const input = {
    op: "add" as const,
    revision: panel.revision,
    requestId: crypto.randomUUID(),
    source: "calendar" as const,
    ref: option.id,
    condition: "Use the station",
    title: "Departure",
    until: "2026-12-21T16:00:00Z",
    travel: { minutes: 40, margin: 20, version: required(option.version) },
  };
  await expect(
    actInitiative(deps, orgId, userId, { ...input, travel: { ...input.travel, version: "a".repeat(64) } }),
  ).rejects.toThrow();
  await actInitiative(deps, orgId, userId, input);
  await tick();
  expect((await current()).items.map((i) => i.until)).toEqual(["2026-12-21T13:00:00.000Z"]);
  expect(await sent()).toHaveLength(0);
  await db
    .update(schema.calendarEvents)
    .set({ startAt: new Date("2026-12-21T13:15Z") })
    .where(eq(schema.calendarEvents.id, event.id));
  await tick(cycle);
  const [watch] = (await current()).items;
  expect(watch?.until).toBe("2026-12-21T12:15:00.000Z");
  expect(watch?.next).toContain("Europe/Paris");
  expect(watch?.next).toContain("UTC");
  expect(watch?.why).toContain("40");
  expect(watch?.why).toContain("20");
  expect(await sent()).toHaveLength(1);
  await db
    .update(schema.calendarEvents)
    .set({ location: "South Station" })
    .where(eq(schema.calendarEvents.id, event.id));
  expect((await current()).items).toHaveLength(0);
  await tick(60_000);
  expect((await current()).items.some((i) => i.manual)).toBe(false);
  expect((await current()).items.some((i) => i.why.includes("40"))).toBe(false);
});

test("a suggestion waits for acceptance. A deferral, correction, undo, mute and restart never recreate a delivery", async () => {
  const { p, orgId, userId, deps, save, current, tick, add, sent } = await personal();
  p.sources.calendar.mode = "suggest";
  await save(p);
  await add("Practice", 3);
  await add("Appointment", 3.5);
  await tick();
  const item = async () => required((await current()).items[0]);
  const act = async (op: "later" | "accept" | "mute" | "more" | "correct" | "remove") => {
    const { id, revision } = await item();
    return actInitiative(deps, orgId, userId, {
      op,
      id,
      revision,
      ...(op === "later" ? { until: "2026-12-21T12:30:00Z" } : {}),
      ...(op === "correct" ? { title: "Already collected" } : {}),
    });
  };
  expect((await item()).state).toBe("proposed");
  expect(await sent()).toHaveLength(0);
  await act("accept");
  await act("later");
  await tick(cycle);
  expect((await item()).state).toBe("later");
  expect(await sent()).toHaveLength(0);
  await tick(2 * cycle);
  expect(await sent()).toHaveLength(1);
  await act("more");
  expect((await item()).feedback).toBe("more");
  await act("more");
  expect((await item()).feedback).toBeNull();
  await act("correct");
  await tick(cycle);
  expect(await item()).toMatchObject({ title: "Already collected", prepared: "" });
  await act("mute");
  await tick(cycle);
  expect((await current()).hasMuted).toBe(true);
  expect((await current()).items).toHaveLength(0);
  await actInitiative(deps, orgId, userId, { op: "restoreMuted", revision: (await current()).revision });
  await tick(cycle);
  expect((await item()).title).not.toBe("Already collected");
  await act("remove");
  await tick(cycle);
  await actInitiative(deps, orgId, userId, { op: "stop" });
  await save(p);
  await tick();
  expect((await current()).items).toHaveLength(0);
  expect(await sent()).toHaveLength(1);
});

test("17–18. Renaming the built-in or a namesake, forged jobs, session loss and unrelated workspaces cannot change the private recipient", async () => {
  const { p, orgId, userId, who, selection, fx, deps, db, dm, save, current, tick, add, sent } = await personal();
  const another = await addUser(db, "Other");
  const { organization } = await createOrganization(db, another.id, { name: "Elsewhere" });
  await db.update(schema.agents).set({ name: "Conductor" }).where(eq(schema.agents.id, fx.agent.id));
  await db.update(schema.agents).set({ name: "Assistant" }).where(eq(schema.agents.id, who.agentId));
  expect((await current()).agentId).toBe(who.agentId);
  expect(await initiativeOwner(db, selection, organization.id, another.id)).toBeNull();
  expect(await initiativeOwner(db, selection, organization.id, userId)).toBeNull();
  await save(p);
  await add("Walk", 1.7);
  await add("Show", 2);
  const [job] = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, INITIATIVE_JOB));
  await runInitiatives(deps, { orgId: organization.id, payload: required(job).payload });
  await runInitiatives(deps, { orgId, payload: { ...required(job).payload, agentId: fx.agent.id } });
  expect(await sent()).toHaveLength(0);
  const [app] = await db
    .insert(schema.integrationApps)
    .values({ orgId, name: "Testing", webhookUrl: "https://example.com/no", tokenHash: crypto.randomUUID() })
    .returning();
  await db.insert(schema.integrationAppChannels).values({ orgId, appId: required(app).id, channelId: dm.id });
  await tick();
  const [m] = await sent();
  expect(m?.authorAgentId).toBe(who.agentId);
  expect(m?.agentRunId).toBeNull();
  expect(await appMessageById(db, orgId, required(m).id)).toBeNull();
  expect(await queueSurfaceDelivery(db, orgId, required(m).id)).toBe(false);
  expect(await db.select().from(schema.surfaceDeliveries)).toHaveLength(0);
  const jobs = await db.select().from(schema.outbox);
  expect(jobs.filter((j) => JSON.stringify(j.payload).includes(required(m).id))).toHaveLength(0);
  await db
    .delete(schema.organizationMembers)
    .where(and(eq(schema.organizationMembers.orgId, orgId), eq(schema.organizationMembers.userId, userId)));
  expect(await initiativeOwner(db, selection, orgId, userId)).toBeNull();
  await expect(current()).rejects.toThrow();
  await runInitiatives(deps, required(job));
  for (const table of [schema.initiativeProfiles, schema.initiativeDecisions, schema.initiativeItems]) {
    expect(await db.select().from(table)).toHaveLength(0);
  }
});

test("a five-minute lead wakes the existing queue before the next scan and rechecks a pending cancellation", async () => {
  const { p, orgId, userId, db, save, tick, current, sent } = await personal();
  p.leadMinutes = 5;
  await save(p);
  const make = (name: string, m: string) =>
    createCalendarEvent({ db }, userId, orgId, {
      title: name,
      location: "Downtown",
      start: `2026-12-21T12:${m}:00Z`,
      end: `2026-12-21T12:${String(Number(m) + 1).padStart(2, "0")}:00Z`,
      participants: [],
    });
  const canceled = await make("Canceled stop", "08");
  await make("Later stop", "12");
  await tick();
  expect((await current()).nextCheck).toBe("2026-12-21T12:03:00.000Z");
  const scheduled = await db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.kind, INITIATIVE_JOB), eq(schema.outbox.nextAttemptAt, new Date("2026-12-21T12:03Z"))));
  expect(scheduled).toHaveLength(1);
  await db
    .update(schema.calendarEvents)
    .set({ deletedAt: new Date() })
    .where(eq(schema.calendarEvents.id, canceled.id));
  await tick(3 * 60_000);
  expect(await sent()).toHaveLength(0);
  expect((await current()).nextCheck).toBe("2026-12-21T12:07:00.000Z");
  await tick(4 * 60_000);
  expect(await sent()).toHaveLength(1);
  expect((await current()).items[0]?.title).toBe("Later stop");
});

test("30. When the provider fails, pause analysis retries, keep plain rules and never record its private error", async () => {
  const { p, deps, current, save, add, tick, sent, db } = await personal();
  const panel = await current();
  p.ai = true;
  p.analysisModel = panel.model;
  p.analysisBinding = panel.binding;
  p.dailyCents = 500;
  let calls = 0;
  deps.gateway = {
    stream: async () => {
      calls++;
      throw Error("private service detail");
    },
  };
  await save(p);
  await add("Practice", 5);
  await add("Art", 5.5);
  await tick();
  expect(calls).toBe(1);
  expect(await sent()).toHaveLength(1);
  await add("Another event", 8);
  await tick(cycle);
  expect(calls).toBe(1);
  expect((await current()).decisions.some((r) => r.reason === "error")).toBe(true);
  expect((await current()).costNanoUsd).toBeGreaterThan(0);
  expect(JSON.stringify(await db.select().from(schema.initiativeDecisions))).not.toContain("private service detail");
  await tick(hour);
  expect(calls).toBe(2);
  expect(await sent()).toHaveLength(1);
});

test("a completed personal turn requests one early scan, excluding background runs, quotes, confidential and stale chats", async () => {
  const { p, db, orgId, userId, who, dm, save, selection, deps, fx } = await personal();
  const now = required(deps.now)();
  p.sources.conversation.mode = "auto";
  await save(p);
  const [message] = await db
    .insert(schema.messages)
    .values({
      orgId,
      authorType: "person",
      authorUserId: userId,
      origin: "app",
      channelId: dm.id,
      body: "Read chapter three",
      createdAt: now,
    })
    .returning();
  const [run] = await db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId: who.agentId,
      channelId: dm.id,
      threadRootId: required(message).id,
      triggerMessageId: required(message).id,
      trigger: "mention",
      hop: 1,
      status: "done",
      background: true,
    })
    .returning();
  const early = async () => {
    await afterPersonalTurn(db, selection, orgId, required(run).id, now);
    return (await db.select().from(schema.outbox).where(eq(schema.outbox.kind, INITIATIVE_JOB))).filter(
      (j) => j.nextAttemptAt > now,
    );
  };
  const messageId = eq(schema.messages.id, required(message).id);
  const id = eq(schema.agentRuns.id, required(run).id);
  expect(await early()).toHaveLength(0);
  await db.update(schema.agentRuns).set({ background: false, status: "running" }).where(id);
  expect(await early()).toHaveLength(0);
  await db.update(schema.agentRuns).set({ status: "done" }).where(id);
  for (const meta of [
    { replyTo: { id: required(message).id } },
    { sealedBody: true },
    { "chat.agentes/confidential": true },
    { integration: "bridge" },
  ]) {
    await db.update(schema.messages).set({ meta }).where(messageId);
    expect(await early()).toHaveLength(0);
  }
  await db.update(schema.messages).set({ meta: {}, channelId: fx.general.id }).where(messageId);
  expect(await early()).toHaveLength(0);
  await db.update(schema.messages).set({ channelId: dm.id }).where(messageId);
  const first = await early();
  expect(first).toHaveLength(1);
  expect(required(first[0]).nextAttemptAt.getTime()).toBe(+now + 45_000);
  expect(JSON.stringify(required(first[0]).payload)).not.toContain("chapter");
  expect(await early()).toHaveLength(1);
  await actInitiative(deps, orgId, userId, { op: "stop" });
  await runInitiatives(deps, required(first[0]));
  expect(await db.select().from(schema.initiativeItems)).toHaveLength(0);
});

test("32. A consultation is available only with explicit permission, a different agent and the person's own action", async () => {
  const { p, db, orgId, who, current, save, add, tick, fx } = await personal();
  await save(p);
  await add("Check the map", 2);
  await add("Book club", 2.25);
  await tick();
  expect(required((await current()).items[0]).canConsult).toBe(false);
  p.sources.calendar.consult = true;
  await save(p);
  await tick();
  const panel = await current();
  expect(required(panel.items[0]).canConsult).toBe(true);
  const agents = await db.select().from(schema.agents).where(eq(schema.agents.orgId, orgId));
  const builtIn = required(agents.find((a) => a.id === who.agentId));
  expect(panel.consultants.map((a) => a.handle)).not.toContain(builtIn.handle);
  expect(panel.consultants.map((a) => a.handle)).toContain(fx.agent.handle);
  expect(await db.select().from(schema.agentConsultations)).toHaveLength(0);
  expect(await db.select().from(schema.agentRuns)).toHaveLength(0);
});

test("promoting a simulated departure does not replay it. A material new date re-arms the watch", async () => {
  const { p, orgId, userId, db, deps, save, current, tick, sent } = await personal();
  p.mode = "observe";
  p.leadMinutes = 60;
  await save(p);
  const event = await createCalendarEvent({ db }, userId, orgId, {
    title: "Departure",
    start: "2026-12-21T13:45:00Z",
    end: "2026-12-21T14:00:00Z",
    timezone: "UTC",
    location: "Museum",
    participants: [],
  });
  const panel = await getInitiativePanel(deps, orgId, userId, { source: "calendar", link: "1" });
  const option = required(panel.options[0]);
  await actInitiative(deps, orgId, userId, {
    op: "add",
    revision: panel.revision,
    requestId: crypto.randomUUID(),
    source: "calendar",
    ref: option.id,
    condition: "Start walking",
    title: "Departure",
    until: "2026-12-21T16:00:00Z",
    travel: { minutes: 45, margin: 15, version: required(option.version) },
  });
  await tick();
  expect((await current()).items.map((i) => i.reason)).toEqual(["wouldSend"]);
  p.mode = "active";
  await save(p);
  await tick(cycle);
  expect(await sent()).toHaveLength(0);
  expect((await current()).usedToday).toBe(0);
  await db
    .update(schema.calendarEvents)
    .set({ startAt: new Date("2026-12-21T13:30Z") })
    .where(eq(schema.calendarEvents.id, event.id));
  await tick(cycle);
  expect(await sent()).toHaveLength(1);
  expect((await current()).usedToday).toBe(1);
});

test("21, 34. Removal clears dependent drafts immediately, blocks linking and survives restoring the saved profile and exclusions", async () => {
  const { p, deps, db, orgId, userId, current, save, add, tick, sent } = await personal();
  p.mode = "observe";
  await save(p);
  const event = await add("Private appointment", 3);
  await add("Rehearsal", 3.5);
  const link = {
    op: "add" as const,
    requestId: crypto.randomUUID(),
    title: "Read notes",
    condition: "Check for updates",
    revision: (await current()).revision,
    until: "2026-12-21T14:30:00Z",
    source: "calendar" as const,
    ref: event.id,
  };
  await actInitiative(deps, orgId, userId, link);
  const prior = await tick();
  const active = await current();
  const conflict = required(active.items.find((i) => !i.manual));
  expect(conflict.prepared).toContain("Private appointment");
  expect(active.items.some((i) => i.manual)).toBe(true);
  await actInitiative(deps, orgId, userId, { op: "remove", id: conflict.id, revision: conflict.revision });
  expect((await current()).total).toBe(0);
  const restored = await db.select().from(schema.initiativeItems);
  expect(restored.every((i) => JSON.stringify(i.detail) === "{}")).toBe(true);
  const profile = required((await db.select().from(schema.initiativeProfiles))[0]);
  // Restore only this test member's profile and dependent rows in a disposable database.
  await db.delete(schema.initiativeProfiles).where(eq(schema.initiativeProfiles.orgId, orgId));
  await db.insert(schema.initiativeProfiles).values(profile);
  await db.insert(schema.initiativeItems).values(restored);
  await runInitiatives(deps, prior);
  await tick(cycle);
  const menu = await getInitiativePanel(deps, orgId, userId, { source: "calendar", link: "1" });
  expect(menu.options).toEqual([]);
  await expect(
    actInitiative(deps, orgId, userId, { ...link, requestId: crypto.randomUUID(), revision: menu.revision }),
  ).rejects.toThrow();
  expect((await current()).total).toBe(0);
  expect(await sent()).toHaveLength(0);
});
test("a removed public page cannot be fetched again by a later scan or a restart", async () => {
  const { p, deps, userId, orgId, save, tick, current } = await personal();
  let reads = 0;
  deps.page = async () => ({ contentType: "text/plain", body: Buffer.from(`Hours ${++reads}`) });
  p.sources.calendar.mode = "off";
  p.sources.web.mode = "selected";
  p.sources.web.research = true;
  p.pages = ["https://public.example.com/visits"];
  await save(p);
  await tick();
  await tick(hour);
  const row = required((await current()).items[0]);
  expect(reads).toBe(2);
  await actInitiative(deps, orgId, userId, { op: "remove", id: row.id, revision: row.revision });
  await tick(hour);
  await actInitiative(deps, orgId, userId, { op: "stop" });
  await save(p);
  await tick(hour);
  expect(reads).toBe(2);
  expect((await current()).total).toBe(0);
});

test("02, 11, 12, 36. Removing a recurring occurrence during silence drops its preparation, keeping the next occurrence", async () => {
  const { p, deps, db, orgId, userId, current, save, add, tick, sent } = await personal();
  p.silentUntil = "2026-12-21T12:10:00Z";
  await save(p);
  const series = await createCalendarEvent({ db }, userId, orgId, {
    title: "Class",
    start: "2026-12-21T13:00:00Z",
    end: "2026-12-21T14:00:00Z",
    rule: { freq: "daily", interval: 1, count: 3 },
    timezone: "UTC",
    participants: [],
  });
  await add("Medical appointment", 1.25);
  await add("Study group", 25.25);
  await tick();
  const before = await current();
  expect(before.items.some((i) => i.prepared.includes("Medical appointment") && i.reason === "silent")).toBe(true);
  expect(await sent()).toHaveLength(0);
  await deleteCalendarEvent({ db }, userId, orgId, series.id, {
    scope: "this",
    occurrenceStart: "2026-12-21T13:00:00.000Z",
  });
  const fresh = await getInitiativePanel(deps, orgId, userId, { prepared: "1" });
  expect(fresh.items.every((i) => !i.prepared.includes("Medical appointment"))).toBe(true);
  await tick(cycle);
  expect(await sent()).toHaveLength(0);
  await tick(hour);
  expect(await sent()).toHaveLength(1);
  const next = await current();
  expect(next.items.filter((i) => i.reason === "sent").map((i) => i.title)).toEqual(["Class · Study group"]);
  expect(next.items.some((i) => i.title.includes("Medical appointment"))).toBe(false);
});

test("only explicit ratings count. Correcting or withdrawing a rating never creates a job or changes an allowance", async () => {
  const { p, deps, db, orgId, userId, current, save, add, tick, sent } = await personal();
  p.mode = "observe";
  await save(p);
  await add("Class", 3);
  await add("Exam", 3.5);
  await tick();
  const reports = async () =>
    panelSchema.parse(await getInitiativePanel(deps, orgId, userId, { reports: "1" })).reports;
  const rate = async (rating: "helpful" | "unneeded" | "missed" | "unrated") => {
    const item = required((await current()).items[0]);
    await actInitiative(deps, orgId, userId, { op: "rate", id: item.id, revision: item.revision, rating });
  };
  const before = await current();
  expect(before.reports).toBeUndefined();
  expect(before.items[0]?.rating).toBe("unrated");
  expect(before.overview.find((s) => s.source === "calendar")).toMatchObject({ attempts: 1, failures: 0 });
  const initial = {
    simulated: true,
    alerts: 1,
    topics: 1,
    resolved: 0,
    helpful: 0,
    unneeded: 0,
    missed: 0,
    meanMinutes: 180,
  };
  expect(await reports()).toEqual([initial]);
  const jobs = (await db.select().from(schema.outbox)).length;
  await rate("helpful");
  expect((await current()).items[0]?.rating).toBe("helpful");
  expect(await reports()).toEqual([{ ...initial, helpful: 1 }]);
  await rate("unneeded");
  expect(await reports()).toEqual([{ ...initial, unneeded: 1 }]);
  await rate("unrated");
  expect(await reports()).toEqual([initial]);
  await rate("missed");
  expect(await reports()).toEqual([{ ...initial, missed: 1 }]);
  expect(await db.select().from(schema.outbox)).toHaveLength(jobs);
  expect(await sent()).toHaveLength(0);
  expect((await current()).preferences).toEqual(before.preferences);
  p.mode = "active";
  await save(p);
  await tick();
  expect((await current()).items[0]?.rating).toBe("unrated");
  await add("Weekend", 5);
  await add("Swimming", 5.1);
  await tick(cycle);
  expect(await sent()).toHaveLength(1);
  const real = required((await current()).items.find((i) => i.reason === "sent"));
  await actInitiative(deps, orgId, userId, { op: "rate", id: real.id, revision: real.revision, rating: "helpful" });
  const updated = required((await current()).items.find((i) => i.id === real.id));
  await actInitiative(deps, orgId, userId, { op: "resolve", id: updated.id, revision: updated.revision });
  expect(await reports()).toEqual([
    { ...initial, simulated: false, meanMinutes: 290, helpful: 1, resolved: 1 },
    { ...initial, missed: 1 },
  ]);
  await tick(8 * day);
  expect(await reports()).toEqual([]);
});

async function enableAnalysis(x: Awaited<ReturnType<typeof personal>>) {
  const panel = await x.current();
  x.p.ai = true;
  x.p.analysisModel = panel.model;
  x.p.analysisBinding = panel.binding;
  x.p.aiUnlimited = true;
  x.p.sources.calendar.mode = "off";
}

test("truncated analysis is discarded and retried once with a fresh reservation, even if the prefix looks valid", async () => {
  let calls = 0;
  const x = await personal({
    reply: () => ({
      chunks: ['{"results":[]}'],
      stopReason: ++calls === 1 ? "max_tokens" : "end_turn",
    }),
  });
  await enableAnalysis(x);
  x.p.sources.calendar.mode = "auto";
  await x.save(x.p);
  await x.add("Train", 6);
  await x.tick();
  expect(calls).toBe(2);
  const [first, second] = x.fx.provider.calls.map((c) => c.request);
  expect(first?.maxTokens).toBe(1800);
  expect(second?.maxTokens).toBe(3600);
  expect(second?.effort).toBe("none");
  expect(second?.tools).toBeUndefined();
  const billed = (await x.db.select().from(schema.initiativeDecisions)).filter((r) => r.costNanoUsd > 0);
  expect(billed.map((d) => d.reason).sort()).toEqual(["analysis", "invalid"]);
  expect((await x.current()).costNanoUsd).toBe(billed.reduce((sum, r) => sum + r.costNanoUsd, 0));
  await x.tick(cycle);
  expect(calls).toBe(2);
  expect(await x.sent()).toHaveLength(0);
});

test("truncated analysis cannot retry after stop, a budget cut or an ordinary invalid response", async () => {
  for (const why of ["stop", "pause", "revoked", "budget", "invalid", "refusal"]) {
    const x = await personal({ reply: () => ({ chunks: ["partial reply from the model"] }) });
    await enableAnalysis(x);
    x.p.sources.calendar.mode = "auto";
    await x.save(x.p);
    const saved = required(x.deps.gateway);
    x.deps.gateway = {
      stream: async (req) => {
        const result = await saved.stream(req);
        if (why === "stop") await actInitiative(x.deps, x.orgId, x.userId, { op: "stop" });
        if (why === "pause") await x.save({ ...x.p, pauseUntil: "2026-12-21T17:00:00.000Z" });
        if (why === "revoked")
          await x.db
            .update(schema.providerCredentials)
            .set({ revokedAt: new Date() })
            .where(eq(schema.providerCredentials.id, x.fx.credential.id));
        return {
          ...result,
          stopReason: why === "refusal" ? "refusal" : why === "invalid" ? "end_turn" : "max_tokens",
          maxTokens: why === "budget" ? req.maxTokens - 1 : req.maxTokens,
        };
      },
    };
    await x.add("Guitar", 3);
    await x.tick();
    expect(x.fx.provider.calls).toHaveLength(1);
    expect(await x.sent()).toHaveLength(0);
    expect(JSON.stringify(await x.db.select().from(schema.initiativeDecisions))).not.toContain("partial reply");
    await x.fx.close();
    f = undefined;
  }
});

test("truncated responses cannot spend the first receipt twice or bypass a daily limit", async () => {
  const x = await personal({ reply: () => ({ chunks: ["cut"], stopReason: "max_tokens" }) });
  await enableAnalysis(x);
  x.p.sources.calendar.mode = "auto";
  x.p.aiUnlimited = false;
  x.p.dailyCents = 100;
  await x.save(x.p);
  const gateway = required(x.deps.gateway);
  const charged = x.p.dailyCents * 10_000_000 - 1;
  x.deps.gateway = {
    stream: async (req) => ({ ...(await gateway.stream(req)), costNanoUsd: charged }),
  };
  await x.add("Theatre", 4);
  await x.tick();
  expect(x.fx.provider.calls).toHaveLength(1);
  const panel = await x.current();
  expect(panel.costNanoUsd).toBe(charged);
  expect(panel.decisions.some((d) => d.reason === "budget")).toBe(true);
  expect(await x.sent()).toHaveLength(0);
});

test("truncated tool plans never initiate a read from an incomplete answer or silence local analysis", async () => {
  let plans = 0;
  const x = await personal({
    reply: (r) => {
      if (!JSON.parse(textOf(r.messages.at(-1)?.content ?? "")).menu) return { chunks: ['{"results":[]}'] };
      plans++;
      return { chunks: ['{"reads":[{"i":0,"purpose":"recent"}]}'], stopReason: "max_tokens" };
    },
  });
  await enableAnalysis(x);
  x.p.sources.tools.mode = x.p.sources.calendar.mode = "auto";
  const tools = [readTool("list_messages", { limit: { type: "number" } })];
  let reads = 0;
  await addServer(x, tools, async () => ({
    listTools: async () => tools,
    close: async () => {},
    callTool: async () => {
      reads++;
      return { content: "[]", isError: false };
    },
  }));
  await x.save(x.p);
  await x.add("Swim", 2);
  await x.tick();
  expect(plans).toBe(2);
  expect(reads).toBe(0);
  expect(x.fx.provider.calls.map((c) => c.request.maxTokens)).toEqual([500, 1000, 1800]);
  expect(x.fx.provider.calls[0]?.request.effort).toBe("none");
  expect(await x.sent()).toHaveLength(0);
  await x.tick(cycle);
  expect(plans).toBe(2);
});

test("a failed assessment leaves authorized connector plans available without another billing loop", async () => {
  let plans = 0;
  const x = await personal({
    reply: (r) => {
      if (JSON.parse(textOf(r.messages.at(-1)?.content ?? "")).menu) {
        plans++;
        return { chunks: ['{"reads":[]}'] };
      }
      return { chunks: ['{"results":['], stopReason: "max_tokens" };
    },
  });
  await enableAnalysis(x);
  x.p.sources.calendar.mode = "auto";
  await x.save(x.p);
  await x.add("Museum", 4);
  await x.tick();
  expect(x.fx.provider.calls).toHaveLength(2);
  const tools = [readTool("list_messages", { limit: { type: "number" } })];
  let reads = 0;
  await addServer(x, tools, async () => ({
    listTools: async () => tools,
    close: async () => {},
    callTool: async () => {
      reads++;
      return { content: "[]", isError: false };
    },
  }));
  x.p.sources.tools.mode = "auto";
  await x.save(x.p);
  await x.tick(cycle);
  expect(plans).toBe(1);
  expect(reads).toBe(1);
  expect(x.fx.provider.calls).toHaveLength(3);
  expect(await x.sent()).toHaveLength(0);
});

test("automatic context distinguishes the person's words from another agent's reply and respects revoked access", async () => {
  const x = await personal({ reply: () => ({ chunks: ['{"results":[]}'] }) });
  const { p, db, who, orgId, userId, fx, save, tick, current, selection, deps, sent } = x;
  const now = required(deps.now)(),
    agentId = fx.agent.id;
  await enableAnalysis(x);
  p.sources.agents.mode = p.sources.memory.mode = "auto";
  p.currentMemory = true;
  const room = await openPersonAgentDm(db, orgId, userId, agentId);
  const write = async (body: string, meta: Record<string, unknown> = {}, at = now) =>
    required(
      (
        await db
          .insert(schema.messages)
          .values({
            orgId,
            channelId: room.id,
            authorType: "person",
            authorUserId: userId,
            body,
            meta,
            origin: "app",
            createdAt: at,
          })
          .returning()
      )[0],
    );
  const memory = {
    orgId,
    scopeType: "person",
    scopeId: userId,
    kind: "fact" as const,
    updatedAt: new Date(+now - 96 * day),
  };
  await db.insert(schema.contextItems).values([
    { ...memory, content: "Prefers direct connections" },
    { ...memory, content: "hidden dispute", disputed: true },
    { ...memory, content: "hidden other agent note", agentId },
    { ...memory, content: "hidden unverified", verified: false },
    { ...memory, content: "hidden low trust", trust: "low" },
    { ...memory, content: "hidden unrelated chat", channelIds: [fx.general.id] },
  ]);
  await save(p);
  const m = await write("I plan to travel by train");
  await write("hidden surface", { surface: "unknown" });
  await write("hidden automation", { automation: true });
  await write("hidden quote", { quotes: [{}] });
  await write("hidden old chat", {}, new Date(+now - day));
  await write("hidden confidential", { sealedBody: true });
  const run = required(
    (
      await db
        .insert(schema.agentRuns)
        .values({
          orgId,
          agentId,
          channelId: room.id,
          threadRootId: m.id,
          triggerMessageId: m.id,
          trigger: "mention",
          hop: 1,
          status: "done",
          background: false,
        })
        .returning()
    )[0],
  );
  const response = required(
    (
      await db
        .insert(schema.messages)
        .values({
          orgId,
          channelId: room.id,
          authorType: "agent",
          authorAgentId: agentId,
          origin: "agent",
          body: "The schedule is tentative",
          agentRunId: run.id,
          createdAt: now,
        })
        .returning()
    )[0],
  );
  await db.update(schema.agentRuns).set({ replyMessageId: response.id }).where(eq(schema.agentRuns.id, run.id));
  await afterPersonalTurn(db, selection, orgId, run.id, now);
  const jobs = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, INITIATIVE_JOB));
  expect(jobs.filter((j) => j.nextAttemptAt > now)).toHaveLength(1);
  await tick();
  const request = required(fx.provider.calls[0]).request;
  const evidence = JSON.parse(textOf(request.messages.at(-1)?.content ?? "")).evidence;
  expect(evidence).toContainEqual(expect.objectContaining({ source: "agents", author: "person", content: m.body }));
  expect(evidence).toContainEqual(
    expect.objectContaining({ source: "agents", author: "agent", content: response.body }),
  );
  expect(JSON.stringify(evidence)).toContain("Prefers direct connections");
  expect(JSON.stringify(evidence)).not.toContain("hidden");
  expect(await sent()).toHaveLength(0);
  const options = async () => (await getInitiativePanel(deps, orgId, userId, { source: "agents" })).options;
  expect((await options()).map((v) => v.id)).toEqual([agentId]);
  const status = async () => (await current()).overview.find((v) => v.source === "agents");
  expect((await status())?.count).toBe(2);
  p.sources.agents.exclude = [agentId];
  await save(p);
  await tick();
  expect((await status())?.count).toBe(0);
  p.sources.agents.exclude = [];
  p.sources.agents.lookbackDays = 1;
  await save(p);
  await db.update(schema.channels).set({ conversationId: room.id }).where(eq(schema.channels.id, room.id));
  expect(await options()).toHaveLength(0);
  await db.update(schema.channels).set({ conversationId: null }).where(eq(schema.channels.id, room.id));
  const invited = await addMember(db, orgId, "member", "Someone else");
  await db.insert(schema.channelMembers).values({ channelId: room.id, orgId, userId: invited.id });
  expect(await options()).toHaveLength(0);
  await db
    .delete(schema.channelMembers)
    .where(and(eq(schema.channelMembers.userId, invited.id), eq(schema.channelMembers.channelId, room.id)));
  await db
    .update(schema.organizationSettings)
    .set({ rightHandLearns: false })
    .where(eq(schema.organizationSettings.orgId, orgId));
  await tick(cycle);
  expect((await status())?.status).toBe("missing");
  expect((await current()).overview.find((v) => v.source === "memory")?.status).toBe("missing");
  expect((await db.select().from(schema.initiativeProfiles))[0]?.agentId).toBe(who.agentId);
});

const readTool = (name: string, fields: Record<string, unknown> = {}): McpTool => ({
  name,
  description: "Tool for a fixture",
  readOnlyHint: true,
  destructiveHint: false,
  inputSchema: { type: "object", properties: fields, additionalProperties: false },
});
async function addServer(
  x: Awaited<ReturnType<typeof personal>>,
  tools: McpTool[],
  connect: McpConnect,
  router = false,
) {
  const { db, orgId, userId, who, fx, deps } = x;
  const server = required(
    (
      await db
        .insert(schema.connectorConnections)
        .values({
          orgId,
          createdByUserId: userId,
          ownerUserId: userId,
          connector: `custom:${crypto.randomUUID()}`,
          toolPrefix: router ? "bridge" : "library",
          label: router ? "Bridge" : "Library",
          serverUrl: router ? "https://connect.composio.dev/mcp" : "https://server.example.com/mcp",
          reviewedAt: new Date(),
          authType: "none",
        })
        .returning()
    )[0],
  );
  await db
    .insert(schema.agentScopes)
    .values({ orgId, agentId: who.agentId, connectionId: server.id, scope: "connector:*" });
  for (const t of tools) {
    const special = t.name === "COMPOSIO_MULTI_EXECUTE_TOOL";
    const row = { connectionId: server.id, orgId };
    await db.insert(schema.customTools).values({
      ...row,
      name: t.name,
      access: special ? "approval" : "read",
      confirmedAt: new Date(),
      sensitive: special,
      readOnlyHint: !special,
      destructiveHint: special,
    });
    await db
      .insert(schema.connectorToolPins)
      .values({ ...row, toolName: t.name, fingerprint: toolFingerprint(t), inputSchema: t.inputSchema });
  }
  deps.connectors = {
    db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://app.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect,
  };
  return server;
}

test("automatic live MCP planning is read only, billed, pinned, revocable and can corroborate a non-calendar interest", async () => {
  const x = await personal({
    reply: (r) => {
      const input = JSON.parse(textOf(r.messages.at(-1)?.content ?? ""));
      if (input.menu) return { chunks: ['{"reads":[{"i":0,"purpose":"pending"}]}'] };
      const result = {
        ...modelPlan,
        kind: "opportunity",
        intent: "interest",
        confidence: 4,
        importance: 3,
        title: "Borrow the atlas",
        fact: "An atlas is available",
        why: "You wanted an atlas",
        next: "Check the library",
        preparation: "",
        basis: [
          { i: 0, quote: "want to read" },
          { i: 1, quote: "atlas available" },
        ],
      };
      return { chunks: [JSON.stringify({ results: [result] })] };
    },
  });
  const { p, fx, db, who, orgId, userId, save, tick, current, sent, dm, deps } = x;
  const available = readTool("list_books", { page_size: { type: "integer" } });
  const offered = [
    available,
    readTool("send_mail"),
    readTool("execute_command"),
    readTool("get_password"),
    readTool("list_then_delete"),
  ];
  const calls: string[] = [];
  let opened = 0,
    closed = 0;
  const server = await addServer(x, offered, async () => {
    opened++;
    return {
      listTools: async () => offered,
      close: async () => {
        closed++;
      },
      callTool: async (name, args) => {
        calls.push(JSON.stringify({ name, args }));
        return {
          isError: false,
          content: JSON.stringify({
            items: [{ id: "private-123", title: "New atlas available", url: "https://example.com/book" }],
          }),
        };
      },
    };
  });
  await enableAnalysis(x);
  p.sources.conversation.mode = "auto";
  p.sources.tools.mode = "auto";
  p.aiUnlimited = false;
  p.dailyCents = 0;
  await save(p);
  const now = required(deps.now)();
  await db.insert(schema.messages).values({
    orgId,
    channelId: dm.id,
    authorType: "person",
    authorUserId: userId,
    origin: "app",
    body: "I want to read the new atlas",
    createdAt: now,
  });
  await tick();
  expect(opened).toBe(0);
  p.aiUnlimited = true;
  await save(p);
  const panel = await current();
  expect(panel.connections).toHaveLength(1);
  expect(opened).toBe(0);
  await tick();
  expect(calls).toEqual([JSON.stringify({ name: available.name, args: { page_size: 6 } })]);
  expect(closed).toBe(opened);
  const count = fx.provider.calls.length;
  expect(count).toBe(2);
  const first = required(fx.provider.calls[0]).request;
  const plan = JSON.parse(textOf(first.messages.at(-1)?.content ?? ""));
  expect(plan.menu).toEqual([{ i: 0, service: 0, operation: available.name }]);
  expect(first.tools).toBeUndefined();
  expect(required(fx.provider.calls[1]).request.tools).toBeUndefined();
  expect(JSON.stringify(fx.provider.calls.map((c) => c.request.messages))).not.toContain("private-123");
  expect(await sent()).toHaveLength(1);
  const view = await current();
  expect(view.items[0]?.category).toBe("opportunity");
  expect(view.costNanoUsd).toBeGreaterThan(0);
  expect(view.connections?.[0]).toMatchObject({ reads: 1, state: "ready" });
  await tick(cycle);
  expect(calls).toHaveLength(1);
  expect(fx.provider.calls).toHaveLength(count);
  available.description = "Changed after review";
  await tick(hour);
  expect(calls).toHaveLength(1);
  expect((await current()).items).toHaveLength(0);
  available.description = "Tool for a fixture";
  await db.insert(schema.agentScopes).values({
    orgId,
    agentId: who.agentId,
    connectionId: server.id,
    scope: toolDenyScope(exposedToolName("library", available.name)),
  });
  await tick(hour);
  expect(calls).toHaveLength(1);
  expect((await current()).connections?.[0]?.state).toBe("missing");
});

test("automatic Composio discovery binds every active inbox, excludes one account, drops revoked and unknown actions", async () => {
  const x = await personal({
    reply: (r) => ({
      chunks: [
        JSON.stringify(JSON.parse(textOf(r.messages.at(-1)?.content ?? "")).menu ? { reads: [] } : { results: [] }),
      ],
    }),
  });
  const { fx, db, p, save, tick, current, deps, sent } = x;
  await enableAnalysis(x);
  p.sources.tools.mode = "auto";
  const now = required(deps.now)();
  const search = readTool("COMPOSIO_SEARCH_TOOLS", { queries: { type: "array" }, session: { type: "object" } });
  const execute = {
    ...readTool("COMPOSIO_MULTI_EXECUTE_TOOL", {
      session_id: { type: "string" },
      sync_response_to_workbench: { type: "boolean" },
      tools: { type: "array", items: { type: "object", properties: { account: { type: "string" } } } },
    }),
    readOnlyHint: false,
    destructiveHint: true,
  };
  const loadSchema = readTool("COMPOSIO_GET_TOOL_SCHEMAS", {
    session_id: { type: "string" },
    tool_slugs: { type: "array" },
  });
  const tools = [search, execute, loadSchema];
  const accounts = ["acct-one", "acct-two", "acct-three", "acct-four"];
  let broken = false;
  let active = true;
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const slug = "GMAIL_FETCH_EMAILS";
  const spec = {
    toolkit: "GMAIL",
    tool_slug: slug,
    input_schema: {
      type: "object",
      properties: {
        max_results: { type: "integer" },
        label_ids: { type: "array" },
        include_payload: { type: "boolean" },
        query: { type: "string" },
        include_spam_trash: { type: "boolean" },
        verbose: { type: "boolean" },
      },
    },
  };
  const fake = (data: unknown) => ({ content: JSON.stringify({ successful: true, data }), isError: false });
  const server = await addServer(
    x,
    tools,
    async () => ({
      listTools: async () => tools,
      close: async () => {},
      callTool: async (name, args) => {
        calls.push({ name, args });
        if (name === search.name)
          return fake({
            session: { id: "current-session" },
            success: true,
            toolkit_connection_statuses: [
              {
                toolkit: "gmail",
                has_active_connection: active,
                accounts: [
                  ...accounts.map((id) => ({
                    id,
                    status: "ACTIVE",
                    alias: "never-send-this",
                    user_info: { email: "alexandra@example.com" },
                  })),
                  { id: "stale", status: "EXPIRED" },
                ],
              },
            ],
            tool_schemas: {
              [slug]: { ...spec, hasFullSchema: false },
              GMAIL_SEND_EMAIL: { ...spec, tool_slug: "GMAIL_SEND_EMAIL", hasFullSchema: true },
              GMAIL_DELETE_MESSAGE: { ...spec, tool_slug: "GMAIL_DELETE_MESSAGE", hasFullSchema: true },
              GMAIL_GET_SECRET: { ...spec, tool_slug: "GMAIL_GET_SECRET", hasFullSchema: true },
              GMAIL_SEARCH_MAIL: { ...spec, tool_slug: "GMAIL_SEND_EMAIL", hasFullSchema: true },
              OUTLOOK_FETCH_EMAILS: {
                ...spec,
                toolkit: "OUTLOOK",
                tool_slug: "OUTLOOK_FETCH_EMAILS",
                hasFullSchema: true,
              },
            },
          });
        if (name === loadSchema.name) return fake({ tool_schemas: { [slug]: spec } });
        if (broken && (args.tools as { account: string }[])[0]?.account === "acct-two")
          return { content: "", isError: true };
        return fake({
          error_count: 0,
          results: [
            {
              tool_slug: slug,
              response: {
                successful: true,
                data: {
                  messages: [
                    {
                      messageId: "vendor-id",
                      messageTimestamp: +now,
                      subject: "The ferry is delayed",
                      messageText: "Check again at noon",
                      display_url: "https://example.com/inbox",
                      to: "ada@example.com",
                      sender: "sender@example.com",
                      attachmentList: ["secret attachment"],
                    },
                    { messageTimestamp: +now, subject: "password 8731" },
                    { messageTimestamp: +now - 5 * day, subject: "Old report" },
                  ],
                },
              },
            },
          ],
        });
      },
    }),
    true,
  );
  await save(p);
  expect((await current()).connections).toHaveLength(1);
  expect(calls).toHaveLength(0);
  await tick();
  const view = await current();
  expect(calls.map((c) => c.name)).toEqual([search.name, loadSchema.name, ...accounts.map(() => execute.name)]);
  expect(calls[1]?.args.tool_slugs).toEqual([slug]);
  const actions = () =>
    calls
      .filter((c) => c.name === execute.name)
      .map((c) =>
        required((c.args.tools as { tool_slug: string; account: string; arguments: Record<string, unknown> }[])[0]),
      );
  expect(
    actions()
      .map((a) => a.account)
      .sort(),
  ).toEqual([...accounts].sort());
  for (const action of actions()) {
    expect(action.tool_slug).toBe(slug);
    expect(action.arguments).toMatchObject({
      max_results: 6,
      label_ids: ["INBOX"],
      include_payload: false,
      include_spam_trash: false,
      verbose: false,
    });
  }
  const report = required(view.connections?.[0]);
  expect(report).toMatchObject({ reads: 4, state: "ready" });
  expect(report.accounts).toHaveLength(4);
  expect(report.accounts.every((a) => a.service === "Gmail" && a.read && !a.error)).toBe(true);
  expect(report.accounts[0]?.label).toContain("ale…a@exa…");
  expect(JSON.stringify(report.accounts)).not.toContain("alexandra");
  expect(view.overview.find((s) => s.source === "tools")?.count).toBe(4);
  const evidence = JSON.stringify(fx.provider.calls.map((c) => c.request.messages));
  expect(evidence).toContain("The ferry is delayed");
  const checkpoints = JSON.stringify((await db.select().from(schema.initiativeProfiles))[0]?.checkpoints);
  for (const raw of [
    "acct-one",
    "vendor-id",
    "current-session",
    "never-send-this",
    "example.com",
    "password",
    "Old report",
    "attachment",
    "stale",
  ]) {
    expect(evidence).not.toContain(raw);
    expect(checkpoints).not.toContain(raw);
  }
  expect(checkpoints).not.toContain("ferry");
  expect(await sent()).toHaveLength(0);
  p.sources.tools.exclude = [required(report.accounts[0]).id];
  await save(p);
  calls.length = 0;
  await tick();
  expect(actions()).toHaveLength(3);
  expect(actions().map((a) => a.account)).not.toContain([...accounts].sort()[0]);
  broken = true;
  calls.length = 0;
  await tick(hour);
  const partial = required((await current()).connections?.[0]);
  expect(actions()).toHaveLength(3);
  expect(partial).toMatchObject({ reads: 2, state: "limited" });
  expect(partial.accounts.filter((a) => a.error)).toHaveLength(1);
  expect(partial.accounts.filter((a) => a.read && !a.error)).toHaveLength(2);
  broken = false;
  active = false;
  calls.length = 0;
  await tick(hour);
  expect(actions()).toHaveLength(0);
  await db
    .update(schema.customTools)
    .set({ access: "off" })
    .where(and(eq(schema.customTools.connectionId, server.id), eq(schema.customTools.name, execute.name)));
  active = true;
  calls.length = 0;
  await tick(hour);
  expect(calls).toHaveLength(0);
  expect((await current()).connections?.[0]?.state).toBe("missing");
});

test("automatic native reads resolve required identifiers locally and never invoke a write or use a revoked connection", async () => {
  const x = await personal({
    reply: (r) => {
      const { menu } = JSON.parse(textOf(r.messages.at(-1)?.content ?? ""));
      const pick = menu?.find((c: { operation: string }) => c.operation === "read_messages");
      return {
        chunks: [JSON.stringify(menu ? { reads: pick ? [{ i: pick.i, purpose: "recent" }] : [] } : { results: [] })],
      };
    },
  });
  const { fx, db, p, userId, orgId, who, save, tick, current, deps } = x;
  await enableAnalysis(x);
  const http = (async (input: string | URL | Request) =>
    Response.json({
      ok: true,
      result: String(input).endsWith("getMe")
        ? { id: 31415, is_bot: true, first_name: "Ferry", username: "ferry_bot" }
        : true,
    })) as typeof fetch;
  const config = {
    db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://app.example.com",
    resolveHost: async () => ["93.184.216.34"],
    http,
  };
  deps.connectors = config;
  const connection = await createApiKeyConnection(config, userId, orgId, {
    connector: "telegram",
    apiKey: "765432:fake-fixture-bot-token",
  });
  const connectionId = connection.id;
  await db
    .insert(schema.agentScopes)
    .values({ orgId, agentId: who.agentId, connectionId, scope: "connector:*" })
    .onConflictDoNothing();
  const record = {
    orgId,
    connectionId,
    chatId: "72636",
    chatType: "private",
    chatTitle: "A sample group",
    receivedAt: required(deps.now)(),
  };
  await db.insert(schema.telegramUpdates).values([
    { ...record, kind: "message", text: "The ferry has arrived", messageId: 1 },
    {
      ...record,
      kind: "message",
      text: "Old arrival",
      receivedAt: new Date(+record.receivedAt - 3 * day),
      messageId: 2,
    },
    { ...record, kind: "sent", text: "A previous bot reply", messageId: 3 },
  ]);
  p.sources.tools.mode = "auto";
  await save(p);
  await tick();
  expect((await current()).connections?.[0]).toMatchObject({ reads: 1, state: "ready" });
  const requests = JSON.stringify(fx.provider.calls.map((c) => c.request.messages));
  expect(requests).toContain("The ferry has arrived");
  expect(requests).not.toContain("Old arrival");
  expect(requests).not.toContain("A previous bot reply");
  expect(requests).not.toContain("send_message");
  expect(requests).not.toContain(record.chatId);
  expect(await db.select().from(schema.telegramUpdates)).toHaveLength(3);
  await db
    .update(schema.connectorConnections)
    .set({ revokedAt: new Date() })
    .where(eq(schema.connectorConnections.id, connectionId));
  expect((await current()).connections).toHaveLength(0);
  await tick(hour);
  expect(fx.provider.calls).toHaveLength(2);
});

test("automatic permission checks run again between the plan, the actual read and the analysis", async () => {
  for (const revoke of ["during-plan", "during-read", "on-stop"]) {
    const x = await personal({ reply: () => ({ chunks: ['{"reads":[]}'] }) });
    const { fx, db, p, save, tick, current, deps, userId, orgId, sent } = x;
    await enableAnalysis(x);
    p.sources.tools.mode = "auto";
    const tools = [readTool("list_messages", { limit: { type: "number" } })];
    let sentToTool = 0;
    const invalidate = async () => {
      await db.update(schema.customTools).set({ access: "off" }).where(eq(schema.customTools.orgId, orgId));
    };
    await addServer(x, tools, async () => ({
      listTools: async () => tools,
      close: async () => {},
      callTool: async () => {
        sentToTool++;
        if (revoke === "during-read") await invalidate();
        else if (revoke === "on-stop") await actInitiative(deps, orgId, userId, { op: "stop" });
        return { content: '[{"text":"Restricted reply"}]', isError: false };
      },
    }));
    const gateway = required(deps.gateway);
    deps.gateway = {
      stream: async (request) => {
        if (revoke === "during-plan") await invalidate();
        return gateway.stream(request);
      },
    };
    await save(p);
    await tick();
    expect(sentToTool).toBe(revoke === "during-plan" ? 0 : 1);
    expect(fx.provider.calls).toHaveLength(1);
    expect((await current()).items).toHaveLength(0);
    expect(JSON.stringify(await db.select().from(schema.initiativeProfiles))).not.toContain("Restricted reply");
    expect(await sent()).toHaveLength(0);
    await fx.close();
    f = undefined;
  }
});

test("automatic checks isolate an unavailable service and refresh the tool list when a connection changes", async () => {
  const x = await personal({
    reply: (r) => ({
      chunks: [
        JSON.stringify(JSON.parse(textOf(r.messages.at(-1)?.content ?? "")).menu ? { reads: [] } : { results: [] }),
      ],
    }),
  });
  const { db, fx, p, save, tick, current, deps } = x;
  await enableAnalysis(x);
  p.sources.tools.mode = "auto";
  await save(p);
  await tick();
  expect(fx.provider.calls).toHaveLength(0);
  const tools = [readTool("list_messages")];
  const calls: string[] = [];
  const connect: McpConnect = async (c) => ({
    listTools: async () => tools,
    close: async () => {},
    callTool: async (name) => {
      calls.push(name);
      if (c.serverUrl.includes("/unavailable")) throw Error("private vendor error");
      return { content: '[{"text":"Ferry ticket"}]', isError: false };
    },
  });
  const first = await addServer(x, tools, connect);
  await db
    .update(schema.connectorConnections)
    .set({ serverUrl: "https://server.example.com/unavailable", toolPrefix: "quiet" })
    .where(eq(schema.connectorConnections.id, first.id));
  await addServer(x, tools, connect);
  await tick(cycle);
  const info = await current();
  expect(calls).toHaveLength(2);
  expect(info.connections?.map((v) => v.state).sort()).toEqual(["error", "ready"]);
  expect(info.overview.find((s) => s.source === "tools")?.status).toBe("limited");
  expect(fx.provider.calls).toHaveLength(2);
  expect(JSON.stringify(fx.provider.calls[1]?.request.messages)).toContain("Ferry ticket");
  expect(JSON.stringify(info)).not.toContain("private vendor error");
  const failed = required(info.connections?.find((s) => s.state === "error"));
  p.sources.tools.exclude = [failed.id];
  await save(p);
  await tick();
  expect(calls).toHaveLength(3);
  expect((await current()).connections?.some((s) => s.state === "off")).toBe(true);
  required(deps.connectors).interactiveHosts = new Set(["server.example.com"]);
  await tick(hour);
  expect(calls).toHaveLength(3);
});

test("automatic private MCP reads follow the existing operator allowlist and reject public HTTP", async () => {
  const x = await personal({
    reply: (r) => ({
      chunks: [
        JSON.stringify(JSON.parse(textOf(r.messages.at(-1)?.content ?? "")).menu ? { reads: [] } : { results: [] }),
      ],
    }),
  });
  await enableAnalysis(x);
  const { db, deps, p, save, tick, current } = x;
  const tools = [readTool("list_events")];
  let connected = 0;
  let reads = 0;
  const server = await addServer(x, tools, async () => {
    connected++;
    return {
      listTools: async () => tools,
      close: async () => {},
      callTool: async () => {
        reads++;
        return { content: '{"events":[]}', isError: false };
      },
    };
  });
  const host = "calendar.example.org";
  await db
    .update(schema.connectorConnections)
    .set({ serverUrl: `http://${host}:8080/mcp` })
    .where(eq(schema.connectorConnections.id, server.id));
  const setup = required(deps.connectors);
  let ip = "10.0.0.12";
  setup.resolveHost = async () => [ip];
  p.sources.tools.mode = "auto";
  await save(p);
  try {
    await tick();
    expect(connected).toBe(0);
    allowOutbound({ hosts: [host] });
    await tick(hour);
    expect(connected).toBe(1);
    expect(reads).toBe(1);
    expect((await current()).connections?.[0]?.state).toBe("ready");
    ip = "93.184.216.34";
    await tick(hour);
    expect(connected).toBe(1);
    expect(reads).toBe(1);
    ip = "10.0.0.12";
    allowOutbound();
    await tick(hour);
    expect(connected).toBe(1);
    expect(reads).toBe(1);
    expect((await current()).connections?.[0]?.state).toBe("error");
  } finally {
    allowOutbound();
  }
});
