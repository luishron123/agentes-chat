import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { offerInitiativeDraft, receiveInitiativeDraft } from "../src/lib/initiative-draft";
import { createFakeApi, LODI_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});
async function open(enabled: boolean) {
  const state = withRightHand(seedState());
  if (enabled) state.teamWeek = { personalInitiatives: true };
  await renderApp(`/org/${ORG_ID}/agents/${LODI_ID}`, { api: createFakeApi(state) });
  await settle(8);
  return state;
}
async function click(button: HTMLElement) {
  await act(async () => fireEvent.click(button));
  await settle(5);
}
const dialog = () => within(screen().getByRole("dialog"));
async function selectMode(mode: string) {
  await click(dialog().getByRole("combobox", { name: "Modo" }));
  await click(screen().getByRole("option", { name: mode }));
}
test("older servers and people without the capability never fetch or display private settings", async () => {
  const state = await open(false);
  expect(screen().queryByText("Modo proativo")).toBeNull();
  expect(state.calls.some((c) => c.method === "orgs.initiativePanel")).toBe(false);
});
test("edit the daily limit and quiet hours, save once, then stop immediately without touching the existing cards", async () => {
  const state = await open(true);
  await click(screen().getByText("Modo proativo"));
  const view = dialog();
  expect(view.getByRole("combobox", { name: "Modo" }).textContent).toContain("Desligado");
  await selectMode("Ativo");
  await click(view.getByRole("switch", { name: "Limite diário" }));
  await click(view.getByRole("switch", { name: "Silêncio programado" }));
  expect(state.initiativePanel?.preferences.mode).toBe("off");
  expect(view.getByText("Sem limite")).toBeTruthy();
  await click(view.getByRole("button", { name: "Salvar" }));
  expect(state.initiativePanel?.preferences).toMatchObject({ mode: "active", daily: null, quiet: false });
  await click(view.getByRole("button", { name: "Desligar agora" }));
  expect(state.initiativePanel?.preferences.mode).toBe("off");
  expect(state.calls.some((c) => c.method === "orgs.setTeamWeek")).toBe(false);
});
test("one opt-in uses sources together, without selecting an app, and keeps per-account exceptions", async () => {
  const state = await open(true);
  await createFakeApi(state).orgs.initiativePanel(ORG_ID);
  const panel = state.initiativePanel;
  if (!panel) throw Error("missing panel");
  panel.connections = [
    {
      id: "inbox",
      label: "Mailbox bridge",
      state: "ready",
      checkedAt: null,
      reads: 2,
      accounts: [
        { id: "first", label: "Inbox 1", included: true, service: "Gmail", read: true },
        { id: "second", label: "Inbox 2", included: true, service: "Gmail", read: true },
      ],
    },
    { id: "notes", label: "Notes", state: "ready", checkedAt: null, reads: 1, accounts: [] },
  ];
  await click(screen().getByText("Modo proativo"));
  await selectMode("Ativo");
  await click(dialog().getByRole("button", { name: "Acompanhar tudo ao mesmo tempo" }));
  await click(dialog().getByText("Fontes e exceções"));
  const row = (name: string) => dialog().getByRole("switch", { name });
  expect(row("Conectores e MCPs").getAttribute("aria-checked")).toBe("true");
  expect(row("Conversas com outros agentes").getAttribute("aria-checked")).toBe("true");
  expect(row("Agenda").getAttribute("aria-checked")).toBe("true");
  expect(row("Mailbox bridge").getAttribute("aria-checked")).toBe("true");
  expect(dialog().queryByText("Inbox 1")).toBeNull();
  expect(dialog().getByText(/Gmail \(2\/2\)/)).toBeTruthy();
  await click(dialog().getByRole("button", { name: "Ver contas (2)" }));
  await click(row("Inbox 2"));
  await click(row("Notes"));
  await click(dialog().getByRole("button", { name: "Salvar" }));
  expect(panel.preferences).toMatchObject({
    mode: "active",
    ai: false,
    currentMemory: true,
    sources: {
      memory: { mode: "auto" },
      agents: { mode: "auto" },
      tools: { mode: "auto", include: [], exclude: ["second", "notes"] },
      web: { mode: "off" },
    },
  });
});

test("a stale edit cannot overwrite changes saved by another device", async () => {
  const state = await open(true);
  await click(screen().getByText("Modo proativo"));
  await selectMode("Só observar");
  if (!state.initiativePanel) throw new Error("missing panel");
  state.initiativePanel.revision++;
  const save = dialog().getByRole("button", { name: "Salvar" });
  await click(save);
  expect(state.initiativePanel.preferences.mode).toBe("off");
  expect(save.hasAttribute("disabled")).toBe(true);
});

async function fill(label: string, value: string) {
  const input = dialog().getByLabelText(label);
  await act(async () => fireEvent.change(input, { target: { value } }));
  await settle(3);
}
test("a real edit from two to six, overnight weekend, and optional source preparation stay in one save", async () => {
  const state = await open(true);
  await click(screen().getByText("Modo proativo"));
  await selectMode("Ativo");
  await fill("Máximo de avisos", "6");
  await click(dialog().getByText("Editar dias e horários"));
  await fill("Início", "22:45");
  await fill("Fim", "22:45");
  expect(dialog().getByRole("button", { name: "Salvar" }).hasAttribute("disabled")).toBe(true);
  await fill("Fim", "09:15");
  await click(dialog().getByRole("button", { name: "Fim de semana" }));
  await click(dialog().getByText("Visão geral"));
  await click(dialog().getByText("Fontes e exceções"));
  expect(dialog().queryByRole("combobox", { name: "Fonte" })).toBeNull();
  await click(dialog().getByText("Ajustar uma fonte em detalhe"));
  await click(dialog().getByRole("combobox", { name: "Acompanhamento" }));
  await click(screen().getByRole("option", { name: "Automático" }));
  await click(dialog().getByRole("switch", { name: "Preparar materiais" }));
  await click(dialog().getByRole("button", { name: "Salvar" }));
  expect(state.initiativePanel?.preferences).toMatchObject({
    mode: "active",
    daily: 6,
    windows: {
      sun: { from: "22:45", to: "09:15" },
      sat: { from: "22:45", to: "09:15" },
      tue: { from: "21:00", to: "08:00" },
    },
    sources: { calendar: { mode: "auto", prepare: true, consult: false }, tasks: { mode: "off" } },
    ai: false,
  });
  expect(state.calls.filter((c) => c.method === "orgs.saveInitiatives")).toHaveLength(1);
});

test("pick a separate analysis model, explicitly lift its cap and restore a manual limit on the same account", async () => {
  const state = await open(true);
  await click(screen().getByText("Modo proativo"));
  await selectMode("Ativo");
  const view = dialog();
  await click(view.getByText("Ajustar limites", { selector: "b" }));
  expect(view.getByText(/Antigravity · Gemini 4 Neon/)).toBeTruthy();
  await click(view.getByRole("switch", { name: "Análise opcional com IA" }));
  const amount = "Orçamento diário em centavos de dólar";
  const model = () => view.getByRole("combobox", { name: "Modelo da análise (API)" });
  const unlimited = () => view.getByRole("switch", { name: "Sem teto diário de IA" });
  const save = () => view.getByRole("button", { name: "Salvar" });
  expect(model().textContent).toContain("Claude Haiku 5.5");
  await fill(amount, "35");
  await click(model());
  await click(screen().getByRole("option", { name: /Local · Unpriced/ }));
  expect(save().hasAttribute("disabled")).toBe(true);
  await click(unlimited());
  expect(view.queryByLabelText(amount)).toBeNull();
  await click(model());
  await click(screen().getByRole("option", { name: /Gemini · Gemini 4 Neon/ }));
  await click(save());
  expect(state.initiativePanel?.preferences).toMatchObject({
    ai: true,
    aiUnlimited: true,
    analysisModel: "gemini-4-neon",
    analysisBinding: "b".repeat(64),
    daily: 2,
    quiet: true,
  });
  await click(unlimited());
  expect((view.getByLabelText(amount) as HTMLInputElement).value).toBe("35");
  await fill(amount, "10");
  await click(save());
  expect(state.initiativePanel?.preferences).toMatchObject({
    aiUnlimited: false,
    dailyCents: 10,
    analysisModel: "gemini-4-neon",
  });
  expect(state.initiativePanel?.chatModel).toContain("Antigravity");
});

test("32–33. An editable question can be claimed once in the same person's main conversation only", () => {
  const seen: string[] = [];
  const bind = (user: string, room: string) =>
    receiveInitiativeDraft(user, room, (text) => seen.push(`${user}/${room} ${text}`));
  const other = bind("second", "main"),
    named = bind("first", "named");
  offerInitiativeDraft({ user: "first", room: "main", text: "Compare the choices" });
  expect(seen).toEqual([]);
  const first = bind("first", "main");
  expect(seen).toEqual(["first/main Compare the choices"]);
  first();
  const again = bind("first", "main");
  expect(seen).toHaveLength(1);
  offerInitiativeDraft({ user: "first", room: "main", text: "Review the route" });
  expect(seen).toEqual(["first/main Compare the choices", "first/main Review the route"]);
  other();
  named();
  again();
});

test("weekly results keep the member's simulation and actual alerts apart and skip unreviewed judgments", async () => {
  const state = await open(true);
  await click(screen().getByText("Modo proativo"));
  const saved = state.initiativePanel;
  if (!saved) throw new Error("missing panel");
  saved.preferences.mode = "active";
  saved.reports = [
    { simulated: false, alerts: 1, topics: 1, resolved: 1, helpful: 0, unneeded: 0, missed: 0, meanMinutes: 45 },
    { simulated: true, alerts: 5, topics: 3, resolved: 2, helpful: 3, unneeded: 1, missed: 0, meanMinutes: 120 },
  ];
  await click(dialog().getByText("Decisões"));
  expect(dialog().getByText("Últimos 7 dias · Ativo")).toBeTruthy();
  expect(dialog().getByText("Últimos 7 dias · Só observar")).toBeTruthy();
  expect(dialog().getByText("Avisos · 1")).toBeTruthy();
  expect(dialog().getByText("Avisos · 5")).toBeTruthy();
  expect(dialog().getByText("Útil · 0")).toBeTruthy();
  expect(dialog().getByText("Útil · 3")).toBeTruthy();
  expect(state.calls.some((c) => c.method === "orgs.actInitiative")).toBe(false);
});
