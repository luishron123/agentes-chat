import { expect, test } from "bun:test";
import {
  type AudioTransport,
  type CallAudioChunk,
  type CallAudioRequest,
  type CallAudioSink,
  callVoiceSample,
  createCallConnections,
  elevenVoices,
  pcm24,
  streamCallAudio,
} from "../src/call-audio";
import { type CallAudioUsage, elevenUsage, geminiLiveUsage, realtimeUsage } from "../src/call-audio-usage";
import { transcribeCallCaption } from "../src/call-caption";
import { openCallLive } from "../src/call-live";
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
    ws,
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
    session: {
      audio: {
        input: { turn_detection: null, noise_reduction: { type: "far_field", strength: 0.5 } },
        output: { voice: "marin" },
      },
    },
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

test("a handshake can only serve one turn in one scope. A timeout or revocation leaves no reusable socket", async () => {
  const f = fake();
  const dials = createCallConnections(f.net);
  const controller = new AbortController();
  const dial = dials.prepare("one", "openai", apiKey, controller.signal);
  await dials.prepare("one", "openai", apiKey, controller.signal);
  expect(f.requests).toHaveLength(1);
  expect(f.sent).toHaveLength(0);
  Object.defineProperty(f.ws, "readyState", { value: 1 });
  const result = streamCallAudio(openai, f.sink, dials.forTurn("one"));
  await dial;
  expect(f.sent).toHaveLength(1);
  expect(f.sent[0]).toMatchObject({ type: "session.update" });
  controller.abort();
  expect(f.closed()).toBe(0);
  f.message({ type: "session.updated" });
  f.message({ type: "response.output_audio.delta", delta: "AAA=" });
  f.message({ type: "response.done", response: { status: "completed" } });
  await result;
  expect(f.requests).toHaveLength(1);
  expect(f.closed()).toBe(1);
  dials.forTurn("one").socket("next", {});
  expect(f.requests).toHaveLength(2);
  const other = new AbortController();
  const second = dials.prepare("two", "gemini", apiKey, other.signal);
  dials.forTurn("three").socket("different", {});
  expect(f.requests).toHaveLength(4);
  other.abort();
  await second;
  expect(f.closed()).toBe(2);
  dials.forTurn("two").socket("again", {});
  expect(f.requests).toHaveLength(5);
});

test("a call sample is a fixed sentence on the chosen engine, never a microphone, context or screen", async () => {
  for (const turn of [openai, gemini]) {
    const f = fake();
    const google = turn.provider === "gemini";
    const answer = callVoiceSample({ ...turn, lang: "pt", signal: new AbortController().signal }, f.sink.usage, f.net);
    f.ws.onopen?.(new Event("open"));
    f.message(google ? { setupComplete: {} } : { type: "session.updated" });
    const inputs = JSON.stringify(f.sent);
    expect(inputs).toContain("Olá!");
    expect(inputs).toContain(turn.voice);
    for (const token of [
      apiKey,
      "input_audio_buffer",
      "activityStart",
      "activityEnd",
      turn.instructions,
      turn.screen.data,
    ])
      expect(inputs).not.toContain(token);
    if (google) {
      f.message({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "AQI=" } }] },
          turnComplete: true,
        },
        usageMetadata: { promptTokenCount: 1 },
      });
    } else {
      f.message({ type: "response.output_audio.delta", delta: "AQI=" });
      f.message({ type: "response.done", response: { status: "completed", usage: { input_tokens: 1 } } });
    }
    const wav = Buffer.from(await answer, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    expect(wav.subarray(44).toString("base64")).toBe("AQI=");
    expect(f.usage).toHaveLength(1);
    expect(f.closed()).toBe(1);
  }
});

test("samples reject remote input, cancellation and oversized audio. ElevenLabs gets only the fixed line", async () => {
  const f = fake();
  const controller = new AbortController();
  const request = { ...openai, lang: "pt" as const, signal: controller.signal };
  await expect(callVoiceSample({ ...request, voice: "foreign" }, f.sink.usage, f.net)).rejects.toThrow();
  expect(f.requests).toHaveLength(0);
  const aborted = callVoiceSample(request, f.sink.usage, f.net);
  controller.abort();
  await expect(aborted).rejects.toThrow();
  expect(f.closed()).toBe(1);
  const sample = { ...eleven, lang: "es" as const, signal: new AbortController().signal };
  let length = 2;
  f.net.fetch = async (url, init) => {
    expect(url).toContain(voice);
    const text = JSON.parse(String(init.body)).text;
    expect(text).toContain("Hola");
    expect(text).not.toBe(eleven.text);
    return new Response(new Uint8Array(length));
  };
  expect(Buffer.from(await callVoiceSample(sample, f.sink.usage, f.net), "base64")).toHaveLength(46);
  length = 576002;
  await expect(callVoiceSample(sample, f.sink.usage, f.net)).rejects.toThrow();
});

test("the last audible exchange survives a correction without replaying the question or requesting a second answer", async () => {
  const history = [
    { role: "user", content: "x".repeat(12000) },
    { role: "user", content: "Sam: Why does the sky look blue?" },
    { role: "assistant", content: "[interrupted] Blue light" },
    { role: "user", content: "Sam: [fala atual no áudio]\nAda: Also, it is sunny." },
  ] as const;
  for (const req of [openai, gemini]) {
    const f = fake();
    const result = f.start({ ...req, history, screen: undefined });
    if (req.provider === "openai") {
      f.message({ type: "session.updated" });
      expect(f.sent.filter((e) => e.type === "conversation.item.create").slice(-3)).toMatchObject([
        { item: { role: "user", content: [{ type: "input_text", text: history[1].content }] } },
        { item: { role: "assistant", content: [{ type: "output_text", text: history[2].content }] } },
        { item: { role: "user", content: [{ type: "input_text", text: "Ada: Also, it is sunny." }] } },
      ]);
      expect(JSON.stringify(f.sent[0])).not.toContain("Blue light");
      expect(f.sent.filter((e) => e.type === "response.create")).toHaveLength(1);
      f.message({ type: "response.output_audio.delta", delta: "AAA=" });
      f.message({ type: "response.done", response: { status: "completed" } });
    } else {
      f.message({ setupComplete: {} });
      expect(JSON.stringify(f.sent[0])).toContain("Blue light");
      expect(f.sent.some((e) => "clientContent" in e)).toBeFalse();
      f.message({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQI=" } }] },
          turnComplete: true,
        },
      });
    }
    await result;
    const payload = JSON.stringify(f.sent);
    expect(payload).not.toContain("[fala atual no áudio]");
    expect(payload).not.toContain("x".repeat(10000));
    expect(payload).toContain("Why does the sky look blue?");
    expect(f.closed()).toBe(1);
  }
});

const liveSDP = [
  "v=0",
  "o=- 1 1 IN IP4 192.0.2.7",
  "m=audio 1234 RTP/AVP 96",
  "c=IN IP4 192.0.2.7",
  "a=candidate:1 1 UDP 123 192.0.2.7 1234 typ host",
  "a=end-of-candidates",
  "m=video 1234 UDP/TLS/RTP/SAVPF 97",
  "a=rtpmap:97 H264/90000",
  "m=application 1234 UDP/DTLS/SCTP webrtc-datachannel",
  "",
].join("\r\n");
const offer = {
  apiKey,
  voice: "bossa",
  eagerness: "low" as const,
  signal: new AbortController().signal,
  sdp: liveSDP,
  group: false,
  instructions: "Keep answers short",
  history: [
    { role: "user" as const, content: "One" },
    { role: "assistant" as const, content: "Two" },
  ],
};

test("GPT-Live uses a fixed OpenAI origin, private offer, explicit startup controls and one independent hangup", async () => {
  for (const group of [false, true]) {
    const requests: { url: string; args: RequestInit }[] = [];
    const c = new AbortController();
    const peer = await openCallLive({ ...offer, group, signal: c.signal }, (async (url: string, args: RequestInit) => {
      requests.push({ url, args });
      return requests.length === 1
        ? Response.json(
            { session: { id: "fake_session" }, transport: { type: "webrtc", sdp: liveSDP } },
            { status: 201 },
          )
        : new Response(null, { status: 204 });
    }) as typeof fetch);
    expect(Object.keys(peer).sort()).toEqual(["close", "sdp"]);
    const start = requests[0];
    if (!start) throw new Error("No request");
    expect(start.url).toBe("https://api.openai.com/v1/live/sessions");
    expect(start.args).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const body = JSON.parse(String(start.args.body));
    expect(body.transport.sdp).not.toContain("192.0.2.7");
    expect(body.transport.sdp).not.toContain("candidate");
    expect(body.transport.sdp).toContain("m=video 9 ");
    expect(body.session).toMatchObject({
      model: "gpt-live-1.2",
      store: false,
      delegation: { type: "client" },
      audio: { output: { voice: "bossa" } },
      speech_eagerness: "low",
      input: [
        { role: "user", content: [{ type: "input_text", text: "One" }] },
        { role: "assistant", content: [{ type: "output_text", text: "Two" }] },
      ],
    });
    if (group) expect(body.session.wake_policy).toBeUndefined();
    else expect(body.session.wake_policy).toEqual({ type: "speech" });
    expect(JSON.stringify(body)).not.toContain(apiKey);
    c.abort();
    await Promise.all([peer.close(), peer.close()]);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.url).toBe("https://api.openai.com/v1/live/sessions/fake_session/hangup");
    expect(requests[1]?.args.signal?.aborted).toBe(false);
  }
});

test("Live refuses invalid or cancelled sessions and never reflects provider content or follows a server URL", async () => {
  const urls: string[] = [];
  const post = (async (url: string) => {
    urls.push(url);
    return Response.json({ session: { id: "example" }, transport: { type: "webrtc", sdp: "v=0" } }, { status: 201 });
  }) as typeof fetch;
  for (const input of [
    { ...offer, voice: "unknown" },
    { ...offer, sdp: "v=0" },
    { ...offer, signal: AbortSignal.abort() },
  ])
    await expect(openCallLive(input, post)).rejects.toThrow();
  expect(urls).toHaveLength(0);
  await expect(openCallLive(offer, post)).rejects.toThrow("Live voice unavailable");
  expect(urls).toHaveLength(2);
  expect(urls[1]).toEndWith("/example/hangup");
  for (const status of [201, 302, 401, 429, 500]) {
    const refuse = (async (url: string) => {
      urls.push(url);
      return Response.json({ session: { id: "../bad" }, error: { message: apiKey } }, { status });
    }) as typeof fetch;
    await expect(openCallLive(offer, refuse)).rejects.toThrow("Live voice unavailable");
  }
  expect(urls.slice(2)).toEqual(Array(5).fill("https://api.openai.com/v1/live/sessions"));
});

test("Live preview uses one fixed line without a mic, returns only audible PCM and reports final duration once", async () => {
  for (const loud of [true, false]) {
    const f = fake();
    const sample = callVoiceSample(
      { provider: "live", voice: "tempo", apiKey, lang: "pt", signal: new AbortController().signal },
      f.sink.usage,
      f.net,
    );
    f.ws.onopen?.(new Event("open"));
    expect(f.requests).toEqual([
      { url: "wss://api.openai.com/v1/live/sessions", headers: { Authorization: `Bearer ${apiKey}` } },
    ]);
    expect(f.sent[0]).toMatchObject({
      type: "session.start",
      session: { model: "gpt-live-1.2", store: false, audio: { output: { voice: "tempo" } } },
    });
    f.message({ type: "session.started" });
    expect(f.sent[1]).toMatchObject({ type: "session.thinking.append" });
    expect(JSON.stringify(f.sent)).not.toContain(apiKey);
    const delta = Buffer.alloc(48_000, loud ? 11 : 0).toString("base64");
    for (let i = 0; i < 10; i++) f.message({ type: "session.output_audio.delta", delta });
    expect(f.sent.at(-1)).toEqual({ type: "session.close" });
    f.message({ type: "session.closed", usage: { seconds: 12 }, reason: "close_requested" });
    if (loud) expect(Buffer.from(await sample, "base64")).toHaveLength(480044);
    else await expect(sample).rejects.toThrow();
    expect(f.closed()).toBe(1);
    expect(f.usage).toEqual([{ inputTokens: 0, outputTokens: 0, costNanoUsd: 10_000_000 }]);
  }
});

test("optional caption verification sends just a bounded PT voice WAV, never a prompt from the caller", async () => {
  const signal = new AbortController().signal;
  let requests = 0;
  const send = async (url: string, init: RequestInit) => {
    requests++;
    expect(url).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${apiKey}`);
    const form = init.body as FormData;
    expect(form.get("model")).toBe("gpt-transcribe");
    expect(form.get("languages[]")).toBe("pt");
    expect([...form.keys()].sort()).toEqual(["file", "languages[]", "model", "prompt"]);
    const blob = form.get("file") as Blob;
    const wave = Buffer.from(await blob.arrayBuffer());
    expect(wave.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wave.readUInt16LE(22)).toBe(1);
    expect(wave.readUInt32LE(24)).toBe(16000);
    expect(wave.readUInt32LE(40)).toBe(32_000);
    expect(wave.subarray(44)).toEqual(Buffer.alloc(32_000, 42));
    return Response.json({ text: "  Me  diz. ", languages: [{ code: "pt" }] });
  };
  for (const n of [0, 5998, 31999, 160002])
    expect(await transcribeCallCaption(apiKey, Buffer.alloc(n), signal, send)).toBeUndefined();
  expect(requests).toBe(0);
  expect(await transcribeCallCaption(apiKey, Buffer.alloc(32000, 42), signal, send)).toEqual({
    text: "Me diz.",
    costNanoUsd: 75000,
  });
  expect(requests).toBe(1);
  for (const body of [
    { text: "Guess", languages: [] },
    { text: "Hello", languages: [{ code: "en" }] },
    { text: "a".repeat(201), languages: [{ code: "pt" }] },
    null,
  ]) {
    expect(await transcribeCallCaption(apiKey, Buffer.alloc(64000), signal, async () => Response.json(body))).toEqual({
      text: "",
      costNanoUsd: 150000,
    });
  }
  expect(
    await transcribeCallCaption(apiKey, Buffer.alloc(32000), signal, async () => new Response("", { status: 429 })),
  ).toBeUndefined();
  await expect(transcribeCallCaption(apiKey, Buffer.alloc(32000), AbortSignal.abort(), send)).rejects.toBeDefined();
  expect(requests).toBe(1);
});
