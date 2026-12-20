import { expect, test } from "bun:test";
import { type ListedModel, officialEfforts, parseProviderModels } from "../src";

const doc = (s: string) => new Response(s, { headers: { "content-type": "text/markdown; charset=utf-8" } });

test("levels in the Models API are authoritative, scoped and restricted to known values", () => {
  const list = parseProviderModels("anthropic", {
    data: [
      {
        id: "claude-test",
        capabilities: {
          effort: { supported: true, low: { supported: true }, high: { supported: false }, max: { supported: true } },
        },
      },
      { id: "claude-fast", capabilities: { effort: { supported: false } } },
    ],
  });
  expect(list).toEqual([
    { id: "claude-test", efforts: ["low", "max"] },
    { id: "claude-fast", efforts: [] },
  ]);
  expect(
    parseProviderModels("openai", {
      data: [
        { id: "gpt-live-1.2" },
        { id: "gpt-transcribe" },
        { id: "gpt-test", supported_reasoning_efforts: ["none", "ultra", "high", "persistent"] },
      ],
    }),
  ).toEqual([{ id: "gpt-test", efforts: ["high"] }]);
  expect(
    parseProviderModels("gemini", {
      models: [
        {
          name: "models/gemini-new",
          supportedThinkingLevels: ["MINIMAL", "XHIGH"],
          supportedGenerationMethods: ["interactions"],
        },
      ],
    }),
  ).toEqual([{ id: "gemini-new", efforts: ["minimal", "xhigh"] }]);
});

test("the official table can add levels for future Google releases, without replacing explicit per-key support", async () => {
  let calls = 0;
  let time = 1;
  const supplement = officialEfforts(
    (async () => {
      calls++;
      return doc(
        [
          "| Model | Default Thinking | Levels Supported |",
          "| --- | --- | --- |",
          "| gemini-future | On (high) | minimal, low, high, xhigh, unknown |",
          "| gemini-fixed | On (high) | medium, high |",
          "| gemini-helium | On (high) | minimal, low, medium, high, xhigh |",
          "",
          "| gemini-ignored | Off | high |",
        ].join("\n"),
      );
    }) as unknown as typeof fetch,
    () => time,
  );
  const a: ListedModel[] = [
    { id: "gemini-future" },
    { id: "gemini-fixed", efforts: [] },
    { id: "gemini-4-helium" },
    { id: "gemini-ignored" },
  ];
  await Promise.all([supplement("gemini", a), supplement("gemini", [{ id: "gemini-future" }])]);
  expect(calls).toBe(1);
  expect(a.map((m) => m.efforts)).toEqual([
    ["minimal", "low", "high", "xhigh"],
    [],
    ["minimal", "low", "medium", "high", "xhigh"],
    undefined,
  ]);
  time += 16 * 60_000;
  await supplement("gemini", [{ id: "gemini-next" }]);
  expect(calls).toBe(2);
});

test("only a public OpenAI id gets its own official page and no private data is sent", async () => {
  const asked: [string, RequestInit][] = [];
  const base = "https://developers.openai.com/api/docs/models/";
  const supplement = officialEfforts((async (url: string, opts: RequestInit) => {
    asked.push([url, opts]);
    if (url === `${base}all.md`)
      return doc(
        [
          "[Future](/api/docs/models/gpt-future.md)",
          "[Mismatch](/api/docs/models/gpt-wrong.md)",
          "[Other](https://example.invalid/api/docs/models/gpt-other.md)",
        ].join("\n"),
      );
    return doc(
      "Model ID: `gpt-future`\n\nFor a fixed [reasoning effort](/guide), choose `low`, `high`, `xhigh`, or `max`.",
    );
  }) as unknown as typeof fetch);
  const models: ListedModel[] = [{ id: "gpt-future" }, { id: "gpt-wrong" }, { id: "gpt-private" }, { id: "gpt-other" }];
  await supplement("openai", models);
  expect(asked.map(([url]) => url)).toEqual([`${base}all.md`, `${base}gpt-future.md`, `${base}gpt-wrong.md`]);
  for (const [, opts] of asked) {
    expect(opts.headers).toEqual({ accept: "text/markdown" });
    expect(opts.redirect).toBe("error");
    expect(opts.credentials).toBe("omit");
  }
  expect(models.map((m) => m.efforts)).toEqual([["low", "high", "xhigh", "max"], undefined, undefined, undefined]);
});

test("key lists share public pages without losing later batches or starting an unlimited crawl", async () => {
  const names = ["a", "b", "c", "d", "e", "f"].map((n) => `gpt-${n}-test`);
  const catalog = (): ListedModel[] => names.map((id) => ({ id }));
  const asked: string[] = [];
  const read = officialEfforts((async (url: string) => {
    asked.push(url);
    if (url.endsWith("/all.md")) return doc(names.map((id) => `[m](/api/docs/models/${id}.md)`).join("\n"));
    const id = url.split("/").pop()?.replace(".md", "");
    return doc(`Model ID: \`${id}\`\n\nReasoning effort supports \`low\`, \`high\`.`);
  }) as unknown as typeof fetch);
  const first = catalog();
  await read("openai", first);
  expect(first.filter((m) => m.efforts)).toHaveLength(4);
  const second = catalog();
  await read("openai", second);
  expect(second.every((m) => m.efforts?.includes("high"))).toBe(true);
  expect(asked).toHaveLength(7);
  const third = catalog();
  await read("openai", third);
  expect(third).toEqual(second);
  expect(asked).toHaveLength(7);
});

test("an outage, redirect, oversized body or HTML never blocks listing a new model", async () => {
  for (const fetchPage of [
    async () => {
      throw new Error("offline");
    },
    async () => Response.redirect("https://example.invalid"),
    async () => doc("a".repeat(300_000)),
    async () => new Response("no", { headers: { "content-type": "text/html" } }),
  ]) {
    const list = [{ id: "gemini-future" }];
    await officialEfforts(fetchPage as unknown as typeof fetch)("gemini", list);
    expect(list).toEqual([{ id: "gemini-future" }]);
  }
});
