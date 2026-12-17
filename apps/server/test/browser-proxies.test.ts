import { expect, test } from "bun:test";
import { attachProxyComputer } from "./browser-proxy-computer";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp } from "./harness";

test("browser proxy administration requires the human's permissions, is private and keeps the original proxy intact", async () => {
  const t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, resolveHost: async () => ["203.0.113.22"] });
  try {
    const owner = browser(t);
    await signUp(owner, "admin-proxy@example.com");
    const { orgId, agentId } = await seedOrg(owner);
    const member = await joinByInvitation(t, owner, orgId, "member-proxy@example.com");
    const base = `/api/app/organizations/${orgId}`;
    const path = `${base}/browser-proxies`;
    const input = { name: "Route A", url: "socks5://user:fictional@proxy.example:1080" };
    expect((await browser(t)(path)).status).toBe(401);
    expect((await member(path)).status).toBe(403);
    expect((await member(path, { json: input })).status).toBe(403);
    const invalid = await owner(path, { json: { ...input, secret: true } });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).not.toContain("fictional");
    const first = await owner(path, { json: input });
    expect(first.status).toBe(200);
    const saved = (await first.json()) as { id: string; name: string; scheme: string; hasAuth: boolean; uses: number };
    expect(saved).toEqual({ id: expect.any(String), name: "Route A", hasAuth: true, scheme: "socks5", uses: 0 });
    const list = await owner(path);
    expect(list.headers.get("cache-control")).toContain("no-store");
    const state = (await list.json()) as { proxies: unknown[]; targets: { id: string }[] };
    expect(JSON.stringify(state)).not.toContain("fictional");
    expect(state.proxies).toEqual([saved]);
    expect(state.targets.map((x) => x.id)).toContain(agentId);
    const edit = { id: agentId, kind: "agent", machineId: null, proxyId: saved.id, revision: null };
    expect((await owner(`${path}/binding`, { method: "PUT", json: edit })).status).toBe(409);
    expect((await owner(`${path}/binding`, { method: "PUT", json: { ...edit, url: input.url } })).status).toBe(400);
    expect((await member(`${path}/test`, { json: { id: saved.id } })).status).toBe(403);
    expect((await member(path, { method: "DELETE", json: { id: saved.id } })).status).toBe(403);
    const { machineId, probes } = await attachProxyComputer(t, owner, orgId, agentId);
    const put = (change: { proxyId: string | null; revision: string | null }) =>
      owner(`${path}/binding`, { method: "PUT", json: { ...edit, ...change, machineId } });
    expect((await put(edit)).status).toBe(200);
    const live = (await (await owner(path)).json()) as { targets: { id: string; proxyId: string; revision: string }[] };
    const bound = live.targets.find((t) => t.id === agentId);
    expect(bound?.proxyId).toBe(saved.id);
    if (!bound?.revision) throw new Error("Missing saved choice");
    expect((await owner(path, { method: "DELETE", json: { id: saved.id } })).status).toBe(409);
    expect((await put({ proxyId: null, revision: bound.revision })).status).toBe(200);
    expect(probes).toEqual([agentId, agentId]);
    expect((await owner(path, { method: "DELETE", json: { id: saved.id } })).status).toBe(200);
    expect(await (await owner(`${base}/agent-proxies`)).json()).toEqual({ workspace: null, computers: {} });
    expect((await t.app.request("/api/openapi.json")).status).toBe(200);
  } finally {
    await t.close();
  }
});
