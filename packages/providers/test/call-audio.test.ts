import { expect, test } from "bun:test";
import {
  type AudioTransport,
  type CallAudioChunk,
  type CallAudioRequest,
  type CallAudioSink,
  elevenVoices,
  pcm24,
  streamCallAudio,
} from "../src/call-audio";
import { type CallAudioUsage, elevenUsage, geminiLiveUsage, realtimeUsage } from "../src/call-audio-usage";
import { CALL_AUDIO_MODELS } from "../src/call-voices";

const apiKey = "synthetic-voice-credential";
const voice = "Abcdef0123456789ABCD";
const input = {
  apiKey,
  instructions: "Brief answer",
  pcm16: new Uint8Array(32_000),
  screen: { mediaType: "image/jpeg", data: "AQID" },
};
const gemini = { ...input, provider: "gemini", voice: "Kore" } as const;
const openai = { ...input, provider: "openai", voice: "marin" } as const;
const eleven = { provider: "elevenlabs", apiKey, text: "Olá!", voice } as const;
function fake() {
  const chunks: CallAudioChunk[] = [];
  const usage: CallAudioUsage[] = [];
  const sink: CallAudioSink = {
    chunk: (value) => {
      chunks.push(value);
    },
    usage: (v) => {
      usage.push(v);
    },
  };
  const sent: Record<string, unknown>[] = [];
  const requests: { url: string; headers: Record<string, string> }[] = [];
  let closes = 0;
  const ws = {
    send(s: string) {
      sent.push(JSON.parse(s));
    },
    close() {
      closes++;
    },
  } as unknown as WebSocket;
  const net: AudioTransport = {
    socket(url, headers) {
      requests.push({ url, headers });
      return ws;
    },
    fetch: () => {
      throw new Error("unexpected fetch");
    },
  };
  const message = (value: object, binary = false) => {
    const s = JSON.stringify(value);
    ws.onmessage?.(new MessageEvent("message", { data: binary ? new TextEncoder().encode(s).buffer : s }));
  };
  return {
    net,
    sink,
    chunks,
    usage,
    sent,
    requests,
    closed: () => closes,
    message,
    start(request: CallAudioRequest) {
      const result = streamCallAudio(request, sink, net);
      ws.onopen?.(new Event("open"));
      return result;
    },
  };
}
test("Gemini Live: wait for setup, send one manually delimited utterance, return 24 kHz sound and captions only", async () => {
  const f = fake();
  const ready = f.start(gemini);
  expect(f.requests).toEqual([
    { url: expect.stringContaining("wss://generativelanguage.googleapis.com/"), headers: { "x-goog-api-key": apiKey } },
  ]);
  expect(f.sent).toHaveLength(1);
  expect(f.sent[0]).toMatchObject({
    setup: {
      model: "models/gemini-live-1",
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
      outputAudioTranscription: {},
    },
  });
  f.message({ setupComplete: {} }, true);
  expect(f.sent[1]).toEqual({ realtimeInput: { activityStart: {} } });
  expect(f.sent[2]).toEqual({ realtimeInput: { video: { data: "AQID", mimeType: "image/jpeg" } } });
  expect(f.sent[3]).toMatchObject({ realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000" } } });
  expect(f.sent.at(-1)).toEqual({ realtimeInput: { activityEnd: {} } });
  f.message(
    {
      serverContent: {
        modelTurn: {
          parts: [
            { thought: true, inlineData: { data: "xxxx" } },
            { inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQI=" } },
          ],
        },
      },
    },
    true,
  );
  f.message({
    serverContent: { outputTranscription: { text: "Acabou." }, turnComplete: true },
    usageMetadata: { promptTokenCount: 4, responseTokenCount: 3 },
  });
  await ready;
  expect(f.chunks).toEqual([{ pcm: "AQI=" }, { caption: "Acabou." }]);
  expect(f.usage).toEqual([{ inputTokens: 4, outputTokens: 3, costNanoUsd: 16500 }]);
  expect(f.closed()).toBe(1);
  expect(JSON.stringify([f.chunks, f.sent, f.requests[0]?.url])).not.toContain(apiKey);
});
test("Realtime: per-turn audio commit and one screen. A completed transcript cannot duplicate deltas", async () => {
  const f = fake();
  const ready = f.start(openai);
  expect(f.requests).toEqual([
    { url: "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1", headers: { Authorization: `Bearer ${apiKey}` } },
  ]);
  f.message({ type: "session.created" });
  expect(f.sent).toHaveLength(1);
  expect(f.sent[0]).toMatchObject({
    type: "session.update",
    session: { audio: { input: { turn_detection: null }, output: { voice: "marin" } } },
  });
  f.message({ type: "session.updated" });
  expect(f.sent.slice(1).map((e) => e.type)).toEqual([
    "conversation.item.create",
    "input_audio_buffer.append",
    "input_audio_buffer.append",
    "input_audio_buffer.commit",
    "response.create",
  ]);
  expect(JSON.stringify(f.sent[1])).toContain("data:image/jpeg;base64,AQID");
  expect(Buffer.from(String(f.sent[2]?.audio), "base64")).toHaveLength(24000);
  f.message({ type: "response.output_audio_transcript.delta", delta: "Olá!" });
  f.message({ type: "response.output_audio.delta", delta: "AAA=" });
  f.message({ type: "response.output_audio_transcript.done", transcript: "Olá!" });
  f.message({ type: "response.done", response: { status: "completed", usage: { input_tokens: 2, output_tokens: 1 } } });
  await ready;
  expect(f.chunks).toEqual([{ caption: "Olá!" }, { pcm: "AAA=" }]);
  expect(f.closed()).toBe(1);
  expect(f.usage).toEqual([{ inputTokens: 2, outputTokens: 1, costNanoUsd: 32000 }]);
});
test("PCM changes sample rate without changing duration or clipping a signed sample", () => {
  const wave = new Int16Array([-30000, 0, 30000, 12000]);
  const bytes = pcm24(new Uint8Array(wave.buffer));
  expect(Array.from(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2))).toEqual([
    -30000, -10000, 10000, 30000, 18000, 12000,
  ]);
});
test("abort before or after opening, malformed input, repeated setup and provider errors never leak or retry", async () => {
  for (const req of [
    { ...gemini, voice: "unlisted" },
    { ...openai, pcm16: new Uint8Array(3) },
    { ...gemini, signal: AbortSignal.abort() },
    { ...eleven, voice: "../../bad-path" },
  ]) {
    const f = fake();
    await expect(f.start(req)).rejects.toThrow("Voice provider request failed");
    expect(f.requests).toHaveLength(0);
  }
  for (const event of ["abort", "error", "duplicate", "empty", "sample-rate"]) {
    const controller = new AbortController();
    const f = fake();
    const ready = f.start({ ...gemini, signal: controller.signal, screen: undefined });
    f.message({ setupComplete: {} });
    if (event === "abort") controller.abort();
    else if (event === "error") f.message({ error: { message: apiKey } });
    else if (event === "duplicate") f.message({ setupComplete: {} });
    else if (event === "empty") f.message({ serverContent: { turnComplete: true } });
    else
      f.message({
        serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/mpeg", data: "AQI=" } }] } },
      });
    f.message({ serverContent: { outputTranscription: { text: "late" } } });
    await expect(ready).rejects.toThrow(/^Voice provider request failed$/);
    expect(f.closed()).toBe(1);
    expect(f.requests).toHaveLength(1);
    expect(JSON.stringify(f.sent)).not.toContain("video");
    expect(f.chunks).toEqual([]);
  }
});
test("Eleven synthesis gets only text, streams in bounded lines and never requests the list automatically", async () => {
  const f = fake();
  let calls = 0;
  f.net.fetch = async (url, init) => {
    calls++;
    expect(url).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${voice}/stream?output_format=pcm_24000`);
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body))).toEqual({ model_id: "eleven_v4_turbo", text: eleven.text });
    expect(new Headers(init.headers).get("xi-api-key")).toBe(apiKey);
    return new Response(new Uint8Array(50000));
  };
  await f.start(eleven);
  expect(calls).toBe(1);
  expect(f.chunks).toHaveLength(3);
  expect(f.chunks.every((x) => JSON.stringify(x).length < 64000)).toBe(true);
  expect(f.usage).toEqual([elevenUsage(eleven.text)]);
  expect(CALL_AUDIO_MODELS.elevenlabs).toBe("eleven_v4_turbo");
  f.net.fetch = async () => Response.json({ error: apiKey }, { status: 401 });
  await expect(f.start(eleven)).rejects.toThrow(/^Voice provider request failed$/);
});
test("voice discovery exposes names and safe ids only", async () => {
  const f = fake();
  f.net.fetch = async () =>
    Response.json({
      voices: [
        { voice_id: voice, name: " Soft ", preview_url: apiKey },
        { voice_id: "../secret", name: "bad" },
      ],
    });
  expect(await elevenVoices(apiKey, f.net)).toEqual([{ id: voice, name: "Soft" }]);
});
test("usage split by modality, cached quantity and Unicode code points", () => {
  expect(elevenUsage("👋a").costNanoUsd).toBe(80000);
  expect(
    realtimeUsage({
      input_token_details: {
        audio_tokens: 2,
        image_tokens: 3,
        text_tokens: 1,
        cached_tokens_details: { audio_tokens: 1 },
      },
      output_token_details: { audio_tokens: 1, text_tokens: 1 },
    }),
  ).toEqual({ inputTokens: 6, outputTokens: 2, costNanoUsd: 139400 });
  expect(
    geminiLiveUsage({
      promptTokensDetails: [
        { modality: "AUDIO", tokenCount: 2 },
        { modality: "VIDEO", tokenCount: 1 },
      ],
      responseTokensDetails: [{ modality: "AUDIO", tokenCount: 2 }],
      thoughtsTokenCount: 1,
    }),
  ).toEqual({ inputTokens: 3, outputTokens: 3, costNanoUsd: 35500 });
});
