import { expect, test } from "bun:test";
import { parseClis } from "@agenteschat/adapters/machine-protocol";
import { acpSettings, startAcpDrivers, usePersistentDriver } from "../runner/acp-drivers";
import { browser, createTestServer, seedOrg, signUp } from "./harness";

test("driver declarations are hints, never executable settings, and both safety fallbacks hold", () => {
  expect(parseClis({ acp: { agy: true, grok: false, extra: "no" } }).acp).toEqual({ agy: true, grok: false });
  expect(parseClis({ acp: { agy: "1", grok: false } }).acp).toBeUndefined();
  expect(parseClis({})).toEqual({ fetchable: [], fetch: {} });
  expect(acpSettings({ AGENTES_AGY_ACP: "0" })).toEqual({ agy: false, grok: true });
  expect(acpSettings({ AGENTES_GROK_ACP: "0" })).toEqual({ agy: true, grok: false });
  expect(usePersistentDriver("agy", true)).toBe(false);
  expect(usePersistentDriver("grok", true)).toBe(false);
  expect(usePersistentDriver("grok", false, "external")).toBe(false);
  const drivers = startAcpDrivers(new Map());
  drivers.binaryChanged("agy");
  drivers.binaryChanged("grok");
  drivers.close();
  drivers.close();
});

test("only session owners can change plugins and the module report contains status, never secrets or a write action", async () => {
  const t = await createTestServer({ env: { ALLOW_SIGNUP: "true", CLI_LIVE_UPDATE: "0" } });
  try {
    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const { orgId } = await seedOrg(owner);
    const base = `/api/app/organizations/${orgId}/me`;
    const path = `${base}/extensions`;
    expect((await browser(t)(path)).status).toBe(401);
    const first = await owner(path);
    expect(first.headers.get("cache-control")).toContain("no-store");
    expect(await first.json()).toEqual({ api: 1, revision: 0, builtins: {}, packs: [] });
    const change = (json: unknown) => owner(path, { method: "PUT", json });
    const pack = {
      schemaVersion: 1,
      id: "notes",
      version: "1.0.0",
      name: "Notes",
      actions: [{ id: "note", label: "Note", text: "Private example" }],
    };
    const install = { expectedRevision: 0, command: { kind: "install", pack } };
    expect((await change({ ...install, extra: "no" })).status).toBe(400);
    expect(
      (await change({ command: { kind: "builtin", id: "speech", state: "disabled" }, expectedRevision: 0 })).status,
    ).toBe(400);
    expect((await change({ extra: "a".repeat(14 * 1024) })).status).toBe(413);
    expect((await change(install)).status).toBe(200);
    expect((await change(install)).status).toBe(409);
    const old = await owner(`${base}/chat`, {
      method: "PUT",
      json: { extensions: { revision: 2 }, extensionShelf: {}, textSize: "sm" },
    });
    expect(await old.json()).toMatchObject({ textSize: "sm", extensions: { revision: 1, shortcuts: true } });
    expect(await (await owner("/api/app/me")).text()).not.toContain("Private example");
    expect(await (await owner(path)).json()).toMatchObject({ revision: 1, packs: [{ enabled: true, current: pack }] });
    const modules = await owner(`${path}/modules`);
    expect(await modules.json()).toEqual({
      agy: "unknown",
      grok: "unknown",
      speech: "disabled",
      cli: "disabled",
      meetings: "disabled",
    });
    expect((await owner(`${path}/modules`, { method: "PUT", json: {} })).ok).toBe(false);
    expect((await t.app.request("/api/openapi.json")).status).toBe(200);
  } finally {
    await t.close();
  }
});
