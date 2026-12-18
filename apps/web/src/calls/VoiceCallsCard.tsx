import {
  type Agent,
  CALL_LOOKS,
  CALL_VOICE_WORDS,
  type CallLook,
  type CallSpeechSpeed,
  useApi,
  useCallAudioSettings,
  useCallAudioSupport,
  useCallVoices,
  useUpdateAgent,
} from "@agenteschat/client";
import { listedVoiceId, voiceNames } from "@agenteschat/client/lib/call-card";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Button,
  Card,
  CardHeader,
  RadioCard,
  RadioGroup,
  Segmented,
  SettingNote,
  SettingRow,
  stopVoicePlayback,
} from "@agenteschat/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useCalls } from "./CallProvider";

/** The sample's language: the reader's when the voices speak it, else English. */
export const previewLang = (language: string) =>
  language.startsWith("pt") ? "pt" : language.startsWith("es") ? "es" : "en";

/**
 * Settings › Voice and calls (ADR 0297): the agent's voice, with a sample of each, and how much its face reacts in
 * calls. Saves at once. Shown only where calls are on.
 */
export function VoiceCallsCard({ agent, editable }: { agent: Agent; editable: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const support = useCallAudioSupport(org.id);
  const hasSpeed = !!support?.speechSpeed && can(org, "administrator");
  const settings = useCallAudioSettings(org.id, hasSpeed);
  const speed = hasSpeed
    ? (settings.data?.agents.find((choice) => choice.agentId === agent.id)?.speed ?? settings.data?.speed)
    : undefined;
  const update = useUpdateAgent(org.id, agent.id);
  if (!calls?.available) return null;
  const look: CallLook = agent.callLook ?? "calm";
  return (
    <Card className="agp-card agp-sec" aria-labelledby="agp-h-voice">
      <CardHeader
        id="agp-h-voice"
        icon={"volume"}
        title={t("agentPage.voice.title")}
        subtitle={t("agentPage.voice.sub", { name: agent.name })}
      />
      <SettingRow title={t("agentPage.voice.look")}>
        <Segmented
          size="sm"
          label={t("agentPage.voice.look")}
          value={look}
          disabled={!editable || update.isPending}
          onValueChange={(callLook) => update.mutate({ callLook })}
          options={CALL_LOOKS.map((value) => ({ value, label: t(`agentPage.voice.looks.${value}`) }))}
        />
      </SettingRow>
      {support && <SettingNote icon="info">{t("callAudio.localHint")}</SettingNote>}
      <LocalVoiceOptions agent={agent} editable={editable} speed={speed} />
    </Card>
  );
}

/** Adjust only an audition, never a live track. Keep the WAV reusable when the speed changes. */
export function usePreviewSpeed(speed: CallSpeechSpeed) {
  const element = useRef<HTMLAudioElement | null>(null);
  const latest = useRef(speed);
  const attach = useCallback((audio: HTMLAudioElement) => {
    element.current = audio;
    audio.preservesPitch = true;
    audio.defaultPlaybackRate = latest.current;
    audio.playbackRate = latest.current;
  }, []);
  useLayoutEffect(() => {
    latest.current = speed;
    if (element.current) attach(element.current);
  }, [speed, attach]);
  return { element, attach };
}

function useLocalSample(speed: CallSpeechSpeed) {
  const { i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const { element, attach } = usePreviewSpeed(speed);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(
    () => () => {
      element.current?.pause();
      element.current = null;
    },
    [element],
  );
  const play = (id: string) => {
    element.current?.pause();
    element.current = null;
    if (playing === id) return setPlaying(null);
    stopVoicePlayback();
    const el = new Audio(api.calls.voicePreviewUrl(org.id, id, previewLang(i18n.language)));
    const finish = () => {
      if (element.current !== el) return;
      element.current = null;
      setPlaying(null);
    };
    el.onended = el.onerror = finish;
    attach(el);
    setPlaying(id);
    void el.play().catch(finish);
  };
  return { play, playing };
}

/** A local illustration before saving, without setting any agent's voice. */
export function LocalSpeedSample({ agent, speed }: { agent?: Agent; speed: CallSpeechSpeed }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const voices = useCallVoices(org.id);
  const { play, playing } = useLocalSample(speed);
  const selected = listedVoiceId(voices.data ?? [], agent?.voiceId);
  const id = (voices.data?.find((v) => v.id === selected) ?? voices.data?.[0])?.id;
  if (!id) return null;
  return (
    <SettingRow title={t("callAudio.localSample")}>
      <Button size="sm" icon={playing ? "pause" : "play"} onClick={() => play(id)}>
        {playing ? t("agentPage.voice.stop") : t("callAudio.sample")}
      </Button>
    </SettingRow>
  );
}

/** The one local voice picker, including samples, both here and in workspace settings. */
export function LocalVoiceOptions({
  agent,
  editable,
  speed = 1,
}: {
  agent: Agent;
  editable: boolean;
  speed?: CallSpeechSpeed;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const voices = useCallVoices(org.id);
  const update = useUpdateAgent(org.id, agent.id);
  const { play, playing } = useLocalSample(speed);
  const names = useMemo(() => voiceNames(voices.data ?? [], CALL_VOICE_WORDS), [voices.data]);
  const current = listedVoiceId(voices.data ?? [], agent.voiceId);
  const label = (id: string) => {
    const v = names.get(id);
    if (!v) return "";
    const word = t(`call.voiceWords.${v.word as (typeof CALL_VOICE_WORDS)[number]}`);
    return v.n === null ? word : t("call.voiceNumbered", { word, n: v.n });
  };
  return (
    <>
      {" "}
      {voices.isPending ? (
        <LoadingList />
      ) : (
        <RadioGroup
          className="call-voices"
          aria-label={t("agentPage.voice.voice")}
          value={current ?? ""}
          onValueChange={(voiceId) => update.mutate({ voiceId })}
        >
          {(voices.data ?? []).map((v) => (
            <RadioCard
              key={v.id}
              id={`voice-${v.id}`}
              value={v.id}
              checked={current === v.id}
              disabled={!editable || update.isPending}
              title={label(v.id)}
              aside={
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon={playing === v.id ? "pause" : "play"}
                  aria-label={
                    playing === v.id ? t("agentPage.voice.stop") : t("agentPage.voice.play", { word: label(v.id) })
                  }
                  title={
                    playing === v.id ? t("agentPage.voice.stop") : t("agentPage.voice.play", { word: label(v.id) })
                  }
                  aria-pressed={playing === v.id}
                  onClick={(e) => {
                    e.preventDefault();
                    play(v.id);
                  }}
                />
              }
            />
          ))}
        </RadioGroup>
      )}
    </>
  );
}
