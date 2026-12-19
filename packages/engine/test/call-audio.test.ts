import { afterAll, beforeAll, expect, test } from "bun:test";
import { createFakeVoiceService, noPlatformCredentials } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  applyVoiceEvents,
  type CallsEngine,
  callMedia,
  createCallAudioSettings,
  createModelGateway,
  endCall,
  forgetVoiceConfig,
  inviteAgent,
  prepareVoiceAudio,
  startOrJoinCall,
  voiceAudio,
  voiceContext,
  voiceLive,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeAll(async () => {
  f = await setup();
});
afterAll(async () => {
  forgetVoiceConfig();
  await f.close();
});

test("speed follows the workspace or an agent independently, including legacy edits and an explicit reset", async () => {
  const fixture = await setup();
  try {
    const audio = createCallAudioSettings(fixture.db, [fixture.keyWrapper]);
    const org = fixture.org.id,
      admin = fixture.owner.id,
      agentId = fixture.agent.id;
    const initial = await audio.view(org, admin);
    expect(await audio.playback(org, agentId)).toEqual({ audio: undefined, speed: 1 });
    const base = { action: "default", mode: "standard" } as const;
    const single = { action: "agent", agentId, mode: null } as const;
    const saved = await audio.change(org, admin, { ...base, revision: initial.revision, speed: 1.2 });
    expect(await audio.playback(org, agentId)).toEqual({ audio: undefined, speed: 1.2 });
    const faster = await audio.change(org, admin, { ...single, speed: 1.5, revision: saved.revision });
    expect(await audio.playback(org, agentId)).toEqual({ audio: undefined, speed: 1.5 });
    expect((await audio.playback(org, crypto.randomUUID())).speed).toBe(1.2);
    await expect(audio.change(org, admin, { ...single, speed: 1, revision: saved.revision })).rejects.toMatchObject({
      code: "call_audio_stale",
    });
    const older = await audio.change(org, admin, { ...single, mode: "standard", revision: faster.revision });
    expect(older.agents).toMatchObject([{ agentId, mode: "standard", speed: 1.5 }]);
    const slower = await audio.change(org, admin, { ...base, revision: older.revision, speed: 0.9 });
    const follow = await audio.change(org, admin, { ...single, speed: null, revision: slower.revision });
    expect(follow.agents).toEqual([]);
    expect((await audio.playback(org, agentId)).speed).toBe(0.9);
    const linked = await audio.change(org, admin, {
      action: "key",
      provider: "openai",
      apiKey: "synthetic-key-no-network",
      revision: follow.revision,
    });
    const live = await audio.change(org, admin, { ...base, mode: "openai", voice: "marin", revision: linked.revision });
    const personal = await audio.change(org, admin, { ...single, voice: "cedar", revision: live.revision });
    const unchanged = await audio.change(org, admin, { ...single, speed: 1.1, revision: personal.revision });
    expect(unchanged.agents).toMatchObject([{ agentId, mode: null, voices: { openai: "cedar" }, speed: 1.1 }]);
    expect((await audio.playback(org, agentId)).audio?.provider).toBe("openai");
  } finally {
    await fixture.close();
  }
});

test("workspace settings are sealed, admin only, never activated by saving a key, and edited against one revision", async () => {
  const audio = createCallAudioSettings(f.db, [f.keyWrapper]);
  const org = f.org.id,
    admin = f.owner.id,
    agentId = f.agent.id;
  const guest = await addMember(f.db, org, "member", "listener");
  const secret = "synthetic-key-no-network";
  const key = { action: "key", provider: "gemini", apiKey: secret, revision: null } as const;
  await expect(audio.view(org, guest.id)).rejects.toMatchObject({ name: "ForbiddenError" });
  await expect(audio.change(org, guest.id, key)).rejects.toMatchObject({ name: "ForbiddenError" });
  expect(await audio.profile(org, agentId)).toBeUndefined();
  expect(await audio.view(org, admin)).toMatchObject({ mode: "standard", configured: [], agents: [], revision: null });
  await expect(audio.change(org, admin, { action: "default", mode: "openai", revision: null })).rejects.toMatchObject({
    code: "call_audio_incomplete",
  });
  const v = await audio.change(org, admin, key);
  expect(v).toMatchObject({ mode: "standard", configured: ["gemini"] });
  expect(await audio.enabled(org)).toEqual([]);
  const previews: string[] = [];
  const sampler = createModelGateway({
    db: f.db,
    platformCredentials: noPlatformCredentials,
    providers: {},
    keyWrappers: [f.keyWrapper],
    voiceSample: async (request, usage) => {
      expect(request.apiKey).toBe(secret);
      previews.push(request.voice);
      usage({ costNanoUsd: 1200, inputTokens: 4, outputTokens: 10 });
      return "test";
    },
  });
  if (!v.revision) throw new Error("missing");
  const preview = {
    orgId: org,
    userId: admin,
    profile: { provider: "gemini" as const, revision: v.revision },
    voice: "Kore",
    lang: "pt" as const,
  };
  await expect(sampler.previewVoice(audio, { ...preview, userId: guest.id })).rejects.toMatchObject({
    name: "ForbiddenError",
  });
  await expect(
    sampler.previewVoice(audio, { ...preview, profile: { ...preview.profile, revision: crypto.randomUUID() } }),
  ).rejects.toMatchObject({ code: "call_audio_stale" });
  await expect(sampler.previewVoice(audio, { ...preview, voice: "invalid" })).rejects.toMatchObject({
    code: "call_audio_incomplete",
  });
  expect(previews).toEqual([]);
  expect(await sampler.previewVoice(audio, preview)).toBe("test");
  expect(previews).toEqual(["Kore"]);
  expect(await audio.view(org, admin)).toEqual(v);
  expect(
    await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.model, "gemini-live-1")),
  ).toMatchObject([{ agentId: null, kind: "voice", provider: "gemini", costNanoUsd: 1200, billedTo: "org" }]);
  expect(JSON.stringify(v)).not.toContain(secret);
  expect(JSON.stringify(await f.db.select().from(schema.callAudioSettings))).not.toContain(secret);
  await expect(audio.change(org, admin, key)).rejects.toMatchObject({ code: "call_audio_stale" });
  await expect(
    audio.change(org, admin, { action: "default", mode: "gemini", voice: "marin", revision: v.revision }),
  ).rejects.toMatchObject({ code: "call_audio_incomplete" });
  await expect(
    audio.change(org, admin, { action: "agent", agentId: crypto.randomUUID(), mode: "gemini", revision: v.revision }),
  ).rejects.toThrow();
  const different = await audio.change(org, admin, {
    action: "agent",
    agentId,
    mode: "gemini",
    voice: "Puck",
    revision: v.revision,
  });
  const profile = await audio.profile(org, agentId);
  if (!profile) throw new Error("missing");
  expect(profile.provider).toBe("gemini");
  expect(await audio.resolve(org, agentId, profile)).toEqual({ apiKey: secret, voice: "Puck" });
  expect(await audio.profile(org, crypto.randomUUID())).toBeUndefined();
  await expect(audio.resolve(org, crypto.randomUUID(), profile)).rejects.toMatchObject({ code: "call_audio_stale" });
  await expect(audio.resolve(crypto.randomUUID(), agentId, profile)).rejects.toMatchObject({
    code: "call_audio_stale",
  });
  const replace = await audio.change(org, admin, {
    ...key,
    apiKey: "another-synthetic-key",
    revision: different.revision,
  });
  expect(replace.agents[0]?.mode).toBe("standard");
  await expect(audio.resolve(org, agentId, profile)).rejects.toMatchObject({ code: "call_audio_stale" });
  const cleared = await audio.change(org, admin, { action: "agent", agentId, mode: null, revision: replace.revision });
  expect(cleared.mode).toBe("standard");
  expect(cleared.agents).toEqual([]);
  expect(await audio.profile(org, agentId)).toBeUndefined();
});

test("audio requires the exact live speaker, shared screen, compatible service and agent. Revocation interrupts only the matching provider", async () => {
  const audio = createCallAudioSettings(f.db, [f.keyWrapper]);
  const org = f.org.id,
    admin = f.owner.id,
    agentId = f.agent.id;
  let v = await audio.view(org, admin);
  for (const provider of ["openai", "elevenlabs"] as const)
    v = await audio.change(org, admin, {
      action: "key",
      provider,
      apiKey: `test-${provider}-secret`,
      revision: v.revision,
    });
  v = await audio.change(org, admin, { action: "default", mode: "openai", voice: "cedar", revision: v.revision });
  v = await audio.change(org, admin, {
    action: "agent",
    agentId,
    mode: "openai",
    voice: null,
    speed: 1.3,
    revision: v.revision,
  });
  const voice = createFakeVoiceService({ audioProfiles: 1, speechSpeed: 1 });
  voice.setAgentAnswer({ state: "joined" });
  let starts = 0;
  let blocked = false;
  const pending = Promise.withResolvers<void>();
  const prepared: string[] = [];
  const gateway = createModelGateway({
    callConnections: {
      prepare: async (scope) => {
        prepared.push(scope);
      },
      forTurn: (scope) => {
        expect(scope).toBe(prepared[0] ?? "");
        return {
          socket: () => {
            throw new Error("network disabled");
          },
          fetch: () => {
            throw new Error("network disabled");
          },
        };
      },
    },
    db: f.db,
    platformCredentials: noPlatformCredentials,
    providers: {},
    keyWrappers: [f.keyWrapper],
    callAudio: async (req, sink) => {
      starts++;
      expect(req.voice).toBe("cedar");
      expect(req.apiKey).toBe("test-openai-secret");
      if (req.provider !== "openai") throw new Error("wrong agent");
      if (blocked) {
        pending.resolve();
        await new Promise<void>((_, reject) =>
          req.signal?.addEventListener("abort", () => reject(new Error("revoked")), { once: true }),
        );
      }
      expect(req.pcm16).toHaveLength(4000);
      sink.usage({ costNanoUsd: 1100, inputTokens: 1, outputTokens: 2 });
      sink.chunk({ pcm: "AQI=" });
    },
  });
  const calls: CallsEngine = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway,
    audio,
    replyModel: async () => null,
    recapModel: async () => null,
  };
  const { call } = await startOrJoinCall(calls, admin, org, f.general.id);
  const callId = call.id;
  try {
    await inviteAgent(calls, admin, org, callId, agentId);
    const { audio: profile, speechSpeed } = await voiceContext(calls, callId, agentId);
    expect(speechSpeed).toBe(1.3);
    expect(profile?.provider).toBe("openai");
    if (!profile) throw new Error("missing");
    const speaker = `u:${admin}`;
    const turn = {
      callId,
      agentId,
      profile,
      speaker,
      audio: Buffer.alloc(4000).toString("base64"),
      messages: [],
      system: "Be concise",
    };
    const screen = { speaker, mediaType: "image/jpeg" as const, data: "AQID" };
    const ignore = () => {};
    await expect(
      audio.change(org, admin, { action: "default", mode: "standard", revision: v.revision }),
    ).rejects.toMatchObject({ code: "call_audio_busy" });
    await expect(voiceAudio(calls, turn, ignore)).rejects.toMatchObject({ code: "call.speaker" });
    await expect(prepareVoiceAudio(calls, turn)).rejects.toMatchObject({ code: "call.speaker" });
    expect(prepared).toEqual([]);
    await applyVoiceEvents(calls, [
      {
        id: crypto.randomUUID(),
        type: "participant",
        identity: speaker,
        callId,
        joined: true,
        at: new Date().toISOString(),
      },
    ]);
    await callMedia(calls, admin, org, callId, { micOn: true, cameraOn: false, screenOn: false });
    await expect(voiceAudio(calls, { ...turn, screen }, ignore)).rejects.toMatchObject({ code: "call.speaker" });
    await prepareVoiceAudio(calls, turn);
    expect(prepared).toHaveLength(1);
    expect(JSON.parse(prepared[0] ?? "")).toEqual([org, callId, agentId, speaker, "openai", profile.revision]);
    await callMedia(calls, admin, org, callId, { micOn: true, cameraOn: false, screenOn: true });
    await expect(
      voiceAudio(calls, { ...turn, screen: { ...screen, speaker: "u:wrong" } }, ignore),
    ).rejects.toMatchObject({ code: "call.speaker" });
    await expect(
      voiceAudio(calls, { ...turn, profile: { ...profile, provider: "gemini" } }, ignore),
    ).rejects.toMatchObject({ code: "call_audio_stale" });
    await expect(voiceAudio(calls, { profile, callId, agentId, text: "invalid" }, ignore)).rejects.toThrow();
    expect(starts).toBe(0);
    const chunks: unknown[] = [];
    await voiceAudio(calls, { ...turn, screen }, (c) => chunks.push(c));
    expect(chunks).toEqual([{ pcm: "AQI=" }]);
    const usage = await f.db
      .select()
      .from(schema.usageRecords)
      .where(eq(schema.usageRecords.model, "gpt-realtime-2.1"));
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ agentId, billedTo: "org", kind: "voice", provider: "openai", costNanoUsd: 1100 });
    v = await audio.change(org, admin, { action: "remove", provider: "elevenlabs", revision: v.revision });
    expect(await audio.profile(org, agentId)).toEqual(profile);
    blocked = true;
    const playback = voiceAudio(calls, turn, ignore).catch((e: Error) => e.message);
    await pending.promise;
    await expect(voiceAudio(calls, turn, ignore)).rejects.toMatchObject({ code: "call.busy" });
    await audio.change(org, admin, { action: "remove", provider: "openai", revision: v.revision });
    expect(await playback).toBe("revoked");
    await expect(voiceAudio(calls, turn, ignore)).rejects.toMatchObject({ code: "call_audio_stale" });
    await expect(prepareVoiceAudio(calls, turn)).rejects.toMatchObject({ code: "call_audio_stale" });
    expect(prepared).toHaveLength(1);
    expect(starts).toBe(2);
  } finally {
    await endCall(calls, callId, "empty");
  }
});

test("two people in one channel can address different live models without sharing connections, screens or revocations", async () => {
  const org = f.org.id,
    admin = f.owner.id;
  const member = await addMember(f.db, org, "member", "Guest");
  const [agent] = await f.db
    .insert(schema.agents)
    .values({
      orgId: org,
      name: "Second speaker",
      handle: "second-speaker",
      model: "small-model",
    })
    .returning();
  if (!agent) throw new Error("missing agent");
  await f.db
    .insert(schema.channelMembers)
    .values([
      { orgId: org, channelId: f.general.id, userId: member.id },
      { orgId: org, channelId: f.general.id, agentId: agent.id },
    ])
    .onConflictDoNothing();
  const audio = createCallAudioSettings(f.db, [f.keyWrapper]);
  let v = await audio.view(org, admin);
  for (const provider of ["openai", "gemini"] as const) {
    v = await audio.change(org, admin, {
      action: "key",
      provider,
      apiKey: `sample-${provider}-no-network`,
      revision: v.revision,
    });
  }
  v = await audio.change(org, admin, { action: "default", mode: "openai", voice: "marin", revision: v.revision });
  v = await audio.change(org, admin, { action: "agent", agentId: f.agent.id, mode: null, revision: v.revision });
  v = await audio.change(org, admin, {
    action: "agent",
    agentId: agent.id,
    mode: "gemini",
    voice: "Kore",
    revision: v.revision,
  });
  const voice = createFakeVoiceService({ audioProfiles: 1 });
  voice.setAgentAnswer({ state: "joined" });
  const opened: string[] = [],
    used: string[] = [],
    heard: string[] = [];
  const gateway = createModelGateway({
    db: f.db,
    platformCredentials: noPlatformCredentials,
    providers: {},
    keyWrappers: [f.keyWrapper],
    callConnections: {
      prepare: async (scope) => {
        opened.push(scope);
      },
      forTurn: (scope) => {
        used.push(scope);
        return {
          socket: () => {
            throw new Error("no network");
          },
          fetch: () => {
            throw new Error("no network");
          },
        };
      },
    },
    callAudio: async (req, sink) => {
      if (req.provider === "elevenlabs") throw new Error("wrong profile");
      expect(req.apiKey).toBe(`sample-${req.provider}-no-network`);
      expect(req.history?.[0]?.content).toBe("Previous question");
      heard.push(`${req.provider}/${req.voice}/${req.screen?.data ?? "no picture"}`);
      sink.chunk({ pcm: "AAA=" });
    },
  });
  const calls: CallsEngine = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway,
    audio,
    replyModel: async () => null,
    recapModel: async () => null,
  };
  const { call } = await startOrJoinCall(calls, admin, org, f.general.id);
  const callId = call.id;
  try {
    expect((await startOrJoinCall(calls, member.id, org, f.general.id)).call.id).toBe(callId);
    for (const who of [admin, member.id]) {
      await applyVoiceEvents(calls, [
        {
          id: crypto.randomUUID(),
          type: "participant",
          identity: `u:${who}`,
          callId,
          joined: true,
          at: new Date().toISOString(),
        },
      ]);
      await callMedia(calls, who, org, callId, { micOn: true, cameraOn: false, screenOn: who === admin });
    }
    const turn = async (agentId: string, speaker: string) => {
      await inviteAgent(calls, admin, org, callId, agentId);
      const { audio: profile } = await voiceContext(calls, callId, agentId);
      if (!profile) throw new Error("missing profile");
      return {
        callId,
        agentId,
        profile,
        speaker: `u:${speaker}`,
        system: "Brief reply",
        audio: Buffer.alloc(6400).toString("base64"),
        messages: [{ role: "user" as const, content: "Previous question" }],
      };
    };
    const first = await turn(f.agent.id, admin),
      second = await turn(agent.id, member.id);
    const screen = { speaker: first.speaker, mediaType: "image/jpeg" as const, data: "AQID" };
    const ignore = () => {};
    await prepareVoiceAudio(calls, first);
    await prepareVoiceAudio(calls, second);
    expect(new Set(opened).size).toBe(2);
    await expect(voiceAudio(calls, { ...second, screen }, ignore)).rejects.toMatchObject({ code: "call.speaker" });
    await expect(voiceAudio(calls, { ...second, profile: first.profile }, ignore)).rejects.toMatchObject({
      code: "call_audio_stale",
    });
    await voiceAudio(calls, { ...first, screen }, ignore);
    await voiceAudio(calls, second, ignore);
    expect(used).toEqual(opened);
    await callMedia(calls, member.id, org, callId, { micOn: false, cameraOn: false, screenOn: false });
    await expect(voiceAudio(calls, second, ignore)).rejects.toMatchObject({ code: "call.speaker" });
    await audio.change(org, admin, { action: "remove", provider: "openai", revision: v.revision });
    await expect(voiceAudio(calls, first, ignore)).rejects.toMatchObject({ code: "call_audio_stale" });
    await voiceAudio(calls, { ...second, speaker: first.speaker }, ignore);
    expect(used[2]).not.toBe(used[1]);
    expect(heard).toEqual(["openai/marin/AQID", "gemini/Kore/no picture", "gemini/Kore/no picture"]);
  } finally {
    await endCall(calls, callId, "empty");
  }
});

test("Live keeps the key at the gateway, forbids a channel hot mic and holds the floor until cancellation or key removal", async () => {
  const org = f.org.id,
    admin = f.owner.id,
    agentId = f.agent.id;
  const audio = createCallAudioSettings(f.db, [f.keyWrapper]);
  let v = await audio.view(org, admin);
  const change = async (update: Parameters<typeof audio.change>[2]) => {
    v = await audio.change(org, admin, update);
  };
  await change({ action: "key", provider: "openai", apiKey: "local-call-test-key", revision: v.revision });
  const prefs = { eagerness: "low", minutes: 5 } as const;
  await change({ action: "default", mode: "live", voice: "bossa", live: prefs, revision: v.revision });
  await change({
    action: "agent",
    mode: "live",
    voice: "tempo",
    agentId,
    live: { ...prefs, eagerness: "high" },
    revision: v.revision,
  });
  expect([...v.configured].map(String)).not.toContain("live");
  expect(v.configured).toContain("openai");
  expect(JSON.stringify(v)).not.toContain("local-call-test-key");
  expect(await audio.enabled(org)).toContain("live");
  expect(await audio.previewKey(org, admin, { provider: "live", revision: v.revision as string }, "bossa")).toBe(
    "local-call-test-key",
  );
  const voice = createFakeVoiceService({ audioProfiles: 1, liveSessions: 1 });
  voice.setAgentAnswer({ state: "joined" });
  let instruction = "";
  let sessions = 0,
    closed = 0;
  const gateway = createModelGateway({
    db: f.db,
    platformCredentials: noPlatformCredentials,
    providers: {},
    keyWrappers: [f.keyWrapper],
    openLive: async (req) => {
      expect(req).toMatchObject({ voice: "tempo", eagerness: "high", apiKey: "local-call-test-key", group: true });
      instruction = req.instructions;
      sessions++;
      return {
        sdp: "answer",
        close: async () => {
          closed++;
        },
      };
    },
  });
  const calls: CallsEngine = {
    db: f.db,
    pubsub: f.pubsub,
    voice,
    gateway,
    audio,
    replyModel: async () => null,
    recapModel: async () => null,
  };
  const { call } = await startOrJoinCall(calls, admin, org, f.general.id);
  const callId = call.id;
  try {
    await inviteAgent(calls, admin, org, callId, agentId);
    const { audio: profile } = await voiceContext(calls, callId, agentId);
    if (!profile) throw new Error("No voice");
    expect(profile.provider).toBe("live");
    const speaker = `u:${admin}`;
    const c = new AbortController();
    const offer = {
      callId,
      agentId,
      speaker,
      profile,
      signal: c.signal,
      system: "Brief",
      messages: [],
      group: true,
      sdp: "offer",
    };
    const ignore = () => {};
    await expect(voiceLive(calls, offer, ignore)).rejects.toMatchObject({ code: "call.speaker" });
    await applyVoiceEvents(calls, [
      {
        id: crypto.randomUUID(),
        type: "participant",
        identity: speaker,
        callId,
        joined: true,
        at: new Date().toISOString(),
      },
    ]);
    await callMedia(calls, admin, org, callId, { micOn: true, cameraOn: true, screenOn: false });
    await expect(voiceLive(calls, { ...offer, group: false }, ignore)).rejects.toMatchObject({ code: "call.speaker" });
    await expect(voiceLive(calls, { ...offer, speaker: `a:${agentId}` }, ignore)).rejects.toMatchObject({
      code: "call.speaker",
    });
    await expect(
      voiceLive(calls, { ...offer, profile: { ...profile, revision: crypto.randomUUID() } }, ignore),
    ).rejects.toMatchObject({ code: "call_audio_stale" });
    expect(sessions).toBe(0);
    const ready = Promise.withResolvers<object>();
    const stream = voiceLive(calls, offer, ready.resolve);
    expect(await ready.promise).toEqual({ sdp: "answer", camera: true, screen: false, seconds: 300 });
    await expect(voiceLive(calls, offer, ignore)).rejects.toMatchObject({ code: "call.busy" });
    await expect(
      voiceAudio(calls, { ...offer, audio: Buffer.alloc(4800).toString("base64") }, ignore),
    ).rejects.toMatchObject({ code: "call.busy" });
    c.abort();
    await stream;
    expect(closed).toBe(1);
    const second = Promise.withResolvers<object>();
    const another = voiceLive(calls, { ...offer, signal: new AbortController().signal }, second.resolve);
    await second.promise;
    await change({ action: "remove", provider: "openai", revision: v.revision });
    await another;
    expect(closed).toBe(2);
    expect(instruction).not.toContain("crie uma tarefa");
    expect(instruction).toContain("Never announce a handoff");
    expect(v.mode).toBe("standard");
    expect(await audio.profile(org, agentId)).toBeUndefined();
    await expect(voiceLive(calls, { ...offer, signal: new AbortController().signal }, ignore)).rejects.toMatchObject({
      code: "call_audio_stale",
    });
    expect(sessions).toBe(2);
  } finally {
    await endCall(calls, callId, "empty");
  }
});

test("only an opted-in Realtime profile checks one short human caption while speaking, and a replaced key resets consent", async () => {
  const org = f.org.id,
    admin = f.owner.id,
    agentId = f.agent.id;
  const audio = createCallAudioSettings(f.db, [f.keyWrapper]);
  let v = await audio.view(org, admin);
  const change = async (input: Parameters<typeof audio.change>[2]) => {
    v = await audio.change(org, admin, input);
  };
  await change({ action: "key", provider: "openai", apiKey: "demo-caption-check", revision: v.revision });
  await change({ action: "default", mode: "openai", voice: "marin", revision: v.revision });
  await change({ action: "agent", agentId, mode: null, voice: null, revision: v.revision });
  expect((await audio.playback(org, agentId)).captionCheck).toBeUndefined();
  const heard: string[] = [];
  let checks = 0,
    spoken = 0;
  const gateway = createModelGateway({
    db: f.db,
    platformCredentials: noPlatformCredentials,
    providers: {},
    keyWrappers: [f.keyWrapper],
    callAudio: async (_req, sink) => {
      spoken++;
      sink.chunk({ pcm: "AAA=" });
    },
    transcribeCaption: async (key, data) => {
      expect(key).toBe("demo-caption-check");
      expect(data.byteLength).toBe(32_000);
      checks++;
      if (checks === 2) throw new Error("timeout");
      return { text: "Me diz.", costNanoUsd: 75000 };
    },
  });
  const turn = async (bytes = 32000, request = true) => {
    const profile = await audio.profile(org, agentId);
    if (!profile) throw new Error("unexpected standard mode");
    return gateway.streamVoice(
      audio,
      {
        orgId: org,
        agentId,
        callId: crypto.randomUUID(),
        profile,
        speaker: `u:${admin}`,
        ...(request ? { heard: (text: string) => heard.push(text) } : {}),
      },
      { instructions: "demo", history: [], pcm16: Buffer.alloc(bytes) },
      () => {},
    );
  };
  await turn();
  await change({ action: "default", mode: "openai", captionCheck: true, revision: v.revision });
  expect((await audio.playback(org, agentId)).captionCheck).toBe(true);
  await turn(160002);
  await turn(32000, false);
  expect(checks).toBe(0);
  expect(await turn()).toEqual({ costNanoUsd: 75000 });
  expect(await turn()).toEqual({ costNanoUsd: 0 });
  expect(heard).toEqual(["Me diz."]);
  await change({ action: "agent", agentId, mode: "openai", captionCheck: false, revision: v.revision });
  await turn();
  expect(checks).toBe(2);
  expect(spoken).toBe(6);
  expect(
    await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.model, "gpt-transcribe")),
  ).toMatchObject([{ agentId, kind: "voice", provider: "openai", costNanoUsd: 75000 }]);
  await change({ action: "agent", agentId, mode: null, voice: null, revision: v.revision });
  expect((await audio.playback(org, agentId)).captionCheck).toBe(true);
  await expect(
    change({ action: "default", mode: "standard", captionCheck: true, revision: v.revision }),
  ).rejects.toBeDefined();
  await change({ action: "key", provider: "openai", apiKey: "new-demo-caption", revision: v.revision });
  await change({ action: "default", mode: "openai", revision: v.revision });
  expect((await audio.playback(org, agentId)).captionCheck).toBeUndefined();
});
