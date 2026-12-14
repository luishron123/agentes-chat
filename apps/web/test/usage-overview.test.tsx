import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { UsageOverviewPeriod } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { burnMarks } from "../src/components/usage/burn-marks";
import { createFakeApi, fakeUsageOverview, meWithRole, ORG_ID, seedState } from "./fake-api";
import { manyUsageRows, usageAtTheLimit } from "./fakes/usage-overview";
import { renderApp, screen, settle } from "./render";

/*
 * Configurações › IA e uso › Uso (ADR 0296): the first tab answers whether the agents' AI lasts until it renews, then
 * how much was used in a period (the one choice on it), by model and agent; what bills per use stays under it.
 */

afterEach(() => cleanup());

/** Text with Intl's no-break spaces as plain ones ("US$ 77,00"). */
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s/g, " ");

test("Uso comes first: the answer, the window's chart, how much was used by model and agent", async () => {
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(seedState()) });
  await settle(6);
  const tabs = within(screen().getByRole("tablist", { name: "IA e uso" })).getAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["Uso", "Contas de IA", "Pessoas"]);
  expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");

  const answer = screen().getByRole("region", { name: "Situação" });
  expect(text(answer)).toContain("Tudo certo");
  expect(within(answer).getByRole("heading", { level: 2 }).textContent).toMatch(/aguenta até renovar\.$/);
  expect(within(answer).getByRole("img", { name: /até agora e no ritmo de hoje$/ })).toBeTruthy();
  // Who used the week so far, under its chart.
  const who = within(answer).getByRole("list", { name: "Quem usou até agora" });
  expect(within(who).getAllByRole("listitem").map(text)).toEqual(["Ada 30%", "Atlas 11%"]);
  // Nothing runs out: no way to connect another account here.
  expect(within(answer).queryByRole("button", { name: "Conectar outra conta" })).toBeNull();

  const used = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(text(used)).toMatch(/tokens em \S+/);
  expect(text(used)).toContain("≈ US$ 77,00 pelo preço da API: US$ 1,00 pagos pela chave, o resto já vem nos planos.");
  const lists = within(used).getAllByRole("list");
  expect(lists.map((l) => [...l.querySelectorAll(".uso-parts__name")].map((n) => n.textContent))).toEqual([
    ["Opus 5.5", "Sonnet 5.5"],
    ["Ada", "Atlas"],
  ]);
  expect(within(used).getByRole("img", { name: "Tokens por dia e por modelo" })).toBeTruthy();
  expect(within(used).queryByRole("button", { name: /Ver mais/ })).toBeNull();
  expect(text(used)).toContain("Lido do cache");
});

test("each summary stops at five rows and opens its own list, with the chart's other models separated", async () => {
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(manyUsageRows(seedState())) });
  await settle(6);
  const models = within(screen().getByRole("region", { name: "Por modelo" }));
  const agents = within(screen().getByRole("region", { name: "Por agente" }));
  expect(models.getAllByRole("listitem")).toHaveLength(5);
  expect(models.getByText("Outros 2 modelos")).toBeTruthy();
  expect(agents.getAllByRole("listitem")).toHaveLength(5);
  expect(agents.getByText("Dara")).toBeTruthy();
  expect(agents.queryByText("Eli")).toBeNull();

  const byModel = models.getByRole("button", { name: /Ver mais.*Por modelo/ });
  byModel.focus();
  await act(async () => fireEvent.click(byModel));
  await settle();
  const everyModel = screen().getByRole("dialog", { name: "Por modelo" });
  expect(within(everyModel).getAllByRole("listitem")).toHaveLength(6);
  expect(within(everyModel).queryByRole("searchbox")).toBeNull();
  expect(text(everyModel)).not.toContain("Outros");
  expect(text(everyModel)).toContain("Gemini 3 Pro");
  expect(text(within(everyModel).getByText("MiniMax M3").closest("li"))).toContain("1% · ≈ US$ 0,77");
  await act(async () => fireEvent.keyDown(everyModel, { key: "Escape" }));
  await settle();
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(byModel);

  const byAgent = agents.getByRole("button", { name: /Ver mais.*Por agente/ });
  await act(async () => fireEvent.click(byAgent));
  await settle();
  const everyAgent = within(screen().getByRole("dialog", { name: "Por agente" }));
  expect(everyAgent.getAllByRole("listitem")).toHaveLength(11);
  expect(everyAgent.getByRole("region", { name: "Por agente" }).tabIndex).toBe(0);
  const search = everyAgent.getByRole("searchbox", { name: "Buscar agente" });
  await act(async () => fireEvent.change(search, { target: { value: "JADE" } }));
  expect(everyAgent.getAllByRole("listitem")).toHaveLength(1);
  expect(text(everyAgent.getByText("Jade").closest("li"))).toContain("1% · ≈ US$ 0,77");
  await act(async () => fireEvent.change(search, { target: { value: "zzzz" } }));
  expect(everyAgent.getByText("Nada com esse nome.")).toBeTruthy();
  await act(async () => fireEvent.click(everyAgent.getByRole("button", { name: "Fechar" })));
  await settle();
  expect(screen().queryByRole("dialog")).toBeNull();
  await act(async () => fireEvent.click(byAgent));
  await settle();
  expect(within(screen().getByRole("dialog")).getAllByRole("listitem")).toHaveLength(11);
});

test("only the longer list offers more, and a member still sees shares without amounts", async () => {
  const state = manyUsageRows(seedState());
  meWithRole(state, []);
  const usage = state.usageOverview;
  state.usageOverview = (money, period) => {
    const view = (usage ?? fakeUsageOverview)(money, period);
    return { ...view, models: view.models.slice(0, 5) };
  };
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
  await settle(6);
  const more = screen().getByRole("button", { name: /Ver mais/ });
  expect(within(screen().getByRole("region", { name: "Por agente" })).getByRole("button")).toBe(more);
  await act(async () => fireEvent.click(more));
  await settle();
  const dialog = screen().getByRole("dialog", { name: "Por agente" });
  expect(text(dialog)).toContain("43%");
  expect(text(dialog)).not.toContain("$");
});

test("a member with no visible agents can still search a long model list, including uncatalogued ids", async () => {
  const state = seedState();
  meWithRole(state, []);
  const long = `custom-${"ab".repeat(30)}`;
  state.usageOverview = (money, period) => {
    const view = fakeUsageOverview(money, period);
    const models = Array.from({ length: 40 }, (_, i) => ({
      key: i === 0 ? long : `model-${i}`,
      label: null,
      provider: "openai",
      tokens: view.tokens / 40,
    }));
    return { ...view, models, agents: [] };
  };
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
  await settle(6);
  expect(screen().queryByRole("region", { name: "Por agente" })).toBeNull();
  expect(screen().getByText(long)).toBeTruthy();
  await act(async () => fireEvent.click(screen().getByRole("button", { name: /Ver mais.*Por modelo/ })));
  await settle();
  const dialog = within(screen().getByRole("dialog", { name: "Por modelo" }));
  expect(dialog.getAllByRole("listitem")).toHaveLength(40);
  const search = dialog.getByRole("searchbox", { name: "Buscar modelos" });
  await act(async () => fireEvent.change(search, { target: { value: "model-39" } }));
  expect(text(dialog.getByRole("listitem"))).toContain("2,5%");
});

test("a plan that runs out says when, and offers another account", async () => {
  const state = seedState();
  state.usageOverview = (money, period) => {
    const view = fakeUsageOverview(money, period);
    const outlook = view.outlook;
    if (!outlook) return view;
    return {
      ...view,
      billedUsd: 0,
      outlook: {
        ...outlook,
        short: true,
        used: 80,
        ends: 140,
        full: new Date(Date.now() + 26 * 3_600_000).toISOString(),
      },
    };
  };
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(state) });
  await settle(6);
  const answer = screen().getByRole("region", { name: "Situação" });
  expect(text(answer)).toContain("Vai faltar");
  expect(within(answer).getByRole("heading", { level: 2 }).textContent).toMatch(/chega ao limite .+, por volta das/);
  expect(within(answer).getByRole("button", { name: "Conectar outra conta" })).toBeTruthy();
  const used = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(text(used)).toContain("≈ US$ 77,00 pelo preço da API, que os planos já cobrem.");
});

test("the period is the one choice: another one asks for its own numbers", async () => {
  const state = manyUsageRows(seedState());
  const asked: UsageOverviewPeriod[] = [];
  const api = createFakeApi(state);
  const overview = api.orgs.usageOverview;
  api.orgs.usageOverview = async (orgId, period) => {
    asked.push(period ?? "month");
    return overview(orgId, period);
  };
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api });
  await settle(6);
  const used = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(within(used).queryAllByRole("radiogroup")).toHaveLength(0);
  const period = within(used).getByRole("combobox", { name: "Período" });
  expect(period.textContent).toBe("Este mês");
  period.focus();
  await act(async () => fireEvent.keyDown(period, { key: "Enter" }));
  await act(async () => fireEvent.click(screen().getByRole("option", { name: "Últimos 7 dias" })));
  await settle(6);
  const week = screen().getByRole("region", { name: "Quanto foi usado" });
  expect(text(week)).toContain("tokens nos últimos 7 dias");
  expect(week.querySelectorAll(".uso-days__col")).toHaveLength(7);
  expect(week.querySelector(".uso-days__ghost")).toBeNull();
  await act(async () => fireEvent.click(screen().getByRole("button", { name: /Ver mais.*Por modelo/ })));
  await settle();
  expect(text(screen().getByRole("dialog", { name: "Por modelo" }))).toContain("tokens nos últimos 7 dias");
  expect(asked).toEqual(["month", "last7"]);
});

test("at the limit: who used it, and the other accounts by whether an agent thinks with them now", async () => {
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(usageAtTheLimit(seedState())) });
  await settle(6);
  const answer = screen().getByRole("region", { name: "Situação" });
  expect(text(answer)).toContain("No limite");
  expect(text(answer)).not.toContain("Vai faltar");
  expect(within(answer).getByRole("heading", { level: 2 }).textContent).toMatch(/está no limite até renovar, /);
  expect(within(answer).getAllByRole("listitem").map(text)).toEqual(["Mila 62%", "Sol 30%", "Didi 8%"]);

  const others = screen().getByRole("region", { name: "Outras contas" });
  const [inUse, idle] = within(others)
    .getAllByRole("list", { name: undefined })
    .filter((l) => l.matches(".uso-lines"));
  const names = (list: HTMLElement | undefined) =>
    [...(list?.querySelectorAll(":scope > li .uso-line__name b") ?? [])].map((b) => b.textContent);
  expect(names(inUse)).toEqual(["Claude (ana@example.com)", "Conta sem nome", "Chave de API"]);
  // Who used the week of the account its agents share, under its bar.
  const ana = within(inUse as HTMLElement)
    .getByText("Claude (ana@example.com)")
    .closest("li");
  expect(within(ana as HTMLElement).getByRole("list", { name: "Quem usou até agora" }).textContent).toContain("Alf");
  // A maker that doesn't tell its usage says so, never an empty row.
  expect(text(inUse)).toContain("não mostra o uso por aqui");
  // The API's month at this pace, after what it spent.
  expect(text(inUse)).toContain("US$ 2,74 de US$ 100 · ~US$ 6,60 no fim do mês");
  // The same seat's logins on three computers keep their name, each told apart by its computer under it, under the
  // heading of the ones no agent uses.
  expect(text(others)).toContain("Sem agentes agora");
  const doras = [...(idle?.querySelectorAll(":scope > li") ?? [])].filter((li) =>
    li.querySelector(".uso-line__name b")?.textContent?.startsWith("Claude (dora@"),
  );
  expect(doras.map((li) => li.querySelector(".uso-line__name b")?.textContent)).toEqual([
    "Claude (dora@example.com)",
    "Claude (dora@example.com)",
    "Claude (dora@example.com)",
  ]);
  expect(doras.map((li) => li.querySelector(".uso-line__name small")?.textContent)).toEqual([
    "Team · no Servidor",
    "Team · no Mac mini",
    "Team · no MacBook",
  ]);
  expect(text(idle)).toContain("O Google não mostra o uso por aqui.");
});

test("under the line, a bar a day split by agent; the legend's pointer keeps one agent's pieces; the bars of the accounts too", async () => {
  // The test page lays nothing out: the plot gets the width a screen would give it.
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return (this as HTMLElement).classList.contains("uso-burn__plot") ? 600 : 0;
    },
  });
  try {
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(usageAtTheLimit(seedState())) });
    await settle(6);
    const answer = screen().getByRole("region", { name: "Situação" });
    const plot = answer.querySelector(".uso-burn__plot") as HTMLElement;
    // The bars stand for the area under the line: no shading under it.
    expect(plot.querySelector(".uso-burn__area")).toBeNull();
    const bars = [...plot.querySelectorAll<HTMLElement>(".uso-burn__bar")];
    expect(bars.length).toBeGreaterThan(1);
    // Each piece in its agent's tone, as tall as its share of the day.
    const pieces = (bar: HTMLElement | undefined) => [...(bar?.querySelectorAll<HTMLElement>(":scope > i") ?? [])];
    const day = bars.find((b) => pieces(b).length === 3);
    expect(pieces(day).map((i) => i.style.getPropertyValue("--c") !== "")).toEqual([true, true, true]);
    const tall = pieces(day).reduce((sum, i) => sum + Number.parseFloat(i.style.height), 0);
    expect(tall).toBeCloseTo(100, 5);
    // The pointer on a face in the legend fades the other agents' pieces and faces.
    const who = within(answer).getByRole("list", { name: "Quem usou até agora" });
    const [mila, sol] = within(who).getAllByRole("listitem");
    await act(async () => fireEvent.pointerEnter(mila as HTMLElement));
    expect(sol?.dataset.dim).toBe("true");
    expect(mila?.dataset.dim).toBeUndefined();
    expect(pieces(day).map((i) => i.dataset.dim)).toEqual([undefined, "true", "true"]);
    await act(async () => fireEvent.pointerLeave(who));
    expect(pieces(day).every((i) => i.dataset.dim === undefined)).toBe(true);
    // The account its agents share and the API: each bar split by who used it.
    const others = screen().getByRole("region", { name: "Outras contas" });
    const ana = within(others).getByText("Claude (ana@example.com)").closest("li") as HTMLElement;
    expect(ana.querySelectorAll(".ac-meter__seg").length).toBeGreaterThan(1);
    const key = within(others).getByText("Chave de API").closest("li") as HTMLElement;
    expect(within(key).getByRole("meter", { name: "Chave de API" }).querySelectorAll(".ac-meter__seg").length).toBe(2);
  } finally {
    if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  }
});

test("the chart's words never land on each other: the end goes under its point, else nowhere", () => {
  const base = { width: 600, height: 220, line: 16, nowWidth: 80, endWidth: 70, renew: false, tag: null };
  // Far apart: each over its point.
  const apart = burnMarks({ ...base, now: [200, 120], end: [600, 60] });
  expect(apart.now).toMatchObject({ left: 112, top: 102 });
  // The end's words keep to the plot's right edge.
  expect(apart.end).toMatchObject({ left: 530, top: 34 });
  // Near each other at one height: the end goes under its point.
  const near = burnMarks({ ...base, now: [560, 60], end: [600, 58] });
  expect(near.end?.top).toBe(66);
  // At the plot's left edge "agora" goes to the right of its point.
  expect(burnMarks({ ...base, now: [20, 120], end: null }).now?.left).toBe(28);
  // At the limit, when it renews goes low at the end, clear of "agora".
  const renew = burnMarks({ ...base, now: [300, 40], end: null, renew: true });
  expect(renew.end).toMatchObject({ left: 530, top: 196 });
  expect(burnMarks({ ...base, now: [590, 210], end: null, renew: true }).end).toBeNull();
});
