import type { KeyWrapper } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, isNull, schema } from "@agenteschat/db";
import {
  CALL_AUDIO_KEYS,
  CALL_AUDIO_PROVIDERS,
  type CallAudioKey,
  type CallAudioMode,
  type CallAudioProvider,
  type CallSpeechSpeed,
  callAudioKey,
  elevenVoices,
  isCallSpeechSpeed,
  isCallVoice,
  LIVE_DEFAULTS,
  LIVE_MINUTES,
  LIVE_TIMINGS,
  LIVE_VOICES,
  type LivePreferences,
} from "@agenteschat/providers";
import { requireAgentManager } from "../agents";
import { recordAudit } from "../audit";
import { openSecret, sealSecret } from "../crypto";
import { ConflictError, ValidationError } from "../errors";
import { requireChangePermission, requirePermission } from "../organizations";

export {
  CALL_AUDIO_KEYS,
  CALL_AUDIO_MODES,
  CALL_AUDIO_PROVIDERS,
  CALL_SPEECH_SPEEDS,
  LIVE_MINUTES,
  LIVE_TIMINGS,
} from "@agenteschat/providers";

const { callAudioSettings, calls } = schema;
const aad = (orgId: string, revision: string) => `call-audio|${orgId}|${revision}`;
const refused = () => new ConflictError("Reopen the call settings first", "call_audio_stale");
const missing = () => new ValidationError("Set up a voice and a key for this provider", "call_audio_incomplete");
type Voices = Partial<Record<CallAudioProvider, string>>;
interface Choice {
  speed?: CallSpeechSpeed;
  live?: LivePreferences;
  captionCheck?: boolean;
  mode: CallAudioMode | null;
  voices: Voices;
}
interface Preferences {
  speed?: CallSpeechSpeed;
  live?: LivePreferences;
  captionCheck?: boolean;
  mode: CallAudioMode;
  profileRevision?: string;
  voices: Voices;
  agents: Record<string, Choice>;
  keys: Partial<Record<CallAudioKey, string>>;
}
interface Snapshot {
  revision: string | null;
  prefs: Preferences;
}
export type CallAudioChange = { revision: string | null } & (
  | { action: "key"; provider: CallAudioKey; apiKey: string }
  | { action: "remove"; provider: CallAudioKey }
  | {
      action: "default";
      mode: CallAudioMode;
      voice?: string;
      speed?: CallSpeechSpeed;
      live?: LivePreferences;
      captionCheck?: boolean;
    }
  | {
      action: "agent";
      agentId: string;
      mode: CallAudioMode | null;
      voice?: string | null;
      speed?: CallSpeechSpeed | null;
      live?: LivePreferences | null;
      captionCheck?: boolean | null;
    }
);
export type CallAudioProfile = { provider: CallAudioProvider; revision: string };
const defaults = (): Preferences => ({
  mode: "standard",
  voices: { gemini: LIVE_VOICES.gemini[0], openai: LIVE_VOICES.openai[0] },
  agents: {},
  keys: {},
});
const view = ({ prefs, revision }: Snapshot) => ({
  revision,
  mode: prefs.mode,
  speed: prefs.speed ?? 1,
  live: prefs.live ?? LIVE_DEFAULTS,
  ...(prefs.captionCheck ? { captionCheck: true } : {}),
  voices: { live: LIVE_VOICES.live[0], ...prefs.voices },
  agents: Object.entries(prefs.agents).map(([agentId, choice]) => ({ agentId, ...choice })),
  configured: CALL_AUDIO_KEYS.filter((p) => !!prefs.keys[p]),
});
const current = (prefs: Preferences, id: string) => prefs.agents[id]?.mode ?? prefs.mode;
const captionCheck = (prefs: Preferences, id: string) =>
  current(prefs, id) === "openai" && (prefs.agents[id]?.captionCheck ?? prefs.captionCheck) === true;
const selectedVoice = (prefs: Preferences, id: string, mode: CallAudioProvider) =>
  prefs.agents[id]?.voices[mode] ?? prefs.voices[mode] ?? (mode === "live" ? LIVE_VOICES.live[0] : undefined);

function apply(prefs: Preferences, input: CallAudioChange) {
  if (input.action === "key" || input.action === "remove") {
    const p = input.provider;
    if (input.action === "key" && !/^[\x21-\x7e]{10,512}$/.test(input.apiKey)) throw missing();
    // A replacement key may belong to another account. It must be selected explicitly too.
    if (prefs.mode !== "standard" && callAudioKey(prefs.mode) === p) prefs.mode = "standard";
    for (const choice of Object.values(prefs.agents)) {
      if (choice.mode && choice.mode !== "standard" && callAudioKey(choice.mode) === p) choice.mode = "standard";
      if (p === "elevenlabs") delete choice.voices[p];
      if (p === "openai") delete choice.captionCheck;
    }
    if (p === "elevenlabs") delete prefs.voices[p];
    if (p === "openai") delete prefs.captionCheck;
    if (input.action === "remove") delete prefs.keys[p];
    else prefs.keys[p] = input.apiKey;
    return;
  }
  if (
    input.speed !== undefined &&
    !(input.action === "agent" && input.speed === null) &&
    !isCallSpeechSpeed(input.speed)
  )
    throw new ValidationError("Invalid speech speed");
  const mode = input.mode ?? prefs.mode;
  if (input.captionCheck != null && (mode !== "openai" || typeof input.captionCheck !== "boolean")) throw missing();
  if (
    input.live &&
    (mode !== "live" || !LIVE_TIMINGS.includes(input.live.eagerness) || !LIVE_MINUTES.includes(input.live.minutes))
  )
    throw missing();
  if (mode !== "standard") {
    if (!prefs.keys[callAudioKey(mode)] || (input.voice != null && !isCallVoice(mode, input.voice))) throw missing();
  } else if (input.voice != null) throw missing();
  if (input.action === "default") {
    if (mode !== "standard") {
      if (input.voice) prefs.voices[mode] = input.voice;
      if (mode === "live") prefs.voices.live ??= LIVE_VOICES.live[0];
      if (!prefs.voices[mode]) throw missing();
    }
    prefs.mode = mode;
    if (mode !== "openai" || input.captionCheck === false) delete prefs.captionCheck;
    else if (input.captionCheck === true) prefs.captionCheck = true;
    if (input.live) prefs.live = input.live;
    if (input.speed !== undefined) prefs.speed = input.speed;
  } else {
    // Voice and speed follow the workspace independently. Older clients omit speed.
    const choice: Choice = prefs.agents[input.agentId] ?? { mode: null, voices: {} };
    if (input.live === null || (input.mode === null && input.voice === null)) delete choice.live;
    else if (input.live) choice.live = input.live;
    if (
      input.captionCheck === null ||
      (input.mode === null && input.voice === null) ||
      (input.mode && mode !== "openai")
    )
      delete choice.captionCheck;
    else if (input.captionCheck !== undefined) choice.captionCheck = input.captionCheck;
    const settingsOnly =
      (input.speed !== undefined || input.live !== undefined || input.captionCheck !== undefined) &&
      input.voice === undefined &&
      choice.mode === input.mode;
    choice.mode = input.mode;
    if (input.speed === null) delete choice.speed;
    else if (input.speed !== undefined) choice.speed = input.speed;
    if (!settingsOnly && input.mode === null && input.voice == null) choice.voices = {};
    else if (mode !== "standard" && input.voice !== undefined) {
      if (input.voice === null) delete choice.voices[mode];
      else choice.voices[mode] = input.voice;
    }
    if (
      choice.mode === null &&
      choice.speed === undefined &&
      !choice.live &&
      choice.captionCheck === undefined &&
      !Object.keys(choice.voices).length
    )
      delete prefs.agents[input.agentId];
    else prefs.agents[input.agentId] = choice;
    if (mode !== "standard" && !selectedVoice(prefs, input.agentId, mode)) throw missing();
  }
}

/** A self-hosted workspace's own keys, independent from chat accounts, transcribers and the operator token.
 * No external network request on read, on key save or on model selection. Never return any secret to either client. */
export function createCallAudioSettings(db: Database, wrappers: KeyWrapper[]) {
  const streams = new Map<string, Set<AbortController>>();
  const read = async (orgId: string): Promise<Snapshot> => {
    const [row] = await db.select().from(callAudioSettings).where(eq(callAudioSettings.orgId, orgId));
    if (!row) return { revision: null, prefs: defaults() };
    try {
      return { revision: row.revision, prefs: JSON.parse(await openSecret(wrappers, row, aad(orgId, row.revision))) };
    } catch {
      throw new ConflictError("Call credentials are locked", "call_audio_locked");
    }
  };
  // Workspace resets keep the credentials and defaults. Never display or carry a deleted agent's
  // overrides into a new revision. The hot path already checks the live participant in the bridge.
  const currentSettings = async (orgId: string) => {
    const snapshot = await read(orgId);
    const ids = Object.keys(snapshot.prefs.agents);
    if (!ids.length) return snapshot;
    const { agents } = schema;
    const rows = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), inArray(agents.id, ids), isNull(agents.deletedAt)));
    const active = new Set(rows.map((a) => a.id));
    for (const id of ids) if (!active.has(id)) delete snapshot.prefs.agents[id];
    return snapshot;
  };
  const playback = async (orgId: string, agentId: string) => {
    const { prefs, revision } = await read(orgId);
    const provider = current(prefs, agentId);
    const audio: CallAudioProfile | undefined =
      revision && provider !== "standard" ? { provider, revision: prefs.profileRevision ?? revision } : undefined;
    return {
      audio,
      speed: prefs.agents[agentId]?.speed ?? prefs.speed ?? 1,
      ...(captionCheck(prefs, agentId) ? { captionCheck: true } : {}),
    };
  };
  return {
    playback,
    async view(orgId: string, userId: string) {
      await requirePermission(db, userId, orgId, "administrator");
      return view(await currentSettings(orgId));
    },
    async change(orgId: string, userId: string, input: CallAudioChange) {
      await requireChangePermission(db, userId, orgId, "administrator");
      if (input.action === "agent") await requireAgentManager(db, userId, orgId, input.agentId);
      const { revision: prior, prefs } = await currentSettings(orgId);
      if (prior !== input.revision) throw refused();
      apply(prefs, input);
      const revision = crypto.randomUUID();
      // Revoking one key must not silence concurrent calls on a different provider.
      if (input.action !== "remove") prefs.profileRevision = revision;
      const wrapper = wrappers[0];
      if (!wrapper) throw new ConflictError("Call credentials are locked", "call_audio_locked");
      const values = {
        revision,
        updatedAt: new Date(),
        updatedBy: userId,
        ...(await sealSecret(wrapper, JSON.stringify(prefs), aad(orgId, revision))),
      };
      await db.transaction(async (tx) => {
        // Never change the destination of an ongoing call. Key removal always works and revokes further requests.
        if (input.action !== "remove") {
          // A call insert needs a key share on its workspace. Serialize with it before testing activity.
          await tx
            .select({ id: schema.organizations.id })
            .from(schema.organizations)
            .where(eq(schema.organizations.id, orgId))
            .for("update");
          const [active] = await tx
            .select({ id: calls.id })
            .from(calls)
            .where(and(eq(calls.orgId, orgId), eq(calls.state, "live")))
            .limit(1);
          if (active) throw new ConflictError("A call is still in progress", "call_audio_busy");
        }
        const [saved] = prior
          ? await tx
              .update(callAudioSettings)
              .set(values)
              .where(and(eq(callAudioSettings.orgId, orgId), eq(callAudioSettings.revision, prior)))
              .returning({ revision: callAudioSettings.revision })
          : await tx
              .insert(callAudioSettings)
              .values({ orgId, ...values })
              .onConflictDoNothing()
              .returning({ revision: callAudioSettings.revision });
        if (!saved) throw refused();
        await recordAudit(tx, {
          orgId,
          actor: { type: "person", id: userId },
          action: "call.audio_updated",
          target: input.action === "agent" ? { type: "agent", id: input.agentId } : { type: "organization", id: orgId },
          details: { change: input.action, provider: "provider" in input ? input.provider : input.mode },
        });
      });
      if (input.action === "remove" || input.action === "key") {
        for (const c of streams.get(`${orgId}:${input.provider}`) ?? []) c.abort();
      }
      return view({ revision, prefs });
    },
    /** Admin-only audition of a fixed line. It does not enable the provider or change a live profile. */
    async previewKey(orgId: string, userId: string, profile: CallAudioProfile, voice: string) {
      await requireChangePermission(db, userId, orgId, "administrator");
      const { revision, prefs } = await read(orgId);
      if (!revision || profile.revision !== revision) throw refused();
      const apiKey = prefs.keys[callAudioKey(profile.provider)];
      if (!apiKey || !isCallVoice(profile.provider, voice)) throw missing();
      return apiKey;
    },
    async library(orgId: string, userId: string, revision: string) {
      await requireChangePermission(db, userId, orgId, "administrator");
      const snapshot = await read(orgId);
      if (snapshot.revision !== revision) throw refused();
      const apiKey = snapshot.prefs.keys.elevenlabs;
      if (!apiKey) throw missing();
      try {
        return await elevenVoices(apiKey);
      } catch {
        throw new ConflictError("Could not load voices", "call_audio_library");
      }
    },
    async enabled(orgId: string) {
      const { prefs } = await currentSettings(orgId);
      return CALL_AUDIO_PROVIDERS.filter(
        (p) => p === prefs.mode || Object.values(prefs.agents).some((a) => a.mode === p),
      );
    },
    async profile(orgId: string, agentId: string): Promise<CallAudioProfile | undefined> {
      return (await playback(orgId, agentId)).audio;
    },
    /** Register before resolving the key, so deletion also cancels an in-flight request on this server. */
    watch(orgId: string, provider: CallAudioProvider, signal?: AbortSignal) {
      const key = `${orgId}:${callAudioKey(provider)}`;
      const controllers = streams.get(key) ?? new Set<AbortController>();
      const controller = new AbortController();
      controllers.add(controller);
      streams.set(key, controllers);
      return {
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        release: () => {
          controllers.delete(controller);
          if (!controllers.size) streams.delete(key);
        },
      };
    },
    /** Only the gateway uses this. A stale room can't charge a new key or pick a provider itself. */
    async resolve(orgId: string, agentId: string, profile: CallAudioProfile) {
      const { revision, prefs } = await read(orgId);
      const { provider } = profile;
      if (!revision || (prefs.profileRevision ?? revision) !== profile.revision || provider !== current(prefs, agentId))
        throw refused();
      const apiKey = prefs.keys[callAudioKey(provider)];
      const voice = selectedVoice(prefs, agentId, provider);
      if (!apiKey || !voice || !isCallVoice(provider, voice)) throw missing();
      return {
        apiKey,
        voice,
        ...(captionCheck(prefs, agentId) ? { captionCheck: true } : {}),
        ...(provider === "live" ? { live: prefs.agents[agentId]?.live ?? prefs.live ?? LIVE_DEFAULTS } : {}),
      };
    },
  };
}
export type CallAudioSettings = ReturnType<typeof createCallAudioSettings>;
