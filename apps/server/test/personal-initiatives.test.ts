import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { automaticCoverage, panelSchema } from "@agenteschat/extensions/proactivity";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp } from "./harness";

test("private follow-ups need the configured person, a personal workspace, the app session and a fresh revision", async () => {
  const t = await createTestServer();
  try {
    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const ownerId = ((await (await owner("/api/app/me")).json()) as { user: { id: string } }).user.id;
    const { orgId } = await seedOrg(owner);
    const guest = await joinByInvitation(t, owner, orgId, "guest@example.com");
    const prefix = `/api/app/organizations/${orgId}`;
    const base = `${prefix}/right-hand/proactivity`,
      cards = `${prefix}/team-week`;
    const panel = async () => panelSchema.parse(await (await owner(base)).json());
    expect((await owner(base)).status).toBe(404);
    expect(await (await owner(cards)).json()).not.toHaveProperty("personalInitiatives");
    t.config.PERSONAL_INITIATIVES = `${orgId}:${ownerId}`;
    expect((await owner(base)).status).toBe(404);
    await t.db
      .insert(schema.organizationSettings)
      .values({ orgId, mode: "personal" })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { mode: "personal" } });
    expect((await browser(t)(base)).status).toBe(401);
    expect((await guest(base)).status).toBe(404);
    expect(await (await guest(cards)).json()).not.toHaveProperty("personalInitiatives");
    expect(await (await owner(cards)).json()).toMatchObject({ personalInitiatives: true });
    const res = await owner(base);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const { revision, preferences } = panelSchema.parse(await res.json());
    expect(preferences.mode).toBe("off");
    expect((await owner(`${base}?offset=-1`)).status).toBe(400);
    const put = (json: object) => owner(base, { method: "PUT", json });
    const edit = { revision, preferences: { ...preferences, mode: "observe", daily: 6 } };
    expect((await guest(base, { method: "PUT", json: edit })).status).toBe(404);
    expect((await put({ ...edit, userId: ownerId })).status).toBe(400);
    expect((await put({ ...edit, preferences: { ...edit.preferences, runAsAgent: true } })).status).toBe(400);
    expect((await put(edit)).status).toBe(200);
    expect((await put(edit)).status).toBe(409);
    expect((await panel()).preferences).toMatchObject({ mode: "observe", daily: 6 });
    const latest = async () => panelSchema.parse(await (await owner(`${base}?v=2`)).json());
    expect((await guest(`${base}?v=2`)).status).toBe(404);
    const initial = await latest();
    expect(initial.preferences.sources.tools.mode).toBe("off");
    const prefs = automaticCoverage(initial.preferences, true);
    expect(
      (await owner(`${base}?v=2`, { method: "PUT", json: { preferences: prefs, revision: initial.revision } })).status,
    ).toBe(200);
    const old = (await (await owner(base)).json()) as typeof edit;
    expect(old.preferences).not.toHaveProperty("currentMemory");
    expect(old.preferences.sources).not.toHaveProperty("tools");
    expect(old.preferences.sources).not.toHaveProperty("agents");
    expect((await put({ revision: old.revision, preferences: { ...old.preferences, daily: 7 } })).status).toBe(200);
    expect((await latest()).preferences).toMatchObject({
      currentMemory: true,
      daily: 7,
      sources: { tools: { mode: "auto" }, agents: { mode: "auto" } },
    });
    expect((await owner(`${base}/actions`, { json: { op: "send" } })).status).toBe(400);
    expect((await guest(`${base}/actions`, { json: { op: "stop" } })).status).toBe(404);
    await owner(cards, { method: "PUT", json: { dayHour: 8 } });
    expect((await panel()).preferences.mode).toBe("observe");
    await owner(cards, { method: "PUT", json: { off: true } });
    expect((await panel()).preferences.mode).toBe("off");
    await owner(cards, { method: "PUT", json: { off: false } });
    expect((await panel()).preferences.mode).toBe("off");
    await t.db
      .update(schema.organizationSettings)
      .set({ mode: "team" })
      .where(eq(schema.organizationSettings.orgId, orgId));
    expect((await owner(base)).status).toBe(404);
  } finally {
    await t.close();
  }
});
