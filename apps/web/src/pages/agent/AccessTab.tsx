import { useAgentAccess, useApprovalRules, useCatalog } from "@agenteschat/client";
import { type AccessResource, asksAt, LEVELS, type Level, rulesAt } from "@agenteschat/client/lib/access-levels";
import { approvalsLevelOf } from "@agenteschat/client/lib/approvals-level";
import { choiceOf, fromMailLevel } from "@agenteschat/client/lib/mail";
import { can as orgCan } from "@agenteschat/client/lib/permissions";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  Card,
  CardHeader,
  EmptyState,
  LogoMark,
  MenuHeading,
  MenuItem,
  MoreMenu,
  SettingRow,
  SettingRows,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { NoConnectors, PersonalTag, ResourceIcon, resourceName, useConnectedById } from "@/components/AccessLevels";
import { ConnectorIcon } from "@/components/ConnectorIcon";
import { DatabaseIcon } from "@/components/DatabaseConnect";
import { ErrorState, LoadingList } from "@/components/Loading";
import { MailIcon } from "@/components/MailConnect";
import { PersonalOf } from "@/components/OwnerScope";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useFocusHome } from "@/hooks/useFocusHome";
import { ownsOrManages } from "@/lib/agent-edit";
import { lookOf } from "@/lib/look";
import { softBreaks } from "@/lib/soft-breaks";
import { AppDialog, OthersAppDialog } from "./AppDialog";
import { ApprovalsLevelRow } from "./ApprovalsLevelRow";
import { AddApp, type Addable, addableApp, BuiltinsDialog, useNoChrome } from "./AppsCard";
import { useAgentEdit } from "./context";
import { DatabaseDialog, useAgentDatabaseList } from "./DatabaseAccess";
import { MailboxDialog, mailAsks, useAgentMailboxes } from "./MailAccess";
import { ReadOnlyNote } from "./pieces";
import { ToolServersRow } from "./ToolServersRow";

/**
 * Aplicativos: what the agent can use. Its apps, mailboxes and databases are one list, each a row with its level that
 * opens its own dialog; the ones it doesn't use are in "Adicionar app". Under it, how much it asks and its built-in
 * tools, on the same rows. An app's level is the page's draft (the save bar), the other dialogs save on their own.
 * Connections: the team's, then the viewer's own personal ones, then other people's personal ones the agent holds, for
 * who may take them off (ADR 0099 addendum).
 */
export function AccessTab() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const { agent, viewer, draft, setLevel, can, changeOf, resources, accessState } = useAgentEdit();
  const access = useAgentAccess(org.id, agent.id);
  const seesOthers = viewer !== "member" || orgCan(org, "manage_connectors");
  const others = useAgentAccess(org.id, agent.id, seesOthers, { others: true });
  const items = useConnectedById();
  const catalog = useCatalog();
  const dir = useDirectory(org.id);
  const kept = useApprovalRules(org.id, agent.id);
  const rules = kept.data ?? [];
  const mail = useAgentMailboxes();
  const data = useAgentDatabaseList();
  /** The row whose dialog is open. */
  const [open, setOpen] = useState<string | null>(null);
  useFocusHome("ac-connectors-card", ["ac-connectors"]);

  const editable = can("levels");
  const approvals = approvalsLevelOf(agent);
  const level = (r: AccessResource) => draft.levels[r.id] ?? "none";
  const keptOf = (r: AccessResource) => rules.filter((x) => x.connectionId === r.connectionId).length;
  const connectors = resources
    .filter((r) => r.kind === "connector")
    .sort((a, b) => Number(a.personal) - Number(b.personal));
  const listed = (r: AccessResource) => level(r) !== "none" || Boolean(changeOf(`levels:${r.id}`)) || keptOf(r) > 0;
  const theirs = seesOthers
    ? (others.data?.connectors ?? []).filter((c) => c.ownerUserId && c.ownerUserId !== me.user.id)
    : [];
  const boxes = mail.boxes.filter((b) => fromMailLevel(b.saved?.level) !== "none");
  const databases = data.databases.filter((d) => d.saved?.level === "read");
  const status = (r: AccessResource) => {
    const was = [`levels:${r.id}`, ...(r.connector === "github" ? ["repos"] : [])]
      .map((key) => changeOf(key)?.was)
      .find(Boolean);
    if (was)
      return (
        <>
          {t("agentPage.before")} <s>{was}</s>
        </>
      );
    const asks = asksAt(r, level(r), approvals, kept.data ?? null).length;
    if (asks > 0) return t("agentPage.access.asksBefore", { count: asks });
    const runs = approvals === "risky" ? rulesAt(r, level(r), rules).length : 0;
    if (runs > 0) return t("agentPage.access.approves", { count: runs });
    return r.personal ? <PersonalTag /> : undefined;
  };

  // One the agent gains starts at its first level past "Sem acesso", with its dialog open on it. Whoever connected a
  // mailbox gives it here even where the rest is read-only for them.
  const free: Addable[] = [
    ...connectors
      .filter((r) => editable && !listed(r))
      .map((r) => ({
        ...addableApp(t, r, items),
        onAdd: () => {
          setLevel(r.id, r.levels.includes("read") ? "read" : "write");
          setOpen(r.id);
        },
      })),
    ...mail.boxes
      .filter((b) => b.editable && !boxes.includes(b))
      .map(({ account, name }) => ({
        id: `mail:${account.id}`,
        name,
        mark: <MailIcon choice={choiceOf(account)} size="line" />,
        waits: account.status === "pending" ? t("mail.status.pending") : undefined,
        onAdd: () => setOpen(`mail:${account.id}`),
      })),
    ...data.databases
      .filter((d) => editable && !databases.includes(d))
      .map(({ connection }) => ({
        id: `db:${connection.id}`,
        name: connection.label,
        mark: <DatabaseIcon size="line" />,
        onAdd: () => setOpen(`db:${connection.id}`),
      })),
  ];
  const adds = editable || free.length > 0;
  const changesAll = editable && connectors.length > 1;
  // The team's connectors at once: a personal one stays at what its person chose.
  const allConnectors = (l: Level) => {
    for (const r of connectors) if (!r.personal && r.levels.includes(l)) setLevel(r.id, l);
  };

  const shown = connectors.filter(listed);
  const loading = accessState === "loading" || mail.loading || data.loading || kept.isLoading;
  const failed =
    accessState === "unavailable" ? access : (mail.failed ?? data.failed ?? (kept.isError && !kept.data ? kept : null));
  const empty = shown.length + theirs.length + boxes.length + databases.length === 0;
  const nothingConnected = connectors.length + mail.boxes.length + data.databases.length === 0;
  const opened = connectors.find((r) => r.id === open);
  const openedTheirs = theirs.find((c) => `others:${c.connectionId}` === open);
  const openedBox = mail.boxes.find((b) => `mail:${b.account.id}` === open);
  const openedDatabase = data.databases.find((d) => `db:${d.connection.id}` === open);
  const close = () => setOpen(null);
  const ownerOf = (c: (typeof theirs)[number]) =>
    (c.ownerUserId && dir.memberById.get(c.ownerUserId)?.name) || t("channel.unknownPerson");
  const theirIcon = (c: (typeof theirs)[number]) => (
    <ConnectorIcon def={catalog.data?.connectors.find((d) => d.id === c.connector) ?? null} label={c.label} />
  );

  return (
    <>
      <ReadOnlyNote field="levels" />
      <div className="agp-cols agp-cols--one">
        <div className="agp-col">
          <Card as="section" id="ac-connectors-card" className="agp-card" aria-labelledby="ac-connectors">
            <CardHeader
              id="ac-connectors"
              title={isPersonal(org) ? t("agentPage.access.connectorsPersonal") : t("connectors.title")}
              action={
                !loading &&
                (changesAll || (adds && !empty)) && (
                  <span className="ac-acts">
                    {changesAll && (
                      <MoreMenu label={t("agentPage.access.setAll")}>
                        <MenuHeading>{t("agentPage.access.setAll")}</MenuHeading>
                        {LEVELS.map((l) => (
                          <MenuItem key={l} onSelect={() => allConnectors(l)}>
                            {t(`access.level.${l}`)}
                          </MenuItem>
                        ))}
                      </MoreMenu>
                    )}
                    {/* With no app yet, the empty place under it has the button. */}
                    {!empty && <AddApp free={free} />}
                  </span>
                )
              }
            />
            {loading ? (
              <LoadingList count={3} trailing />
            ) : (
              <>
                {failed && <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />}
                {empty && !failed && nothingConnected && <NoConnectors look={lookOf(agent) ?? true} />}
                {empty && !failed && !nothingConnected && (
                  <EmptyState
                    size="panel"
                    agent={lookOf(agent) ?? true}
                    title={t("agentPage.overview.noAppsTitle", { name: agent.name })}
                    actions={adds && <AddApp free={free} primary />}
                  />
                )}
                {!empty && (
                  <SettingRows>
                    {shown.map((r) => {
                      const name = resourceName(t, r, items);
                      return (
                        <SettingRow
                          key={r.id}
                          mark={<ResourceIcon resource={r} items={items} name={name} />}
                          title={name}
                          status={status(r)}
                          value={t(`access.level.${level(r)}`)}
                          onOpen={() => setOpen(r.id)}
                        />
                      );
                    })}
                    {boxes.map((b) => {
                      const asks = mailAsks(b.saved, approvals);
                      return (
                        <SettingRow
                          key={b.account.id}
                          mark={<MailIcon choice={choiceOf(b.account)} />}
                          title={softBreaks(b.name, "@.")}
                          status={
                            b.account.status === "needs_reconnect" ? (
                              t("mail.status.needs_reconnect")
                            ) : asks > 0 ? (
                              t("agentPage.access.asksBefore", { count: asks })
                            ) : b.owner ? (
                              <PersonalOf name={b.owner} />
                            ) : undefined
                          }
                          value={t(`access.level.${fromMailLevel(b.saved?.level)}`)}
                          onOpen={() => setOpen(`mail:${b.account.id}`)}
                        />
                      );
                    })}
                    {databases.map(({ connection }) => (
                      <SettingRow
                        key={connection.id}
                        mark={<DatabaseIcon />}
                        title={connection.label}
                        value={t("access.level.read")}
                        onOpen={() => setOpen(`db:${connection.id}`)}
                      />
                    ))}
                    {theirs.map((c) => (
                      <SettingRow
                        key={c.connectionId}
                        mark={theirIcon(c)}
                        title={c.label}
                        status={<PersonalOf name={ownerOf(c)} />}
                        onOpen={() => setOpen(`others:${c.connectionId}`)}
                      />
                    ))}
                  </SettingRows>
                )}
              </>
            )}
          </Card>
          {!loading && (
            <Card>
              <SettingRows>
                <ApprovalsLevelRow />
                <BuiltinsRow rules={rules.filter((r) => r.connectionId === null).length} />
                {ownsOrManages(viewer) && <ToolServersRow agent={agent} />}
              </SettingRows>
            </Card>
          )}
        </div>
      </div>
      {opened && <AppDialog resource={opened} onClose={close} />}
      {openedBox && <MailboxDialog box={openedBox} onClose={close} />}
      {openedDatabase && <DatabaseDialog {...openedDatabase} onClose={close} />}
      {openedTheirs && (
        <OthersAppDialog
          connection={openedTheirs}
          icon={theirIcon(openedTheirs)}
          owner={ownerOf(openedTheirs)}
          onClose={close}
        />
      )}
    </>
  );
}

/** The built-in tools on one row, how many are on, which opens them. `rules`: the commands it runs without asking. */
function BuiltinsRow({ rules }: { rules: number }) {
  const { t } = useTranslation();
  const { agent, saved, resources } = useAgentEdit();
  const noChrome = useNoChrome();
  const [open, setOpen] = useState(false);
  const builtins = resources.filter((r) => r.kind === "builtin");
  if (builtins.length === 0) return null;
  const on = builtins.filter((r) => (saved.levels?.[r.id] ?? "none") !== "none");
  return (
    <>
      <SettingRow
        id="agent-builtin-tools"
        mark={
          <span className="connector-icon connector-icon--brand" aria-hidden="true">
            <LogoMark size={20} />
          </span>
        }
        title={t("agentPage.access.builtin")}
        status={
          noChrome && on.some((r) => r.area === "browser")
            ? noChrome
            : approvalsLevelOf(agent) === "risky" && rules > 0
              ? t("agentPage.access.approves", { count: rules })
              : undefined
        }
        value={t("agentPage.overview.builtinCount", { count: on.length, total: builtins.length })}
        onOpen={() => setOpen(true)}
      />
      <BuiltinsDialog open={open} onClose={() => setOpen(false)} builtins={builtins} />
    </>
  );
}
