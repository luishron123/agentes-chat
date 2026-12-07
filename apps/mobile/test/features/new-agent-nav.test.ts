import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentProposal } from "@agenteschat/client";
import { IMPORT_AGENTS_HREF, IMPORT_PREVIEW_HREF } from "../../src/features/agents/import";
import { flowDepth, NEW_AGENT_CARD_HREF } from "../../src/features/agents/new-agent";
import {
  draftDirty,
  editNewAgent,
  endNewAgent,
  finishNewAgent,
  holdNewAgentRelease,
  type NewAgentStart,
  newAgentNow,
  pickNewAgent,
  pickWords,
  startNewAgent,
} from "../../src/features/agents/new-agent-flow";
import { MAIN, pushedByDefault } from "../main-stack";
import { translator } from "./fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "..", "..", "src", "features", path), "utf8");
const route = (name: string) => readFileSync(join(MAIN, `${name}.tsx`), "utf8");

const START: NewAgentStart = {
  what: "",
  suggested: "Ada",
  from: null,
  channelId: null,
  accountId: null,
  levels: {},
  mail: {},
};

describe("Criar agente is real navigation: the list, its card pushed over it", () => {
  test("the list, the card and the import are routes of their own, pushed with the stack's bar and back", () => {
    for (const name of ["new-agent/index", "new-agent/card", "new-agent/import", "new-agent/import-preview"])
      expect({ name, pushed: pushedByDefault(name) }).toEqual({ name, pushed: true });
    expect(NEW_AGENT_CARD_HREF).toBe("/new-agent/card");
    expect(route("new-agent/card")).toContain("<NewAgentCardScreen />");
    // The four steps are gone: the card holds what they asked, one screen after the list.
    for (const step of ["role", "identity", "instructions", "review"])
      expect(existsSync(join(MAIN, `new-agent/${step}.tsx`))).toBe(false);
    expect(IMPORT_AGENTS_HREF).toBe("/new-agent/import");
    expect(IMPORT_PREVIEW_HREF).toBe("/new-agent/import-preview");
    expect(route("new-agent/import")).toContain("<NewAgentImportScreen />");
    expect(route("new-agent/import-preview")).toContain("<NewAgentImportPreviewScreen />");
  });

  test("finishing leaves the flow's screens at once, down to its first one, never a flow under it", () => {
    expect(flowDepth(["(tabs)", "chat/[channelId]", "new-agent/index", "new-agent/card"])).toBe(2);
    // A card opened by its address is the flow's first screen.
    expect(flowDepth(["(tabs)", "chat/[channelId]", "new-agent/index"])).toBe(1);
    // The import from Configurações › Importar e exportar: only its own two screens.
    expect(flowDepth(["(tabs)", "me/index", "new-agent/import", "new-agent/import-preview"])).toBe(2);
    expect(flowDepth(["(tabs)", "new-agent/index", "new-agent/card", "new-agent/index", "new-agent/card"])).toBe(2);
    expect(flowDepth(["(tabs)", "agent/[id]"])).toBe(0);
  });
});

describe("the draft the list and the card share", () => {
  test("starts on the list from scratch, on a card with an example, or on a proposal's card", () => {
    const fresh = startNewAgent({ ...START, channelId: "c1" });
    expect(fresh).toMatchObject({ pick: "zero", name: "", what: "", instructions: "", asked: ["c1"], apps: null });
    expect(fresh.channelIds).toBeNull();
    expect(draftDirty(fresh)).toBe(false);
    const example = startNewAgent({ ...START, what: "Answers the support inbox" });
    expect(example).toMatchObject({ pick: "zero", name: "Ada", what: "Answers the support inbox", instructions: "" });
    expect(draftDirty(example)).toBe(true);
    const from = {
      messageId: "m1",
      canDecide: true,
      params: {
        draft: {
          name: "Lia",
          handle: "lia",
          role: "Recepção",
          instructions: "Atende",
          channelIds: ["c2"],
          hello: "Recebo quem chega",
        },
        why: "",
      },
    } as unknown as AgentProposal;
    const proposal = startNewAgent({ ...START, from, levels: { github: "read" } });
    expect(proposal).toMatchObject({
      pick: "proposal",
      name: "Lia",
      what: "Recebo quem chega",
      instructions: "Atende",
      apps: { github: "read" },
    });
    expect([...(proposal.channelIds ?? [])]).toEqual(["c2"]);
    endNewAgent(proposal.id);
  });

  test("a row fills its card in; the same row again keeps what was typed, another starts over", async () => {
    const t = await translator("pt-BR");
    const first = startNewAgent({ ...START, channelId: "c1" });
    pickNewAgent("clara", pickWords(t, "clara"));
    expect(newAgentNow()).toMatchObject({
      pick: "clara",
      name: "Clara",
      what: t("newAgent.hello.clara"),
      instructions: t("newAgent.starters.clara.instructions"),
      look: { color: "violet", eyes: "happy", accessory: "bow" },
      asked: ["c1"],
      touched: false,
    });
    const picked = newAgentNow();
    expect(picked && draftDirty(picked)).toBe(false);
    // Typed on the card, then back to the list and the same row: what was typed stays.
    editNewAgent({ name: "Clarinha", touched: true });
    pickNewAgent("clara", pickWords(t, "clara"));
    expect(newAgentNow()?.name).toBe("Clarinha");
    // Another row starts over from its own words; a team's role brings its agent and its instructions.
    pickNewAgent("dev", pickWords(t, "dev"));
    expect(newAgentNow()).toMatchObject({
      pick: "dev",
      name: "Ada",
      what: t("newAgent.hello.dev"),
      instructions: t("newAgent.roles.dev.instructions"),
      touched: false,
    });
    // From scratch: nothing filled in, the blank look.
    pickNewAgent("zero", pickWords(t, "zero"));
    expect(newAgentNow()).toMatchObject({ pick: "zero", name: "", what: "", instructions: "" });
    endNewAgent(first.id);
  });

  test("a change is everyone's; finishing lets the first screen's guard go; only its own first screen ends it", () => {
    const first = startNewAgent(START);
    editNewAgent({ name: "Lu", touched: true });
    editNewAgent((now) => ({ what: `${now.name} cuida da casa` }));
    expect(newAgentNow()).toMatchObject({ name: "Lu", what: "Lu cuida da casa" });
    const now = newAgentNow();
    expect(now && draftDirty(now)).toBe(true);
    let released = 0;
    holdNewAgentRelease(first.id, () => {
      released += 1;
    });
    finishNewAgent();
    expect(released).toBe(1);
    const made = newAgentNow();
    expect(made && draftDirty(made)).toBe(false);
    // A newer flow is not ended by the older first screen going away.
    const second = startNewAgent(START);
    endNewAgent(first.id);
    expect(newAgentNow()?.id).toBe(second.id);
    endNewAgent(second.id);
    expect(newAgentNow()).toBeNull();
    // With no flow open, a late change writes nothing.
    editNewAgent({ name: "late" });
    expect(newAgentNow()).toBeNull();
  });
});

describe("no fake back anywhere in the flow", () => {
  const screen = src("agents/NewAgentScreen.tsx");

  test("nothing drawn in place, no Back word, the system's back from the card to the list", () => {
    expect(screen).not.toContain("usePreventRemove");
    expect(screen).not.toContain('t("common.back")');
    expect(screen).not.toContain("goTo(");
    expect(screen).not.toContain("setIndex");
    expect(screen).not.toContain("setImporting");
    expect(screen).not.toContain("closeImport");
    expect(screen).not.toContain("newAgent.backToChat");
    // A row opens its card, pushed; no step count under the bar's title, no import row on the list.
    expect(screen).toContain("router.push(NEW_AGENT_CARD_HREF);");
    expect(screen).not.toContain("subtitle=");
    expect(screen).not.toContain("IMPORT_AGENTS_HREF");
    // The import is its own screens: the picker, then what a read found pushed over it, back dropping the plan.
    expect(screen).toContain("if (planned) router.push(IMPORT_PREVIEW_HREF);");
    expect(screen).toMatch(/return \(\) => \{\s+left\.current = true;\s+resetAgentImport\(\);/);
    expect(src("agents/ImportAgents.tsx")).not.toContain("export function ImportAgents(");
  });

  test("leaving the flow with something typed asks once, on its first screen; finishing leaves every screen of it", () => {
    expect(screen.match(/useUnsavedGuard\(/g)).toHaveLength(1);
    expect(screen).toContain("const leave = useUnsavedGuard(draftDirty(d));");
    expect(screen).toContain("useEffect(() => holdNewAgentRelease(first.id, leave), [first.id, leave]);");
    expect(screen).toContain("useEffect(() => () => endNewAgent(first.id), [first.id]);");
    expect(screen).toContain("if (depth > 0) router.dismiss(depth);");
    // Made: the guard lets go before anything navigates; a proposal goes back to its conversation past the card.
    const submit = screen.slice(
      screen.indexOf("const submit = async"),
      screen.indexOf("return (", screen.indexOf("const submit = async")),
    );
    expect(submit.indexOf("finishNewAgent();")).toBeGreaterThan(submit.indexOf("await create.mutateAsync"));
    expect(submit.indexOf("finishNewAgent();")).toBeLessThan(submit.indexOf("leaveFlow();"));
    expect(submit.indexOf("finishNewAgent();")).toBeLessThan(submit.indexOf("void openDm("));
    // What it thinks with, in the toast, is the AI chosen, not the apps' levels saved a few lines above.
    expect(submit).toContain("const grants = Object.fromEntries(");
    expect(submit).toContain('subtitle: t("mobile.agents.thinksWith", { label: thinksLabel }),');
    expect(screen).toContain("const thinksLabel = pickRow ? choiceText(t, pickRow, i18n.language).label : startsOn;");
  });

  test("Create sends what the card says: its voice, its starting point and the apps for its checklist", () => {
    const submit = screen.slice(screen.indexOf("const submit = async"));
    expect(submit).toContain("...(starter ? { starter: starter.id } : {}),");
    expect(submit).toContain("...(hello ? { hello } : {}),");
    expect(submit).toContain("apps: setupApps,");
    expect(submit).toContain("instructions: instructions.trim() || hello,");
    // A card with no name yet, or from scratch with nothing said, waits.
    expect(screen).toContain("disabled={!ready}");
  });
});
