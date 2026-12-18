import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { listAgentProxies, proxyForMachine, setAgentProxy } from "../src/agent-proxies";
import {
  addBrowserProxy,
  type BrowserProxyDeps,
  checkBrowserProxyRequest,
  listBrowserProxies,
  removeBrowserProxy,
  resolveBrowserProxy,
  setBrowserProxy,
  testBrowserProxy,
} from "../src/browser-proxies";
import { createMachineHub } from "../src/machine-hub";
import { insertMessage } from "../src/messages";
import { addMember, type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine } from "./machine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});
const url = "socks5://sample:private-fixture@proxy.example:1080";
const resolveHost = async () => ["203.0.113.25"];
async function fixture() {
  const fx = await setup();
  f = fx;
  const { db, owner, org, agent } = fx;
  const [machine] = await db
    .insert(schema.machines)
    .values({
      orgId: org.id,
      name: "Test host",
      kind: "host",
      executors: { browser: { available: true, proxyRoutes: true } },
    })
    .returning();
  if (!machine) throw new Error("Missing host");
  await db.update(schema.agents).set({ machineId: machine.id }).where(eq(schema.agents.id, agent.id));
  const [profile] = await db
    .insert(schema.browserProfiles)
    .values({ orgId: org.id, name: "Shared", machineId: machine.id })
    .returning();
  if (!profile) throw new Error("Missing profile");
  const calls: string[] = [];
  const deps: BrowserProxyDeps = {
    db,
    keyWrappers: [fx.keyWrapper],
    pubsub: fx.pubsub,
    resolveHost,
    hub: {
      call: async (id, r) => {
        expect(id).toBe(machine.id);
        calls.push(r.key);
        return { idle: true };
      },
    },
    exit: async (p, at) => {
      expect(at).toBe("203.0.113.25");
      expect(p.password).toBe("private-fixture");
      return { ip: "192.0.2.7", country: null };
    },
  };
  const auth = [owner.id, org.id] as const;
  const own = { kind: "agent", id: agent.id, machineId: machine.id, revision: null } as const;
  const shared = { kind: "profile", id: profile.id, machineId: machine.id, revision: null } as const;
  const proxy = await addBrowserProxy(deps, ...auth, { name: "One", url });
  const resolve = (key = own.id) => resolveBrowserProxy(deps, org.id, machine.id, key);
  const list = () => listBrowserProxies(db, ...auth);
  return { deps, auth, own, shared, proxy, resolve, list, db, machine, org, agent, profile, calls, pubsub: fx.pubsub };
}

test("deleted browsers do not keep a proxy in use in the panel, but an archived agent keeps its choice", async () => {
  const { deps, auth, own, shared, proxy, list, db } = await fixture();
  await setBrowserProxy(deps, ...auth, { ...own, proxyId: proxy.id });
  await setBrowserProxy(deps, ...auth, { ...shared, proxyId: proxy.id });
  expect((await list()).proxies[0]?.uses).toBe(2);
  await db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, own.id));
  await db
    .update(schema.browserProfiles)
    .set({ deletedAt: new Date() })
    .where(eq(schema.browserProfiles.id, shared.id));
  const archived = await list();
  expect(archived.proxies[0]?.uses).toBe(1);
  expect(archived.targets.some((t) => t.id === own.id && t.proxyId === proxy.id)).toBe(true);
  await expect(removeBrowserProxy(deps, ...auth, proxy.id)).rejects.toMatchObject({ code: "browser_proxy.used" });
  await db.update(schema.agents).set({ deletedAt: new Date() }).where(eq(schema.agents.id, own.id));
  expect((await list()).proxies[0]?.uses).toBe(0);
  await removeBrowserProxy(deps, ...auth, proxy.id);
  expect((await list()).proxies).toHaveLength(0);
  expect(await db.select().from(schema.browserProxyBindings)).toHaveLength(0);
});

test("two choices on one computer stay separate, including when the agent uses a shared profile by default", async () => {
  const { deps, auth, own, shared, proxy, resolve, list, db, machine, org, agent, profile, calls } = await fixture();
  const def = "http://default.example:3128";
  await setAgentProxy({ ...deps, hub: undefined }, ...auth, { url: def, machineId: null });
  const original = await listAgentProxies(db, ...auth);
  const key = `profile:${shared.id}`;
  expect(await resolve()).toEqual({ mode: "default" });
  await setBrowserProxy(deps, ...auth, { ...own, proxyId: proxy.id });
  expect(await resolve(key)).toEqual({ mode: "default" });
  const second = await addBrowserProxy(deps, ...auth, { name: "Two", url: "https://second.example:443" });
  await setBrowserProxy(deps, ...auth, { ...shared, proxyId: second.id });
  await db.update(schema.agents).set({ browserProfileId: profile.id }).where(eq(schema.agents.id, agent.id));
  expect(await resolve()).toEqual({ mode: "proxy", url, address: "203.0.113.25" });
  expect(await resolve(key)).toMatchObject({ mode: "proxy", url: "https://second.example:443" });
  expect(calls).toEqual([own.id, key]);
  const state = await list();
  expect(state.proxies.map((p) => p.uses)).toEqual([1, 1]);
  expect(state.targets.find((t) => t.id === own.id)).toMatchObject({ defaultProfileId: profile.id, proxyId: proxy.id });
  expect(await listAgentProxies(db, ...auth)).toEqual(original);
  expect(await proxyForMachine(deps, machine)).toBe(def);
  expect(await testBrowserProxy(deps, ...auth, proxy.id)).toEqual({ ok: true, ip: "192.0.2.7", country: null });
  const inspect = JSON.stringify([
    state,
    await db.select().from(schema.browserProxies),
    await db.select().from(schema.auditLog),
  ]);
  expect(inspect).not.toContain("private-fixture");
  expect(inspect).not.toContain("proxy.example");
  expect(
    await checkBrowserProxyRequest(db, org.id, machine.id, false, {
      op: "browser.warm",
      agent: { id: own.id, handle: "dev" },
    }),
  ).toBe(false);
  expect(
    await checkBrowserProxyRequest(db, org.id, machine.id, false, { op: "browser.warm", profile: { id: shared.id } }),
  ).toBe(false);
  expect(
    await checkBrowserProxyRequest(db, org.id, machine.id, false, { op: "browser.stop", profile: { id: shared.id } }),
  ).toBe(true);
  await expect(removeBrowserProxy(deps, ...auth, proxy.id)).rejects.toMatchObject({ code: "browser_proxy.used" });
  await setBrowserProxy(deps, ...auth, {
    ...own,
    revision: state.targets.find((t) => t.id === own.id)?.revision ?? null,
    proxyId: null,
  });
  await removeBrowserProxy(deps, ...auth, proxy.id);
  expect(await resolve()).toEqual({ mode: "default" });
  expect(await resolve(key)).toMatchObject({ mode: "proxy" });
  expect(await proxyForMachine(deps, machine)).toBe(def);
});

test("no privilege or organization crossover, no private host and no stale edit", async () => {
  const { deps, auth, own, proxy, list, db, org } = await fixture();
  const member = await addMember(db, org.id, "member");
  await expect(listBrowserProxies(db, member.id, org.id)).rejects.toThrow();
  await expect(testBrowserProxy(deps, member.id, org.id, proxy.id)).rejects.toThrow();
  await expect(setBrowserProxy(deps, member.id, org.id, { ...own, proxyId: proxy.id })).rejects.toThrow();
  await expect(addBrowserProxy(deps, ...auth, { name: "one", url })).rejects.toMatchObject({
    code: "browser_proxy.duplicate",
  });
  await expect(addBrowserProxy(deps, ...auth, { name: "http://user@wrong", url })).rejects.toMatchObject({
    code: "browser_proxy.name",
  });
  await expect(
    addBrowserProxy({ ...deps, resolveHost: async () => ["127.0.0.1"] }, ...auth, { name: "bad", url }),
  ).rejects.toThrow();
  const [other] = await db.insert(schema.organizations).values({ name: "Other" }).returning();
  if (!other) throw new Error("Missing organization");
  const [foreign] = await db
    .insert(schema.browserProxies)
    .values({
      orgId: other.id,
      name: "other",
      scheme: "http",
      hasAuth: false,
      secretCiphertext: "invalid",
      wrappedDataKey: "invalid",
      kekId: "invalid",
    })
    .returning();
  if (!foreign) throw new Error("Missing second row");
  await expect(setBrowserProxy(deps, ...auth, { ...own, proxyId: foreign.id })).rejects.toThrow();
  await expect(removeBrowserProxy(deps, ...auth, foreign.id)).rejects.toThrow();
  const edit = { ...own, proxyId: proxy.id };
  await setBrowserProxy(deps, ...auth, edit);
  await expect(setBrowserProxy(deps, ...auth, { ...own, proxyId: null })).rejects.toMatchObject({
    code: "browser_proxy.stale",
  });
  expect((await list()).proxies).toEqual([{ ...proxy, uses: 1 }]);
  expect(await resolveBrowserProxy(deps, other.id, own.machineId, own.id)).toEqual({ mode: "default" });
});

test("an unavailable computer, a busy browser or a held profile refuses the change, never closing anything", async () => {
  const { deps, auth, own, shared, proxy, resolve, db, machine, profile } = await fixture();
  const edit = { ...own, proxyId: proxy.id };
  await expect(setBrowserProxy({ ...deps, hub: undefined }, ...auth, edit)).rejects.toMatchObject({
    code: "browser_proxy.incompatible",
  });
  await expect(
    setBrowserProxy({ ...deps, hub: { call: async () => ({ idle: false }) } }, ...auth, edit),
  ).rejects.toMatchObject({ code: "browser_proxy.busy" });
  await db
    .update(schema.browserProfiles)
    .set({ heldUntil: new Date(Date.now() + 90000) })
    .where(eq(schema.browserProfiles.id, profile.id));
  await expect(setBrowserProxy(deps, ...auth, { ...shared, proxyId: proxy.id })).rejects.toMatchObject({
    code: "browser_proxy.busy",
  });
  await db
    .update(schema.machines)
    .set({ executors: { browser: { available: true } } })
    .where(eq(schema.machines.id, machine.id));
  await expect(setBrowserProxy(deps, ...auth, edit)).rejects.toMatchObject({ code: "browser_proxy.incompatible" });
  expect(await resolve()).toEqual({ mode: "default" });
});

test("a launch racing the first edit sees its result. A machine change, a lost key or rebound DNS always blocks", async () => {
  const { deps, auth, own, proxy, resolve, db, org, machine } = await fixture();
  let raced: ReturnType<typeof resolve> | undefined;
  await setBrowserProxy(
    {
      ...deps,
      hub: {
        call: async () => {
          raced = resolve();
          return { idle: true };
        },
      },
    },
    ...auth,
    { ...own, proxyId: proxy.id },
  );
  expect(await raced).toMatchObject({ mode: "proxy" });
  for (const where of [
    { ...deps, keyWrappers: [] },
    { ...deps, resolveHost: async () => ["10.0.0.2"] },
  ]) {
    expect(await resolveBrowserProxy(where, org.id, machine.id, own.id)).toEqual({ mode: "blocked" });
  }
  expect(await resolveBrowserProxy(deps, org.id, crypto.randomUUID(), own.id)).toEqual({ mode: "blocked" });
  await db.update(schema.agents).set({ machineId: null }).where(eq(schema.agents.id, own.id));
  expect(await resolve()).toEqual({ mode: "blocked" });
});

test("only a negotiated current runner receives its own route, never the hello, an older runner or a replaced socket", async () => {
  const { db, deps, auth, own, pubsub } = await fixture();
  const hub = createMachineHub({ db, pubsub, replicaId: "browser-fixture", keyWrappers: deps.keyWrappers });
  try {
    const paired = await pairMachine({ db }, ...auth);
    const runner = fakeRunner(hub, { dead: true });
    await runner.hello(paired.token, { browser: { available: true, proxyRoutes: true } });
    expect(runner.sent.find((r) => r.type === "welcome")).toMatchObject({ browserProxyRoutes: true });
    expect(JSON.stringify(runner.sent)).not.toContain("private-fixture");
    const pinned = await addBrowserProxy(deps, ...auth, {
      name: "Pinned",
      url: "http://sample:private-fixture@203.0.113.18:3128",
    });
    await db.update(schema.agents).set({ machineId: paired.machineId }).where(eq(schema.agents.id, own.id));
    await setBrowserProxy({ ...deps, hub }, ...auth, { ...own, machineId: paired.machineId, proxyId: pinned.id });
    const check = runner.sent.find((r) => r.type === "request" && r.op === "browser.proxy.idle");
    expect(check).toMatchObject({ key: own.id });
    expect(JSON.stringify(runner.sent)).not.toContain("private-fixture");
    const ask = { type: "browser.proxy.lookup", id: "one", key: own.id };
    await runner.frame(ask);
    expect(runner.sent.find((r) => r.type === "browser.proxy.result")).toMatchObject({
      id: "one",
      route: { mode: "proxy", address: "203.0.113.18" },
    });
    const next = fakeRunner(hub);
    await next.hello(paired.token, { browser: { available: true } });
    await runner.frame({ ...ask, id: "again" });
    expect(runner.sent.filter((r) => r.type === "browser.proxy.result").length).toBe(1);
    await next.frame(ask);
    expect(next.sent.find((r) => r.type === "browser.proxy.result")).toMatchObject({ route: { mode: "blocked" } });
    expect(JSON.stringify(next.sent)).not.toContain("private-fixture");
    await expect(
      hub.call(paired.machineId, { op: "browser.warm", agent: { id: own.id, handle: "dev" } }),
    ).rejects.toMatchObject({ code: "not_allowed" });

    await next.disconnect();
  } finally {
    await hub.stop();
  }
});

test("a previous mission on a legacy computer cannot hijack a route or prevent binding on the current one", async () => {
  const { db, auth, deps, own, proxy, resolve, calls } = await fixture();
  const [old] = await db
    .insert(schema.machines)
    .values({ orgId: auth[1], name: "Previous computer", kind: "connected", protocol: 98 })
    .returning();
  if (!old) throw new Error("Missing legacy machine");
  await db.update(schema.agents).set({ browserMachineId: old.id }).where(eq(schema.agents.id, own.id));
  await setBrowserProxy(deps, ...auth, { ...own, proxyId: proxy.id });
  expect(calls).toEqual([own.id]);
  expect(await resolve()).toMatchObject({ mode: "proxy" });
  expect(await resolveBrowserProxy(deps, auth[1], old.id, own.id)).toEqual({ mode: "blocked" });
  const agent = { id: own.id, handle: "dev" };
  expect(await checkBrowserProxyRequest(db, auth[1], old.id, false, { op: "browser.input", agent, events: [] })).toBe(
    false,
  );
  expect(await checkBrowserProxyRequest(db, auth[1], old.id, false, { op: "browser.stop", agent })).toBe(true);
});

test("an agent working in any conversation or handing off its screen cannot be rerouted under a person", async () => {
  const { db, auth, own, deps, proxy, org, calls } = await fixture();
  const channelId = f?.general.id;
  if (!channelId) throw new Error("No channel");
  const agentId = own.id;
  const orgId = org.id;
  const edit = { ...own, proxyId: proxy.id };
  await db.insert(schema.browserHandoffs).values({
    orgId,
    agentId,
    machineId: own.machineId,
    kind: "takeover",
    status: "active",
    expiresAt: new Date(Date.now() + 60000),
  });
  await expect(setBrowserProxy(deps, ...auth, edit)).rejects.toMatchObject({ code: "browser_proxy.busy" });
  await db.update(schema.browserHandoffs).set({ status: "done" }).where(eq(schema.browserHandoffs.agentId, agentId));
  const m = await insertMessage(db, {
    orgId,
    channelId,
    author: { type: "person", userId: auth[0] },
    body: "Run test",
  });
  await db.insert(schema.agentRuns).values({
    orgId,
    channelId,
    agentId,
    trigger: "mention",
    threadRootId: m.id,
    triggerMessageId: m.id,
    hop: 1,
    status: "running",
  });
  await expect(setBrowserProxy(deps, ...auth, edit)).rejects.toMatchObject({ code: "browser_proxy.busy" });
  expect(calls).toEqual([]);
  await db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.agentId, agentId));
  await setBrowserProxy(deps, ...auth, edit);
  expect(calls).toEqual([own.id]);
});
