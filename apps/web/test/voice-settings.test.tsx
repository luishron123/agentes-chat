import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { SpeechKey } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, type FakeState, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const OFF: SpeechKey = { provider: null, hint: null, state: "off", envProviders: [] };

const go = async (patch: Partial<FakeState> = {}) => {
  const state = seedState(patch);
  await renderApp(`/org/${ORG_ID}/settings/voice`, { api: createFakeApi(state) });
  await settle(6);
  return state;
};
const card = () => screen().getByRole("region", { name: "Mensagens de voz" });
const field = () => within(card()).getByLabelText("Chave da AssemblyAI") as HTMLInputElement;
const test_ = () => within(field().parentElement as HTMLElement).getByRole("button", { name: "Testar" });

describe("voice messages in Configurações (ADR 0100)", () => {
  test("nobody but the server's owner picks a provider, and no cost shows", async () => {
    await go({ media: { voiceAvailable: true } });
    expect(within(card()).queryByRole("button", { name: "Testar" })).toBeNull();
    expect(card().textContent).not.toMatch(/US\$|R\$|minutos/);
  });

  test("no engine: anyone else is told who turns voice on, the server's owner that the choice below does", async () => {
    await go({ media: { voiceAvailable: false } });
    expect(card().textContent).toContain(
      "Este servidor ainda não transforma voz em texto. Quem cuida dele pode configurar isso aqui.",
    );
    cleanup();
    await go({ speechKey: OFF, media: { voiceAvailable: false } });
    expect(card().textContent).toContain("Nada transforma a voz em texto neste servidor ainda. Escolha abaixo.");
    expect(card().textContent).not.toContain("Quem cuida deste servidor");
  });

  test("with no engine the switch still works on a server that records anyway", async () => {
    await go({ media: { voiceAvailable: false, speechState: "none" } });
    expect(screen().getByRole("switch", { name: "Mensagens de voz" }).hasAttribute("disabled")).toBe(false);
    expect(screen().getByRole("switch", { name: "Mensagens de voz" }).getAttribute("aria-checked")).toBe("true");
  });

  test("a key is tried, kept, and never shown", async () => {
    const state = await go({ speechKey: OFF, media: { voiceAvailable: false } });
    await act(async () => fireEvent.change(field(), { target: { value: "aai_key_7a1e" } }));
    await act(async () => fireEvent.click(test_()));
    await settle(6);
    expect(state.calls.some((c) => c.method === "system.saveSpeechKey")).toBe(true);
    expect(card().textContent).toContain("Funcionou. Agora as mensagens de voz chegam aos agentes como texto.");
    expect(document.body.innerHTML).not.toContain("aai_key_7a1e");
    expect(screen().getByRole("switch", { name: "Mensagens de voz" }).hasAttribute("disabled")).toBe(false);
  });

  test("the line under the switch follows it", async () => {
    await go({ media: { voiceAvailable: true } });
    expect(card().textContent).toContain("Quem está aqui pode mandar áudio, e os agentes leem como texto.");
    cleanup();
    await go({ media: { voiceAvailable: true, voiceMessages: false } });
    expect(screen().getByRole("switch", { name: "Mensagens de voz" }).getAttribute("aria-checked")).toBe("false");
    expect(card().textContent).toContain("Ninguém aqui pode mandar áudio.");
    expect(card().textContent).not.toContain("leem como texto");
  });

  test("a saved key opens its provider, chosen, with the key's end and a way to remove it", async () => {
    await go({
      speechKey: { provider: "openai", hint: "9z9z", state: "ok", envProviders: [] },
      media: { voiceAvailable: true },
    });
    expect(
      within(card())
        .getByRole("radio", { name: /^Um provedor/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(card()).getByRole("combobox", { name: "Provedor" }).textContent).toBe("OpenAI");
    const note = within(card()).getByText("Em uso. A chave termina em 9z9z.");
    expect(note.closest("[inert]")).toBeNull();
    expect(within(card()).getByLabelText("Chave da OpenAI")).toBeTruthy();
  });

  test("worst case: a long address, a long failure, both kept within the page", async () => {
    const address = "http://speech-to-text-on-the-machine-under-the-desk.internal.example.com:8000/v1/audio";
    await go({
      speechKey: { provider: "local", hint: address, state: "ok", envProviders: [] },
      speechLocal: {
        fit: "fits",
        memoryBytes: 16 * 2 ** 30,
        freeDiskBytes: 100 * 2 ** 30,
        needDiskBytes: 2 * 2 ** 30,
        sizeBytes: 773369957,
        status: {
          state: "failed",
          reason: "start",
          detail:
            "speech-helper exited with code 134: Illegal instruction (core dumped) while loading /var/lib/agentes/speech/parakeet-tdt-0.6b-v3-int8/encoder.onnx",
        },
      },
      media: { voiceAvailable: true },
    });
    // What runs first in the server's chain is the one shown: the model on this computer, with what stopped it.
    expect(
      within(card())
        .getByRole("radio", { name: /^Seu próprio servidor/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(card().textContent).toContain("O modelo de voz não ligou: speech-helper exited with code 134");
    expect(within(card()).getByRole("button", { name: "Copiar detalhes" })).toBeTruthy();
    await act(async () => fireEvent.click(within(card()).getByRole("radio", { name: /^Outro servidor seu/ })));
    expect(within(card()).getByText(`Em uso: ${address}`).closest("[inert]")).toBeNull();
  });

  test("a tab of Workspace only on a self-hosted server: agentes.chat Cloud has no Voz, and its link opens Sua conta", async () => {
    const nav = () => within(screen().getByRole("navigation", { name: "Seções das configurações" }));
    await go({ authConfig: { cloud: false }, media: { voiceAvailable: true } });
    expect(nav().getByRole("link", { name: "Workspace" }).getAttribute("aria-current")).toBe("page");
    expect(screen().getByRole("tab", { name: "Voz" }).getAttribute("aria-selected")).toBe("true");
    expect(card()).toBeTruthy();
    cleanup();

    await go({ authConfig: { cloud: true }, media: { voiceAvailable: true } });
    expect(screen().queryByRole("tab", { name: "Voz" })).toBeNull();
    expect(screen().queryByRole("region", { name: "Mensagens de voz" })).toBeNull();
    expect(screen().getByRole("heading", { level: 2, name: "Sua conta" })).toBeTruthy();
    // Nothing about the person's role: no one has Voz on the Cloud.
    expect(screen().queryByText(/não abre com o seu cargo/)).toBeNull();
  });

  test("a key the provider refuses: said under the field, nothing kept", async () => {
    const state = await go({ speechKey: OFF, speechKeyRefused: ["wrong_key_0000"], media: { voiceAvailable: false } });
    await act(async () => fireEvent.change(field(), { target: { value: "wrong_key_0000" } }));
    await act(async () => fireEvent.click(test_()));
    await settle(6);
    expect(state.speechKey?.provider).toBeNull();
    expect(field().getAttribute("aria-invalid")).toBe("true");
  });
});

describe("optional call models under Voice", () => {
  const support = { providers: [], transcriptionModel: "Test transcription", speechModel: "Test local voice" };
  const click = async (element: HTMLElement) => {
    await act(async () => fireEvent.click(element));
    await settle(6);
  };
  const choose = async (label: string, match: RegExp) => {
    const field = screen().getByRole("combobox", { name: label });
    field.focus();
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await click(screen().getByRole("option", { name: match }));
  };
  test("saving a key is separate from enabling live audio, no password is reflected in the view or fake log", async () => {
    const state = await go({ voiceCalls: fakeVoiceCalls({ support }) });
    expect(screen().getByText("Test transcription")).toBeTruthy();
    expect(screen().getByText("Test local voice")).toBeTruthy();
    await choose("Modelo da chamada", /Gemini Live 1/);
    const apply = () => screen().getByRole("button", { name: "Usar Gemini Live 1" }) as HTMLButtonElement;
    expect(apply().disabled).toBe(true);
    const key = screen().getByLabelText(/Chave .*Google/) as HTMLInputElement;
    expect(key.type).toBe("password");
    const value = "this-key-is-artificial";
    await act(async () => fireEvent.change(key, { target: { value } }));
    await click(screen().getByRole("button", { name: "Salvar chave" }));
    expect(state.voiceCalls?.settings?.mode).toBe("standard");
    expect(JSON.stringify(state.voiceCalls)).not.toContain(value);
    expect(document.body.innerHTML).not.toContain(value);
    await choose("Voz", /^Puck$/);
    await click(apply());
    expect(state.voiceCalls?.settings).toMatchObject({
      mode: "gemini",
      voices: { gemini: "Puck" },
      configured: ["gemini"],
    });
    await click(screen().getByRole("radio", { name: "Mensagens de voz" }));
    expect(card()).toBeTruthy();
    expect(screen().queryByText("Test transcription")).toBeNull();
  });

  test("save the general speed, override just one agent and reset without choosing a different voice", async () => {
    const state = await go({ voiceCalls: fakeVoiceCalls({ support: { ...support, speechSpeed: true } }) });
    const speed = "Velocidade da fala";
    const save = () => click(screen().getByRole("button", { name: "Salvar" }));
    await choose(speed, /^1,2×$/);
    expect(state.voiceCalls?.settings).toBeUndefined();
    await save();
    expect(state.voiceCalls?.settings).toMatchObject({ speed: 1.2, mode: "standard", agents: [] });
    await click(screen().getByRole("radio", { name: "Por agente" }));
    expect(screen().getByRole("combobox", { name: speed }).textContent).toContain("1,2×");
    await choose(speed, /^1,5×$/);
    await save();
    expect(state.voiceCalls?.settings?.agents).toMatchObject([{ speed: 1.5, mode: null }]);
    await choose(speed, /^0,9×$/);
    await click(screen().getByRole("button", { name: "Cancelar" }));
    expect(screen().getByRole("combobox", { name: speed }).textContent).toContain("1,5×");
    await choose(speed, /Usar padrão/);
    await save();
    expect(state.voiceCalls?.settings).toMatchObject({ speed: 1.2, agents: [] });
    expect(state.calls.some((c) => c.method === "calls.audioSample")).toBe(false);
  });

  test("checking Portuguese captions is opt-in and an agent can opt out and restore the workspace choice", async () => {
    const state = await go({
      voiceCalls: fakeVoiceCalls({
        support: { ...support, captionCheck: true },
        settings: {
          revision: "current",
          mode: "openai",
          configured: ["openai"],
          voices: { openai: "marin" },
          agents: [],
        },
      }),
    });
    const field = "Conferir legendas em português";
    expect(screen().getByRole("combobox", { name: field }).textContent).toContain("Só no servidor");
    expect(screen().getByText(/0,0045/)).toBeTruthy();
    await choose(field, /^GPT-Transcribe$/);
    expect(state.voiceCalls?.settings?.captionCheck).toBeUndefined();
    await click(screen().getByRole("button", { name: "Salvar" }));
    expect(state.voiceCalls?.settings?.captionCheck).toBe(true);
    await click(screen().getByRole("radio", { name: "Por agente" }));
    await choose("Modelo da chamada", /^GPT-Realtime/);
    await choose(field, /Só no servidor/);
    await click(screen().getByRole("button", { name: /Usar GPT-Realtime/ }));
    expect(state.voiceCalls?.settings?.agents).toMatchObject([{ mode: "openai", captionCheck: false }]);
    await choose("Modelo da chamada", /Usar padrão/);
    await click(screen().getByRole("button", { name: "Salvar" }));
    expect(state.voiceCalls?.settings?.agents).toEqual([]);
    expect(state.voiceCalls?.settings?.captionCheck).toBe(true);
    expect(state.calls.some((c) => c.method === "calls.audioSample")).toBe(false);
  });

  test("Live reuses OpenAI only after selection, keeps its own timing and limit, and clears overrides on inherit", async () => {
    const state = await go({
      voiceCalls: fakeVoiceCalls({
        support: { ...support, speechSpeed: true, liveSessions: true },
        settings: {
          revision: "current",
          mode: "openai",
          configured: ["openai"],
          voices: { openai: "marin", live: "bossa" },
          agents: [],
        },
      }),
    });
    const button = (name: string) => screen().getByRole("button", { name });
    await choose("Modelo da chamada", /GPT-Live 1\.2/);
    expect(screen().getByText("Chave de OpenAI salva")).toBeTruthy();
    expect(screen().getByRole("combobox", { name: "Quando responder" }).textContent).toContain("Esperar nas pausas");
    await choose("Quando responder", /Equilibrado/);
    await choose("Limite por agente na chamada", /^5 /);
    await choose("Voz", /^tempo$/);
    expect(state.voiceCalls?.settings?.mode).toBe("openai");
    await click(button("Usar GPT-Live 1.2"));
    const saved = {
      mode: "live",
      voices: { openai: "marin", live: "tempo" },
      live: { minutes: 5, eagerness: "medium" },
    };
    expect(state.voiceCalls?.settings).toMatchObject(saved);
    await click(screen().getByRole("radio", { name: "Por agente" }));
    await choose("Modelo da chamada", /^GPT-Live 1\.2/);
    await choose("Quando responder", /Responder mais cedo/);
    await click(button("Usar GPT-Live 1.2"));
    expect(state.voiceCalls?.settings?.agents).toMatchObject([
      { mode: "live", live: { minutes: 5, eagerness: "high" } },
    ]);
    await choose("Modelo da chamada", /Usar padrão/);
    await click(button("Salvar"));
    expect(state.voiceCalls?.settings).toMatchObject({ ...saved, agents: [] });
    expect(state.calls.some((c) => c.method === "calls.audioKey" || c.method === "calls.audioSample")).toBe(false);
  });

  test("an older voice service leaves the optional speed field out", async () => {
    await go({ voiceCalls: fakeVoiceCalls({ support }) });
    expect(screen().queryByRole("combobox", { name: "Velocidade da fala" })).toBeNull();
    const field = screen().getByRole("combobox", { name: "Modelo da chamada" });
    field.focus();
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    expect(screen().getByRole("option", { name: /GPT-Realtime/ })).toBeTruthy();
    expect(screen().queryByRole("option", { name: /GPT-Live/ })).toBeNull();
  });

  test("samples are opt-in, stop on a voice switch and can be replayed without charging twice", async () => {
    const realAudio = globalThis.Audio;
    const stopped: string[] = [];
    const played: { playbackRate: number; preservesPitch: boolean }[] = [];
    globalThis.Audio = class {
      src = "";
      playbackRate = 1;
      preservesPitch = false;
      play = async () => {
        played.push(this);
      };
      pause = () => stopped.push(this.src);
      removeAttribute = () => {};
    } as unknown as typeof Audio;
    try {
      const state = await go({
        voiceCalls: fakeVoiceCalls({
          support: { ...support, speechSpeed: true },
          settings: {
            mode: "standard",
            configured: ["openai"],
            revision: "rev",
            voices: { openai: "marin" },
            agents: [],
          },
        }),
      });
      const samples = () => state.calls.filter((c) => c.method === "calls.audioSample");
      const button = (name: string) => screen().getByRole("button", { name });
      await choose("Modelo da chamada", /GPT-Realtime 2.1/);
      expect(samples()).toHaveLength(0);
      expect(screen().getByText(/A prévia usa créditos/)).toBeTruthy();
      await click(button("Ouvir prévia"));
      expect(samples().map((c) => c.args)).toEqual([
        [{ provider: "openai", voice: "marin", revision: "rev", lang: "pt", confirm: true }],
      ]);
      expect(played[0]).toMatchObject({ playbackRate: 1, preservesPitch: true });
      await choose("Velocidade da fala", /^1,3×$/);
      expect(played[0]?.playbackRate).toBe(1.3);
      expect(stopped).toHaveLength(0);
      expect(samples()).toHaveLength(1);
      await choose("Voz", /^cedar$/);
      expect(stopped).toHaveLength(1);
      expect(stopped[0]).toStartWith("blob:");
      await click(button("Ouvir prévia"));
      await choose("Voz", /^marin$/);
      await click(button("Ouvir de novo"));
      expect(samples()).toHaveLength(2);
      expect(played.at(-1)?.playbackRate).toBe(1.3);
      await click(screen().getByRole("radio", { name: "Por agente" }));
      expect(stopped).toHaveLength(3);
      expect(state.voiceCalls?.settings?.mode).toBe("standard");
      await choose("Modelo da chamada", /GPT-Realtime 2.1/);
      await choose("Voz", /^cedar$/);
      await click(button("Ouvir prévia"));
      expect(samples().at(-1)?.args).toMatchObject([{ provider: "openai", voice: "cedar" }]);
      expect(state.voiceCalls?.settings?.agents).toEqual([]);
    } finally {
      globalThis.Audio = realAudio;
    }
  });

  test("a late sample from a previous selection cannot play or populate the new voice's cache", async () => {
    const state = seedState({
      voiceCalls: fakeVoiceCalls({
        support,
        settings: {
          mode: "standard",
          configured: ["openai"],
          revision: "rev",
          voices: { openai: "marin" },
          agents: [],
        },
      }),
    });
    const api = createFakeApi(state);
    const pending = Promise.withResolvers<{ wav: string }>();
    const signals: AbortSignal[] = [];
    api.calls.audioSample = async (_org, _choice, signal) => {
      signals.push(signal);
      return pending.promise;
    };
    await renderApp(`/org/${ORG_ID}/settings/voice`, { api });
    await settle(6);
    await choose("Modelo da chamada", /GPT-Realtime 2.1/);
    const play = () => screen().getByRole("button", { name: "Ouvir prévia" });
    await click(play());
    expect(signals[0]?.aborted).toBe(false);
    await choose("Voz", /^cedar$/);
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => pending.resolve({ wav: "AAAA" }));
    await settle(6);
    expect(play()).toBeTruthy();
    await choose("Voz", /^marin$/);
    expect(play()).toBeTruthy();
    expect(signals).toHaveLength(1);
  });

  test("an agent can override the workspace model and go back to its default without altering chat", async () => {
    const state = await go({
      voiceCalls: fakeVoiceCalls({
        support,
        settings: {
          mode: "standard",
          configured: ["openai"],
          revision: "rev",
          voices: { openai: "marin" },
          agents: [],
        },
      }),
    });
    const models = state.agents.map((a) => a.model);
    await click(screen().getByRole("radio", { name: "Por agente" }));
    expect(screen().getByRole("combobox", { name: "Agente" })).toBeTruthy();
    await choose("Modelo da chamada", /GPT-Realtime 2.1/);
    await choose("Voz", /^cedar$/);
    await click(screen().getByRole("button", { name: "Usar GPT-Realtime 2.1" }));
    expect(state.voiceCalls?.settings?.agents).toMatchObject([{ mode: "openai", voices: { openai: "cedar" } }]);
    expect(state.voiceCalls?.settings?.mode).toBe("standard");
    await choose("Modelo da chamada", /Usar padrão/);
    await click(screen().getByRole("button", { name: "Salvar" }));
    expect(state.voiceCalls?.settings?.agents).toEqual([]);
    expect(state.agents.map((a) => a.model)).toEqual(models);
  });

  test("clearing a saved workspace voice cannot preview or save the previous id behind a blank choice", async () => {
    const state = await go({
      voiceCalls: fakeVoiceCalls({
        support,
        settings: {
          mode: "elevenlabs",
          configured: ["elevenlabs"],
          revision: "rev",
          voices: { elevenlabs: "abc01234567890ABCxyz" },
          agents: [],
        },
      }),
    });
    await click(screen().getByRole("button", { name: "Buscar vozes" }));
    const input = screen().getByRole("textbox", { name: "ID da voz da ElevenLabs" });
    await act(async () => fireEvent.change(input, { target: { value: "" } }));
    await settle(6);
    expect((screen().getByRole("button", { name: "Usar ElevenLabs v4 Turbo" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen().queryByRole("button", { name: "Ouvir prévia" })).toBeNull();
    expect(screen().getByRole("combobox", { name: "Voz" }).textContent).toContain("Escolha uma voz");
    expect(state.voiceCalls?.settings?.voices.elevenlabs).toBe("abc01234567890ABCxyz");
  });

  test("an agent with no ElevenLabs override sees the workspace choice when the voice list loads", async () => {
    await go({
      voiceCalls: fakeVoiceCalls({
        support,
        settings: {
          mode: "standard",
          configured: ["elevenlabs"],
          revision: "rev",
          voices: { elevenlabs: "abc01234567890ABCxyz" },
          agents: [],
        },
      }),
    });
    await click(screen().getByRole("radio", { name: "Por agente" }));
    await choose("Modelo da chamada", /ElevenLabs v4 Turbo/);
    await click(screen().getByRole("button", { name: "Buscar vozes" }));
    expect(screen().getByRole("combobox", { name: "Voz" }).textContent).toContain("Usar padrão");
    expect((screen().getByRole("button", { name: "Usar ElevenLabs v4 Turbo" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  test("ElevenLabs voice discovery needs a click and the selected id is used when saving", async () => {
    const state = await go({
      voiceCalls: fakeVoiceCalls({
        support,
        settings: {
          mode: "standard",
          configured: ["elevenlabs"],
          revision: "rev",
          voices: {},
          agents: [],
        },
      }),
    });
    await choose("Modelo da chamada", /ElevenLabs v4 Turbo/);
    expect(screen().queryByRole("combobox", { name: "Voz" })).toBeNull();
    await click(screen().getByRole("button", { name: "Buscar vozes" }));
    const picker = () => screen().getByRole("combobox", { name: "Voz" });
    expect(picker().textContent).toContain("Escolha uma voz");
    expect((screen().getByRole("button", { name: "Usar ElevenLabs v4 Turbo" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await choose("Voz", /^Soft$/);
    expect(picker().textContent).toContain("Soft");
    await click(screen().getByRole("button", { name: "Usar ElevenLabs v4 Turbo" }));
    expect(state.voiceCalls?.settings).toMatchObject({
      mode: "elevenlabs",
      voices: { elevenlabs: "abc01234567890ABCxyz" },
    });
  });
});
