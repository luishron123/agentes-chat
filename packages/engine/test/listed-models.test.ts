import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  cheapModelOf,
  estimatedModelInfo,
  MODEL_TIERS,
  modelForTier,
  ProviderError,
  routerModelOf,
  setEstimatedModels,
} from "@agenteschat/providers";
import {
  agentSpendThisMonth,
  autoModelFor,
  BudgetExceededError,
  createCredential,
  createOrganization,
  enableModelListing,
  invalidateDefaults,
  modelInfoFor,
  pickerModels,
  refreshListedModels,
  refreshProviderCatalog,
  rotateCredential,
  updateAgent,
  updateOrgSettings,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  enableModelListing(null);
  if (f) setEstimatedModels(f.org.id, {});
  await f?.close();
});

/** OpenAI's list as a fake answers it, and every ask it got. */
function fakeOpenAI(answer: () => Response | Promise<Response> = () => Response.json({ data: LISTED })) {
  const asked: string[] = [];
  const http = (async (url: string, init: RequestInit) => {
    // The fixture's Claude key is asked too, at Anthropic's address: it lists nothing here.
    if (!url.startsWith("https://api.openai.com/")) return Response.json({ data: [] });
    asked.push(`${url} ${(init.headers as Record<string, string>).authorization}`);
    return answer();
  }) as unknown as typeof fetch;
  return { asked, http };
}
const LISTED = [{ id: "gpt-7-nova" }, { id: "gpt-6.2-sol" }, { id: "text-embedding-3-large" }];
const KEY = "sk-proj-fake-openai-key-1234";

async function withOpenAIKey(fx: Fixture, http: typeof fetch) {
  enableModelListing({ keyWrappers: () => [fx.keyWrapper], fetch: http });
  await createCredential(fx.db, fx.keyWrapper, fx.owner.id, fx.org.id, {
    provider: "openai",
    label: "OpenAI",
    apiKey: KEY,
  });
}

const call = (fx: Fixture) =>
  fx.gateway.stream({
    orgId: fx.org.id,
    agentId: fx.agent.id,
    system: "sys",
    messages: [{ role: "user", content: "hello" }],
    maxTokens: 1000,
    onDelta: () => {},
  });

test("a model the workspace's key lists before the catalog has it: picked, saved, run on that key at an estimate", async () => {
  f = await setup({ reply: () => ({ chunks: ["ok"], usage: { inputTokens: 1000, outputTokens: 100 } }) });
  const openai = fakeOpenAI();
  await withOpenAIKey(f, openai.http);

  const listed = (await pickerModels(f.db, [f.org.id])).filter(([, m]) => m.estimated);
  expect(listed.map(([id, m]) => [id, m.provider])).toEqual([["gpt-7-nova", "openai"]]);
  // Tagged with the key that lists it, so the every-workspace picker offers it only where that key is.
  const [openaiKey] = await f.db
    .select()
    .from(schema.providerCredentials)
    .where(eq(schema.providerCredentials.provider, "openai"));
  expect(listed[0]?.[1].listedBy).toEqual([openaiKey?.id as string]);
  expect(openai.asked).toEqual([`https://api.openai.com/v1/models Bearer ${KEY}`]);
  // Within the hour the stored list answers: no second ask.
  await pickerModels(f.db, [f.org.id]);
  expect(openai.asked).toHaveLength(1);

  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "gpt-7-nova" });
  const result = await call(f);
  expect(f.openaiProvider.calls[0]?.request.model).toBe("gpt-7-nova");

  const [row] = await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.agentId, f.agent.id));
  const prices = estimatedModelInfo("openai", { id: "gpt-7-nova" })?.prices;
  if (!prices) throw new Error("estimated");
  expect(row).toMatchObject({ model: "gpt-7-nova", costEstimated: true, credentialId: expect.any(String) });
  expect(row?.costNanoUsd).toBe(1000 * prices.input + 100 * prices.output);
  expect(result.costNanoUsd).toBe(row?.costNanoUsd as number);
  // The agent's month counts it, so budgets and person limits see it.
  expect(await agentSpendThisMonth(f.db, f.org.id, f.agent.id)).toBe(row?.costNanoUsd as number);
});

test("the budget is checked at the estimate: a call the catalog's model fits in is refused on the estimated one", async () => {
  // About 800 output tokens of GPT-6.2 Sol, about 100 at OpenAI's dearest rate: less than the least a call may ask.
  f = await setup({ budgetNanoUsd: 8_000_000, reply: () => ({ chunks: ["ok"] }) });
  await withOpenAIKey(f, fakeOpenAI().http);
  await pickerModels(f.db, [f.org.id]);
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "gpt-7-nova" });
  await expect(call(f)).rejects.toBeInstanceOf(BudgetExceededError);
  expect(f.openaiProvider.calls).toHaveLength(0);
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "gpt-6.2-sol" });
  await call(f);
  expect(f.openaiProvider.calls.map((c) => c.request.model)).toEqual(["gpt-6.2-sol"]);
});

test("a list that fails keeps the last one, and is asked again only when due", async () => {
  f = await setup({ reply: () => ({ chunks: ["ok"] }) });
  let up = true;
  const openai = fakeOpenAI(() => (up ? Response.json({ data: LISTED }) : new Response("down", { status: 503 })));
  await withOpenAIKey(f, openai.http);
  await pickerModels(f.db, [f.org.id]);
  up = false;
  await refreshListedModels(f.db, f.org.id, true);
  expect(openai.asked).toHaveLength(2);
  expect((await modelInfoFor(f.db, "gpt-7-nova", f.org.id))?.estimated).toBe(true);
  const [cred] = await f.db
    .select()
    .from(schema.providerCredentials)
    .where(eq(schema.providerCredentials.provider, "openai"));
  expect(cred?.options.listed?.models.map((m) => m.id)).toEqual(["gpt-7-nova", "gpt-6.2-sol"]);
  // The failed ask waits the usual interval.
  await pickerModels(f.db, [f.org.id]);
  expect(openai.asked).toHaveLength(2);
});

test("a model its key stops listing fails as the provider's missing model, which says to choose another", async () => {
  f = await setup({ reply: () => ({ chunks: ["ok"] }) });
  let list = LISTED;
  await withOpenAIKey(f, fakeOpenAI(() => Response.json({ data: list })).http);
  await pickerModels(f.db, [f.org.id]);
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { model: "gpt-7-nova" });
  list = [{ id: "gpt-6.2-sol" }];
  await refreshListedModels(f.db, f.org.id, true);
  const failed = await call(f).catch((e: unknown) => e);
  expect(failed).toBeInstanceOf(ProviderError);
  expect(failed).toMatchObject({ status: 404, retryable: false, provider: "OpenAI" });
  expect(f.openaiProvider.calls).toHaveLength(0);
});

test("Automático, routing and the judge never pick a model priced by estimate", async () => {
  f = await setup({ reply: () => ({ chunks: ["ok"] }) });
  await withOpenAIKey(f, fakeOpenAI().http);
  await pickerModels(f.db, [f.org.id]);
  for (const tier of MODEL_TIERS) {
    expect(modelForTier("openai", tier)).not.toBe("gpt-7-nova");
    expect(autoModelFor("openai", tier, { [tier]: "gpt-7-nova" })).not.toBe("gpt-7-nova");
  }
  expect(routerModelOf("openai")).not.toBe("gpt-7-nova");
  expect(cheapModelOf("openai")).not.toBe("gpt-7-nova");
  await expect(
    updateOrgSettings(f.db, f.owner.id, f.org.id, { autoModels: { openai: { large: "gpt-7-nova" } } }),
  ).rejects.toThrow("autoModels.openai.large");
  await expect(updateOrgSettings(f.db, f.owner.id, f.org.id, { routerModel: "gpt-7-nova" })).rejects.toThrow(
    "JSON schema",
  );
});

test("another workspace can't run a model only this one's key lists", async () => {
  f = await setup({ reply: () => ({ chunks: ["ok"] }) });
  await withOpenAIKey(f, fakeOpenAI().http);
  await pickerModels(f.db, [f.org.id]);
  expect(await modelInfoFor(f.db, "gpt-7-nova", crypto.randomUUID())).toBeUndefined();
});

test("a model two workspaces' keys list is offered in each: the picker keeps both keys", async () => {
  f = await setup({ reply: () => ({ chunks: ["ok"] }) });
  await withOpenAIKey(f, fakeOpenAI().http);
  const { organization: other } = await createOrganization(f.db, f.owner.id, { name: "Other" });
  await createCredential(f.db, f.keyWrapper, f.owner.id, other.id, {
    provider: "openai",
    label: "OpenAI",
    apiKey: KEY,
  });
  try {
    const keys = await f.db
      .select({ id: schema.providerCredentials.id })
      .from(schema.providerCredentials)
      .where(eq(schema.providerCredentials.provider, "openai"));
    const nova = (await pickerModels(f.db, [f.org.id, other.id])).find(([id]) => id === "gpt-7-nova")?.[1];
    expect(nova?.listedBy?.slice().sort()).toEqual(keys.map((k) => k.id).sort());
  } finally {
    setEstimatedModels(other.id, {});
  }
});

test("a key that can't be opened keeps its last list and waits the normal interval", async () => {
  f = await setup({ reply: () => ({ chunks: ["ok"] }) });
  const openai = fakeOpenAI();
  await withOpenAIKey(f, openai.http);
  let opened = 0;
  enableModelListing({
    keyWrappers: () => {
      opened++;
      return [];
    },
    fetch: openai.http,
  });
  await pickerModels(f.db, [f.org.id]);
  const first = opened;
  await pickerModels(f.db, [f.org.id]);
  expect(openai.asked).toHaveLength(0);
  expect(first).toBeGreaterThan(0);
  expect(opened).toBe(first);
  const [cred] = await f.db
    .select()
    .from(schema.providerCredentials)
    .where(eq(schema.providerCredentials.provider, "openai"));
  expect(cred?.options.listed).toMatchObject({ at: expect.any(String), models: [] });
});

test("background refresh discovers a new model and per-key levels with no picker, preserves good data on failure", async () => {
  f = await setup();
  let up = true;
  let version = "first";
  const provider = fakeOpenAI(() =>
    up
      ? Response.json({
          data: [
            {
              id: `gpt-${version}`,
              supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "max" }],
            },
            { id: "gpt-6.3-astra", reasoning_efforts: ["low", "high"] },
          ],
        })
      : new Response("down", { status: 503 }),
  );
  await withOpenAIKey(f, provider.http);
  await refreshProviderCatalog(f.db, () => true);
  expect(provider.asked).toHaveLength(0);
  await Promise.all([refreshProviderCatalog(f.db), refreshProviderCatalog(f.db)]);
  expect(provider.asked).toHaveLength(1);
  const [cred] = await f.db
    .select()
    .from(schema.providerCredentials)
    .where(eq(schema.providerCredentials.provider, "openai"));
  if (!cred?.options.listed) throw new Error("missing list");
  const expire = async () => {
    const [row] = await f.db
      .select()
      .from(schema.providerCredentials)
      .where(eq(schema.providerCredentials.id, cred.id));
    if (!row?.options.listed) throw new Error("missing list");
    await f.db
      .update(schema.providerCredentials)
      .set({
        options: {
          ...row.options,
          listed: { ...row.options.listed, at: new Date(Date.now() - 16 * 60_000).toISOString() },
        },
      })
      .where(eq(schema.providerCredentials.id, cred.id));
    invalidateDefaults(f.org.id);
  };
  version = "second";
  await refreshProviderCatalog(f.db);
  expect(provider.asked).toHaveLength(1);
  await expire();
  await refreshProviderCatalog(f.db);
  expect(provider.asked).toHaveLength(2);
  const picker = new Map(await pickerModels(f.db, [f.org.id]));
  expect(picker.has("gpt-first")).toBe(false);
  expect(picker.get("gpt-second")?.effortsByKey?.[cred.id]).toEqual(["medium", "max"]);
  expect(picker.get("gpt-6.3-astra")?.effortsByKey?.[cred.id]).toEqual(["low", "high", "persistent"]);
  expect(new Map(await pickerModels(f.db)).get("gpt-6.3-astra")?.effortsByKey).toBeUndefined();
  up = false;
  await expire();
  await refreshProviderCatalog(f.db);
  expect(provider.asked).toHaveLength(3);
  expect(new Map(await pickerModels(f.db, [f.org.id])).has("gpt-second")).toBe(true);
});

test("an in-flight response cannot populate a replacement key, even before its first successful read", async () => {
  f = await setup();
  const db = f.db;
  const read = async () =>
    (await db.select().from(schema.providerCredentials).where(eq(schema.providerCredentials.provider, "openai")))[0];
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  let old = true;
  const provider = fakeOpenAI(async () => {
    if (!old) return Response.json({ data: [{ id: "gpt-replacement" }] });
    entered.resolve();
    await gate.promise;
    return Response.json({ data: [{ id: "gpt-stale" }] });
  });
  await withOpenAIKey(f, provider.http);
  const first = await read();
  if (!first) throw new Error("missing key");
  const running = refreshProviderCatalog(db);
  await entered.promise;
  try {
    await rotateCredential(
      db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      first.id,
      {
        apiKey: "replacement-fixture-key",
      },
      { fetch: provider.http },
    );
    old = false;
  } finally {
    gate.resolve();
    await running;
  }
  expect((await read())?.options.listed).toBeUndefined();
  await refreshProviderCatalog(db);
  expect((await read())?.options.listed?.models.map((m) => m.id)).toEqual(["gpt-replacement"]);
});

test("refreshing one key is throttled and an empty upstream response keeps its last successful list", async () => {
  f = await setup();
  let empty = false;
  const provider = fakeOpenAI(() => Response.json({ data: empty ? [] : LISTED }));
  await withOpenAIKey(f, provider.http);
  await pickerModels(f.db, [f.org.id]);
  const db = f.db;
  const read = async () =>
    (await db.select().from(schema.providerCredentials).where(eq(schema.providerCredentials.provider, "openai")))[0];
  const first = await read();
  if (!first?.options.listed) throw new Error("list missing");
  await refreshListedModels(f.db, f.org.id, true, first.id);
  expect(provider.asked).toHaveLength(1);
  empty = true;
  await refreshListedModels(f.db, f.org.id, true);
  expect(provider.asked).toHaveLength(2);
  expect((await read())?.options.listed).toMatchObject({
    models: first.options.listed.models,
    stale: true,
    lastGood: first.options.listed.at,
  });
});
