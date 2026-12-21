import { micConstraints, type NoiseSuppression } from "@agenteschat/client/lib/call-audio";
import type { LocalAudioTrack } from "livekit-client";
import type { NoiseFilter } from "./noise";

type Processor = Parameters<LocalAudioTrack["setProcessor"]>[0];

/** Filter only the local microphone LiveKit already owns. Changing a preference must never
 * acquire a second stream, unmute anyone or touch a shared screen. */
export function roomNoise(
  initial: NoiseSuppression,
  mic: () => LocalAudioTrack | undefined,
  fallback: (kept?: NoiseSuppression) => void,
) {
  let noise = initial;
  let sending = false;
  let closed = false;
  let active: Processor | undefined;
  let tail = Promise.resolve();

  const standard = (track: LocalAudioTrack) => {
    if (closed || mic() !== track || noise !== "strong") return;
    noise = "standard";
    fallback();
  };

  // LiveKit restarts the processor when a device changes. It destroys it on disconnect, even
  // when initialization hasn't resolved. Every output belongs to exactly one raw input.
  const processorFor = (track: LocalAudioTrack) => {
    let filter: NoiseFilter | undefined;
    let version = 0;
    const release = () => {
      delete processor.processedTrack;
      const old = filter;
      filter = undefined;
      old?.stop();
    };
    const load: Processor["init"] = async ({ track: raw }) => {
      const mine = ++version;
      const next = await import("./noise").then((n) => n.startNoiseFilter(raw)).catch(() => null);
      if (mine !== version || closed || active !== processor || mic() !== track || noise !== "strong") {
        next?.stop();
        return;
      }
      release();
      if (!next) return standard(track);
      filter = next;
      next.track.enabled = sending && !track.isMuted;
      processor.processedTrack = next.track;
    };
    const processor: Processor = {
      name: "rnnoise",
      init: load,
      restart: load,
      async destroy() {
        version++;
        release();
      },
    };
    return processor;
  };

  const sync = async () => {
    const track = mic();
    if (closed || !sending || !track || track.isMuted) return;
    if (active && active !== track.getProcessor()) {
      await active.destroy();
      active = undefined;
    }
    if (active && (noise !== "strong" || !active.processedTrack)) {
      await track.stopProcessor();
      active = undefined;
    }
    const constraints = micConstraints(noise);
    if (track.constraints.noiseSuppression !== constraints.noiseSuppression) await track.applyConstraints(constraints);
    if (closed || !sending || track !== mic() || track.isMuted || noise !== "strong") return;
    if (!active) {
      if (track.getProcessor()) return standard(track);
      const processor = processorFor(track);
      active = processor;
      try {
        await track.setProcessor(processor);
      } catch {
        if (track.getProcessor() === processor) await track.stopProcessor().catch(() => {});
        await processor.destroy();
        active = undefined;
        standard(track);
      }
    }
    if (active?.processedTrack)
      active.processedTrack.enabled = !closed && sending && !track.isMuted && track === mic() && noise === "strong";
  };
  // Device and reconnect events may race a menu choice. Serialize the work and always read
  // the latest choice. Muting and leaving never have to wait for the audio worklet.
  const refresh = () => {
    tail = tail.then(async () => {
      const track = mic();
      const choice = noise;
      try {
        await sync();
      } catch {
        // Failure to change a filter is not a failed microphone start: never mark a live mic as muted.
        if (closed || !track || mic() !== track || noise !== choice) return;
        noise = active?.processedTrack ? "strong" : track.constraints.noiseSuppression === false ? "off" : "standard";
        fallback(noise);
      }
    });
    return tail;
  };
  return {
    constraints: () => micConstraints(noise),
    choose(next: NoiseSuppression) {
      noise = next;
      return refresh();
    },
    mute() {
      sending = false;
      if (active?.processedTrack) active.processedTrack.enabled = false;
    },
    unmute() {
      sending = true;
      return refresh();
    },
    refresh,
    close() {
      closed = true;
      sending = false;
      void active?.destroy();
      active = undefined;
    },
  };
}
