import { useTeamWeekPrefs } from "@agenteschat/client";
import { type Field, type Panel, useInitiativeForm } from "@agenteschat/client/lib/initiative-form";
import {
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogFooter,
  DialogSections,
  Input,
  Locked,
  Row,
  SearchSelect,
  Select,
  SettingRow,
  SettingRows,
  Stack,
  Switch,
  Textarea,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { ZoneSelect } from "@/components/ZoneSelect";
import { initiativeClock } from "@/lib/initiative-clock";
import { offerInitiativeDraft } from "@/lib/initiative-draft";

export function InitiativeLaunch({ item, summary }: { item?: string; summary?: string }) {
  const { org } = useOrg(),
    { t } = useTranslation();
  const prefs = useTeamWeekPrefs(org.id).data;
  const [open, setOpen] = useState(false);
  if (!prefs?.personalInitiatives || (summary && (prefs.dayOff || prefs.personalDigest !== summary))) return null;
  return (
    <>
      {item || summary ? (
        <Button variant="link" onClick={() => setOpen(true)}>
          {t(summary ? "proactivity.summary" : "proactivity.why")}
        </Button>
      ) : (
        <Card>
          <SettingRows>
            <SettingRow title={t("proactivity.title")} sub={t("proactivity.intro")} onOpen={() => setOpen(true)} />
          </SettingRows>
        </Card>
      )}
      {open && (
        <InitiativeDialog
          start={item || summary ? "watch" : "overview"}
          item={item}
          summary={summary}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function InitiativeDialog({
  start,
  item,
  summary,
  close,
}: {
  start: Panel;
  item?: string;
  summary?: string;
  close: () => void;
}) {
  const { org } = useOrg(),
    { t, i18n } = useTranslation();
  const { c, w, tab, switchTab, tabs, groups } = useInitiativeForm(
    org.id,
    initiativeClock,
    t,
    i18n.language,
    start,
    item,
    summary,
  );
  const navigate = useNavigate();
  const draft = async (field: Extract<Field, { kind: "draft" }>) => {
    const where = await field.destination();
    if (!where) return;
    offerInitiativeDraft({ ...where, text: field.text });
    close();
    void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: where.room } });
  };
  const busy = c.save.isPending;
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
      title={w("title")}
      size="lg"
      closeLabel={t("common.close")}
      sectionTitle={w(tab)}
      unsaved={c.dirty}
    >
      <DialogSections label={w("title")} sections={tabs} value={tab} onValueChange={(v) => switchTab(v as Panel)}>
        <Locked when={busy}>
          <Stack gap={4}>
            {c.panel.isError ? (
              <ErrorState error={c.panel.error} onRetry={() => void c.panel.refetch()} />
            ) : !c.data ? (
              <LoadingLine />
            ) : (
              groups.map((g) => (
                <Card key={`${tab}-${g.key}`}>
                  <CardHeader title={g.title} subtitle={g.note} />
                  <SettingRows>
                    {g.rows.map((row) => (
                      <FormField key={row.key} field={row} busy={busy} draft={draft} />
                    ))}
                  </SettingRows>
                </Card>
              ))
            )}
          </Stack>
        </Locked>
      </DialogSections>
      <DialogFooter
        note={
          <span role="status">
            {busy ? w("saving") : c.notice ? w(c.notice) : c.dirty && !c.valid ? w("invalid") : ""}
          </span>
        }
      >
        {c.data && c.data.preferences.mode !== "off" && (
          <Button disabled={busy} onClick={() => c.act({ op: "stop" })}>
            {w("stop")}
          </Button>
        )}
        {c.dirty && (
          <Button variant="ghost" disabled={busy} onClick={c.cancel}>
            {w("cancel")}
          </Button>
        )}
        <Button
          variant="primary"
          loading={busy}
          disabled={!c.data || !c.dirty || !c.valid || c.conflict}
          onClick={c.submit}
        >
          {w("save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

function FormField({
  field: f,
  busy,
  draft,
}: {
  field: Field;
  busy: boolean;
  draft: (field: Extract<Field, { kind: "draft" }>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const disabled = busy || f.disabled;
  if (f.kind === "actions") {
    const first = f.actions[0];
    if (first && ["sources", "timing", "limits"].includes(f.key))
      return <SettingRow title={first.label} sub={f.note} onOpen={first.run} />;
    return (
      <SettingRow
        title={
          <Row as="span" wrap gap={2}>
            {f.actions.map((a) => (
              <Button
                key={a.label}
                size="sm"
                variant={a.primary ? "primary" : a.danger ? "danger" : "default"}
                disabled={disabled || a.disabled}
                onClick={a.run}
              >
                {a.label}
              </Button>
            ))}
          </Row>
        }
        sub={f.note}
      />
    );
  }
  if (f.kind === "read")
    return (
      <SettingRow
        title={f.label}
        sub={f.note}
        under={
          f.value && (
            <Stack gap={1}>
              {Array.from(new Set(f.value.split("\n"))).map((line) => (
                <span key={line}>{line}</span>
              ))}
            </Stack>
          )
        }
      />
    );
  if (f.kind === "text") {
    const props = { "aria-label": f.label, disabled, value: f.value };
    const input =
      f.format === "long" ? (
        <Textarea {...props} rows={3} onChange={(e) => f.change(e.target.value)} />
      ) : (
        <Input
          {...props}
          type={
            f.format === "time"
              ? "time"
              : f.format === "number"
                ? "number"
                : f.format === "date"
                  ? "datetime-local"
                  : "text"
          }
          value={f.format === "date" ? f.value.replace(" ", "T") : f.value}
          onChange={(e) => f.change(f.format === "date" ? e.target.value.replace("T", " ") : e.target.value)}
        />
      );
    return <SettingRow title={f.label} sub={f.note} under={input} />;
  }
  return (
    <SettingRow title={f.label} sub={f.note} fit>
      {f.kind === "toggle" ? (
        <Switch aria-label={f.label} checked={f.value} disabled={disabled} onCheckedChange={f.change} />
      ) : f.kind === "draft" ? (
        <Button disabled={disabled} onClick={() => void draft(f)}>
          {f.label}
        </Button>
      ) : f.key === "analysisModel" ? (
        <SearchSelect
          aria-label={f.label}
          value={f.value || undefined}
          options={f.options}
          disabled={disabled}
          onValueChange={f.change}
          labels={{
            search: t("models.search"),
            searchPlaceholder: t("models.searchPlaceholder"),
            noResults: t("models.noResults"),
            list: t("models.list"),
          }}
        />
      ) : f.key === "zone" ? (
        <ZoneSelect value={f.value} aria-label={f.label} disabled={disabled} onChange={f.change} />
      ) : (
        <Select
          aria-label={f.label}
          value={f.value}
          options={f.options}
          wrap
          disabled={disabled}
          onValueChange={f.change}
        />
      )}
    </SettingRow>
  );
}
