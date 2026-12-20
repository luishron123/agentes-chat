import { afterEach, describe, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { CALL_AUDIO_KEY } from "@agenteschat/client/lib/call-audio";
import { SIGNAL_GRACE_MS } from "@agenteschat/client/lib/call-reconnect";
import * as mediaLib from "livekit-client";
import type { CallMediaHandlers, CallMediaStatus } from "../src/calls/media";

type Processor = {
  init(opts: { track: object }): Promise<void>;
  restart(opts: { track: object }): Promise<void>;
  destroy(): Promise<void>;
  processedTrack?: { enabled: boolean };
};
class Microphone {
  constraints = { noiseSuppression: true, voiceIsolation: true };
  processor?: Processor;
  isMuted = true;
  async applyConstraints(options: typeof this.constraints) {
    this.constraints = options;
  }
  getProcessor() {
    return this.processor;
  }
  async setProcessor(processor: Processor) {
    await processor.init({ track: {} });
    this.processor = processor;
  }
  async stopProcessor() {
    await this.processor?.destroy();
    this.processor = undefined;
  }
}
const filters: { enabled: boolean; stops: number }[] = [];
let beforeFilter: (() => Promise<void>) | undefined;
mock.module("../src/calls/noise", () => ({
  startNoiseFilter: async () => {
    await beforeFilter?.();
    const track = { enabled: true, stops: 0 };
    filters.push(track);
    return { track, stop: () => track.stops++ };
  },
}));

/** The media library's room, as far as `connectRoom` reads it: options kept, events fired by the test. */
class FakeRoom {
  microphone = new Microphone();
  micPresses: boolean[] = [];
  async switchActiveDevice(kind: string) {
    if (kind === "audioinput") await this.microphone.processor?.restart({ track: {} });
  }
  static last: FakeRoom | null = null;
  readonly listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  /** My camera: published once turned on, its track stopped (muted) while it is off. */
  camera: { trackSid: string; track: { isMuted: boolean; getProcessor(): unknown } } | undefined;
  readonly localParticipant = {
    identity: "u:u-me",
    attributes: { callLiveVideo: "", callScreen: "" },
    setAttributes: async (value: Record<string, string>) => {
      Object.assign(this.localParticipant.attributes, value);
    },
    isCameraEnabled: false,
    isSpeaking: false,
    getTrackPublication: (source: string) =>
      source === mediaLib.Track.Source.Camera
        ? this.camera
        : source === mediaLib.Track.Source.Microphone
          ? { audioTrack: this.microphone }
          : undefined,
    setMicrophoneEnabled: async (on: boolean) => {
      this.micPresses.push(on);
      this.microphone.isMuted = !on;
    },
    setCameraEnabled: async (on: boolean) => {
      this.localParticipant.isCameraEnabled = on;
      this.camera ??= { trackSid: "camera-a", track: { isMuted: false, getProcessor: () => undefined } };
      this.camera.track.isMuted = !on;
    },
  };
  readonly remoteParticipants = new Map();
  disconnects = 0;
  constructor(readonly options: Record<string, unknown>) {
    FakeRoom.last = this;
  }
  on(event: string, fn: (...args: unknown[]) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), fn]);
    return this;
  }
  off() {
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    for (const fn of this.listeners.get(event) ?? []) fn(...args);
  }
  async connect() {}
  async startAudio() {}
  async disconnect() {
    this.disconnects++;
  }
}

mock.module("livekit-client", () => ({ ...mediaLib, Room: FakeRoom }));
/** The backgrounds put on my camera's track, in order. */
const applied: string[] = [];
mock.module("../src/calls/backgrounds", () => ({
  applyBackground: async (_track: unknown, b: { id: string }) => void applied.push(b.id),
  processorFor: async () => ({}),
}));
const { connectRoom } = await import("../src/calls/media-room");

const statuses: CallMediaStatus[] = [];
const on: CallMediaHandlers = {
  members: () => {},
  face: () => {},
  caption: () => {},
  status: (s) => void statuses.push(s),
  speaking: () => {},
  micOff: () => {},
  noiseFellBack: () => {},
  mutedSpeech: () => {},
  link: () => {},
  backgroundFailed: () => {},
};
const join = {
  kind: "room",
  url: "wss://media.example.com",
  token: "t",
  expiresAt: "2026-12-17T10:00:00.000Z",
} as const;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  filters.length = 0;
  beforeFilter = undefined;
  statuses.length = 0;
  applied.length = 0;
  localStorage.clear();
});

describe("the call's room", () => {
  test("a saved off setting is real; strong filtering follows the published microphone across a switch and a reconnect", async () => {
    localStorage.setItem(CALL_AUDIO_KEY, JSON.stringify({ noise: "off" }));
    const media = await connectRoom(join, { on });
    const room = FakeRoom.last as FakeRoom;
    try {
      expect(room.options).toMatchObject({
        audioCaptureDefaults: { noiseSuppression: false, voiceIsolation: false, echoCancellation: true },
      });
      await media.setMic(true);
      expect(room.microphone.constraints.noiseSuppression).toBe(false);
      await media.setNoise?.("strong");
      expect(room.microphone.constraints.noiseSuppression).toBe(true);
      expect(room.microphone.processor?.processedTrack).toBe(filters[0]);
      expect(filters[0]?.enabled).toBe(true);
      await media.setDevice?.("audioinput", "mic2");
      expect(filters[0]?.stops).toBe(1);
      expect(room.microphone.processor?.processedTrack).toBe(filters[1]);
      await room.microphone.stopProcessor();
      room.microphone = new Microphone();
      room.microphone.isMuted = false;
      room.emit(mediaLib.RoomEvent.Reconnected);
      await wait(0);
      expect(filters).toHaveLength(3);
      expect(room.microphone.processor?.processedTrack).toBe(filters[2]);
      await media.setNoise?.("off");
      expect(room.microphone.processor).toBeUndefined();
      expect(room.microphone.constraints).toMatchObject({
        noiseSuppression: false,
        voiceIsolation: false,
        echoCancellation: true,
      });
      expect(room.micPresses).toEqual([true]);
    } finally {
      media.disconnect();
    }
    expect(filters.map((f) => f.stops)).toEqual([1, 1, 1]);
  });

  test("changing noise never opens a muted microphone and a failed filter stays standard until requested", async () => {
    let fallback = 0;
    const media = await connectRoom(join, { on: { ...on, noiseFellBack: () => fallback++ } });
    const room = FakeRoom.last as FakeRoom;
    try {
      await media.setNoise?.("strong");
      expect(room.micPresses).toEqual([]);
      expect(filters).toHaveLength(0);
      beforeFilter = async () => {
        throw new Error("processor unavailable");
      };
      await media.setMic(true);
      expect(fallback).toBe(1);
      expect(room.microphone.isMuted).toBe(false);
      room.emit(mediaLib.RoomEvent.Reconnected);
      await wait(0);
      expect(fallback).toBe(1);
      beforeFilter = undefined;
      await media.setNoise?.("strong");
      await media.setMic(false);
      expect(filters[0]?.enabled).toBe(false);
      await media.setNoise?.("off");
      expect(room.micPresses).toEqual([true, false]);
      await media.setMic(true);
      expect(filters[0]?.stops).toBe(1);
      expect(room.microphone.constraints.noiseSuppression).toBe(false);
    } finally {
      media.disconnect();
    }
  });

  test("a newer choice wins over a pending strong filter and an unsupported constraint keeps the mic state", async () => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    beforeFilter = () => {
      started.resolve();
      return gate.promise;
    };
    const kept: (string | undefined)[] = [];
    const media = await connectRoom(join, { on: { ...on, noiseFellBack: (value) => kept.push(value) } });
    const room = FakeRoom.last as FakeRoom;
    try {
      await media.setMic(true);
      const pending = media.setNoise?.("strong");
      await started.promise;
      const off = media.setNoise?.("off");
      gate.resolve();
      await Promise.all([pending, off]);
      expect(filters.map((f) => f.stops)).toEqual([1]);
      expect(room.microphone.processor).toBeUndefined();
      expect(room.microphone.constraints.noiseSuppression).toBe(false);
      expect(kept).toEqual([]);
      room.microphone.applyConstraints = async () => {
        throw new Error("not supported");
      };
      await media.setNoise?.("standard");
      expect(kept).toEqual(["off"]);
      expect(room.micPresses).toEqual([true]);
      expect(room.microphone.isMuted).toBe(false);
    } finally {
      gate.resolve();
      media.disconnect();
    }
  });

  test("a filter still loading at hangup is released and cannot affect another room", async () => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    beforeFilter = () => {
      started.resolve();
      return gate.promise;
    };
    const media = await connectRoom(join, { on });
    await media.setMic(true);
    const pending = media.setNoise?.("strong");
    expect(pending).toBeDefined();
    await started.promise;
    media.disconnect();
    gate.resolve();
    await pending;
    expect(filters.map((f) => f.stops)).toEqual([1]);
  });
  test("Live requires the local publication, clears the grant on mute and refuses a stale camera grant on restart", async () => {
    const media = await connectRoom(join, { on });
    const room = FakeRoom.last as FakeRoom;
    const me = room.localParticipant;
    try {
      await expect(media.setLiveVideo?.("camera")).rejects.toThrow("No active video");
      await media.setCamera(true);
      expect(me.attributes.callLiveVideo).toBe("");
      await media.setLiveVideo?.("camera");
      expect(me.attributes.callLiveVideo).toBe("camera-a");
      const pub = { source: mediaLib.Track.Source.Camera, trackSid: "camera-a" };
      room.emit(mediaLib.RoomEvent.TrackMuted, pub, { identity: "u:other" });
      expect(me.attributes.callLiveVideo).toBe("camera-a");
      await media.setCamera(false);
      room.emit(mediaLib.RoomEvent.TrackMuted, pub, me);
      expect(me.attributes.callLiveVideo).toBe("");
      me.attributes.callLiveVideo = "camera-a";
      await media.setCamera(true);
      expect(me.attributes.callLiveVideo).toBe("");
      await media.setLiveVideo?.("camera");
      await media.setLiveVideo?.(null);
      expect(me.attributes.callLiveVideo).toBe("");
      await expect(media.setLiveVideo?.("screen")).rejects.toThrow("No active video");
    } finally {
      media.disconnect();
    }
  });

  test("a kept microphone keeps voice isolation and echo control, with the chosen speaker", async () => {
    localStorage.setItem(CALL_AUDIO_KEY, JSON.stringify({ input: "desk", output: "headset" }));
    const media = await connectRoom(join, { on });
    try {
      expect(FakeRoom.last?.options).toMatchObject({
        audioCaptureDefaults: {
          deviceId: "desk",
          voiceIsolation: true,
          echoCancellation: true,
          autoGainControl: false,
          noiseSuppression: true,
          channelCount: 1,
        },
        audioOutput: { deviceId: "headset" },
      });
    } finally {
      media.disconnect();
    }
  });

  test("a download's beforeunload keeps the call; only the page going lets go of it", async () => {
    const media = await connectRoom(join as never, { on });
    const room = FakeRoom.last as FakeRoom;
    expect(room.options.disconnectOnPageLeave).toBe(false);
    window.dispatchEvent(new Event("beforeunload"));
    expect(room.disconnects).toBe(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(room.disconnects).toBe(1);
    // Let go once: a second page leave finds nothing to drop.
    window.dispatchEvent(new Event("pagehide"));
    expect(room.disconnects).toBe(1);
    media.disconnect();
  });

  test("the signal gone past the grace, media still up, shows Reconnecting; back, the call is connected", async () => {
    const media = await connectRoom(join as never, { on });
    const room = FakeRoom.last as FakeRoom;
    room.emit(mediaLib.RoomEvent.SignalReconnecting);
    await wait(SIGNAL_GRACE_MS - 500);
    expect(statuses).toEqual([]);
    await wait(700);
    expect(statuses).toEqual(["reconnecting"]);
    room.emit(mediaLib.RoomEvent.Reconnected);
    expect(statuses).toEqual(["reconnecting", "connected"]);
    media.disconnect();
  });

  test("a signal blip shorter than the grace shows nothing", async () => {
    const media = await connectRoom(join as never, { on });
    const room = FakeRoom.last as FakeRoom;
    room.emit(mediaLib.RoomEvent.SignalReconnecting);
    await wait(100);
    room.emit(mediaLib.RoomEvent.Reconnected);
    await wait(SIGNAL_GRACE_MS);
    expect(statuses).toEqual(["connected"]);
    media.disconnect();
  });

  test("a background picked with the camera off waits for it, and goes on when the camera does", async () => {
    let failed = 0;
    const media = await connectRoom(join as never, { on: { ...on, backgroundFailed: () => void failed++ } });
    await media.setCamera(true);
    await media.setCamera(false);
    // The track turned off is stopped: nothing is put on it, and the pick is no failure.
    await media.setBackground({ id: "blur-strong", kind: "blur", radius: 20 } as never);
    expect(applied).toEqual([]);
    await media.setCamera(true);
    expect(applied).toEqual(["blur-strong"]);
    expect(failed).toBe(0);
    media.disconnect();
  });
});
