import { useTeamWeekPrefs } from "@agenteschat/client";
import { type Field, type Panel, useInitiativeForm } from "@agenteschat/client/lib/initiative-form";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { initiativeClock } from "@/lib/initiative-clock";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, GroupedTextField, SkeletonList } from "@/ui";
import { router } from "@/ui/navigation";
import { requestPrivateReview } from "../chat/composer-request";
import { useChatOpener } from "../chats/split";
import { chatHref } from "../links/logic";
import { closeSheetsAndOpen } from "../new/parts";
import { Gap, SettingsPage, useUnsavedGuard } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { pickOne } from "../shared/PickerSheet";

export const openInitiatives = (item?: string, summary?: string) =>
  router.push({
    pathname: "/settings/proactivity",
    params: { ...(item ? { item } : {}), ...(summary ? { summary } : {}) },
  } as never);

export function InitiativeLink() {
  const { orgId } = useOrg();
  const { t } = useTranslation();
  const prefs = useTeamWeekPrefs(orgId).data;
  if (!prefs?.personalInitiatives) return null;
  return (
    <>
      <Gap />
      <GroupedList>
        <GroupedRow
          label={t("proactivity.title")}
          sub={t("proactivity.intro")}
          labelLines={0}
          subLines={0}
          chevron
          onPress={() => openInitiatives()}
        />
      </GroupedList>
    </>
  );
}

export function InitiativeScreen({ item, summary }: { item?: string; summary?: string }) {
  const { orgId } = useOrg();
  const { t, i18n } = useTranslation();
  const { c, w, tab, switchTab, tabs, groups } = useInitiativeForm(
    orgId,
    initiativeClock,
    t,
    i18n.language,
    item || summary ? "watch" : "overview",
    item,
    summary,
  );
  const busy = c.save.isPending;
  useUnsavedGuard(c.dirty);
  return (
    <SettingsPage
      title={w("title")}
      toolbar
      busy={busy}
      locked={busy}
      action={{ label: w("save"), disabled: !c.data || !c.dirty || !c.valid || c.conflict, onPress: c.submit }}
    >
      <GroupedList>
        <GroupedRow
          label={w("section")}
          value={w(tab)}
          onPress={async () => {
            const chosen = await pickOne({
              title: w("title"),
              value: tab,
              options: tabs.map((o) => ({ key: o.value, label: o.label })),
            });
            if (chosen) switchTab(chosen as Panel);
          }}
        />
        {c.data && c.data.preferences.mode !== "off" ? (
          <GroupedRow label={w("stop")} onPress={() => c.act({ op: "stop" })} />
        ) : null}
        {c.dirty ? <GroupedRow label={w("cancel")} onPress={c.cancel} /> : null}
      </GroupedList>
      {busy || c.notice || (c.dirty && !c.valid) ? (
        <GroupedFooter>{w(busy ? "saving" : (c.notice ?? "invalid"))}</GroupedFooter>
      ) : null}
      {c.panel.isError ? (
        <LoadFailed onRetry={() => void c.panel.refetch()} />
      ) : !c.data ? (
        <SkeletonList />
      ) : (
        groups.map((g) => (
          <Fragment key={`${tab}-${g.key}`}>
            <Gap />
            <GroupedHeader>{g.title}</GroupedHeader>
            <GroupedList>
              {g.rows.flatMap((row) =>
                row.kind === "actions"
                  ? row.actions.map((a, n) => (
                      <GroupedRow
                        key={row.key + a.label}
                        label={a.label}
                        labelLines={0}
                        subLines={0}
                        {...(n === 0 && row.note ? { sub: row.note } : {})}
                        disabled={!!a.disabled}
                        onPress={a.run}
                      />
                    ))
                  : [<InitiativeRow key={row.key} row={row} />],
              )}
            </GroupedList>
            {g.note ? <GroupedFooter>{g.note}</GroupedFooter> : null}
          </Fragment>
        ))
      )}
    </SettingsPage>
  );
}

function InitiativeRow({ row: r }: { row: Field }) {
  const opener = useChatOpener();
  const basic = { label: r.label, labelLines: 0, subLines: 0, disabled: !!r.disabled };
  switch (r.kind) {
    case "read":
      return <GroupedRow {...basic} sub={[r.value, r.note].filter(Boolean).join("\n")} />;
    case "toggle":
      return (
        <GroupedRow
          {...basic}
          {...(r.note ? { sub: r.note } : {})}
          toggle={r.value}
          onPress={() => r.change(!r.value)}
        />
      );
    case "text":
      return (
        <>
          <GroupedTextField
            label={r.label}
            value={r.value}
            onChangeText={r.change}
            editable={!r.disabled}
            autoCorrect={false}
            autoCapitalize="none"
            keyboardType={r.format === "number" ? "number-pad" : "default"}
            stacked
            multiline={r.format === "long"}
          />
          {r.note ? <GroupedRow label={r.note} labelLines={0} /> : null}
        </>
      );
    case "select":
      return (
        <GroupedRow
          {...basic}
          {...(r.note ? { sub: r.note } : {})}
          value={r.options.find((o) => o.value === r.value)?.label ?? r.value}
          onPress={async () => {
            const v = await pickOne({
              title: r.label,
              value: r.value,
              options: r.options.map((o) => ({ key: o.value, label: o.label })),
            });
            if (v !== null) r.change(v);
          }}
        />
      );
    case "draft":
      return (
        <GroupedRow
          {...basic}
          {...(r.note ? { sub: r.note } : {})}
          chevron
          onPress={async () => {
            const where = await r.destination();
            if (!where) return;
            requestPrivateReview(where.room, where.user, r.text);
            if (opener) opener.open({ channelId: where.room, threadId: null });
            else closeSheetsAndOpen(chatHref(where.room));
          }}
        />
      );
    case "actions":
      return null;
  }
}
