import type { AudioTransport, CallAudioSink } from "./call-audio";
import { CALL_AUDIO_MODELS, isCallVoice, type LivePreferences } from "./call-voices";

const endpoint = "https://api.openai.com/v1/live/sessions";
const socket = "wss://api.openai.com/v1/live/sessions";
const failed = () => new Error("Live voice unavailable");
const human = (role: string, text: string) => ({
  type: "message",
  role,
  content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
});

export interface LiveOffer {
  sdp: string;
  group: boolean;
  instructions: string;
  history: { role: "user" | "assistant"; content: string }[];
}

/** The operator starts connectivity checks toward the provider. Its host candidates and private addresses
 * don't belong in the offer that crosses this boundary. Keep the real local description on the peer. */
function outboundOffer(value: string) {
  return value
    .split(/\r?\n/)
    .filter((line) => !/^a=(candidate:|end-of-candidates|remote-candidates:)/.test(line))
    .map((line) =>
      line
        .replace(/ IN IP[46] [^\s]+$/, " IN IP4 0.0.0.0")
        .replace(/^c=IN IP[46] [^\s]+$/, "c=IN IP4 0.0.0.0")
        .replace(/^(m=\w+ )\d+ /, (_match, media: string) => `${media}9 `)
        .replace(/^a=rtcp:\d+ /, "a=rtcp:9 "),
    )
    .join("\r\n");
}

/** The adapter configures the WebRTC session and keeps its private session id and API key. Only the media
 * operator gets the SDP answer. No model tools, automatic backend calls, persistence or inbound network port. */
export async function openCallLive(
  request: LiveOffer & { apiKey: string; voice: string; eagerness: LivePreferences["eagerness"]; signal: AbortSignal },
  send: typeof fetch = fetch,
) {
  const { apiKey, voice, signal, group, sdp } = request;
  if (
    !isCallVoice("live", voice) ||
    !apiKey ||
    !sdp.startsWith("v=0") ||
    sdp.length > 48_000 ||
    !/^m=audio /m.test(sdp) ||
    !/^m=application /m.test(sdp) ||
    !/^m=video /m.test(sdp) ||
    !/H264\/90000/i.test(sdp)
  )
    throw failed();
  const headers = { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  let close: (() => Promise<void>) | undefined;
  try {
    signal.throwIfAborted();
    const res = await send(endpoint, {
      method: "POST",
      redirect: "error",
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(8500)]),
      body: JSON.stringify({
        session: {
          model: CALL_AUDIO_MODELS.live,
          audio: { output: { voice } },
          speech_eagerness: request.eagerness,
          store: false,
          delegation: { type: "client", acknowledgement_delay_ms: 800 },
          // A group answers only the one addressed utterance after arbitration. Its microphone sends silence.
          ...(group ? {} : { wake_policy: { type: "speech" }, idle_timeout_s: 12 }),
          instructions: request.instructions,
          input: request.history.slice(-12).map((line) => human(line.role, line.content.slice(-900))),
        },
        transport: { type: "webrtc", sdp: outboundOffer(sdp) },
      }),
    });
    if (res.status !== 201) {
      await res.body?.cancel();
      throw failed();
    }
    const result = (await res.json()) as { session?: { id?: string }; transport?: { type?: string; sdp?: string } };
    const id = result.session?.id;
    if (!id || !/^[a-zA-Z0-9_-]{1,256}$/.test(id)) throw failed();
    let ended = false;
    close = async () => {
      if (ended) return;
      ended = true;
      // Independent of the call's aborted signal. Also covers a lost operator connection.
      try {
        const response = await send(`${endpoint}/${id}/hangup`, {
          method: "POST",
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(2200),
        });
        await response.body?.cancel();
      } catch {
        // The media peer also closes its data channel, tracks and connection.
      }
    };
    const answer = result.transport?.sdp;
    if (
      result.transport?.type !== "webrtc" ||
      typeof answer !== "string" ||
      !answer.startsWith("v=0") ||
      answer.length > 48_000 ||
      !/^m=audio [1-9]/m.test(answer) ||
      !/^m=application [1-9]/m.test(answer) ||
      !/^m=video [1-9]/m.test(answer) ||
      !/H264\/90000/i.test(answer)
    )
      throw failed();
    signal.throwIfAborted();
    return { sdp: answer, close };
  } catch {
    await close?.();
    throw failed();
  }
}

/** The preview has no media peer. Ask the same model to read only the application's sample over a primary
 * WebSocket. Live has no audio-done event. End after the audible line or the hard deadline, even on silence. */
export async function sampleCallLive(
  apiKey: string,
  voice: string,
  text: string,
  signal: AbortSignal,
  sink: CallAudioSink,
  net: AudioTransport,
) {
  signal.throwIfAborted();
  const ws = net.socket(socket, { Authorization: `Bearer ${apiKey}` });
  const silence = JSON.stringify({ type: "session.input_audio.append", audio: Buffer.alloc(4800).toString("base64") });
  return new Promise<void>((resolve, reject) => {
    let finished = false;
    let closing = false;
    let started = 0;
    let opened = false;
    let samples = 0;
    let lastSound = 0;
    let loud = 0;
    let tick: ReturnType<typeof setInterval> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (ok = false, seconds?: number) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(tick);
      signal.removeEventListener("abort", abort);
      ws.onmessage = ws.onclose = ws.onerror = ws.onopen = null;
      try {
        if (started && !closing && ws.readyState === 1) ws.send(JSON.stringify({ type: "session.close" }));
      } catch {
        // The socket may have closed while sending.
      } finally {
        try {
          ws.close();
        } catch {
          /* Already gone. */
        }
        if (started) {
          const elapsed =
            typeof seconds === "number" && seconds > 0 && seconds < 60
              ? seconds
              : Math.ceil((Date.now() - started) / 1000);
          sink.usage({ inputTokens: 0, outputTokens: 0, costNanoUsd: Math.round((elapsed * 50_000_000) / 60) });
        }
        if (ok && loud >= 120) resolve();
        else reject(failed());
      }
    };
    const abort = () => stop();
    const end = () => {
      if (finished || closing) return;
      closing = true;
      clearInterval(tick);
      clearTimeout(timer);
      timer = setTimeout(abort, 2600);
      try {
        ws.send(JSON.stringify({ type: "session.close" }));
      } catch {
        abort();
      }
    };
    const open = () => {
      if (opened || finished) return;
      opened = true;
      try {
        ws.send(
          JSON.stringify({
            type: "session.start",
            session: {
              model: CALL_AUDIO_MODELS.live,
              audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice } },
              store: false,
              delegation: { type: "client" },
              instructions:
                "Read the line requested by the user exactly once in its original language. Then wait for the next request.",
            },
          }),
        );
      } catch {
        abort();
      }
    };
    ws.onclose = ws.onerror = abort;
    ws.onmessage = (message) => {
      try {
        if (finished || typeof message.data !== "string" || message.data.length > 100_000) return abort();
        const event = JSON.parse(message.data);
        if (event.type === "error") return abort();
        if (event.type === "session.started") {
          if (started) return abort();
          started = Date.now();
          ws.send(
            JSON.stringify({
              type: "session.thinking.append",
              delegation_id: null,
              content: `The caller typed "Please repeat the following in its original language: ${text}". Reply aloud now.`,
            }),
          );
          tick = setInterval(() => {
            if (closing || finished) return;
            if ((lastSound && Date.now() - lastSound > 1050) || Date.now() - started > 9500) return end();
            try {
              ws.send(silence);
            } catch {
              abort();
            }
          }, 100);
        } else if (event.type === "session.closed") {
          stop(closing && event.reason === "close_requested", event.usage?.seconds);
        } else if (event.type === "session.output_audio.delta" && started && !closing) {
          const block = Buffer.from(event.delta, "base64");
          if (block.length % 2 || !block.length || block.length > 48_000) return abort();
          for (let i = 0; i < block.length; i += 2) {
            samples++;
            if (Math.abs(block.readInt16LE(i)) >= 250) {
              lastSound = Date.now();
              loud++;
            }
          }
          if (loud) sink.chunk({ pcm: event.delta });
          if (samples >= 240_000) end();
        }
      } catch {
        abort();
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) return abort();
    if (ws.readyState === 1) open();
    else ws.onopen = open;
  });
}
