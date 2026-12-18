import { CALL_SPEECH_SPEEDS, type CallSpeechSpeed, useApi } from "@agenteschat/client";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { Button, Field, Menu, MenuNote, MenuRadioGroup, MenuSub, Select } from "@agenteschat/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

function useSpeechSpeeds() {
  const { i18n, t } = useTranslation();
  const format = (speed: CallSpeechSpeed) => `${speed.toLocaleString(i18n.language)}×`;
  const options = (saved?: CallSpeechSpeed) =>
    CALL_SPEECH_SPEEDS.map((speed) => ({
      value: String(speed),
      label: speed === saved ? t("callAudio.savedSpeed", { speed: format(speed) }) : format(speed),
    }));
  return { format, options };
}

export function SpeedField({
  value,
  inherit,
  set,
}: {
  value: CallSpeechSpeed | null;
  inherit?: CallSpeechSpeed;
  set: (speed: CallSpeechSpeed | null) => void;
}) {
  const { t } = useTranslation();
  const { format, options } = useSpeechSpeeds();
  return (
    <Field label={t("callAudio.speed")} className="voice-setup__which">
      <Select
        value={value === null ? "inherit" : String(value)}
        onValueChange={(v) => set(CALL_SPEECH_SPEEDS.find((s) => String(s) === v) ?? null)}
        options={[
          ...(inherit ? [{ value: "inherit", label: t("callAudio.inherit", { model: format(inherit) }) }] : []),
          ...options(),
        ]}
      />
    </Field>
  );
}

type SpeakingMember = CallMember & { speechSpeed: NonNullable<CallMember["speechSpeed"]> };

/** The current speed comes back in the same room attributes on all devices. Do not
 * guess success, write a preference, or replay a request after a reconnect. */
export function CallSpeed({ agents, orgId, callId }: { agents: CallMember[]; orgId: string; callId: string }) {
  const { t } = useTranslation();
  const { format, options } = useSpeechSpeeds();
  const dir = useDirectory(orgId);
  const api = useApi();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const targets = agents.filter(
    (a): a is SpeakingMember =>
      a.kind === "agent" && !!a.speechSpeed && a.voice !== "capped" && dir.anyAgent(a.id)?.canTalk !== false,
  );
  if (!targets.length) return null;
  const single = targets.length === 1 ? targets[0] : undefined;
  const name = (a: SpeakingMember) => dir.anyAgent(a.id)?.name ?? t("channel.unknownPerson");
  const change = async (a: SpeakingMember, v: string) => {
    const speed = CALL_SPEECH_SPEEDS.find((s) => String(s) === v);
    if (!speed || speed === a.speechSpeed.value || pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      await api.calls.setSpeechSpeed(orgId, callId, a.id, speed, a.speechSpeed.revision);
    } catch {
      toast.show(t("callAudio.speedFailed"), "error");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const choices = (a: SpeakingMember) => (
    <MenuRadioGroup
      label={name(a)}
      value={String(a.speechSpeed.value)}
      options={options(a.speechSpeed.saved)}
      onValueChange={(v) => void change(a, v)}
    />
  );
  return (
    <Menu
      side="top"
      align="center"
      label={t("callAudio.speed")}
      trigger={
        <Button
          size="sm"
          icon="volume"
          loading={saving}
          aria-label={
            single ? t("callAudio.currentSpeed", { speed: format(single.speechSpeed.value) }) : t("callAudio.speed")
          }
          title={t("callAudio.speed")}
        >
          {single ? format(single.speechSpeed.value) : t("callAudio.speed")}
        </Button>
      }
    >
      <MenuNote>{t("callAudio.roomSpeed")}</MenuNote>
      {single
        ? choices(single)
        : targets.map((a) => (
            <MenuSub
              key={a.id}
              label={t("callAudio.namedSpeed", { name: name(a), speed: format(a.speechSpeed.value) })}
            >
              {choices(a)}
            </MenuSub>
          ))}
    </Menu>
  );
}
