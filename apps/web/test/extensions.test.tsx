import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, keys, type Me } from "@agenteschat/client";
import type { ShortcutPack } from "@agenteschat/extensions";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { fileSaver } from "@/components/artifacts/fileSaver";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

const originalSave = fileSaver.save;
afterEach(() => {
  cleanup();
  fileSaver.save = originalSave;
  localStorage.clear();
  sessionStorage.clear();
});
const path = `/org/${ORG_ID}/extensions`;
const chat = `/org/${ORG_ID}/c/${ENG_ID}`;
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(5);
};
const type = async (el: Element, value: string) => {
  await act(async () =>
    fireEvent.change(el, { target: { value, selectionStart: value.length, selectionEnd: value.length } }),
  );
};
const press = (name: string) => click(screen().getByRole("button", { name }));
const menu = async (trigger: Element, name: string) => {
  await act(async () => {
    (trigger as HTMLElement).focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
  });
  await settle(4);
  const item = within(screen().getByRole("menu")).getByRole("menuitem", { name });
  await click(item);
};
const options = (name: string, item: string) => menu(screen().getByRole("button", { name: `Opções de ${name}` }), item);
const toggle = (name: string) => screen().getByRole("switch", { name });
const dialog = () => within(screen().getByRole("dialog"));
const fixture = async (api = createFakeApi(seedState())) => {
  const app = await renderApp(path, { api });
  await settle(9);
  return app;
};
const pack: ShortcutPack = {
  id: "notes",
  name: "Notas",
  schemaVersion: 1,
  version: "1.0.0",
  actions: [{ id: "summary", label: "Resumir", text: "Resuma o material." }],
};
const importFile = async (text: string) => {
  const file = new File([text], "notes.json", { type: "application/json" });
  const input = document.querySelector('input[type="file"][accept*="json"]');
  if (!input) throw Error("Missing file picker");
  await act(async () => fireEvent.change(input, { target: { files: [file] } }));
  await settle(6);
};

test("a pinnable page, independent switches, explicit removal and reinstall, read-only module status", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  await fixture(api);
  expect(screen().getAllByRole("switch")).toHaveLength(4);
  expect(state.calls.filter((c) => c.method === "orgs.extensionModules")).toHaveLength(0);
  await press("Fixar na barra lateral");
  await press("Mover para Mais");
  await click(toggle("Atalhos de resposta"));
  expect(toggle("Atalhos de resposta").getAttribute("aria-checked")).toBe("false");
  expect(toggle("Conversas extras").getAttribute("aria-checked")).toBe("true");
  await options("Conversas extras", "Remover");
  await press("Cancelar");
  expect(screen().getAllByRole("switch")).toHaveLength(4);
  await options("Conversas extras", "Remover");
  await press("Remover");
  expect(screen().getAllByRole("switch")).toHaveLength(3);
  await press("Reinstalar");
  expect(toggle("Conversas extras").getAttribute("aria-checked")).toBe("true");
  const modules = api.orgs.extensionModules;
  api.orgs.extensionModules = async (orgId) => ({
    ...(await modules(orgId)),
    computers: { agy: "offline", grok: "offline" },
  });
  await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name: "Módulos" }), { button: 0 }));
  await settle(6);
  expect(screen().queryByRole("switch")).toBeNull();
  expect(screen().getByText("Transcrição de voz")).toBeTruthy();
  expect(screen().getByText("Sem informação")).toBeTruthy();
  expect(screen().getAllByText("Computador offline")).toHaveLength(2);
  expect(screen().getAllByText("Computadores")).toHaveLength(2);
  await press("Atualizar estado");
  expect(state.calls.filter((c) => c.method === "orgs.extensionModules").length).toBeGreaterThan(1);
  cleanup();
  await fixture(api);
  expect(toggle("Atalhos de resposta").getAttribute("aria-checked")).toBe("false");
});

test("a failed save is not a successful toggle, an outdated confirmation cannot delete a changed plugin", async () => {
  const api = createFakeApi(seedState());
  const { services } = await fixture(api);
  const edit = api.orgs.editExtensions;
  api.orgs.editExtensions = async () => {
    throw new ApiError(500, "server_error", "failure");
  };
  await click(toggle("Atalhos de resposta"));
  expect(toggle("Atalhos de resposta").getAttribute("aria-checked")).toBe("true");
  api.orgs.editExtensions = edit;
  await options("Atalhos de resposta", "Remover");
  await edit(ORG_ID, { expectedRevision: 0, command: { kind: "builtin", id: "replies", state: "disabled" } });
  await act(async () => services.queryClient.setQueryData<Me>(keys.me, (await api.account.me()) ?? undefined));
  await settle(8);
  expect(dialog().getByRole("alert").textContent).toContain("mudaram");
  expect(dialog().getByRole("button", { name: "Remover" }).hasAttribute("disabled")).toBe(true);
  await press("Cancelar");
  expect(toggle("Atalhos de resposta").getAttribute("aria-checked")).toBe("false");
});

test("make, preview, install, export, edit, update, roll back, remove a pack without sending anything", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  let downloaded = "";
  fileSaver.save = (url) => {
    downloaded = decodeURIComponent(url.split(",").slice(1).join(","));
  };
  await fixture(api);
  await press("Adicionar atalhos");
  await press("Baixar exemplo");
  expect(JSON.parse(downloaded).version).toBe("1.0.0");
  await type(dialog().getByLabelText("Nome do pacote"), pack.name);
  await type(dialog().getByLabelText("Nome do atalho"), pack.actions[0]?.label ?? "");
  await type(dialog().getByLabelText("Texto para inserir"), pack.actions[0]?.text ?? "");
  await press("Conferir atalhos");
  expect(dialog().getByText("Resuma o material.")).toBeTruthy();
  expect((await api.orgs.extensions(ORG_ID)).revision).toBe(0);
  await press("Instalar");
  await options("Notas", "Detalhes");
  await press("Baixar cópia");
  expect(JSON.parse(downloaded).name).toBe("Notas");
  await press("Fechar");
  await options("Notas", "Editar atalhos");
  await type(dialog().getByLabelText("Texto para inserir"), "Versão nova");
  await press("Conferir atalhos");
  await press("Atualizar");
  await options("Notas", "Voltar à versão anterior");
  expect(dialog().getByText("Resuma o material.")).toBeTruthy();
  await press("Voltar à versão anterior");
  expect((await api.orgs.extensions(ORG_ID)).packs[0]?.current.version).toBe("1.0.0");
  await options("Notas", "Remover");
  await press("Remover");
  expect((await api.orgs.extensions(ORG_ID)).packs).toEqual([]);
});

test("invalid JSON, unsupported formats and downgrades never write. Valid imports wait for an explicit preview confirmation", async () => {
  const api = createFakeApi(seedState());
  await fixture(api);
  await press("Adicionar atalhos");
  for (const data of ["{", " ".repeat(9000), JSON.stringify({ ...pack, script: "bad" })]) {
    await importFile(data);
    expect(dialog().getByRole("alert")).toBeTruthy();
    expect((await api.orgs.extensions(ORG_ID)).revision).toBe(0);
  }
  await importFile(JSON.stringify(pack));
  await press("Instalar");
  await options("Notas", "Importar JSON");
  await importFile(JSON.stringify(pack));
  expect(dialog().getByRole("alert").textContent).toContain("recente");
  await importFile(JSON.stringify({ ...pack, version: "1.1.0" }));
  expect((await api.orgs.extensions(ORG_ID)).revision).toBe(1);
  await press("Atualizar");
  expect((await api.orgs.extensions(ORG_ID)).packs[0]?.current.version).toBe("1.1.0");
});

test("a pack disabled on another device closes the picker, preserves the draft and removes its menu entry", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  await api.orgs.editExtensions(ORG_ID, { expectedRevision: 0, command: { kind: "install", pack } });
  const { services } = await renderApp(chat, { api });
  await settle(9);
  const composer = screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
  const add = composer.closest(".ac-composer")?.querySelector(".ac-composer__plus");
  if (!add) throw Error("Missing add button");
  await type(composer, "Trecho em edição");
  await menu(add, "Atalhos de texto");
  await settle(7);
  expect(dialog().getByRole("button", { name: "Inserir Resumir" })).toBeTruthy();
  await api.orgs.editExtensions(ORG_ID, {
    expectedRevision: 1,
    command: { kind: "toggle", id: pack.id, enabled: false },
  });
  await act(async () => services.queryClient.setQueryData<Me>(keys.me, (await api.account.me()) ?? undefined));
  await settle(8);
  expect(screen().queryByRole("dialog", { name: "Atalhos de texto" })).toBeNull();
  expect(composer.value).toBe("Trecho em edição");
  expect((await api.orgs.extensions(ORG_ID)).packs[0]?.current).toEqual(pack);
  await act(async () => {
    (add as HTMLElement).focus();
    fireEvent.keyDown(add, { key: "Enter" });
  });
  await settle(5);
  expect(within(screen().getByRole("menu")).queryByRole("menuitem", { name: "Atalhos de texto" })).toBeNull();
  expect(services.queryClient.getQueryData(keys.extensions(ORG_ID, state.me?.user.id ?? ""))).toBeUndefined();
});

test("a shortcut only appends to the visible draft. Navigation closes the picker and a chat without a pack makes no shelf query", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  const count = state.messages.length;
  const reads = () => state.calls.filter((c) => c.method === "orgs.extensions").length;
  await renderApp(chat, { api });
  await settle(8);
  expect(reads()).toBe(0);
  cleanup();
  await api.orgs.editExtensions(ORG_ID, { expectedRevision: 0, command: { kind: "install", pack } });
  const { router } = await renderApp(chat, { api });
  await settle(8);
  const composer = screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
  await type(composer, "Já escrito");
  const open = async () => {
    const add = composer.closest(".ac-composer")?.querySelector(".ac-composer__plus");
    if (!add) throw Error("Missing add button");
    await menu(add, "Atalhos de texto");
    await settle(6);
  };
  expect(reads()).toBe(0);
  await open();
  await press("Inserir Resumir");
  expect(composer.value).toBe("Já escrito\nResuma o material.");
  expect(state.messages.length).toBe(count);
  await open();
  await act(() => router.navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: ORG_ID, agentId: ADA_ID } }));
  await settle(9);
  expect(screen().queryByRole("dialog", { name: "Atalhos de texto" })).toBeNull();
  await act(() => router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } }));
  await settle(9);
  expect(screen().queryByRole("dialog", { name: "Atalhos de texto" })).toBeNull();
  expect((screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement).value).toBe(
    "Já escrito\nResuma o material.",
  );
  expect(state.messages.length).toBe(count);
});

const openBrowserRoutes = async () => {
  await click(screen().getByRole("button", { name: /Proxies de navegador/ }));
  await settle(12);
};
const chooseBrowserOption = async (label: string, option: RegExp) => {
  const trigger = dialog().getByRole("combobox", { name: label });
  await act(async () => {
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
  });
  await settle(5);
  const choice = screen().getByRole("option", { name: option });
  await act(async () => {
    choice.focus();
    fireEvent.keyDown(choice, { key: "Enter" });
  });
  await settle(5);
};
test("a managed browser proxy is saved without a switch, input address, automatic assignment or private cache", async () => {
  const api = createFakeApi(seedState());
  const { services } = await fixture(api);
  await openBrowserRoutes();
  await press("Adicionar proxy");
  await type(dialog().getByLabelText("Nome do proxy"), "Sample A");
  const address = dialog().getByLabelText("Endereço do proxy") as HTMLInputElement;
  expect(address.type).toBe("password");
  await type(address, "https://user:example-private@proxy.example:1080");
  await press("Salvar");
  await settle(9);
  expect(dialog().getByText("Sample A")).toBeTruthy();
  expect(screen().getByRole("dialog").textContent).not.toContain("example-private");
  expect(
    JSON.stringify(
      services.queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables),
    ),
  ).not.toContain("example-private");
  expect((await api.browserProxies?.list(ORG_ID))?.targets.every((t) => !t.proxyId)).toBe(true);
  await press("Testar");
  expect(screen().getByRole("dialog").textContent).toContain("192.0.2.10");
  await options("Sample A", "Remover");
  await press("Cancelar");
  expect((await api.browserProxies?.list(ORG_ID))?.proxies.length).toBe(1);
  await options("Sample A", "Remover");
  await press("Remover");
  expect((await api.browserProxies?.list(ORG_ID))?.proxies).toEqual([]);
  expect((await api.orgs.extensions(ORG_ID)).revision).toBe(0);
});

test("agent and shared profile choices stay distinct. Only an explicit save changes the browser", async () => {
  const api = createFakeApi(seedState());
  const routes = api.browserProxies;
  if (!routes) throw new Error("Missing browser fixture");
  const saved = await routes.add(ORG_ID, { name: "Office", url: "https://proxy.example" });
  await fixture(api);
  await openBrowserRoutes();
  const target = dialog().getByRole("combobox", { name: "Agente ou perfil" });
  await click(target);
  await click(screen().getByRole("option", { name: /Ada/ }));
  expect(dialog().getByText(/O perfil Team/)).toBeTruthy();
  await chooseBrowserOption("Conexão do navegador", /Office/);
  expect((await routes.list(ORG_ID)).proxies[0]?.uses).toBe(0);
  await press("Aplicar conexão");
  expect((await routes.list(ORG_ID)).targets.map((t) => t.proxyId)).toEqual([saved.id, null]);
  await options("Office", "Remover");
  expect(dialog().getByRole("alert").textContent).toContain("Em uso");
  expect((await routes.list(ORG_ID)).proxies.length).toBe(1);
  await press("Team");
  expect(dialog().getByText(/Todos que usam/)).toBeTruthy();
  expect(dialog().getByRole("combobox", { name: "Conexão do navegador" }).textContent).toContain("Usar padrão");
});
