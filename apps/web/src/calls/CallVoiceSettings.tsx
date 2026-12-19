import {
  type Agent,
  ApiError,
  CALL_AUDIO_MODES,
  type CallAudioEdit,
  type CallAudioKey,
  type CallAudioMode,
  type CallAudioSettings,
  type CallAudioSupport,
  type CallSpeechSpeed,
  callAudioKey,
  callKeys,
  isCallVoice,
  LIVE_DEFAULTS,
  LIVE_MINUTES,
  LIVE_TIMINGS,
  LIVE_VOICES,
  type LivePreferences,
  useAgents,
  useApi,
  useCallAudioSettings,
  type VoiceListing,
} from "@agenteschat/client";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  Button,
  Card,
  CardHeader,
  Disclosure,
  Field,
  Input,
  Locked,
  Section,
  Segmented,
  Select,
  SettingNote,
  SettingRow,
} from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { SpeedField } from "./CallSpeed";
import { CallVoiceSample } from "./CallVoiceSample";
import { LocalSpeedSample, LocalVoiceOptions } from "./VoiceCallsCard";

type Page = "calls" | "agents" | "messages";
type Selection = CallAudioMode | "inherit";
type Commit = (edit: CallAudioEdit) => Promise<boolean>;
const engines = {
  live: "GPT-Live 1.2",
  gemini: "Gemini Live 1",
  openai: "GPT-Realtime 2.1",
  elevenlabs: "ElevenLabs v4 Turbo",
};
const companies = { gemini: "Google", openai: "OpenAI", elevenlabs: "ElevenLabs" };

/** Installed only when the private operator advertises the audio protocol. Voice notes keep their original panel. */
export function CallVoiceSettings({ support, children }: { support: CallAudioSupport; children: ReactNode }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [page, setPage] = useState<Page>("calls");
  const settings = useCallAudioSettings(org.id, page !== "messages");
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const api = useApi();
  const toast = useToast();
  const qc = useQueryClient();
  const data = settings.data;
  // A password goes straight to the server. Never keep one in a cached mutation or persist it for replay.
  const commit: Commit = async (edit) => {
    if (!data || writing.current) return false;
    writing.current = true;
    setBusy(true);
    try {
      const next = await api.calls.editAudio(org.id, { revision: data.revision, ...edit });
      await qc.cancelQueries({ queryKey: callKeys.audio(org.id) });
      qc.setQueryData(callKeys.audio(org.id), next);
      void qc.invalidateQueries({ queryKey: callKeys.available(org.id) });
      toast.show(
        t(
          edit.action === "key"
            ? "callAudio.stored"
            : edit.action === "remove"
              ? "callAudio.removed"
              : "callAudio.saved",
        ),
      );
      return true;
    } catch (e) {
      toast.show(errorText(t, e), "error");
      if (e instanceof ApiError && e.code === "call_audio_stale") void settings.refetch();
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="voice-setup">
      <Segmented<Page>
        block
        label={t("callAudio.title")}
        value={page}
        disabled={busy}
        onValueChange={setPage}
        options={[
          { value: "calls", label: t("callAudio.calls") },
          { value: "agents", label: t("callAudio.agents") },
          { value: "messages", label: t("voiceSetup.switch.title") },
        ]}
      />
      {page === "messages" ? (
        children
      ) : settings.isError ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : !data ? (
        <LoadingList />
      ) : (
        <Locked when={busy}>
          {page === "calls" ? (
            <div className="voice-setup">
              <Card aria-label={t("callAudio.defaults")} className="voice-card">
                <CardHeader icon="call" title={t("callAudio.defaults")} subtitle={t("callAudio.independent")} />
                <ModeEditor
                  canSpeed={support.speechSpeed}
                  canCaption={support.captionCheck}
                  canLive={support.liveSessions}
                  data={data}
                  commit={commit}
                  busy={busy}
                />
              </Card>
              <Card aria-label={t("callAudio.local")} className="voice-card">
                <CardHeader icon="volume" title={t("callAudio.local")} />
                {support.transcriptionModel && (
                  <SettingRow title={t("callAudio.transcript")} sub={support.transcriptionModel} />
                )}
                {support.speechModel && <SettingRow title={t("callAudio.synthesis")} sub={support.speechModel} />}
                <SettingNote icon="info">{t("callAudio.localInfo")}</SettingNote>
              </Card>
            </div>
          ) : (
            <AgentChoices
              canSpeed={support.speechSpeed}
              canCaption={support.captionCheck}
              canLive={support.liveSessions}
              data={data}
              commit={commit}
              busy={busy}
            />
          )}
        </Locked>
      )}
    </div>
  );
}

function AgentChoices({
  data,
  commit,
  busy,
  canSpeed,
  canLive,
  canCaption,
}: {
  data: CallAudioSettings;
  commit: Commit;
  busy: boolean;
  canSpeed?: boolean;
  canLive?: boolean;
  canCaption?: boolean;
}) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const list = useAgents(org.id);
  const [id, setId] = useState<string | null>(null);
  const agents = (list.data ?? []).filter((a) => !a.former && managesAgent(a));
  if (list.isPending) return <LoadingList />;
  if (list.isError) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  const selected = agents.find((a) => a.id === id) ?? agents[0];
  if (!selected) return <SettingNote icon="info">{t("callAudio.empty")}</SettingNote>;
  return (
    <Card className="voice-card" aria-label={t("callAudio.agents")}>
      <CardHeader icon="volume" title={t("callAudio.agents")} subtitle={t("callAudio.agentInfo")} />
      <Field label={t("callAudio.agent")}>
        <Select
          value={selected.id}
          onValueChange={setId}
          options={agents.map((agent) => {
            const choice = data.agents.find((c) => c.agentId === agent.id);
            const mode = choice?.mode ?? data.mode;
            const description = mode === "standard" ? t("callAudio.standard") : engines[mode];
            return {
              value: agent.id,
              label: agent.name,
              leading: <AgentAvatar agent={agent} name={agent.name} size="xs" />,
              description: choice?.mode ? description : t("callAudio.inherit", { model: description }),
            };
          })}
        />
      </Field>
      <ModeEditor
        key={selected.id}
        canSpeed={canSpeed}
        canLive={canLive}
        canCaption={canCaption}
        data={data}
        agent={selected}
        commit={commit}
        busy={busy}
      />
    </Card>
  );
}

function ModeEditor({
  canSpeed,
  canLive,
  canCaption,
  data,
  agent,
  commit,
  busy,
}: {
  data: CallAudioSettings;
  agent?: Agent;
  canSpeed?: boolean;
  canLive?: boolean;
  canCaption?: boolean;
  commit: Commit;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const current = agent ? data.agents.find((a) => a.agentId === agent.id) : undefined;
  const standardSpeed = data.speed ?? 1;
  const savedSpeed = agent ? (current?.speed ?? null) : standardSpeed;
  const [draftSpeed, setSpeed] = useState<CallSpeechSpeed | null>();
  const speed = draftSpeed === undefined ? savedSpeed : draftSpeed;
  const effective = canSpeed ? (speed ?? standardSpeed) : 1;
  const saved: Selection = agent ? (current?.mode ?? "inherit") : data.mode;
  const [draft, setDraft] = useState<Selection | null>(null);
  const [different, setDifferent] = useState<string | null>(null);
  const choice = draft ?? saved;
  const mode = choice === "inherit" ? data.mode : choice;
  const keyReady = mode === "standard" || data.configured.includes(callAudioKey(mode));
  const [draftCaption, setCaption] = useState<boolean | null>();
  const savedCaption = agent ? (current?.captionCheck ?? null) : data.captionCheck === true;
  const caption = draftCaption === undefined ? savedCaption : draftCaption;
  const captionChanged = canCaption && choice === "openai" && caption !== savedCaption;
  const [draftLive, setLive] = useState<LivePreferences>();
  const savedLive = current?.live ?? data.live ?? LIVE_DEFAULTS;
  const live = draftLive ?? savedLive;
  const liveChanged =
    mode === "live" &&
    choice !== "inherit" &&
    canLive &&
    (live.minutes !== savedLive.minutes || live.eagerness !== savedLive.eagerness);
  const original = mode === "standard" ? "" : agent ? (current?.voices[mode] ?? "") : (data.voices[mode] ?? "");
  const voice = different ?? original;
  // Only an agent can fall back to the workspace voice. Clearing the workspace id must also
  // clear its preview and require a new selection before saving.
  const useDefault = agent && (!voice || (choice === "inherit" && saved !== "inherit"));
  const selected = mode === "standard" ? "" : useDefault ? data.voices[mode] : voice;
  const valid = choice === "inherit" || mode === "standard" || !!(keyReady && selected && isCallVoice(mode, selected));
  const voiceChanged = choice !== saved || (mode !== "standard" && choice !== "inherit" && voice !== original);
  const dirty = voiceChanged || liveChanged || captionChanged || (canSpeed && speed !== savedSpeed);
  const label = (id: CallAudioMode) => (id === "standard" ? t("callAudio.standard") : engines[id]);
  const info =
    mode === "standard"
      ? t("callAudio.standardInfo")
      : mode === "elevenlabs"
        ? t("callAudio.readInfo")
        : mode === "live"
          ? t("callAudio.livePolicy")
          : t("callAudio.liveInfo", { name: companies[mode] });
  const apply = async () => {
    if (!valid || !dirty) return;
    const ok = await commit(
      agent
        ? {
            action: "agent",
            agentId: agent.id,
            ...(captionChanged ? { captionCheck: caption } : {}),
            ...(canSpeed ? { speed } : {}),
            ...(liveChanged ? { live } : {}),
            mode: choice === "inherit" ? null : mode,
            ...(voiceChanged ? { voice: choice === "inherit" || mode === "standard" ? null : voice || null } : {}),
          }
        : {
            action: "default",
            mode,
            ...(captionChanged ? { captionCheck: caption === true } : {}),
            ...(mode === "standard" ? {} : { voice }),
            ...(canSpeed ? { speed: effective } : {}),
            ...(liveChanged ? { live } : {}),
          },
    );
    if (ok) {
      setSpeed(undefined);
      setLive(undefined);
      setCaption(undefined);
      setDraft(null);
      setDifferent(null);
    }
  };
  return (
    <div className="voice-setup">
      <div className="voice-setup__pair">
        <Field label={t("callAudio.mode")} className="voice-setup__which">
          <Select<Selection>
            value={choice}
            onValueChange={(v) => {
              setDraft(v);
              setLive(undefined);
              setCaption(undefined);
              setDifferent(null);
            }}
            options={[
              ...(agent
                ? [{ value: "inherit" as const, label: t("callAudio.inherit", { model: label(data.mode) }) }]
                : []),
              ...CALL_AUDIO_MODES.filter((item) => item !== "live" || canLive || saved === "live").map((value) => ({
                value,
                label: label(value),
                description: t(
                  value === "standard"
                    ? "callAudio.standard"
                    : value === "elevenlabs"
                      ? "callAudio.synthesis"
                      : "callAudio.live",
                ),
              })),
            ]}
          />
        </Field>
        {choice !== "inherit" && mode !== "standard" && mode !== "elevenlabs" && (
          <Field label={t("agentPage.voice.voice")} className="voice-setup__which">
            <Select
              value={voice}
              placeholder={t("callAudio.chooseVoice")}
              onValueChange={setDifferent}
              options={[
                ...(agent ? [{ value: "", label: t("callAudio.inherit", { model: data.voices[mode] }) }] : []),
                ...LIVE_VOICES[mode].map((v) => ({ value: v, label: v })),
              ]}
            />
          </Field>
        )}
        {canSpeed && <SpeedField value={speed} set={setSpeed} inherit={agent ? standardSpeed : undefined} />}
      </div>
      {canLive && choice === "live" && <LiveControls value={live} onChange={setLive} />}
      {canCaption && choice === "openai" && keyReady && (
        <>
          <Field label={t("callAudio.captionCheck")} className="voice-setup__which">
            <Select
              value={caption === null ? "inherit" : caption ? "pt" : "local"}
              onValueChange={(v) => setCaption(v === "inherit" ? null : v === "pt")}
              options={[
                ...(agent
                  ? [
                      {
                        value: "inherit",
                        label: t("callAudio.inherit", {
                          model: data.captionCheck ? "GPT-Transcribe" : t("callAudio.localCheck"),
                        }),
                      },
                    ]
                  : []),
                { value: "local", label: t("callAudio.localCheck") },
                { value: "pt", label: "GPT-Transcribe" },
              ]}
            />
          </Field>
          <SettingNote icon="info">{t("callAudio.captionCost")}</SettingNote>
        </>
      )}
      <SettingNote icon="info" live>
        {info}
      </SettingNote>
      {mode !== "standard" && choice !== "inherit" && (
        <>
          <Credentials
            key={mode}
            provider={callAudioKey(mode)}
            connected={keyReady}
            busy={busy}
            commit={async (edit) => {
              const ok = await commit(edit);
              if (ok) {
                setDifferent(null);
                if (edit.action === "remove") {
                  setDraft(null);
                  setLive(undefined);
                  setCaption(undefined);
                }
              }
              return ok;
            }}
          />
          {mode === "elevenlabs" && keyReady && data.revision && (
            <ElevenPicker
              key={data.revision}
              voice={voice}
              revision={data.revision}
              inherit={agent ? data.voices.elevenlabs : undefined}
              onChange={setDifferent}
            />
          )}
        </>
      )}
      {mode !== "standard" &&
        (mode !== "live" || canLive) &&
        keyReady &&
        data.revision &&
        selected &&
        isCallVoice(mode, selected) && (
          <CallVoiceSample speed={effective} provider={mode} voice={selected} revision={data.revision} busy={busy} />
        )}
      {canSpeed && mode === "standard" && (!agent || voiceChanged) && (
        <LocalSpeedSample agent={agent} speed={effective} />
      )}
      {dirty && (
        <div className="ac-acts">
          <Button variant="primary" disabled={!valid} loading={busy} onClick={() => void apply()}>
            {voiceChanged && mode !== "standard" && choice !== "inherit"
              ? t("callAudio.activate", { model: label(mode) })
              : t("common.save")}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setDraft(null);
              setDifferent(null);
              setSpeed(undefined);
              setLive(undefined);
              setCaption(undefined);
            }}
          >
            {t("common.cancel")}
          </Button>
        </div>
      )}
      {agent && mode === "standard" && !voiceChanged && (
        <Section title={t("callAudio.synthesis")}>
          <LocalVoiceOptions agent={agent} editable={!busy} speed={effective} />
        </Section>
      )}
    </div>
  );
}

function LiveControls({ value, onChange }: { value: LivePreferences; onChange: (value: LivePreferences) => void }) {
  const { t, i18n } = useTranslation();
  const minutes = new Intl.NumberFormat(i18n.language, { style: "unit", unit: "minute" });
  const timing = { low: t("callAudio.patient"), medium: t("callAudio.balanced"), high: t("callAudio.quick") };
  return (
    <div className="voice-setup__pair">
      <Field label={t("callAudio.responseTiming")} className="voice-setup__which">
        <Select
          value={value.eagerness}
          onValueChange={(eagerness: LivePreferences["eagerness"]) => onChange({ ...value, eagerness })}
          options={LIVE_TIMINGS.map((id) => ({ value: id, label: timing[id] }))}
        />
      </Field>
      <Field
        label={t("callAudio.liveLimit")}
        hint={{ name: t("callAudio.liveLimit"), text: t("callAudio.liveCost") }}
        className="voice-setup__which"
      >
        <Select
          value={String(value.minutes)}
          onValueChange={(v) => {
            const selected = LIVE_MINUTES.find((n) => String(n) === v);
            if (selected) onChange({ ...value, minutes: selected });
          }}
          options={LIVE_MINUTES.map((n) => ({ value: String(n), label: minutes.format(n) }))}
        />
      </Field>
    </div>
  );
}

function Credentials({
  provider,
  connected,
  busy,
  commit,
}: {
  provider: CallAudioKey;
  connected: boolean;
  busy: boolean;
  commit: Commit;
}) {
  const { t } = useTranslation();
  const name = companies[provider];
  const input = useRef<HTMLInputElement>(null);
  const [canSave, setCanSave] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const save = () => {
    const field = input.current;
    if (!field || busy || !canSave) return;
    const apiKey = field.value.trim();
    field.value = "";
    setCanSave(false);
    setConfirm(false);
    void commit({ action: "key", provider, apiKey });
  };
  const fields = (
    <div className="voice-setup__field">
      <Field label={t("voiceSetup.provider.key", { name })}>
        <span className="voice-setup__line">
          <Input
            ref={input}
            type="password"
            maxLength={512}
            autoComplete="new-password"
            spellCheck={false}
            onChange={(e) => setCanSave(/^[\x21-\x7e]{10,512}$/.test(e.currentTarget.value.trim()))}
          />
          <Button onClick={save} disabled={!canSave || busy}>
            {t("callAudio.saveKey")}
          </Button>
        </span>
      </Field>
      <SettingNote icon="lock">{t(connected ? "callAudio.replace" : "callAudio.keyInfo")}</SettingNote>
      {connected && (
        <div className="ac-acts">
          <Button
            variant="ghost"
            className="ac-btn--danger"
            disabled={busy}
            onClick={() => {
              if (confirm) void commit({ action: "remove", provider });
              else setConfirm(true);
            }}
          >
            {confirm ? t("common.removeName", { name }) : t("settings.remove")}
          </Button>
          {confirm && (
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              {t("common.cancel")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
  return connected ? <Disclosure summary={t("callAudio.connected", { name })}>{fields}</Disclosure> : fields;
}

function ElevenPicker({
  voice,
  inherit,
  revision,
  onChange,
}: {
  voice: string;
  inherit?: string;
  revision: string;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const [reading, setReading] = useState(false);
  const [options, setOptions] = useState<VoiceListing[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const read = async () => {
    setReading(true);
    setFailure(null);
    try {
      const list = await api.calls.audioVoices(org.id, revision);
      setOptions(list);
      if (!list.length) setFailure(t("callAudio.libraryError"));
    } catch (e) {
      setFailure(errorText(t, e));
    } finally {
      setReading(false);
    }
  };
  return (
    <div className="voice-setup__field">
      {options?.length ? (
        <Field label={t("agentPage.voice.voice")}>
          <Select
            value={voice}
            placeholder={t("callAudio.chooseVoice")}
            onValueChange={onChange}
            options={[
              ...(inherit ? [{ value: "", label: t("callAudio.inherit", { model: inherit }) }] : []),
              ...(voice && !options.some((v) => v.id === voice) ? [{ value: voice, label: voice }] : []),
              ...options.map((v) => ({ value: v.id, label: v.name.trim() || v.id })),
            ]}
          />
        </Field>
      ) : null}
      <Field
        label={t("callAudio.voiceId")}
        error={failure ?? (voice && !isCallVoice("elevenlabs", voice) ? t("callAudio.incomplete") : undefined)}
      >
        <span className="voice-setup__line">
          <Input
            value={voice}
            placeholder={inherit ? t("callAudio.inherit", { model: inherit }) : undefined}
            onChange={(e) => onChange(e.target.value.trim())}
            autoComplete="off"
            spellCheck={false}
          />
          <Button loading={reading} onClick={() => void read()}>
            {t("callAudio.browse")}
          </Button>
        </span>
      </Field>
    </div>
  );
}
