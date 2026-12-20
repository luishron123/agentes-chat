import {
  applyVoiceEvents,
  type CallRoomEvent,
  type CallsEngine,
  prepareVoiceAudio,
  recordingUpload,
  relayRoomEvents,
  safeEqual,
  type VoiceEvent,
  voiceAudio,
  voiceChat,
  voiceContext,
  voiceControl,
  voiceHandoff,
  voiceLive,
  voiceReply,
  voiceWho,
} from "@agenteschat/engine";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, domainErrorResponse, errorResponse, routeOf, validationHook } from "../http/errors";
import type { Logger } from "../logger";
import { json } from "../routes/app/context";
import {
  VoiceAudio,
  VoiceChat,
  VoiceContext,
  VoiceControl,
  VoiceEvents,
  VoiceHandoff,
  VoiceLive,
  VoiceOk,
  VoicePosted,
  VoicePrepare,
  VoiceRecordingUpload,
  VoiceRecordingUploadUrl,
  VoiceReply,
  VoiceRoom,
  VoiceWho,
  VoiceWhoAnswer,
} from "./schemas";

export const VOICE_PREFIX = "/api/voice/v1";

// Keep the wire format forward compatible without giving a bridge arbitrary log fields.
const numericMetrics = new Set([
  "firstMs",
  "firstAudioMs",
  "playoutMs",
  "gaps",
  "gapMaxMs",
  "packets",
  "lost",
  "loss",
  "jitterMs",
  "rttMs",
  "speed",
]);
function voiceLineMetrics(stats: Record<string, number | string | null>) {
  const fields: Record<string, number | string> = {};
  for (const [key, value] of Object.entries(stats)) {
    if (numericMetrics.has(key) && typeof value === "number" && Number.isFinite(value)) fields[key] = value;
    if ((key === "voice" || key === "model") && typeof value === "string" && /^[a-z0-9._:/-]{1,80}$/i.test(value)) {
      fields[key] = value;
    }
  }
  return fields;
}

const tags = ["Voice"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong bridge token"),
  403: errorResponse("Not allowed (`call.agent_not_in`, `call.speaker`)"),
  404: errorResponse("No such call (`call.not_found`)"),
  409: errorResponse("The call ended (`call.ended`); no answer on who answers (`call.who_failed`, `call.who_off`)"),
};
const body = <T extends z.ZodType>(schema: T) => ({ required: true, content: { "application/json": { schema } } });

/**
 * The voice service's way back in (ADR 0298): what it heard and saw in calls, and an agent's spoken answers, behind
 * `VOICE_BRIDGE_TOKEN`. Served only by the operator listener, never by `createApp`; no other token opens it and this
 * one opens nothing else. Each call is logged (method, route, status), never its content.
 */
export function createVoiceBridgeApp(calls: CallsEngine, token: string, version: string, log?: Logger) {
  const api = new OpenAPIHono({ defaultHook: validationHook() });
  api.openAPIRegistry.registerComponent("securitySchemes", "voice", {
    type: "http",
    scheme: "bearer",
    description: "This server's `VOICE_BRIDGE_TOKEN`. It opens only these routes.",
  });
  api.use("*", async (c, next) => {
    try {
      await next();
    } finally {
      log?.info("voice bridge call", { method: c.req.method, route: routeOf(c), status: c.res?.status ?? 500 });
    }
  });
  api.use("*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!safeEqual(given, token)) return apiError(c, 401, "unauthorized", "Missing or wrong bridge token");
    await next();
  });

  api.openapi(
    createRoute({
      method: "post",
      path: "/events",
      tags,
      summary: "What happened in calls: who came and went, agents' states, activity, what was said, rooms closed",
      description: "Each event is safe to send twice. Up to 200 a request, applied in order.",
      request: { body: body(VoiceEvents) },
      responses: { 200: json(VoiceOk), ...errors },
    }),
    async (c) => {
      const { events } = c.req.valid("json");
      await applyVoiceEvents(calls, events as VoiceEvent[]);
      // A line's numbers (an agent's voice, model, first audio and playout gaps; the media path's packets, loss,
      // jitter and round trip), for reading a glitch back by call and speaker: never its words.
      for (const event of events) {
        if (event.type !== "utterances") continue;
        for (const item of event.items) {
          if (!item.stats) continue;
          log?.info("voice line", {
            ...voiceLineMetrics(item.stats),
            callId: event.callId,
            speaker: item.speaker,
            startMs: item.startMs,
            ms: item.endMs - item.startMs,
            lang: item.lang && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(item.lang) ? item.lang : null,
            mark: item.mark ?? null,
          });
        }
      }
      return c.json({ ok: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/room",
      tags,
      summary: "What the agents in a call show live: faces, captions, what they are doing",
      description:
        "Passed on to each person in the call (`call.room` on their own topic), never stored. Events from anyone but " +
        "an agent in the call are dropped; an ended call drops them all.",
      request: { body: body(VoiceRoom) },
      responses: { 200: json(VoiceOk), ...errors },
    }),
    async (c) => {
      const { callId, events } = c.req.valid("json");
      await relayRoomEvents(calls, callId, events as CallRoomEvent[]);
      return c.json({ ok: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/calls/{callId}/context",
      tags,
      summary: "What an agent needs to speak in the call",
      request: {
        params: z.object({ callId: z.uuid() }),
        query: z.object({ agentId: z.uuid() }),
      },
      responses: { 200: json(VoiceContext), ...errors },
    }),
    async (c) => {
      const { callId } = c.req.valid("param");
      const { agentId } = c.req.valid("query");
      return c.json(await voiceContext(calls, callId, agentId), 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/reply",
      tags,
      summary: "An agent's spoken answer, streamed as it is written",
      description:
        'NDJSON: one `{"delta":"…"}` line per piece of text, then `{"done":true,"costNanoUsd":n}`; ' +
        'a failure after the first line ends with `{"error":"<code>"}`. Refused before any line when the call ' +
        "isn't live, the agent isn't in it, or the workspace can't work now.",
      request: { body: body(VoiceReply) },
      responses: {
        200: { description: "NDJSON lines", content: { "application/x-ndjson": { schema: z.string() } } },
        ...errors,
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      return (await replyStream(c.req.raw.signal, (signal, line) =>
        voiceReply(calls, { ...input, signal }, (delta) => line({ delta })),
      )) as never;
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/audio/live",
      tags,
      summary: "Authorize a single WebRTC speaker for this call",
      description:
        "Private NDJSON. First line includes the SDP answer and the agent's time limit in seconds. Each line grants a short lease and indicates the speaker's published video sources. The operator also needs explicit per-track consent. Close all media on timeout, revocation or disconnect.",
      request: { body: body(VoiceLive) },
      responses: {
        200: { description: "NDJSON lease", content: { "application/x-ndjson": { schema: z.string() } } },
        ...errors,
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      return (await replyStream(c.req.raw.signal, (signal, line) =>
        voiceLive(calls, { ...input, signal }, line),
      )) as never;
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/audio/prepare",
      tags,
      summary: "Start only the handshake for one live speaker. Wait for the turn or a short timeout.",
      request: { body: body(VoicePrepare) },
      responses: { 200: json(VoiceOk), ...errors },
    }),
    async (c) => {
      await prepareVoiceAudio(calls, { ...c.req.valid("json"), signal: c.req.raw.signal });
      return c.json({ ok: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/audio",
      tags,
      summary: "A single voice turn or phrase on the agent's authorized profile",
      description:
        "NDJSON with pcm (base64 signed mono 24 kHz little endian), caption deltas, then done and costNanoUsd, or error. Cancel the request when interrupted.",
      request: { body: body(VoiceAudio) },
      responses: {
        200: { description: "NDJSON audio", content: { "application/x-ndjson": { schema: z.string() } } },
        ...errors,
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      return (await replyStream(c.req.raw.signal, (signal, line) =>
        voiceAudio(calls, { ...input, signal }, line),
      )) as never;
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/who",
      tags,
      summary: "Which agents answer a person's turn, in order",
      description:
        "The model `VOICE_WHO_MODEL` names reads the turn, what was said before it and who is in the call. Recorded " +
        "as router usage. Answers 409 (`call.who_failed`) when it can't answer in time: nobody answers that turn.",
      request: { body: body(VoiceWho) },
      responses: { 200: json(VoiceWhoAnswer), ...errors },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const asked = performance.now();
      const result = await voiceWho(calls, { ...input, signal: c.req.raw.signal });
      // The pick behind a turn no agent answered: the judge's "nobody" from here, or a drop on the service's side.
      log?.info("voice who", {
        callId: input.callId,
        answer: result.answer,
        aside: "aside" in result ? result.aside : undefined,
        reason: result.reason,
        ms: Math.round(performance.now() - asked),
      });
      return c.json(result, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/handoff",
      tags,
      summary:
        "Real work asked for out loud: the agent's own run in the call's conversation, for the person who said it, its answer spoken when it ends",
      request: { body: body(VoiceHandoff) },
      responses: { 200: json(VoicePosted), ...errors },
    }),
    async (c) => c.json(await voiceHandoff(calls, c.req.valid("json")), 200),
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/chat",
      tags,
      summary: "An agent's short written answer in the call's conversation",
      request: { body: body(VoiceChat) },
      responses: { 200: json(VoicePosted), ...errors },
    }),
    async (c) => c.json(await voiceChat(calls, c.req.valid("json")), 200),
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/control",
      tags,
      summary:
        "A call control an agent moves when someone asks it out loud: start or stop the recording, invite someone",
      description:
        "Moves as the person who asked, with their permissions: a refusal (`recording.forbidden`, `call.invitee_not_found`, " +
        "…) comes back with a message the agent can say. Starting a recording already on, or stopping one that is off, is done. " +
        "check_agent checks current permissions for agent controls. check_screen also checks computer access. " +
        "Both checks are read-only and require an active microphone.",
      request: { body: body(VoiceControl) },
      responses: { 200: json(VoiceOk), ...errors },
    }),
    async (c) => {
      await voiceControl(calls, c.req.valid("json"));
      return c.json({ ok: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/recordings/{recordingId}/upload",
      tags,
      summary: "Where to put a recording's video: one presigned PUT straight to the workspace's bucket",
      description:
        "Valid for an hour; asking again signs the same key. 409 `recording.not_uploading` once the recording is ready " +
        "or failed, `storage.full` when the workspace has no room for it.",
      request: { params: z.object({ recordingId: z.uuid() }), body: body(VoiceRecordingUpload) },
      responses: { 200: json(VoiceRecordingUploadUrl), ...errors },
    }),
    async (c) => {
      const { recordingId } = c.req.valid("param");
      return c.json(await recordingUpload(calls, recordingId, c.req.valid("json")), 200);
    },
  );

  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "agentes.chat voice bridge",
      version,
      description:
        "For the voice service that hosts calls with agents (ADR 0298): what it heard and saw in calls, and the agents' spoken answers through the Model Gateway.",
    },
    servers: [{ url: VOICE_PREFIX }],
    security: [{ voice: [] }],
  });

  const app = new OpenAPIHono();
  app.onError((error, c) => {
    const mapped = domainErrorResponse(error, c);
    if (mapped) return mapped;
    log?.error("unhandled error", { method: c.req.method, route: routeOf(c), status: 500, error, stack: error.stack });
    return apiError(c, 500, "internal_error", "Something went wrong on our side");
  });
  app.route(VOICE_PREFIX, api);
  app.notFound((c) => apiError(c, 404, "not_found", "Route not found"));
  return app;
}

/** Refuse before the first chunk with the usual HTTP error. Cancel the provider both during setup and while playing. */
async function replyStream(
  request: AbortSignal,
  run: (signal: AbortSignal, line: (value: object) => void) => Promise<{ costNanoUsd: number }>,
) {
  const hangUp = new AbortController();
  const signal = AbortSignal.any([request, hangUp.signal]);
  const encoder = new TextEncoder();
  let streamController!: ReadableStreamDefaultController<Uint8Array>;
  let started!: () => void;
  const first = new Promise<void>((resolve) => {
    started = resolve;
  });
  const stream = new ReadableStream<Uint8Array>({
    start: (ctl) => {
      streamController = ctl;
    },
    cancel: () => hangUp.abort(),
  });
  const line = (o: object) => {
    if (signal.aborted) return;
    try {
      streamController.enqueue(encoder.encode(`${JSON.stringify(o)}\n`));
      started();
    } catch {
      hangUp.abort();
    }
  };
  const reply = run(signal, line);
  await Promise.race([first, reply]);
  void reply
    .then(
      ({ costNanoUsd }) => line({ done: true, costNanoUsd }),
      () => line({ error: "reply_failed" }),
    )
    .finally(() => {
      try {
        streamController.close();
      } catch {}
    });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}
