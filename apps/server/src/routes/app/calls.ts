import {
  CALL_AUDIO_KEYS,
  CALL_AUDIO_MODES,
  CALL_AUDIO_PROVIDERS,
  CALL_SAVE_STATES,
  CALL_SPEECH_SPEEDS,
  type CallsEngine,
  ConflictError,
  callActivity,
  callFor,
  callMedia,
  callMediaStep,
  callPresence,
  callSaveStatus,
  callsAvailable,
  callToken,
  callTranscript,
  declineCall,
  ForbiddenError,
  getCall,
  getMembership,
  inviteAgent,
  invitePerson,
  LIVE_MINUTES,
  LIVE_TIMINGS,
  leaveCall,
  liveCalls,
  makeRecapTasks,
  mutePerson,
  NotFoundError,
  notePhoneJoinsCalls,
  quietAgent,
  recordingAvailable,
  removeAgent,
  removePerson,
  requestCallSave,
  requirePermission,
  setCallSpeechSpeed,
  startOrJoinCall,
  startRecording,
  stopRecording,
  voiceConfig,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import {
  CallAgentInvite,
  CallAgentQuiet,
  CallJoin,
  CallJoined,
  CallMedia,
  CallMediaRequest,
  CallMediaResponse,
  CallPersonInvite,
  CallPresence,
  CallRecapCard,
  CallRecording,
  CallRecordingStart,
  CallStart,
  CallsAvailable,
  CallTranscript,
  CallView,
  VoiceWord,
} from "./call-schemas";
import {
  APP_CLIENT_HEADER,
  type AppDeps,
  appVersionOf,
  body,
  createAppRouter,
  errors,
  joinsCalls,
  json,
  MOBILE_CLIENT,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["Calls"];
const Mode = z.enum(CALL_AUDIO_MODES);
const Speed = z.literal(CALL_SPEECH_SPEEDS);
const Provider = z.enum(CALL_AUDIO_PROVIDERS);
const VoiceKey = z.enum(CALL_AUDIO_KEYS);
const Live = z.object({ eagerness: z.enum(LIVE_TIMINGS), minutes: z.literal(LIVE_MINUTES) }).strict();
const Voice = z.string().min(1).max(64);
const Voices = z.object({
  live: Voice.optional(),
  gemini: Voice.optional(),
  openai: Voice.optional(),
  elevenlabs: Voice.optional(),
});
const Revision = z.uuid().nullable();
const AudioView = z
  .object({
    revision: Revision,
    mode: Mode,
    speed: Speed.optional(),
    voices: Voices,
    live: Live.optional(),
    captionCheck: z.boolean().optional(),
    configured: z.array(VoiceKey).max(3),
    agents: z.array(
      z.object({
        agentId: z.uuid(),
        mode: Mode.nullable(),
        voices: Voices,
        speed: Speed.optional(),
        live: Live.optional(),
        captionCheck: z.boolean().optional(),
      }),
    ),
  })
  .openapi("CallAudioSettings");
const AudioChange = z
  .discriminatedUnion("action", [
    z
      .object({
        action: z.literal("key"),
        revision: Revision,
        provider: VoiceKey,
        apiKey: z.string().min(10).max(512).openapi({ writeOnly: true }),
      })
      .strict(),
    z.object({ action: z.literal("remove"), revision: Revision, provider: VoiceKey }).strict(),
    z
      .object({
        action: z.literal("default"),
        revision: Revision,
        mode: Mode,
        voice: Voice.optional(),
        speed: Speed.optional(),
        live: Live.optional(),
        captionCheck: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("agent"),
        revision: Revision,
        agentId: z.uuid(),
        mode: Mode.nullable(),
        voice: Voice.nullable().optional(),
        speed: Speed.nullable().optional(),
        live: Live.nullable().optional(),
        captionCheck: z.boolean().nullable().optional(),
      })
      .strict(),
  ])
  .openapi("CallAudioChange");
const ChannelParams = OrgParams.extend({ channelId: z.uuid() });
const CallParams = OrgParams.extend({ callId: z.uuid() });
const CallSave = z.object({ state: z.enum(CALL_SAVE_STATES), artifactId: z.uuid().optional() }).openapi("CallSave");
const CallAgentParams = CallParams.extend({ agentId: z.uuid() });
// The voice service takes only these in a person's identity (`u:<userId>`).
const CallPersonParams = CallParams.extend({ userId: z.string().regex(/^[A-Za-z0-9_-]{1,62}$/) });
const RecordingParams = CallParams.extend({ recordingId: z.uuid() });
const VoiceParams = OrgParams.extend({ voiceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) });

const STARTS = { limit: 30, windowMs: 60_000 };
const ACTIVITY = { limit: 4, windowMs: 60_000 };
const ACTIONS = { limit: 60, windowMs: 60_000 };
const MEDIA = { limit: 120, windowMs: 60_000 };
const READS = { limit: 120, windowMs: 60_000 };
const RECORDS = { limit: 6, windowMs: 60_000 };
const MEDIA_STEPS = { limit: 20, windowMs: 1000 };
const tooMany = { 429: errorResponse("Too many (`rate_limited`)") };

/**
 * Calls with agents (ADR 0298): the app asks to start or join a conversation's call and gets what its media client
 * needs; the call's changes come over the socket (`call.*`). With no voice service, or a workspace it doesn't serve,
 * every route answers 409 `call.unavailable` and `GET /calls/available` says false.
 */
export function callRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const engine = (): CallsEngine => {
    const calls = deps.extras?.calls;
    if (!calls) throw new ConflictError("Calls can't be started in this workspace now", "call.unavailable");
    return calls;
  };
  // A phone app from before the forwarding unit's call client hears of no calls, and is told to update if it asks.
  const updateFirst = (headers: Headers) => {
    if (!joinsCalls(headers))
      throw new ConflictError("Update the agentes.chat app on this phone to join calls", "app.update_required");
  };
  const allowed = async (key: string, userId: string, limit: { limit: number; windowMs: number }) =>
    (await deps.adapters.rateLimiter.consume(`calls:${key}:${userId}`, limit)).allowed;
  const slow = (c: Parameters<typeof apiError>[0]) => apiError(c, 429, "rate_limited", "Slow down");
  const requireMember = async (userId: string, orgId: string) => {
    if (!(await getMembership(deps.db, userId, orgId)))
      throw new ForbiddenError("You are not a member of this organization");
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/available",
      tags,
      security,
      summary: "Whether calls can be started in this workspace now",
      request: { params: OrgParams },
      responses: { 200: json(CallsAvailable), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      const calls = deps.extras?.calls;
      const none = { available: false, recording: false };
      if (!calls || !joinsCalls(c.req.raw.headers)) return c.json(none, 200);
      // Each app asks this when it opens: a phone updated since it last registered its push rings from now on.
      const version = c.req.header(APP_CLIENT_HEADER) === MOBILE_CLIENT ? appVersionOf(c.req.raw.headers) : null;
      if (version) await notePhoneJoinsCalls(deps.db, user.id, version);
      if (!(await getMembership(deps.db, user.id, orgId))) return c.json(none, 200);
      const available = await callsAvailable(calls, orgId);
      const service = await voiceConfig(calls);
      const audio =
        available && service.audioProfiles === 1 && calls.audio
          ? {
              providers: await calls.audio.enabled(orgId).catch(() => []),
              transcriptionModel: service.transcriptionModel?.slice(0, 100),
              speechModel: service.speechModel?.slice(0, 100),
              ...(service.captionCheck === 1 ? { captionCheck: true } : {}),
              ...(service.liveSessions === 1 && calls.gateway.liveVoice ? { liveSessions: true } : {}),
              ...(service.speechSpeed === 1 ? { speechSpeed: true } : {}),
            }
          : undefined;
      return c.json(
        { available, recording: available && (await recordingAvailable(calls)), ...(audio ? { audio } : {}) },
        200,
      );
    },
  );

  const audioSettings = async (userId: string, orgId: string) => {
    await requirePermission(deps.db, userId, orgId, "administrator");
    const calls = engine();
    if (!calls.audio || !(await callsAvailable(calls, orgId)) || (await voiceConfig(calls)).audioProfiles !== 1)
      throw new NotFoundError();
    return calls.audio;
  };
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/call-audio",
      tags,
      security,
      summary: "Call modes and voices for workspace administrators, without credentials",
      request: { params: OrgParams },
      responses: { 200: json(AudioView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const userId = c.get("user").id;
      if (!(await allowed("audioRead", userId, READS))) return slow(c);
      const settings = await audioSettings(userId, orgId);
      c.header("Cache-Control", "no-store");
      return c.json(await settings.view(orgId, userId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/call-audio",
      tags,
      security,
      summary: "Configure one call provider or voice without changing the chat model",
      request: { params: OrgParams, body: body(AudioChange) },
      responses: { 200: json(AudioView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const userId = c.get("user").id;
      if (!(await allowed("audioWrite", userId, ACTIONS))) return slow(c);
      const settings = await audioSettings(userId, orgId);
      c.header("Cache-Control", "no-store");
      const input = c.req.valid("json");
      if ("mode" in input && input.captionCheck && (await voiceConfig(engine())).captionCheck !== 1)
        throw new NotFoundError();
      if (
        "mode" in input &&
        (input.mode === "live" || input.live) &&
        (!engine().gateway.liveVoice || (await voiceConfig(engine())).liveSessions !== 1)
      )
        throw new NotFoundError();
      if ("speed" in input && (await voiceConfig(engine())).speechSpeed !== 1) throw new NotFoundError();
      return c.json(await settings.change(orgId, userId, input), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/call-audio/preview",
      tags,
      security,
      summary: "Generate a short, billable sample of a preset line using the workspace's saved voice key",
      request: {
        params: OrgParams,
        body: body(
          z
            .object({
              revision: z.uuid(),
              provider: Provider,
              voice: Voice,
              lang: z.enum(["pt", "en", "es"]),
              confirm: z.literal(true),
            })
            .strict(),
        ),
      },
      responses: { 200: json(z.object({ wav: z.string().max(768060) })), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const userId = c.get("user").id;
      if (!(await allowed("audioSample", userId, { limit: 12, windowMs: 60000 }))) return slow(c);
      const settings = await audioSettings(userId, orgId);
      const { gateway } = engine();
      if (!gateway.previewVoice) throw new NotFoundError();
      const { provider, voice, revision, lang } = c.req.valid("json");
      if (provider === "live" && (!gateway.liveVoice || (await voiceConfig(engine())).liveSessions !== 1))
        throw new NotFoundError();
      c.header("Cache-Control", "private, no-store");
      const wav = await gateway.previewVoice(settings, {
        orgId,
        userId,
        profile: { provider, revision },
        voice,
        lang,
        signal: c.req.raw.signal,
      });
      return c.json({ wav }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/call-audio/voices",
      tags,
      security,
      summary: "List voice names and ids from the workspace's ElevenLabs account on demand",
      request: { params: OrgParams, body: body(z.object({ revision: z.uuid() }).strict()) },
      responses: {
        200: json(z.array(z.object({ id: Voice, name: z.string().max(100) })).max(100)),
        ...errors,
        ...tooMany,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const userId = c.get("user").id;
      if (!(await allowed("audioLibrary", userId, { limit: 10, windowMs: 60000 }))) return slow(c);
      const settings = await audioSettings(userId, orgId);
      c.header("Cache-Control", "no-store");
      return c.json(await settings.library(orgId, userId, c.req.valid("json").revision), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/live",
      tags,
      security,
      summary: "The live calls in the conversations the person reads (the sidebar's rosters)",
      request: { params: OrgParams },
      responses: { 200: json(z.array(CallView).max(500)), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      const calls = deps.extras?.calls;
      if (!calls) return c.json([], 200);
      await requireMember(user.id, orgId);
      return c.json(await liveCalls(calls, user.id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/presence",
      tags,
      security,
      summary: 'Who is in a live call now (the members\' "In a call" line), naming only calls the person may see',
      request: { params: OrgParams },
      responses: { 200: json(z.array(CallPresence).max(2000)), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      const calls = deps.extras?.calls;
      if (!calls) return c.json([], 200);
      await requireMember(user.id, orgId);
      return c.json(await callPresence(calls, user.id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/call",
      tags,
      security,
      summary: "Start the conversation's call, or join the one going on",
      description:
        "A new call in a DM rings the other people in it (`call.ringing` on their topic) and invites the DM's agent. " +
        "`join` is what the media client connects with; ask `POST /calls/{callId}/token` for a fresh one. " +
        "409 `app.update_required` (here and there): a phone app too old to join calls, which `GET /calls/available` " +
        "tells none.",
      request: { params: ChannelParams, body: body(CallStart) },
      responses: { 200: json(CallJoined), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("start", user.id, STARTS))) return slow(c);
      updateFirst(c.req.raw.headers);
      const out = await startOrJoinCall(engine(), user.id, orgId, channelId);
      deps.wakeWorkers?.();
      return c.json(out, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/{callId}",
      tags,
      security,
      summary: "A call, for someone who reads its conversation",
      request: { params: CallParams },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      return c.json(await getCall(engine(), user.id, orgId, callId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/token",
      tags,
      security,
      summary: "A fresh join for the call: to rejoin, or before the last one expires",
      request: { params: CallParams },
      responses: { 200: json(CallJoin), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("start", user.id, STARTS))) return slow(c);
      updateFirst(c.req.raw.headers);
      return c.json(await callToken(engine(), user.id, orgId, callId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/media/steps",
      tags,
      security,
      summary: "One step of this device's media session in an `sfu` call",
      description:
        "Only for someone in the call. Each device runs its steps one at a time: `open` (a session, with the first " +
        "tracks), `publish` / `unpublish`, `subscribe` (answers an offer the device answers with `answer`), " +
        "`unsubscribe`, `layer`, `state` (what is on, every 10 s too: it keeps the device in the call), `close`. " +
        "409 `call.media_gone`: open a new session (with `sessionId`, the one it replaces). 409 `call.media_busy`: a " +
        "step of this session is still running. 409 `call.media_replaced`: this person's newer device took the call, " +
        "so this one stops. 409 `call.media_full`: the call can't take more people.",
      request: { params: CallParams, body: body(CallMediaRequest) },
      responses: { 200: json(CallMediaResponse), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("media-steps", user.id, MEDIA_STEPS))) return slow(c);
      return c.json(await callMediaStep(engine(), user.id, orgId, callId, c.req.valid("json")), 200);
    },
  );

  for (const [action, run, limit, summary] of [
    ["leave", leaveCall, ACTIONS, "Leave the call (it ends with its last person)"],
    ["decline", declineCall, ACTIONS, "Decline a call that rings you"],
    ["activity", callActivity, ACTIVITY, "Say you're still there: you spoke, or pressed Stay"],
  ] as const) {
    app.openapi(
      createRoute({
        method: "post",
        path: `/organizations/{orgId}/calls/{callId}/${action}`,
        tags,
        security,
        summary,
        request: { params: CallParams },
        responses: { ...noContent, ...errors, ...tooMany },
      }),
      async (c) => {
        const { orgId, callId } = c.req.valid("param");
        const user = c.get("user");
        if (!(await allowed(action, user.id, limit))) return slow(c);
        await run(engine(), user.id, orgId, callId);
        deps.wakeWorkers?.();
        return c.body(null, 204);
      },
    );
  }

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/media",
      tags,
      security,
      summary: "Say what your microphone, camera and screen do now in the call",
      description: "The sidebar shows it to people outside the call. Sent by the device on each change.",
      request: { params: CallParams, body: body(CallMedia) },
      responses: { ...noContent, ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("media", user.id, MEDIA))) return slow(c);
      await callMedia(engine(), user.id, orgId, callId, c.req.valid("json"));
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/agents",
      tags,
      security,
      summary: "Bring an agent into the call",
      description:
        "The same rules as talking to the agent here. An agent that isn't in the channel is added only for someone who " +
        "may place it there (else 403 `call.agent_not_member`). It may answer `joining`: it joins in a moment.",
      request: { params: CallParams, body: body(CallAgentInvite) },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const { agentId } = c.req.valid("json");
      const user = c.get("user");
      if (!(await allowed("agents", user.id, ACTIONS))) return slow(c);
      return c.json(await inviteAgent(engine(), user.id, orgId, callId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/people",
      tags,
      security,
      summary: "Ring a person into the call",
      description:
        "It rings on every device of theirs, like a DM's call (`call.ringing` on their topic, a push to their phones). " +
        "In a DM, only its own people. In a channel, who may post there; someone who isn't in it is added first, " +
        "only by someone who may add members (else 403 `call.person_not_member`).",
      request: { params: CallParams, body: body(CallPersonInvite) },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const { userId } = c.req.valid("json");
      const user = c.get("user");
      if (!(await allowed("people", user.id, ACTIONS))) return slow(c);
      const out = await invitePerson(engine(), user.id, orgId, callId, userId);
      deps.wakeWorkers?.();
      return c.json(out, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/calls/{callId}/agents/{agentId}",
      tags,
      security,
      summary: "Take an agent out of the call",
      request: { params: CallAgentParams },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, agentId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("agents", user.id, ACTIONS))) return slow(c);
      return c.json(await removeAgent(engine(), user.id, orgId, callId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/agents/{agentId}/speed",
      tags,
      security,
      summary: "Set one agent's speech speed for everyone in this live call only",
      request: { params: CallAgentParams, body: body(z.object({ speed: Speed, revision: z.uuid() }).strict()) },
      responses: { ...noContent, ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, agentId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("speed", user.id, ACTIONS))) return slow(c);
      await setCallSpeechSpeed(engine(), user.id, orgId, callId, agentId, c.req.valid("json"));
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/agents/{agentId}/quiet",
      tags,
      security,
      summary: "Stop an agent speaking in the call, or let it speak again",
      description: "Quiet, it still listens and answers in the chat. The same people who may take it out may quiet it.",
      request: { params: CallAgentParams, body: body(CallAgentQuiet) },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, agentId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("agents", user.id, ACTIONS))) return slow(c);
      const { quiet } = c.req.valid("json");
      return c.json(await quietAgent(engine(), user.id, orgId, callId, agentId, quiet), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/calls/{callId}/people/{userId}",
      tags,
      security,
      summary: "Take a person out of the call (owners and admins)",
      request: { params: CallPersonParams },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, userId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("people", user.id, ACTIONS))) return slow(c);
      return c.json(await removePerson(engine(), user.id, orgId, callId, userId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/people/{userId}/mute",
      tags,
      security,
      summary: "Turn off a person's microphone for everyone (owners and admins)",
      description: "They turn it back on themselves.",
      request: { params: CallPersonParams },
      responses: { 200: json(CallView), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, userId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("people", user.id, ACTIONS))) return slow(c);
      return c.json(await mutePerson(engine(), user.id, orgId, callId, userId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/recordings",
      tags,
      security,
      summary: "Record the call: everyone in it is told, and the video is saved in its conversation",
      description:
        "Answers `starting`; `call.recording` (`started`) on each person's topic says filming began. Only someone in the " +
        "call whose role holds `record_calls` (else 403 `call.not_in`, `recording.forbidden`). 409 `recording.already` " +
        "(`params.recordingId`: the one running), `recording.busy`, `recording.off`, `recording.storage_unsupported`, " +
        "`recording.storage_full`.",
      request: { params: CallParams, body: body(CallRecordingStart) },
      responses: { 202: json(CallRecording), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("record", user.id, RECORDS))) return slow(c);
      const recording = await startRecording(engine(), user.id, orgId, callId, c.req.valid("json"));
      deps.wakeWorkers?.();
      return c.json(recording, 202);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/calls/{callId}/recordings/{recordingId}",
      tags,
      security,
      summary: "Stop recording the call (safe twice); the video is saved in its conversation",
      request: { params: RecordingParams },
      responses: { 200: json(CallRecording), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId, recordingId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("record", user.id, RECORDS))) return slow(c);
      const recording = await stopRecording(engine(), user.id, orgId, callId, recordingId);
      deps.wakeWorkers?.();
      return c.json(recording, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/{callId}/transcript",
      tags,
      security,
      summary: "What was said in the call, for someone who reads its conversation",
      request: { params: CallParams },
      responses: { 200: json(CallTranscript), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      await callFor(deps, user.id, orgId, callId);
      return c.json({ items: await callTranscript(deps.db, orgId, callId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/calls/{callId}/save",
      tags,
      security,
      summary: "Whether this participant can keep the notes, and where their private copy is",
      request: { params: CallParams },
      responses: { 200: json(CallSave), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const userId = c.get("user").id;
      if (!(await allowed("saveRead", userId, READS))) return slow(c);
      return c.json(await callSaveStatus(deps.db, orgId, callId, userId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/save",
      tags,
      security,
      summary: "Keep the finished call's recap and transcript in this participant's private Drive, once",
      request: { params: CallParams },
      responses: { 200: json(CallSave), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const userId = c.get("user").id;
      if (!(await allowed("save", userId, ACTIONS))) return slow(c);
      const result = await requestCallSave(deps.db, orgId, callId, userId);
      if (result.state === "queued") deps.extras?.calls?.wake?.();
      return c.json(result, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/calls/{callId}/recap/tasks",
      tags,
      security,
      summary: "Make a task of each action item on the call's recap (once)",
      description: "A second press, from any device, gets the card the first one made.",
      request: { params: CallParams },
      responses: { 200: json(CallRecapCard), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("tasks", user.id, ACTIONS))) return slow(c);
      return c.json(await makeRecapTasks({ db: deps.db, pubsub: deps.adapters.pubsub }, user.id, orgId, callId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/voices",
      tags,
      security,
      summary: "The voices an agent can have in calls",
      request: { params: OrgParams },
      responses: { 200: json(z.array(VoiceWord).max(200)), ...errors, ...tooMany },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      await requireMember(user.id, orgId);
      return c.json(await engine().voice.voices(orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/voices/{voiceId}/preview",
      tags,
      security,
      summary: "A short sample of a voice",
      request: { params: VoiceParams, query: z.object({ lang: z.enum(["en", "pt", "es"]).default("en") }) },
      responses: {
        200: { description: "The sample", content: { "audio/mpeg": { schema: z.any() } } },
        ...errors,
        ...tooMany,
      },
    }),
    async (c) => {
      const { orgId, voiceId } = c.req.valid("param");
      const { lang } = c.req.valid("query");
      const user = c.get("user");
      if (!(await allowed("read", user.id, READS))) return slow(c);
      await requireMember(user.id, orgId);
      const sample = await engine().voice.preview(orgId, voiceId, lang);
      if (!sample) throw new NotFoundError("No such voice", "call.voice_not_found");
      return new Response(sample.body, {
        headers: { "content-type": sample.contentType, "cache-control": "private, max-age=86400" },
      }) as never;
    },
  );

  return app;
}
