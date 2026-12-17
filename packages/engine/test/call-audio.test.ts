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
  startOrJoinCall,
  voiceAudio,
  voiceContext,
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
  v = await audio.change(org, admin, { action: "agent", agentId, mode: "openai", voice: null, revision: v.revision });
  const voice = createFakeVoiceService({ audioProfiles: 1 });
  voice.setAgentAnswer({ state: "joined" });
  let starts = 0;
  let blocked = false;
  const pending = Promise.withResolvers<void>();
  const gateway = createModelGateway({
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
    const { audio: profile } = await voiceContext(calls, callId, agentId);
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
    expect(starts).toBe(2);
  } finally {
    await endCall(calls, callId, "empty");
  }
});
