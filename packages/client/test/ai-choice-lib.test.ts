import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import { currentOf } from "../src/api/ai-hub";
import type { AccountAudience, AiHub, AiHubAccount, AiHubKey, BrainOption, Model } from "../src/api/types";
import { nextAccounts } from "../src/lib/ai-accounts";
import {
  type AiChoiceContext,
  accountChange,
  aiChoiceBrainInput,
  aiChoiceEfforts,
  aiChoiceModels,
  aiChoiceOf,
  aiChoiceRows,
  aiChoiceSetup,
} from "../src/lib/ai-choice";

const t = ((key: string) => key) as TFunction;
const all: AccountAudience = { mode: "everyone", userIds: [], roleIds: [] };
const only: AccountAudience = { mode: "owner", userIds: [], roleIds: [] };

const account = (id: string, over: Partial<AiHubAccount> = {}): AiHubAccount => ({
  id,
  kind: "claude_code",
  label: `Conta ${id}`,
  email: null,
  plan: "max",
  status: "active",
  ownerId: "u_walter",
  ownerName: "Walter",
  mine: false,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  shared: true,
  useOrder: null,
  sameAs: id,
  movable: true,
  machineId: "m1",
  computer: "MacBook",
  permissions: { manage: { mode: "admins", userIds: [], roleIds: [] }, use: all, reply: only },
  rights: { canManage: false, canSetManage: false, canUse: true, canReplyAll: false },
  ...over,
});

const key = (id: string, over: Partial<AiHubKey> = {}): AiHubKey => ({
  id,
  provider: "anthropic",
  label: `Chave ${id}`,
  keyHint: "AbCd",
  isDefault: false,
  ...over,
});

const hub = (accounts: AiHubAccount[], keys: AiHubKey[] = []): AiHub => ({
  accounts,
  keys,
  order: [],
  keyFallback: false,
  canManageKeys: false,
  canConfigure: false,
});

const ctx = (over: Partial<AiChoiceContext> = {}): AiChoiceContext => ({
  target: { kind: "agent", agentId: "a1" },
  viewerId: "u_ana",
  current: null,
  ...over,
});

describe("aiChoiceRows: one list for every picker", () => {
  test("the viewer's own first, then others', then keys; by maker, then the order of use", () => {
    const h = hub(
      [
        account("w1", { useOrder: 1 }),
        account("x1", { kind: "codex" }),
        account("w0", { useOrder: 0 }),
        account("a1", { ownerId: "u_ana", ownerName: "Ana", mine: true }),
      ],
      [key("k1", { isDefault: true }), key("k2", { provider: "openai" })],
    );
    const rows = aiChoiceRows(h, ctx());
    expect(rows.map((r) => [r.key, r.group])).toEqual([
      ["a1", "yours"],
      ["w0", "others"],
      ["w1", "others"],
      ["x1", "others"],
      ["key:k1", "keys"],
      ["key:k2", "keys"],
    ]);
  });

  test("an agent's computer only, and the server's word on what may think for it; unusable rows stay, dimmed with why", () => {
    const h = hub([
      account("w1"),
      account("w2", {
        rights: { canManage: false, canSetManage: false, canUse: false, useReason: "owner_only", canReplyAll: false },
      }),
      account("gone", { status: "signed_out" }),
      account("far", { machineId: "m2" }),
    ]);
    const rows = aiChoiceRows(h, ctx({ machineId: "m1", usable: new Set(["w1"]) }));
    expect(rows.map((r) => [r.key, r.usable, r.reason ?? null])).toEqual([
      ["w1", true, null],
      ["w2", false, "owner_only"],
      ["gone", false, "signed_out"],
    ]);
  });

  test("Lodi's A do workspace carries the workspace's default key, so its row says which it is", () => {
    const target = { kind: "lodi", agentId: "l", scope: "mine" } as const;
    const [withKey] = aiChoiceRows(hub([], [key("k1"), key("k2", { isDefault: true })]), ctx({ target }));
    expect([withKey?.type, withKey?.apiKey?.id]).toEqual(["workspace", "k2"]);
    const [noKey] = aiChoiceRows(hub([], [key("k1")]), ctx({ target }));
    expect(noKey?.apiKey).toBeUndefined();
  });

  test("the logins of one account are one row, the one thinking selected", () => {
    const h = hub([account("l1", { sameAs: "l1" }), account("l2", { sameAs: "l1" })]);
    const rows = aiChoiceRows(h, ctx({ current: { brain: "claude_code", account: "l2" } }));
    expect(rows.map((r) => [r.key, r.selected])).toEqual([["l2", true]]);
  });

  test("Lodi: A do workspace first for the viewer's own, no keys there; the workspace's takes only accounts everyone uses", () => {
    const h = hub(
      [account("w1"), account("w2", { permissions: { manage: only, use: only, reply: only } })],
      [key("k1")],
    );
    const mine = aiChoiceRows(h, ctx({ target: { kind: "lodi", agentId: "l", scope: "mine" } }));
    expect(mine.map((r) => [r.key, r.selected])).toEqual([
      ["workspace", true],
      ["w1", false],
      ["w2", false],
    ]);
    const workspace = aiChoiceRows(h, ctx({ target: { kind: "lodi", agentId: "l", scope: "workspace" } }));
    expect(workspace.map((r) => [r.key, r.usable])).toEqual([
      ["w1", true],
      ["w2", false],
      ["key:k1", true],
    ]);
  });

  test("a mission picks a brain; an Automático tier its provider's keys", () => {
    const options: BrainOption[] = [
      { kind: "claude_code", available: true, models: [], defaultModel: null },
      { kind: "model", available: false, models: [], defaultModel: null },
    ];
    const mission = aiChoiceRows(hub([account("w1")]), {
      ...ctx({ target: { kind: "mission", missionId: "m" }, current: { brain: "claude_code" } }),
      brains: options,
    });
    expect(mission.map((r) => [r.key, r.type, r.usable, r.selected])).toEqual([
      ["claude_code", "brain", true, true],
      ["model", "brain", false, false],
    ]);
    const tier = aiChoiceRows(hub([account("w1")], [key("k1"), key("or", { provider: "openrouter" })]), {
      ...ctx({ target: { kind: "autoTier", provider: "openrouter", tier: "small" } }),
    });
    expect(tier.map((r) => r.key)).toEqual(["key:or"]);
  });

  test("an older server without the hub: no rows, nothing breaks", () => {
    expect(aiChoiceRows(null, ctx())).toEqual([]);
  });
});

describe("what a row chooses and saves", () => {
  test("the model and effort stay while the brain stays; a key by its id, the default as null", () => {
    const [plan, def, other] = aiChoiceRows(hub([account("w1")], [key("k1", { isDefault: true }), key("k2")]), ctx());
    if (!plan || !def || !other) throw new Error("rows");
    const current = { brain: "claude_code" as const, account: "w0", model: "opus", effort: "high" as const };
    expect(aiChoiceOf(plan, current)).toEqual({
      brain: "claude_code",
      account: "w1",
      machineId: "m1",
      model: "opus",
      effort: "high",
    });
    expect(aiChoiceOf(def, current)).toEqual({ brain: "model", key: null, model: null, effort: null });
    expect(aiChoiceOf(other, null)).toMatchObject({ brain: "model", key: "k2" });
    expect(aiChoiceBrainInput(aiChoiceOf(plan, current), "mine")).toEqual({
      scope: "mine",
      brain: "claude_code",
      account: "w1",
      model: "opus",
      effort: "high",
    });
    expect(aiChoiceSetup(aiChoiceOf(other, null))).toEqual({ brain: "model", model: null, key: "k2", effort: null });
    expect(aiChoiceSetup(aiChoiceOf(plan, current))).toMatchObject({ machineId: "m1", account: "w1" });
  });

  test("models: a key's from its provider's catalog with Automático first; efforts by brain", () => {
    const [k] = aiChoiceRows(hub([], [key("k1")]), ctx());
    if (!k) throw new Error("row");
    const models: Model[] = [
      { id: "claude-a", label: "Claude A", provider: "anthropic", inputUsdPerMTok: 1, outputUsdPerMTok: 1 },
      { id: "gpt-b", label: "GPT B", provider: "openai", inputUsdPerMTok: 1, outputUsdPerMTok: 1 },
      {
        id: "claude-private",
        label: "Other key",
        provider: "anthropic",
        inputUsdPerMTok: 1,
        outputUsdPerMTok: 1,
        estimated: true,
        listedBy: ["k2"],
      },
    ];
    const rows = aiChoiceModels(t, k, { current: { brain: "model", model: "claude-a" }, options: [], models });
    expect(rows.map((r) => [r.value, r.checked])).toEqual([
      ["auto", false],
      ["claude-a", true],
    ]);
    // A model the catalog doesn't list takes up to high; Claude 5.5's row lists every level.
    expect(aiChoiceEfforts(k, "claude-a", [])).toEqual(["low", "medium", "high"]);
    expect(aiChoiceEfforts(k, "claude-opus-5-5", [])).toEqual(["low", "medium", "high", "xhigh", "max"]);
    const custom = "custom:key1:flash";
    expect(
      aiChoiceEfforts(
        k,
        custom,
        [],
        [
          { id: "custom:key2:flash", efforts: ["medium"] },
          { id: custom, efforts: ["low", "high", "max"] },
        ],
      ),
    ).toEqual(["low", "high", "max"]);
    expect(aiChoiceEfforts(k, custom, [], [{ id: custom, efforts: [] }])).toEqual([]);
    expect(
      aiChoiceEfforts(
        k,
        "claude-a",
        [],
        [
          {
            id: "claude-a",
            efforts: ["high"],
            effortsByKey: { k1: ["medium", "max"], k2: ["low"] },
          },
        ],
      ),
    ).toEqual(["medium", "max"]);
    expect(aiChoiceEfforts(k, "claude-a", [], [{ id: "claude-a", effortsByKey: { k1: [] } }])).toEqual([]);
    const router = { ...k, apiKey: { ...key("k1"), provider: "openrouter" } };
    expect(
      aiChoiceModels(t, router, {
        current: null,
        options: [],
        models: [
          {
            id: "vendor/future",
            label: "New",
            provider: "openrouter",
            inputUsdPerMTok: 1,
            outputUsdPerMTok: 2,
            pick: false,
          },
        ],
      }).map((m) => m.value),
    ).toEqual(["auto", "vendor/future"]);
    const google = { ...k, apiKey: { ...key("k1"), provider: "gemini" } };
    const heliums = ["gemini-helium", "gemini-4-helium"].map((id) => ({
      id,
      label: id,
      provider: "gemini",
      inputUsdPerMTok: 1,
      outputUsdPerMTok: 1,
    }));
    expect(aiChoiceModels(t, google, { current: null, options: [], models: heliums }).map((m) => m.value)).toEqual([
      "auto",
      "gemini-helium",
    ]);
    expect(
      aiChoiceModels(t, google, {
        current: { brain: "model", model: "gemini-4-helium" },
        options: [],
        models: heliums,
      }).find((m) => m.checked)?.value,
    ).toBe("gemini-4-helium");
    expect(aiChoiceEfforts(k, custom, [], [{ id: custom }])).toEqual(["low", "medium", "high"]);
  });

  test("the dialog joins the selected login's own models to the hub and does not carry over an unavailable model", () => {
    const current = { brain: "grok" as const, account: "one", model: "grok-4.6", effort: "high" as const };
    const byLogin = [
      { id: "one", modelOptions: [{ value: "grok-4.6", label: "A" }] },
      { id: "two", modelOptions: [{ value: "grok-4.7", label: "B" }] },
    ];
    const rows = aiChoiceRows(
      hub(byLogin.map(({ id }) => account(id, { kind: "grok" }))),
      ctx({ current, modelAccounts: byLogin }),
    );
    const a = rows.find((r) => r.key === "one");
    const b = rows.find((r) => r.key === "two");
    if (!a || !b) throw Error("missing rows");
    const choices = (row: typeof a) => aiChoiceModels(t, row, { current, options: [], models: [] }).map((m) => m.value);
    expect(choices(a)).toEqual(["auto", "grok-4.6"]);
    expect(choices(b)).toEqual(["auto", "grok-4.7"]);
    expect(aiChoiceOf(a, current)).toMatchObject({ model: current.model, effort: "high" });
    expect(aiChoiceOf(b, current)).toMatchObject({ model: "auto", effort: "auto" });
    expect(accountChange(b, current, []).confirm).toBe("auto");
    expect(aiChoiceOf(b, { ...current, model: "grok-4.7" })).toMatchObject({ model: "grok-4.7", effort: "high" });
  });

  test("the current choice as each target's own view says it", () => {
    expect(
      currentOf(
        { kind: "agent", agentId: "a" },
        {
          brain: { brain: "claude_code", account: "w1", model: null, effort: "auto", computer: { machineId: "m1" } },
        },
      ),
    ).toEqual({ brain: "claude_code", account: "w1", machineId: "m1", model: null, effort: "auto" });
    expect(
      currentOf(
        { kind: "autoTier", provider: "openrouter", tier: "large" },
        { autoModels: { openrouter: { large: "x/y" } } },
      ),
    ).toEqual({ brain: "model", model: "x/y" });
    expect(currentOf({ kind: "agents", agentIds: ["a"] }, {})).toBeNull();
  });

  test("on the API, the key its calls take is the one chosen, though nobody made it the default; never saved", () => {
    const brain = { brain: "model" as const, account: null, model: null, effort: null, computer: null };
    const agent = { kind: "agent" as const, agentId: "a" };
    const chosen = (keys: AiHubKey[], current: ReturnType<typeof currentOf>) =>
      aiChoiceRows(hub([], keys), ctx({ current }))
        .filter((r) => r.selected)
        .map((r) => r.key);
    // The key the server says it thinks with (its own, or its provider's newest with no default).
    const now = currentOf(agent, { brain: { ...brain, keyId: "k2" } });
    expect(now).toMatchObject({ brain: "model", usesKey: "k2" });
    expect(chosen([key("k1"), key("k2")], now)).toEqual(["key:k2"]);
    // A save takes no key from it: the agent keeps following its provider's.
    expect(now).not.toHaveProperty("key");
    // An older server says nothing: the default, as before, and none without one.
    expect(chosen([key("k1"), key("k2")], currentOf(agent, { brain }))).toEqual([]);
    expect(chosen([key("k1", { isDefault: true }), key("k2")], currentOf(agent, { brain }))).toEqual(["key:k1"]);
    // A key just picked wins over the one in use; a plan has none.
    expect(chosen([key("k1"), key("k2")], { brain: "model", key: "k1", usesKey: "k2" })).toEqual(["key:k1"]);
    expect(currentOf(agent, { brain: { ...brain, brain: "claude_code", keyId: "k2" } })).not.toHaveProperty("usesKey");
  });

  test("on the API, currentOf reads apiModel and switching to another key resets model and effort", () => {
    const endpointKey = key("k_ep", {
      provider: "custom",
      endpoint: {
        style: "openai",
        baseURL: "https://example.com/v1",
        models: [{ id: "fast-model", label: "Fast Model" }],
      },
    });
    const otherKey = key("k_other", { provider: "openai" });
    const customModel = "custom:k_ep:fast-model";
    const now = currentOf(
      { kind: "agent", agentId: "a" },
      {
        brain: {
          brain: "model",
          account: null,
          model: null,
          apiModel: customModel,
          effort: "medium",
          computer: null,
          keyId: "k_ep",
        },
      },
    );
    expect(now).toEqual({
      brain: "model",
      account: null,
      machineId: null,
      model: customModel,
      effort: "medium",
      usesKey: "k_ep",
    });
    // On a plan, apiModel is ignored in favor of the plan's own model.
    expect(
      currentOf(
        { kind: "agent", agentId: "a" },
        {
          brain: {
            brain: "claude_code",
            account: "w1",
            model: "opus",
            apiModel: customModel,
            effort: "high",
            computer: { machineId: "m1" },
          },
        },
      ),
    ).toMatchObject({ brain: "claude_code", model: "opus" });
    // Keeping the same key keeps its model and effort; switching to another key resets to auto so the old key's model is never sent.
    const rows = aiChoiceRows(hub([], [endpointKey, otherKey]), ctx({ current: now }));
    const [epRow, otherRow] = rows;
    if (!epRow || !otherRow) throw new Error("key rows");
    expect(aiChoiceOf(epRow, now)).toEqual({ brain: "model", key: "k_ep", model: customModel, effort: "medium" });
    expect(aiChoiceOf(otherRow, now)).toEqual({ brain: "model", key: "k_other", model: "auto", effort: null });
  });

  test("on the API, the model is the agent's own, which its brain's view leaves out", () => {
    const brain = { brain: "model" as const, account: null, model: null, effort: null, computer: null };
    const agent = { kind: "agent" as const, agentId: "a" };
    expect(currentOf(agent, { brain, apiModel: "claude-sonnet-5-5" })).toMatchObject({ model: "claude-sonnet-5-5" });
    // Not known yet: the view's own, as before.
    expect(currentOf(agent, { brain })).toMatchObject({ model: null });
    // A computer's brain says its model itself.
    const onPlan = { ...brain, brain: "claude_code" as const, account: "w1", model: "opus" };
    expect(currentOf(agent, { brain: onPlan, apiModel: "claude-sonnet-5-5" })).toMatchObject({ model: "opus" });
  });
});

describe("nextAccounts follows the one order and the server's word", () => {
  test("its owner's first, then by place; an account that can't serve the agent's owner is skipped", () => {
    const own = account("own", { ownerId: "u_ana", mine: true });
    const next = nextAccounts(
      [
        own,
        account("w1", { useOrder: 1 }),
        account("w0", { useOrder: 0 }),
        account("no", { usable: false }),
        account("a2", { ownerId: "u_ana" }),
      ],
      { ownerId: "u_ana", account: "own", kind: "claude_code" },
    );
    expect(next?.map((a) => a.id)).toEqual(["a2", "w0", "w1"]);
  });
});

test("each API key keeps the explicit model and effort separate from the plan defaults", () => {
  for (const apiModel of ["claude-sonnet-5-5", "gpt-6.3-astra", "gemini-4-carbon", "auto"]) {
    const brain = { brain: "model", model: null, effort: "high", account: null, computer: null, apiModel } as const;
    expect(currentOf({ kind: "agent", agentId: "a" }, { brain })).toMatchObject({ model: apiModel, effort: "high" });
    // The directory can lag a choice just saved in another picker.
    expect(currentOf({ kind: "agent", agentId: "a" }, { brain, apiModel: "previous" })).toMatchObject({
      model: apiModel,
      effort: "high",
    });
    expect(currentOf({ kind: "agent", agentId: "a" }, { brain: { ...brain, brain: "codex" } })?.model).toBeNull();
  }
});

test("two API keys keep a compatible model and effort, an unlisted model needs a decision", () => {
  const current = { brain: "model" as const, usesKey: "a", model: "claude-sonnet-5-5", effort: "high" as const };
  const b = aiChoiceRows(hub([], [key("a"), key("b")]), ctx({ current })).find((r) => r.apiKey?.id === "b");
  if (!b) throw Error("missing key");
  const row = { value: current.model, label: "Sonnet", checked: true };
  expect(accountChange(b, current, [row])).toEqual({
    choice: { brain: "model", key: "b", model: current.model, effort: "high" },
  });
  expect(accountChange(b, { ...current, effort: "persistent" }, [row]).choice.effort).toBeNull();
  expect(accountChange(b, current, [{ ...row, unlisted: true }])).toEqual({
    choice: { brain: "model", key: "b", model: "auto", effort: "auto" },
    confirm: "auto",
  });
});
