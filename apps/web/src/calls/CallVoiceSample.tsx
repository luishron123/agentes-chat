import { type CallAudioProvider, type CallSpeechSpeed, useApi } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Button, SettingRow, stopVoicePlayback } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { previewLang, usePreviewSpeed } from "./VoiceCallsCard";

interface SampleProps {
  speed: CallSpeechSpeed;
  revision: string;
  provider: CallAudioProvider;
  voice: string;
  busy: boolean;
}

/** Keep a handful of samples only while comparing voices in this editor. No persistent or shared cache. */
export function CallVoiceSample(props: SampleProps) {
  const { org } = useOrg();
  const { i18n } = useTranslation();
  const lang = previewLang(i18n.language);
  return <Samples key={`${org.id}/${props.revision}/${props.provider}/${lang}`} {...props} />;
}

function Samples(props: SampleProps) {
  const cache = useRef(new Map<string, Blob>());
  return <Player key={props.voice} {...props} cache={cache.current} />;
}

function Player({ speed, revision, provider, voice, busy, cache }: SampleProps & { cache: Map<string, Blob> }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const current = useRef<AbortController | null>(null);
  const sample = usePreviewSpeed(speed);
  const [state, setState] = useState<"idle" | "loading" | "playing">("idle");
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const stop = () => {
    current.current?.abort();
    current.current = null;
    setState("idle");
  };
  const play = async () => {
    if (current.current) return stop();
    const controller = new AbortController();
    const { signal } = controller;
    current.current = controller;
    setFailure(null);
    setState("loading");
    try {
      let blob = cache.get(voice);
      if (!blob) {
        const { wav } = await api.calls.audioSample(
          org.id,
          { provider, voice, revision, confirm: true, lang: previewLang(i18n.language) },
          signal,
        );
        if (signal.aborted) return;
        const data = Uint8Array.from(atob(wav), (c) => c.charCodeAt(0));
        blob = new Blob([data], { type: "audio/wav" });
        if (cache.size >= 6) cache.delete(cache.keys().next().value as string);
        cache.set(voice, blob);
      }
      stopVoicePlayback();
      const audio = new Audio();
      const url = URL.createObjectURL(blob);
      signal.addEventListener(
        "abort",
        () => {
          audio.onended = audio.onerror = null;
          audio.pause();
          if (sample.element.current === audio) sample.element.current = null;
          audio.removeAttribute("src");
          URL.revokeObjectURL(url);
        },
        { once: true },
      );
      audio.onended = stop;
      audio.onerror = () => {
        stop();
        setFailure(t("callAudio.playFailed"));
      };
      audio.src = url;
      sample.attach(audio);
      setState("playing");
      await audio.play();
    } catch (e) {
      if (signal.aborted) return;
      stop();
      setFailure(cache.has(voice) ? t("callAudio.playFailed") : errorText(t, e));
    }
  };
  const cached = cache.has(voice);
  return (
    <SettingRow
      title={t("callAudio.audition")}
      sub={t(cached ? "callAudio.noCharge" : "callAudio.charge")}
      status={failure ?? (state === "loading" ? t("callAudio.preparing") : undefined)}
    >
      <Button
        size="sm"
        icon={state === "idle" ? "play" : "pause"}
        disabled={busy && state === "idle"}
        onClick={() => void play()}
      >
        {state === "loading"
          ? t("common.cancel")
          : state === "playing"
            ? t("agentPage.voice.stop")
            : t(cached ? "callAudio.replay" : "callAudio.sample")}
      </Button>
    </SettingRow>
  );
}
