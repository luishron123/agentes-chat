import { useApi } from "@agenteschat/client";
import { Button, Input, Segmented, stopPlayback } from "@agenteschat/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { clamp, interval, type MediaFile, other, type Pair, position, type Side, sides, tick } from "./decision";

export interface Cursor {
  side: Side;
  time: number;
  end?: number;
}
export interface Seek {
  side: Side;
  time: number;
}

export function VideoPair({
  files,
  side,
  choose,
  report,
  seek,
  header,
}: {
  files: Pair<MediaFile>;
  side: Side;
  choose: (s: Side) => void;
  report: (at: Cursor) => void;
  seek: Seek | null;
  header: (s: Side) => React.ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const elements = useRef<Pair<HTMLVideoElement | null>>({ A: null, B: null });
  const [durations, setDurations] = useState({ A: 0, B: 0 });
  const [times, setTimes] = useState({ A: 0, B: 0 });
  const [start, setStart] = useState<Seek | null>(null);
  const [play, setPlay] = useState(false);
  const [linked, setLinked] = useState(true);
  const [offset, setOffset] = useState(0);
  const [sound, setSound] = useState<Side | "off">("B");
  const [error, setError] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const turn = useRef(0);
  const { min, max } = interval(durations, side, offset, linked);
  const ready = durations.A > 0 && durations.B > 0 && !error;
  const paint = useCallback(() => {
    const { A, B } = elements.current;
    if (A && B) setTimes({ A: A.currentTime, B: B.currentTime });
  }, []);
  const pause = useCallback(() => {
    turn.current++;
    for (const v of Object.values(elements.current)) v?.pause();
    setPlay(false);
    paint();
  }, [paint]);
  useLayoutEffect(() => {
    stopPlayback();
    const vs = elements.current;
    return () => {
      turn.current++;
      for (const v of Object.values(vs)) v?.pause();
    };
  }, []);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) pause();
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [pause]);
  const move = useCallback(
    (s: Side, seconds: number, locked = linked, delay = offset) => {
      const pair = elements.current;
      if (!ready) return;
      const loc = position(durations, s, seconds, delay);
      for (const name of sides) {
        const v = pair[name];
        if (!v || (!locked && name !== s)) continue;
        v.currentTime = clamp(locked ? loc[name] : seconds, 0, durations[name]);
      }
      paint();
    },
    [ready, linked, offset, durations, paint],
  );
  const visited = useRef<Seek | null>(null);
  useEffect(() => {
    if (!ready || !seek || visited.current === seek) return;
    visited.current = seek;
    pause();
    choose(seek.side);
    setStart(null);
    if (linked) {
      const span = interval(durations, seek.side, offset, true);
      if (seek.time < span.min || seek.time > span.max) {
        setLinked(false);
        move(seek.side, seek.time, false);
        return;
      }
    }
    move(seek.side, seek.time);
  }, [choose, move, pause, ready, seek, linked, durations, offset]);
  useEffect(() => {
    const a = times[side];
    const b = start?.side === side ? start.time : a;
    report({ side, time: Math.min(a, b), ...(Math.abs(a - b) > 0.005 ? { end: Math.max(a, b) } : {}) });
  }, [times, start, side, report]);
  const prev = useRef(side);
  useLayoutEffect(() => {
    if (prev.current !== side) {
      prev.current = side;
      pause();
      setStart(null);
      if (!linked) setSound(side);
    }
  }, [side, linked, pause]);

  // A pending play() can reject after the user has already paused, sought or started again.
  // An intentional pause to let the other decoder catch up can also abort play().
  const resume = useCallback(
    (v: HTMLVideoElement, epoch: number) => {
      void v.play().catch((e: unknown) => {
        if (turn.current !== epoch || (v.paused && e instanceof DOMException && e.name === "AbortError")) return;
        pause();
        setBlocked(true);
      });
    },
    [pause],
  );
  useEffect(() => {
    if (!play) return;
    const epoch = turn.current;
    let frame = 0,
      last = 0;
    const update = (now: number) => {
      const lead = elements.current[side],
        mate = elements.current[other(side)];
      if (turn.current !== epoch || !lead || !mate) return;
      if (lead.currentTime >= max || lead.ended || (linked && mate.ended)) {
        pause();
        move(side, max);
        return;
      }
      if (now - last >= 70) {
        last = now;
        // Never let the faster decoder advance alone during a stall.
        if (
          linked &&
          ((!lead.seeking && lead.readyState < 3) || (!mate.seeking && mate.readyState < 3)) &&
          !lead.paused &&
          !mate.paused
        ) {
          if (lead.readyState < 3 && mate.readyState >= 3) mate.pause();
          if (mate.readyState < 3 && lead.readyState >= 3) lead.pause();
        }
        if (linked && lead.readyState >= 3 && mate.readyState >= 3) {
          const desired = position(durations, side, lead.currentTime, offset)[other(side)];
          if (!mate.seeking && Math.abs(mate.currentTime - desired) > 0.12) mate.currentTime = desired;
          for (const v of [lead, mate]) if (v.paused && !v.ended) resume(v, epoch);
        }
        paint();
      }
      frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [play, linked, side, durations, offset, max, pause, move, paint, resume]);
  const toggle = () => {
    if (play) {
      pause();
      return;
    }
    stopPlayback();
    const epoch = ++turn.current;
    setBlocked(false);
    if (times[side] >= max - 0.01) move(side, min);
    for (const s of sides) {
      const v = elements.current[s];
      if (!v || (!linked && side !== s)) continue;
      v.muted = s !== sound;
      resume(v, epoch);
    }
    setPlay(true);
  };
  const sync = (aligned: boolean) => {
    pause();
    setStart(null);
    const diff = aligned ? times.B - times.A : 0;
    setOffset(diff);
    setLinked(true);
    move(side, aligned ? times[side] : 0, true, diff);
  };
  return (
    <>
      <div className="compare-grid">
        {sides.map((s) => (
          <section className="compare-side" key={s} data-active={side === s}>
            {header(s)}
            <div className="compare-screen">
              <video
                ref={(v) => {
                  elements.current[s] = v;
                }}
                src={`${api.artifacts.fileUrl(org.id, files[s].id, { version: files[s].shownVersion })}&preview=2#t=0.001`}
                aria-label={files[s].title}
                playsInline
                muted={s !== sound}
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const duration = e.currentTarget.duration;
                  if (Number.isFinite(duration) && duration > 0) setDurations((d) => ({ ...d, [s]: duration }));
                  else setError(true);
                }}
                onEnded={() => {
                  pause();
                  if (linked) move(side, max);
                }}
                onError={() => {
                  pause();
                  setError(true);
                }}
              />
            </div>
            <div className="compare-time">
              <span>{s}</span>
              <time>
                {tick(times[s])} / {tick(durations[s])}
              </time>
            </div>
          </section>
        ))}
      </div>
      {(error || blocked) && <p role="alert">{t(error ? "reviewTools.badVideo" : "reviewTools.refused")}</p>}
      <div className="compare-bar">
        <Button variant="primary" icon={play ? "pause" : "play"} disabled={!ready || min >= max} onClick={toggle}>
          {t(play ? "files.video.pause" : "files.video.play")}
        </Button>
        <Input
          className="compare-slider"
          aria-label={t("files.video.seek")}
          type="range"
          min={min}
          max={max || 1}
          step={0.01}
          value={times[side]}
          disabled={!ready}
          onChange={(e) => {
            pause();
            move(side, Number(e.currentTarget.value));
          }}
        />
        <Button
          disabled={!ready}
          onClick={() => {
            pause();
            setStart(start ? null : { side, time: times[side] });
          }}
        >
          {start ? t("reviewTools.from", { at: tick(start.time) }) : t("reviewTools.start")}
        </Button>
      </div>
      <div className="compare-bar">
        <Button
          disabled={!ready}
          aria-pressed={linked}
          onClick={() => {
            if (linked) {
              pause();
              setLinked(false);
              setSound(side);
            } else sync(true);
          }}
        >
          {t(linked ? "reviewTools.unlink" : "reviewTools.align")}
        </Button>
        <Button variant="ghost" disabled={!ready} onClick={() => sync(false)}>
          {t("reviewTools.zero")}
        </Button>
        <span>{t("reviewTools.audio")}</span>
        <Segmented
          label={t("reviewTools.audio")}
          value={sound}
          onValueChange={setSound}
          options={[
            { value: "A", label: "A", disabled: !linked && side === "B" },
            { value: "B", label: "B", disabled: !linked && side === "A" },
            { value: "off", label: t("reviewTools.mute") },
          ]}
        />
      </div>
    </>
  );
}
