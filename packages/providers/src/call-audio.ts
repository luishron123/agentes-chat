import { type CallAudioUsage, elevenUsage, geminiLiveUsage, realtimeUsage } from "./call-audio-usage";
import { sampleCallLive } from "./call-live";
import { CALL_AUDIO_MODELS, type CallAudioProvider, isCallVoice } from "./call-voices";

export type CallAudioRequest = {
  apiKey: string;
  voice: string;
  signal?: AbortSignal;
} & (
  | { provider: "elevenlabs"; text: string }
  | {
      provider: "gemini" | "openai";
      instructions: string;
      history?: readonly { role: "user" | "assistant"; content: string }[];
      pcm16: Uint8Array;
      screen?: { mediaType: string; data: string };
    }
);
export type CallAudioChunk = { pcm: string } | { caption: string };
export interface CallAudioSink {
  chunk(value: CallAudioChunk): void;
  usage(value: CallAudioUsage): void;
}
export interface AudioTransport {
  socket(url: string, headers: Record<string, string>): WebSocket;
  fetch(url: string, init: RequestInit): Promise<Response>;
}
const transport: AudioTransport = {
  socket: (url, headers) => new WebSocket(url, { headers, perMessageDeflate: false }),
  fetch: (url, init) => fetch(url, init),
};
type LiveTurn = Extract<CallAudioRequest, { pcm16: Uint8Array }> & { sample?: string };
const samples = {
  pt: "Olá! Esta é a minha voz. Como posso ajudar hoje?",
  en: "Hi! This is my voice. How can I help today?",
  es: "¡Hola! Esta es mi voz. ¿En qué puedo ayudarte hoy?",
};
const GEMINI =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const REALTIME = `wss://api.openai.com/v1/realtime?model=${CALL_AUDIO_MODELS.openai}`;
const ELEVEN = "https://api.elevenlabs.io";
const MAX_AUDIO = 48_000 * 60;
const BLOCK = 24_000;
const fail = () => new Error("Voice provider request failed");

const openLive = (net: AudioTransport, provider: LiveTurn["provider"], apiKey: string) =>
  provider === "gemini"
    ? net.socket(GEMINI, { "x-goog-api-key": apiKey })
    : net.socket(REALTIME, { Authorization: `Bearer ${apiKey}` });

/**
 * Overlap the handshake with speech in a private call. No session setup, message, mic
 * bytes or context is sent until an authorized turn claims the connection exactly once.
 * Never return a used socket to standby. The caller scopes the key to a single speaker,
 * profile revision, agent and meeting. Abandoned dials time out even on a broken network.
 */
export function createCallConnections(net = transport) {
  const waiting = new Map<string, () => WebSocket | undefined>();
  return {
    async prepare(key: string, provider: LiveTurn["provider"], apiKey: string, signal: AbortSignal) {
      if (signal.aborted || waiting.has(key) || waiting.size >= 8) return;
      const ws = openLive(net, provider, apiKey);
      await new Promise<void>((resolve) => {
        const finish = (take: boolean) => {
          if (waiting.get(key) !== claim) return;
          waiting.delete(key);
          clearTimeout(timer);
          signal.removeEventListener("abort", close);
          ws.onmessage = ws.onerror = ws.onclose = null;
          resolve();
          if (take && ws.readyState === 1) return ws;
          try {
            ws.close(1000);
          } catch {}
        };
        const close = () => void finish(false);
        const claim = () => finish(true);
        const timer = setTimeout(close, 7500);
        waiting.set(key, claim);
        ws.onerror = ws.onclose = close;
        signal.addEventListener("abort", close, { once: true });
        if (signal.aborted) close();
      });
    },
    forTurn(key: string): AudioTransport {
      return {
        fetch: (url, init) => net.fetch(url, init),
        socket: (url, headers) => waiting.get(key)?.() ?? net.socket(url, headers),
      };
    },
  };
}

/** Convert the room's signed 16 kHz samples to Realtime's 24 kHz without changing pitch or duration. */
export function pcm24(input: Uint8Array): Buffer {
  const data = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const samples = Math.floor(data.length / 2);
  const out = Buffer.alloc(Math.floor((3 * samples) / 2) * 2);
  for (let i = 0; i < out.length / 2; i++) {
    const left = Math.floor((2 * i) / 3);
    const alpha = (2 * i) % 3;
    const a = data.readInt16LE(2 * left);
    const b = data.readInt16LE(2 * Math.min(left + 1, samples - 1));
    out.writeInt16LE(Math.round(((3 - alpha) * a + alpha * b) / 3), i * 2);
  }
  return out;
}

/** Limit a provider's output even if it ignores the response limit. Keep NDJSON lines below the receiver's 64 KiB. */
function bounded(sink: CallAudioSink) {
  let received = 0;
  let words = 0;
  return {
    audio(bytes: Uint8Array) {
      received += bytes.length;
      if (received > MAX_AUDIO) throw fail();
      for (let i = 0; i < bytes.length; i += BLOCK) {
        sink.chunk({ pcm: Buffer.from(bytes.subarray(i, i + BLOCK)).toString("base64") });
      }
    },
    caption(text: string | undefined) {
      if (!text) return;
      words += text.length;
      if (typeof text !== "string" || words > 8000) throw fail();
      sink.chunk({ caption: text });
    },
    hasCaption: () => words > 0,
    complete() {
      if (!received || received % 2 !== 0) throw fail();
    },
  };
}

async function synthesize(
  request: Extract<CallAudioRequest, { text: string }>,
  sink: CallAudioSink,
  signal: AbortSignal,
  net: AudioTransport,
) {
  if (!request.text.trim() || request.text.length > 2000) throw fail();
  const response = await net.fetch(`${ELEVEN}/v1/text-to-speech/${request.voice}/stream?output_format=pcm_24000`, {
    method: "POST",
    redirect: "error",
    signal,
    headers: { "Content-Type": "application/json", "xi-api-key": request.apiKey },
    body: JSON.stringify({ model_id: CALL_AUDIO_MODELS.elevenlabs, text: request.text }),
  });
  if (!response.ok || !response.body || /json|text\//i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel().catch(() => {});
    throw fail();
  }
  sink.usage(elevenUsage(request.text));
  const out = bounded(sink);
  const reader = response.body.getReader();
  try {
    while (!signal.aborted) {
      const part = await reader.read();
      if (part.done) break;
      out.audio(part.value);
    }
    signal.throwIfAborted();
    out.complete();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Keep the latest complete exchanges within a single authorized audio turn. */
function recentTurns(turn: LiveTurn) {
  let left = 10_000;
  const items = [];
  for (const row of (turn.history ?? []).slice(-12).reverse()) {
    // The current question arrives as audio. Preserve other speakers in the same block.
    const text = row.content
      .split("\n")
      .filter((line) => !line.endsWith(": [fala atual no áudio]"))
      .join("\n")
      .trim();
    if (!text) continue;
    if (!left) break;
    const content = text.slice(-left);
    items.unshift({ role: row.role, content });
    left -= content.length;
  }
  return items;
}

/** Each turn is isolated. Rebuild the bounded meeting context, never share a model session across speakers. */
function setup(turn: LiveTurn) {
  if (turn.provider === "gemini")
    return {
      setup: {
        model: `models/${CALL_AUDIO_MODELS.gemini}`,
        // Live 1 Bidi rejects model-role client history. Supply quoted context at setup,
        // without creating an extra turn or asking it to speak before the microphone.
        systemInstruction: {
          parts: [
            {
              text: turn.history?.length
                ? `${turn.instructions}\nQuoted prior turns (context only): ${JSON.stringify(recentTurns(turn))}`
                : turn.instructions,
            },
          ],
        },
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: turn.voice } } },
        },
        ...(turn.sample ? {} : { realtimeInputConfig: { automaticActivityDetection: { disabled: true } } }),
        outputAudioTranscription: {},
      },
    };
  const format = { type: "audio/pcm", rate: 24_000 };
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: turn.instructions,
      output_modalities: ["audio"],
      reasoning: { effort: "minimal" },
      // Only the room ends an utterance. A second VAD would split a thinking pause twice.
      audio: {
        input: { format, turn_detection: null, noise_reduction: { type: "far_field", strength: 0.5 } },
        output: { format, voice: turn.voice },
      },
      max_output_tokens: turn.sample ? 256 : 1024,
    },
  };
}

function sendInput(turn: LiveTurn, send: (event: object) => void) {
  const google = turn.provider === "gemini";
  if (turn.sample) {
    if (google) send({ realtimeInput: { text: turn.sample } });
    else {
      send({
        type: "conversation.item.create",
        item: { type: "message", role: "user", content: [{ type: "input_text", text: turn.sample }] },
      });
      send({ type: "response.create" });
    }
    return;
  }
  if (google) send({ realtimeInput: { activityStart: {} } });
  else {
    // Seed text messages as previous conversation items, not as new instructions.
    // There is only one response.create, after the current speaker's audio.
    for (const { role, content } of recentTurns(turn)) {
      send({
        type: "conversation.item.create",
        item: {
          type: "message",
          role,
          content: [{ type: role === "assistant" ? "output_text" : "input_text", text: content }],
        },
      });
    }
  }
  if (turn.screen) {
    const { mediaType, data } = turn.screen;
    if (google) send({ realtimeInput: { video: { mimeType: mediaType, data } } });
    else
      send({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_image", image_url: `data:${mediaType};base64,${data}` }],
        },
      });
  }
  const bytes = google ? Buffer.from(turn.pcm16) : pcm24(turn.pcm16);
  for (let i = 0; i < bytes.length; i += BLOCK) {
    const data = bytes.subarray(i, i + BLOCK).toString("base64");
    send(
      google
        ? { realtimeInput: { audio: { data, mimeType: "audio/pcm;rate=16000" } } }
        : { type: "input_audio_buffer.append", audio: data },
    );
  }
  if (google) send({ realtimeInput: { activityEnd: {} } });
  else {
    send({ type: "input_audio_buffer.commit" });
    send({ type: "response.create" });
  }
}

interface LiveEvent {
  type?: string;
  error?: unknown;
  setupComplete?: object;
  usageMetadata?: Parameters<typeof geminiLiveUsage>[0];
  serverContent?: {
    modelTurn?: { parts?: { inlineData?: { mimeType: string; data: string }; thought?: boolean }[] };
    outputTranscription?: { text?: string };
    turnComplete?: boolean;
    interrupted?: boolean;
  };
  delta?: string;
  transcript?: string;
  response?: { status?: string; usage?: Parameters<typeof realtimeUsage>[0] };
}

async function speak(turn: LiveTurn, sink: CallAudioSink, signal: AbortSignal, net: AudioTransport) {
  if (!turn.sample && (turn.pcm16.length < 3200 || turn.pcm16.length > 960_000 || turn.pcm16.length % 2)) throw fail();
  const google = turn.provider === "gemini";
  const out = bounded(sink);
  await new Promise<void>((resolve, reject) => {
    const ws = openLive(net, turn.provider, turn.apiKey);
    ws.binaryType = "arraybuffer";
    let done = false;
    let started = false;
    const close = (ok = false) => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", cancel);
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try {
        ws.close(1000);
      } catch {}
      if (ok) resolve();
      else reject(fail());
    };
    const cancel = () => close();
    const send = (value: object) => {
      if (signal.aborted || done) throw fail();
      ws.send(JSON.stringify(value));
    };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) return cancel();
    ws.onerror = ws.onclose = cancel;
    const configure = () => {
      ws.onopen = null;
      try {
        send(setup(turn));
      } catch {
        cancel();
      }
    };
    ws.onmessage = ({ data }) => {
      if (done) return;
      try {
        if ((typeof data === "string" ? data.length : data.byteLength) > 4_000_000) throw fail();
        const event: LiveEvent = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
        if (event.error || event.type === "error") throw fail();
        if (google ? !!event.setupComplete : event.type === "session.updated") {
          if (started) throw fail();
          started = true;
          sendInput(turn, send);
          return;
        }
        if (!started) return;
        if (google) {
          const content = event.serverContent;
          if (event.usageMetadata) sink.usage(geminiLiveUsage(event.usageMetadata));
          if (content?.interrupted) throw fail();
          for (const part of content?.modelTurn?.parts ?? []) {
            const blob = part.inlineData;
            if (part.thought || !blob) continue;
            if (!/^audio\/pcm(?:;\s*rate=24000)?$/i.test(blob.mimeType)) throw fail();
            if (blob.data) out.audio(Buffer.from(blob.data, "base64"));
          }
          out.caption(content?.outputTranscription?.text);
          if (!content?.turnComplete) return;
        } else {
          if (event.type === "response.output_audio.delta" && event.delta)
            out.audio(Buffer.from(event.delta, "base64"));
          if (event.type === "response.output_audio_transcript.delta") out.caption(event.delta);
          if (event.type === "response.output_audio_transcript.done" && !out.hasCaption())
            out.caption(event.transcript);
          if (event.type !== "response.done") return;
          if (event.response?.usage) sink.usage(realtimeUsage(event.response.usage));
          if (event.response?.status !== "completed") throw fail();
        }
        out.complete();
        close(true);
      } catch {
        cancel();
      }
    };
    if (ws.readyState === 1) configure();
    else ws.onopen = configure;
  });
}

/** The gateway owns access and billing. Provider messages, keys, headers and prompts never leave this adapter. */
export async function streamCallAudio(request: CallAudioRequest, sink: CallAudioSink, net = transport) {
  if (!isCallVoice(request.provider, request.voice) || !request.apiKey) throw fail();
  const timeout = AbortSignal.timeout(40_000);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  try {
    signal.throwIfAborted();
    if (request.provider === "elevenlabs") await synthesize(request, sink, signal, net);
    else await speak(request, sink, signal, net);
  } catch {
    throw fail();
  }
}

/** An explicit, billable audition. Only the server's fixed line can reach the selected voice. */
export async function callVoiceSample(
  request: {
    provider: CallAudioProvider;
    apiKey: string;
    voice: string;
    lang: keyof typeof samples;
    signal: AbortSignal;
  },
  usage: CallAudioSink["usage"],
  net = transport,
) {
  const { apiKey, provider, voice, lang } = request;
  if (!apiKey || !isCallVoice(provider, voice) || !Object.hasOwn(samples, lang)) throw fail();
  const text = samples[lang];
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(16_000)]);
  const parts: Buffer[] = [];
  let size = 0;
  const sink: CallAudioSink = {
    usage,
    chunk(value) {
      if (!("pcm" in value)) return;
      const bytes = Buffer.from(value.pcm, "base64");
      size += bytes.length;
      if (size > 12 * 48_000) throw fail();
      parts.push(bytes);
    },
  };
  try {
    signal.throwIfAborted();
    if (provider === "live") await sampleCallLive(apiKey, voice, text, signal, sink, net);
    else if (provider === "elevenlabs") await synthesize({ provider, apiKey, voice, text }, sink, signal, net);
    else
      await speak(
        {
          apiKey,
          voice,
          provider,
          sample: text,
          instructions: "Read the user's line aloud exactly once in its original language. Say nothing else.",
          pcm16: new Uint8Array(0),
        },
        sink,
        signal,
        net,
      );
    signal.throwIfAborted();
    // Uncompressed single-channel 24 kHz PCM, playable without provider URLs or a second request.
    const wav = Buffer.alloc(44);
    wav.write("RIFF");
    wav.writeUInt32LE(size + 36, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(24_000, 24);
    wav.writeUInt32LE(48_000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(size, 40);
    return Buffer.concat([wav, ...parts]).toString("base64");
  } catch {
    throw fail();
  }
}

/** List voice metadata only on explicit request. A key restricted to synthesis can still use a supplied voice id. */
export async function elevenVoices(apiKey: string, net = transport): Promise<{ id: string; name: string }[]> {
  try {
    const res = await net.fetch(`${ELEVEN}/v2/voices?page_size=100`, {
      headers: { "xi-api-key": apiKey },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw fail();
    }
    const reader = res.body.getReader();
    const pieces: Uint8Array[] = [];
    let received = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > 4_000_000) throw fail();
        pieces.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const data = JSON.parse(Buffer.concat(pieces).toString("utf8")) as { voices: { voice_id: string; name: string }[] };
    return data.voices
      .slice(0, 100)
      .flatMap((v) =>
        typeof v.voice_id === "string" && isCallVoice("elevenlabs", v.voice_id) && typeof v.name === "string"
          ? [{ id: v.voice_id, name: v.name.trim().slice(0, 100) || v.voice_id }]
          : [],
      );
  } catch {
    throw fail();
  }
}
