import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { EmailLetter } from "@/components/EmailLetter";
import { createFakeApi, ENG_ID, type FakeState, ORG_ID, seedState } from "./fake-api";
import { renderApp, renderPage, screen, settle } from "./render";

afterEach(() => cleanup());

/** The seed's first request (Ada's card in #eng), changed by `change`. */
async function openCard(change: (a: FakeState["approvals"][number]) => void) {
  const state = seedState();
  const first = state.approvals[0];
  if (!first) throw new Error("no approval");
  change(first);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(4);
  return screen().getByRole("group", { name: "Pedido de aprovação" });
}

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};

describe("an approval's preview: what will happen, in what Detalhes opens", () => {
  test("a command keeps its risk and reason visible once as its details open and close", async () => {
    const why = "Vou conferir os arquivos do relatório antes de montar o resumo.";
    const code = "ls -l ./relatorios";
    const card = await openCard((a) => {
      Object.assign(a, {
        tool: "run_code",
        scope: "computer:run_code",
        title: "run_code",
        detail: code,
        why,
        params: { code, language: "bash", why },
      });
    });
    const request = within(card);
    const warning = "Pode mudar arquivos no computador em que ele trabalha";
    const notice = request.getByText(warning).closest("p");
    expect(notice).toBeTruthy();
    expect(notice?.querySelector("svg")).toBeNull();
    expect(request.queryByText(code)).toBeNull();
    await click(request.getByRole("button", { name: "Ver detalhes" }));
    expect(request.getAllByText(warning)).toHaveLength(1);
    expect(request.getAllByText(why)).toHaveLength(1);
    expect(request.getByText("Comando em bash")).toBeTruthy();
    expect(request.getByText(code).closest("pre")).toBeTruthy();
    await click(request.getByRole("button", { name: "Ocultar detalhes" }));
    expect(request.queryByText(code)).toBeNull();
    expect(request.getByText(warning)).toBeTruthy();
  });

  test("an email as it will go out: not on the card's face; Detalhes opens it whole", async () => {
    const card = await openCard((a) => {
      a.email = {
        verb: "send",
        mailbox: "suporte@acme.com",
        provider: "Gmail",
        from: "suporte@acme.com",
        to: ["cliente@exemplo.com"],
        cc: [],
        bcc: [],
        subject: "Seu reembolso foi aprovado",
        body: "Olá! O reembolso do pedido 4821 foi aprovado hoje.",
        original: null,
      };
    });
    // The face says what it does; the email waits behind Detalhes, once.
    expect(card.querySelector(".rq__preview")).toBeNull();
    expect(card.textContent).not.toContain("Olá! O reembolso");
    await click(within(card).getByRole("button", { name: "Ver detalhes" }));
    expect(card.querySelectorAll(".rq__details .email-letter")).toHaveLength(1);
    expect(card.querySelector(".rq__details")?.textContent).toContain("Seu reembolso foi aprovado");
  });

  test("decided, one line in the stream: how it ended and what it was, the email still in its details", async () => {
    const state = seedState();
    const first = state.approvals[0];
    if (!first) throw new Error("no approval");
    Object.assign(first, {
      status: "approved",
      decidedByUserId: state.me?.user.id ?? null,
      decidedAt: new Date().toISOString(),
      email: {
        verb: "send",
        mailbox: "suporte@acme.com",
        provider: "Gmail",
        from: "suporte@acme.com",
        to: ["cliente@exemplo.com"],
        cc: [],
        bcc: [],
        subject: "Seu reembolso foi aprovado",
        body: "Olá! O reembolso do pedido 4821 foi aprovado hoje.",
        original: null,
      },
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const line = screen().getByRole("group", { name: "Aprovação concluída" });
    // The card stays (the second round's decided card): how it ended in the buttons' place.
    expect(line.classList.contains("rq--ended")).toBe(true);
    expect(line.querySelector(".rq__result-text")?.textContent).toBe("Aprovado por você");
    expect(within(line).queryByRole("button", { name: /^Aprovar/ })).toBeNull();
    await click(within(line).getByRole("button", { name: "Detalhes do pedido" }));
    expect(line.querySelector(".rq__details .email-letter")).not.toBeNull();
  });

  test("an action's values stay on its line: no preview (their names are the tool's own)", async () => {
    const card = await openCard((a) => {
      a.params = { repo: "agentes-chat/app", pull_number: 42 };
    });
    expect(card.querySelector(".rq__preview")).toBeNull();
    // The action on the card's first line (ADR 0273, addendum of 2026-12-14, second round).
    expect(card.querySelector(".rq__top-words")?.textContent).toBe("Fazer um merge");
  });

  test("nothing to draw: no preview, the action's line", async () => {
    const card = await openCard((a) => {
      a.params = {};
    });
    expect(card.querySelector(".rq__preview")).toBeNull();
    // The action on the card's first line (ADR 0273, addendum of 2026-12-14, second round).
    expect(card.querySelector(".rq__top-words")?.textContent).toBe("Fazer um merge");
  });
});

describe("an email folded to its first lines", () => {
  test("Ver mais opens its text in place, for good: no Ver menos, the focus on the text", async () => {
    const body = Array.from({ length: 8 }, (_, i) => `Linha ${i + 1} do e-mail para o cliente.`).join("\n");
    await renderPage(
      <EmailLetter
        email={{
          verb: "send",
          mailbox: "suporte@example.com",
          provider: "Gmail",
          from: "suporte@example.com",
          to: ["cliente@example.com"],
          cc: [],
          bcc: [],
          subject: "Coleta confirmada",
          body,
          original: null,
        }}
      />,
      { api: createFakeApi(seedState()) },
    );
    const text = document.querySelector(".email-letter__body") as HTMLElement;
    expect(text.hasAttribute("data-folded")).toBe(true);
    await click(screen().getByRole("button", { name: "Ver mais" }));
    expect(text.hasAttribute("data-folded")).toBe(false);
    expect(screen().queryByRole("button")).toBeNull();
    expect(document.activeElement === text).toBe(true);
  });
});
