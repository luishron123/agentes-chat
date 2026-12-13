import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { interval, position, tick } from "../src/components/artifacts/compare/decision";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { onScreen, renderApp, screen, settle } from "./render";

let restore = () => {};
afterEach(() => {
  cleanup();
  localStorage.clear();
  restore();
  restore = () => {};
});
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};
const press = async (name: string | RegExp) => click(screen().getByRole("button", { name }));
const change = async (el: Element, value: string) => {
  await act(async () => fireEvent.change(el, { target: { value } }));
  await settle(2);
};
const png = (name: string) => new File([name], name, { type: "image/png" });
const mp4 = (name: string) => new File([name], name, { type: "video/mp4" });
async function opening({ version = false, other = false, video = false } = {}) {
  restore = onScreen(".artifact-tile,.artifact-tile__picture");
  const state = seedState(),
    api = createFakeApi(state);
  const asset = video ? mp4 : png;
  const ext = video ? "mp4" : "png";
  const a = await api.artifacts.upload(ORG_ID, asset(`alpha.${ext}`), { channelId: other ? GENERAL_ID : ENG_ID });
  const b = version
    ? await api.artifacts.uploadVersion(ORG_ID, a.id, asset(`beta.${ext}`))
    : await api.artifacts.upload(ORG_ID, asset(`beta.${ext}`), { channelId: ENG_ID });
  state.messages.push({
    id: "m-pair",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Para revisão",
    mentionedAgentIds: [],
    agentRunId: "r-pair",
    meta: { artifacts: [{ id: b.id, version: b.version }] },
    createdAt: new Date().toISOString(),
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  const composer = document.querySelector(".ac-composer textarea") as HTMLTextAreaElement;
  await change(composer, "Meu rascunho");
  const button = screen().getByRole("button", { name: `Mais ações: ${b.title}` });
  button.focus();
  await act(async () => {
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(2);
  await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Comparar arquivos" }));
  await settle(10);
  await press(version ? "Usar a versão 1 como A" : /alpha\..* · v1/);
  expect(document.querySelectorAll(".compare-side")).toHaveLength(2);
  return { api, state, composer, a, b };
}
const draft = async () => {
  await press("Usar B");
  await change(screen().getByLabelText("O que manter ou corrigir?"), "Trocar só o título");
  await press("Corrigir B");
  await press("Montar pedido");
  return screen().getByRole("textbox", { name: "Rascunho do pedido" }) as HTMLTextAreaElement;
};
test("two files from chat and Drive: exact links and edits append to the existing draft without sending", async () => {
  const { composer, a, b, state } = await opening();
  const field = await draft();
  expect(field.value).toContain("Trocar só o título");
  expect(field.value).toContain(`?artifact=${a.id}&v=1`);
  expect(field.value).toContain(`?artifact=${b.id}&v=1`);
  expect(field.value).toContain("Use B como base.");
  const edited = `${field.value}\nVersão revisada`;
  await change(field, edited);
  await press("Levar ao chat");
  expect(composer.value).toStartWith("Meu rascunho");
  expect(composer.value).toEndWith(edited);
  expect(state.calls.some((c) => c.method === "chat.send")).toBe(false);
});
test("going back after hand-editing a request keeps the edits unless discarded", async () => {
  await opening();
  const field = await draft();
  await change(field, "Alteração manual");
  await press("Voltar");
  await press("Continuar editando");
  expect(field.value).toBe("Alteração manual");
  await press("Voltar");
  await press("Descartar");
  await press("Montar pedido");
  expect((screen().getByRole("textbox", { name: "Rascunho do pedido" }) as HTMLTextAreaElement).value).toContain(
    "Trocar só o título",
  );
});
test("an earlier version of the same file is suggested. New bytes after editing require a new decision", async () => {
  const { api, b, composer } = await opening({ version: true });
  const field = await draft();
  expect(field.value).toContain(`?artifact=${b.id}&v=1`);
  expect(field.value).toContain(`?artifact=${b.id}&v=2`);
  await api.artifacts.uploadVersion(ORG_ID, b.id, png("third.png"));
  await press("Levar ao chat");
  expect(screen().getByText(/Um arquivo mudou/)).toBeTruthy();
  expect(composer.value).toBe("Meu rascunho");
  await press("Limpar e escolher de novo");
  expect(screen().queryByText("Trocar só o título")).toBeNull();
});
test("an access loss just before appending does not copy a file to chat", async () => {
  const { api, composer } = await opening();
  await draft();
  api.artifacts.get = async () => {
    throw new Error("no access");
  };
  await press("Levar ao chat");
  expect(document.querySelector(".compare [role=alert]")).toBeTruthy();
  expect(composer.value).toBe("Meu rascunho");
});
test("cross-chat comparison is copy-only and reminds the reviewer to check access", async () => {
  const { composer } = await opening({ other: true });
  await draft();
  expect(screen().getByText(/Confira quem tem acesso/)).toBeTruthy();
  expect(screen().queryByRole("button", { name: "Levar ao chat" })).toBeNull();
  expect(composer.value).toBe("Meu rascunho");
});
test("sync is reversible even with different openings, duration and direction", () => {
  const lengths = { A: 30, B: 37 };
  expect(position(lengths, "A", 3, 5)).toEqual({ A: 3, B: 8 });
  expect(position(lengths, "B", 8, 5)).toEqual({ A: 3, B: 8 });
  expect(position(lengths, "B", 36, 5)).toEqual({ A: 30, B: 35 });
  expect(position(lengths, "A", 1, -2)).toEqual({ A: 2, B: 0 });
  expect(interval(lengths, "B", 5, false)).toEqual({ min: 0, max: 37 });
  expect(tick(59.999)).toBe("01:00");
  expect(tick(2.25)).toBe("00:02.25");
});

test("mark the opening from A, keep B as base and fix B at 12 seconds. Seeking, alignment and audio are shared", async () => {
  await opening({ video: true });
  const [a, b] = [...document.querySelectorAll(".compare-screen video")] as [HTMLVideoElement, HTMLVideoElement];
  const playing = new Set<HTMLVideoElement>();
  for (const v of [a, b]) {
    Object.defineProperty(v, "duration", { value: v === a ? 30 : 37 });
    Object.defineProperty(v, "readyState", { value: 4 });
    Object.defineProperty(v, "paused", { get: () => !playing.has(v) });
    v.play = async () => {
      playing.add(v);
    };
    v.pause = () => {
      playing.delete(v);
    };
    await act(async () => fireEvent.loadedMetadata(v));
  }
  const dialog = screen().getByRole("dialog", { name: "Comparar entregas" });
  const choose = async (side: string) =>
    click(Array.from(dialog.querySelectorAll(".ac-seg__item")).find((e) => e.textContent === side) as HTMLElement);
  const seek = async (n: number) => change(within(dialog).getByLabelText("Posição no vídeo"), String(n));
  await click(within(dialog).getByRole("button", { name: "Tocar" }));
  expect(playing.size).toBe(2);
  expect(a.muted).toBe(true);
  expect(b.muted).toBe(false);
  await click(within(dialog).getByRole("button", { name: "Pausar" }));
  expect(playing.size).toBe(0);
  await choose("A");
  await press("Marcar início");
  await seek(3);
  expect([a.currentTime, b.currentTime]).toEqual([3, 3]);
  await press("Manter A");
  await choose("B");
  await press("Desvincular");
  await seek(7);
  expect([a.currentTime, b.currentTime]).toEqual([3, 7]);
  await press("Sincronizar daqui");
  await seek(12);
  expect([a.currentTime, b.currentTime]).toEqual([8, 12]);
  await change(screen().getByLabelText("O que manter ou corrigir?"), "Legenda");
  await press("Corrigir B");
  await press("Montar pedido");
  const field = screen().getByRole("textbox", { name: "Rascunho do pedido" }) as HTMLTextAreaElement;
  expect(field.value).toContain("Manter A · 00:00 – 00:03");
  expect(field.value).toContain("Corrigir B · 00:12 · Legenda");
  expect(field.value).toContain("Preserve o restante de B.");
});

test("an image area chooses the file under the pointer and both pictures enlarge around that same detail", async () => {
  await opening();
  const [a, b] = [...document.querySelectorAll(".compare-picture")] as [HTMLDivElement, HTMLDivElement];
  a.getBoundingClientRect = () => ({ left: 10, top: 20, width: 400, height: 200 }) as DOMRect;
  await act(async () => {
    fireEvent.pointerDown(a, { pointerId: 1, isPrimary: true, button: 0, clientX: 50, clientY: 60 });
    fireEvent.pointerUp(a, { pointerId: 1, isPrimary: true, button: 0, clientX: 210, clientY: 120 });
  });
  await change(screen().getByLabelText("Ampliar as duas"), "2");
  expect(a.style.transform).toBe("scale(2)");
  expect(a.style.transformOrigin).toBe(b.style.transformOrigin);
  await press("Manter A");
  await press("Montar pedido");
  const field = screen().getByRole("textbox", { name: "Rascunho do pedido" }) as HTMLTextAreaElement;
  expect(field.value).toContain("Manter A · x 10%, y 20% → x 50%, y 50%");
});
