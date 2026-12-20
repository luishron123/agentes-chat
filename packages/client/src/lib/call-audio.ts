/**
 * How much of the room's noise the microphone takes out. `standard`: the browser's and the system's own suppression
 * (WebRTC's, and the system's voice isolation where it has one), on every device. `strong`: a speech model (RNNoise) on
 * top, on a computer, for loud rooms. `off`: none, for music.
 */
export type NoiseSuppression = "standard" | "strong" | "off";
export const NOISE_SUPPRESSIONS: readonly NoiseSuppression[] = ["standard", "strong", "off"];

/**
 * What this device joins calls with and hears them through, kept between calls: the microphone on or off, deafened
 * (every voice in the call silenced here, the microphone off with it), the input and output devices (null: the
 * system's) and the noise suppression. The person changes them in and out of a call; the next call starts as they left
 * them.
 */
export interface CallAudio {
  /** The microphone the person wants, deafened or not: deafening turns it off without changing this. */
  mic: boolean;
  deafened: boolean;
  input: string | null;
  output: string | null;
  noise: NoiseSuppression;
}

export const CALL_AUDIO_KEY = "agentes.call.audio";

export const CALL_AUDIO_DEFAULT: CallAudio = {
  mic: true,
  deafened: false,
  input: null,
  output: null,
  noise: "standard",
};

const idOf = (v: unknown) => (typeof v === "string" && v ? v : null);

/** A kept choice, the defaults for anything missing or unreadable. */
export function callAudioOf(raw: string | null | undefined): CallAudio {
  try {
    const v = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    if (!v || typeof v !== "object") return CALL_AUDIO_DEFAULT;
    return {
      mic: v.mic !== false,
      deafened: v.deafened === true,
      input: idOf(v.input),
      output: idOf(v.output),
      noise: NOISE_SUPPRESSIONS.includes(v.noise as NoiseSuppression) ? (v.noise as NoiseSuppression) : "standard",
    };
  } catch {
    return CALL_AUDIO_DEFAULT;
  }
}

/** Whether the microphone is live: wanted and not deafened. */
export const micLive = (v: CallAudio) => v.mic && !v.deafened;

/** The microphone pressed: while deafened it turns the sound back on with it, as the person means to talk. */
export const withMicPressed = (v: CallAudio): CallAudio =>
  v.deafened ? { ...v, mic: true, deafened: false } : { ...v, mic: !v.mic };

/** Deafen pressed: the microphone comes back as it was when the sound does. */
export const withDeafenPressed = (v: CallAudio): CallAudio => ({ ...v, deafened: !v.deafened });

/** How loud someone plays on this device: silent while deafened, or when turned down here ("Mute for me"). */
export const heardVolume = (identity: string, s: { deafened: boolean; silenced: readonly string[] }) =>
  s.deafened || s.silenced.includes(identity) ? 0 : 1;

export type CallQuality = "good" | "fair" | "poor";

/** Round trips under these (ms) read as a good and a fair connection; slower is poor. */
const GOOD_RTT_MS = 150;
const FAIR_RTT_MS = 300;

/** How the connection reads from its round trip (ms), or null before one is measured. */
export function callQualityOf(rttMs: number | null): CallQuality | null {
  if (rttMs === null || !Number.isFinite(rttMs) || rttMs < 0) return null;
  return rttMs < GOOD_RTT_MS ? "good" : rttMs < FAIR_RTT_MS ? "fair" : "poor";
}

/**
 * The round trip (ms) of a peer connection's stats: its selected pair's current one, else any pair that works. Null
 * when none is measured yet.
 */
export function rttOfStats(stats: Iterable<Record<string, unknown>>): number | null {
  let selected: string | null = null;
  const pairs = new Map<string, Record<string, unknown>>();
  for (const s of stats) {
    if (s.type === "transport" && typeof s.selectedCandidatePairId === "string") selected = s.selectedCandidatePairId;
    if (s.type === "candidate-pair" && typeof s.id === "string") pairs.set(s.id, s);
  }
  const rtt = (p: Record<string, unknown> | undefined) =>
    typeof p?.currentRoundTripTime === "number" ? Math.round(p.currentRoundTripTime * 1000) : null;
  const chosen = selected ? rtt(pairs.get(selected)) : null;
  if (chosen !== null) return chosen;
  for (const p of pairs.values()) if (p.state === "succeeded" && p.nominated === true && rtt(p) !== null) return rtt(p);
  return null;
}

/**
 * Prefer one channel with echo cancellation. Automatic gain can turn a quiet room into a loud interruption.
 * The selected noise mode controls the other filters independently.
 */
export const micConstraints = (noise: NoiseSuppression) => ({
  echoCancellation: true,
  autoGainControl: false,
  channelCount: 1,
  noiseSuppression: noise !== "off",
  voiceIsolation: noise !== "off",
});

/** The quietest a voice's level (0..1) is taken as speech at, and the loudest it ever needs to be. */
const SPEAKING_MIN = 0.03;
const SPEAKING_MAX = 0.08;
/** Speech stands this many times over the microphone's own noise floor. */
const OVER_FLOOR = 4;
/** How fast the floor rises to a louder room (per second); it drops to a quieter one at once. */
const FLOOR_RISE_PER_S = 0.02;

/**
 * A voice's noise floor after one more level reading: it follows the quietest readings at once and creeps up slowly,
 * so speech never lifts it but a noisier room does.
 */
export const followFloor = (floor: number, level: number, dtMs: number) =>
  level < floor ? level : floor + (level - floor) * Math.min(1, (FLOOR_RISE_PER_S * dtMs) / 1000);

/**
 * The level a voice counts as speaking at, from its noise floor: a quiet headset's speech is heard as speech, a noisy
 * room's hum is not.
 */
export const speakingThreshold = (floor: number) => Math.min(SPEAKING_MAX, Math.max(SPEAKING_MIN, floor * OVER_FLOOR));

/** Muted speech: this long (ms) of mostly loud readings, so a cough or a laugh never counts. */
export const MUTED_SPEECH_MS = 1_500;
const MUTED_SPEECH_SHARE = 0.6;
/** Once said, not again for this long (ms). */
export const MUTED_SPEECH_QUIET_MS = 30_000;

export type MutedSpeech = { since: number | null; loud: number; all: number; saidAt: number };
export const MUTED_SPEECH_START: MutedSpeech = { since: null, loud: 0, all: 0, saidAt: -Infinity };

/**
 * One reading of my microphone while I'm muted: `say` once I have talked for `MUTED_SPEECH_MS`, most of it loud. A
 * silence as long as the window starts it over.
 */
export function mutedSpeechStep(s: MutedSpeech, loud: boolean, now: number): { next: MutedSpeech; say: boolean } {
  if (now - s.saidAt < MUTED_SPEECH_QUIET_MS) return { next: s, say: false };
  if (s.since === null) return { next: loud ? { ...s, since: now, loud: 1, all: 1 } : s, say: false };
  const next = { ...s, loud: s.loud + (loud ? 1 : 0), all: s.all + 1 };
  if (now - s.since < MUTED_SPEECH_MS) return { next, say: false };
  if (next.loud / next.all >= MUTED_SPEECH_SHARE) return { next: { ...MUTED_SPEECH_START, saidAt: now }, say: true };
  return {
    next: loud ? { ...s, since: now, loud: 1, all: 1 } : { ...MUTED_SPEECH_START, saidAt: s.saidAt },
    say: false,
  };
}

/** Packets lost, or a round trip slower than this (ms), over a stretch: a connection the call suffers on. */
const POOR_LOSS = 0.05;
const POOR_RTT_MS = 500;
/** Readings in a row (one every `LINK_EVERY_MS`) before the warning shows, and before it goes. */
export const LINK_EVERY_MS = 2_000;
const LINK_STREAK = 3;

/** What one reading of a peer connection's stats says, kept for the next one's differences. */
export type LinkReading = {
  rtt: number | null;
  /** Audio packets received and lost so far, both ways (inbound, and what the other end reports of mine). */
  received: number;
  lost: number;
  /** Bytes sent so far per local track id, and frames decoded so far per remote video track id. */
  sent: Record<string, number>;
  decoded: Record<string, number>;
};

/** One reading of a peer connection's stats (`RTCStatsReport` values). */
export function linkReading(stats: Iterable<Record<string, unknown>>): LinkReading {
  const all = [...stats];
  const sources = new Map<string, string>();
  for (const s of all)
    if (s.type === "media-source" && typeof s.id === "string" && typeof s.trackIdentifier === "string")
      sources.set(s.id, s.trackIdentifier);
  const out: LinkReading = { rtt: rttOfStats(all), received: 0, lost: 0, sent: {}, decoded: {} };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  for (const s of all) {
    if (s.type === "inbound-rtp" && s.kind === "audio") {
      out.received += num(s.packetsReceived);
      out.lost += Math.max(0, num(s.packetsLost));
    } else if (s.type === "remote-inbound-rtp" && s.kind === "audio") {
      // What the media server says of my own voice reaching it.
      out.lost += Math.max(0, num(s.packetsLost));
    } else if (s.type === "outbound-rtp" && s.kind === "audio") {
      out.received += num(s.packetsSent);
    }
    if (s.type === "outbound-rtp" && typeof s.mediaSourceId === "string") {
      const track = sources.get(s.mediaSourceId);
      if (track) out.sent[track] = (out.sent[track] ?? 0) + num(s.bytesSent);
    }
    if (s.type === "inbound-rtp" && s.kind === "video" && typeof s.trackIdentifier === "string")
      out.decoded[s.trackIdentifier] = num(s.framesDecoded);
  }
  return out;
}

/** The link's warning between readings: `bad` readings or `good` ones in a row, and whether it shows. */
export type LinkWarning = { poor: boolean; streak: number };
export const LINK_WARNING_START: LinkWarning = { poor: false, streak: 0 };

/**
 * The warning after one more reading: shown after `LINK_STREAK` poor readings in a row (loss over 5% or a round trip
 * over half a second), gone after as many good ones. A single bad moment never shows it.
 */
export function linkWarningStep(w: LinkWarning, prev: LinkReading | null, now: LinkReading): LinkWarning {
  if (!prev) return w;
  const got = now.received - prev.received;
  const lost = now.lost - prev.lost;
  const loss = got + lost > 0 ? lost / (got + lost) : 0;
  const bad = loss >= POOR_LOSS || (now.rtt !== null && now.rtt >= POOR_RTT_MS);
  if (bad === w.poor) return { poor: w.poor, streak: 0 };
  const streak = w.streak + 1;
  return streak >= LINK_STREAK ? { poor: bad, streak: 0 } : { poor: w.poor, streak };
}

/** Readings in a row with no bytes out of a track (or no frames into one) before it counts as stuck. */
export const STUCK_READINGS = 3;

/**
 * Tracks that moved nothing since the last reading: my own tracks that sent no bytes (`sent`), others' videos that
 * decoded no frames (`decoded`). Counted per track id; a track that moves again starts over.
 */
export function stuckStep(
  counts: Record<string, number>,
  prev: LinkReading | null,
  now: LinkReading,
  key: "sent" | "decoded",
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!prev) return out;
  for (const [id, v] of Object.entries(now[key])) {
    const before = prev[key][id];
    out[id] = before !== undefined && v <= before ? (counts[id] ?? 0) + 1 : 0;
  }
  return out;
}
