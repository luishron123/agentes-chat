import { expect, test } from "bun:test";
import {
  CALL_AUDIO_DEFAULT,
  callAudioOf,
  callQualityOf,
  followFloor,
  heardVolume,
  LINK_WARNING_START,
  type LinkReading,
  linkReading,
  linkWarningStep,
  MUTED_SPEECH_START,
  micConstraints,
  micLive,
  mutedSpeechStep,
  rttOfStats,
  speakingThreshold,
  stuckStep,
  withDeafenPressed,
  withMicPressed,
} from "../src/lib/call-audio";

test("a kept choice reads back, anything unreadable is the defaults", () => {
  const kept = { mic: false, deafened: true, input: "mic-2", output: "spk-1", noise: "strong" as const };
  expect(callAudioOf(JSON.stringify({ ...kept, noise: "loud" })).noise).toBe("standard");
  expect(callAudioOf(JSON.stringify(kept))).toEqual(kept);
  expect(callAudioOf(null)).toEqual(CALL_AUDIO_DEFAULT);
  expect(callAudioOf("{not json")).toEqual(CALL_AUDIO_DEFAULT);
  expect(callAudioOf(JSON.stringify({ input: "", output: 3 }))).toEqual(CALL_AUDIO_DEFAULT);
});

test("deafening turns the microphone off and back as it was; the microphone pressed while deafened brings the sound back", () => {
  const on = CALL_AUDIO_DEFAULT;
  const deaf = withDeafenPressed(on);
  expect(micLive(deaf)).toBe(false);
  expect(micLive(withDeafenPressed(deaf))).toBe(true);
  const mutedThenDeaf = withDeafenPressed(withMicPressed(on));
  expect(micLive(withDeafenPressed(mutedThenDeaf))).toBe(false);
  const talking = withMicPressed(mutedThenDeaf);
  expect(talking.deafened).toBe(false);
  expect(micLive(talking)).toBe(true);
});

test("deafened, every voice is silent; otherwise only those turned down here", () => {
  expect(heardVolume("a:ada", { deafened: true, silenced: [] })).toBe(0);
  expect(heardVolume("a:ada", { deafened: false, silenced: ["a:ada"] })).toBe(0);
  expect(heardVolume("u:maya", { deafened: false, silenced: ["a:ada"] })).toBe(1);
});

test("the connection reads good, slow or poor from its round trip, nothing before one is measured", () => {
  expect(callQualityOf(null)).toBeNull();
  expect(callQualityOf(40)).toBe("good");
  expect(callQualityOf(200)).toBe("fair");
  expect(callQualityOf(450)).toBe("poor");
});

test("the round trip comes from the selected pair, else a working one", () => {
  const pair = (id: string, rtt: number, extra = {}) => ({
    type: "candidate-pair",
    id,
    currentRoundTripTime: rtt,
    ...extra,
  });
  expect(rttOfStats([{ type: "transport", selectedCandidatePairId: "b" }, pair("a", 0.5), pair("b", 0.042)])).toBe(42);
  expect(rttOfStats([pair("a", 0.08, { state: "succeeded", nominated: true })])).toBe(80);
  expect(rttOfStats([pair("a", 0.08, { state: "in-progress" })])).toBeNull();
});

test("the microphone keeps mono and echo cancellation with automatic gain off across suppression modes", () => {
  expect(micConstraints("standard")).toEqual({
    echoCancellation: true,
    autoGainControl: false,
    channelCount: 1,
    noiseSuppression: true,
    voiceIsolation: true,
  });
  expect(micConstraints("off")).toMatchObject({
    echoCancellation: true,
    autoGainControl: false,
    channelCount: 1,
    noiseSuppression: false,
  });
});

test("a quiet headset's speech counts as speech over its own low floor; a noisy room's hum does not", () => {
  let floor = 1;
  // A quiet headset: the room at 0.004, the voice at 0.04 (under the fixed 0.08 it used to need).
  for (let i = 0; i < 100; i++) floor = followFloor(floor, i % 10 < 3 ? 0.04 : 0.004, 20);
  expect(0.04).toBeGreaterThan(speakingThreshold(floor));
  // A noisy room: its hum at 0.05 sits under the line it raises.
  let noisy = 0.05;
  for (let i = 0; i < 500; i++) noisy = followFloor(noisy, 0.05, 20);
  expect(0.05).toBeLessThan(speakingThreshold(noisy));
});

test("muted speech is said after a second and a half of talking, never for a cough, and not again for a while", () => {
  const run = (pattern: (ms: number) => boolean, ms: number, start = MUTED_SPEECH_START, from = 0) => {
    let s = start;
    let said = -1;
    for (let t = from; t <= from + ms; t += 20) {
      const step = mutedSpeechStep(s, pattern(t - from), t);
      s = step.next;
      if (step.say && said < 0) said = t;
    }
    return { s, said };
  };
  // A cough: 300 ms loud, then quiet.
  expect(run((t) => t < 300, 3000).said).toBe(-1);
  // Talking: loud with short gaps between words.
  const talk = run((t) => t % 500 < 400, 3000);
  expect(talk.said).toBeGreaterThanOrEqual(1500);
  expect(talk.said).toBeLessThan(2000);
  // Talking again ten seconds later: not said twice.
  expect(run((t) => t % 500 < 400, 3000, talk.s, 13_000).said).toBe(-1);
});

const reading = (r: Partial<LinkReading>): LinkReading => ({
  rtt: 50,
  received: 0,
  lost: 0,
  sent: {},
  decoded: {},
  ...r,
});

test("a link reading sums audio packets both ways and maps bytes and frames to their tracks", () => {
  const r = linkReading([
    { type: "media-source", id: "ms1", trackIdentifier: "cam" },
    { type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", bytesSent: 1000 },
    { type: "outbound-rtp", kind: "audio", packetsSent: 90 },
    { type: "remote-inbound-rtp", kind: "audio", packetsLost: 2 },
    { type: "inbound-rtp", kind: "audio", packetsReceived: 100, packetsLost: 3 },
    { type: "inbound-rtp", kind: "video", trackIdentifier: "bo-cam", framesDecoded: 40 },
  ]);
  expect(r).toEqual({ rtt: null, received: 190, lost: 5, sent: { cam: 1000 }, decoded: { "bo-cam": 40 } });
});

test("the bad-connection warning shows after three poor readings in a row and goes after three good ones", () => {
  let w = LINK_WARNING_START;
  let prev = reading({});
  const step = (r: Partial<LinkReading>) => {
    const now = reading({ ...r, received: prev.received + (r.received ?? 100), lost: prev.lost + (r.lost ?? 0) });
    w = linkWarningStep(w, prev, now);
    prev = now;
    return w.poor;
  };
  // One lossy moment says nothing.
  expect([step({ lost: 20 }), step({}), step({ lost: 20 }), step({})]).toEqual([false, false, false, false]);
  expect([step({ lost: 10 }), step({ rtt: 700 }), step({ lost: 10 })]).toEqual([false, false, true]);
  expect([step({}), step({}), step({})]).toEqual([true, true, false]);
});

test("a track that moved nothing for readings in a row counts up; one that moves starts over", () => {
  let counts: Record<string, number> = {};
  const a = reading({ sent: { cam: 100 } });
  const b = reading({ sent: { cam: 100 } });
  const c = reading({ sent: { cam: 100 } });
  const d = reading({ sent: { cam: 500 } });
  counts = stuckStep(counts, a, b, "sent");
  counts = stuckStep(counts, b, c, "sent");
  expect(counts).toEqual({ cam: 2 });
  expect(stuckStep(counts, c, d, "sent")).toEqual({ cam: 0 });
});
