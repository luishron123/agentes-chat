import {
  type AgentEmailHealth,
  type AgentEmailThread,
  useAgentEmail,
  useAgentEmailActions,
  useAgentEmailMutations,
  useAgentEmailSettings,
  useAllAgents,
  useSettled,
} from "@agenteschat/client";
import {
  EMAIL_FILTER,
  EMAIL_FOLDERS,
  EMAIL_SEARCH_MAX,
  type EmailFolder,
  type EmailNames,
  emailHealthNotice,
  emailNames,
  emailWho,
} from "@agenteschat/client/lib/agent-email";
import { editsAgent } from "@agenteschat/client/lib/audience";
import { isolate } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { breaksAfterAt, sentLine } from "@agenteschat/client/lib/text";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  ACT_LINE,
  Button,
  Disclosure,
  EmptyState,
  type HeaderAction,
  type IconName,
  InlineIcon,
  LIST_TIME,
  LineIcon,
  Notice,
  Pressable,
  RefreshControl,
  Refreshing,
  RowPressable,
  SCREEN_X,
  SearchField,
  Segmented,
  SkeletonList,
  Text,
  textLineOf,
  useFontScale,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { controlRadius } from "@/ui/radius";
import { SPACE, TOUCH } from "@/ui/rhythm";
import { rowLines } from "@/ui/type-scale";
import { openAgentAi } from "../ai/AgentAiScreen";
import { useFailed } from "../routines/hooks";
import { chooseAction, Gap } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, usePullRefresh, useRefetchOnReturn, useWhen } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { changesAgentAi } from "../shared/owner";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { copyText } from "../shared/parts";
import { openAgentEmailSettings } from "./AgentEmailSettingsScreen";
import { openAgentEmailThread } from "./AgentEmailThreadScreen";
import { quotedSubject, startOf } from "./agent-email";

/** How long the search waits for the typing to rest before it asks the server. */
const SEARCH_AFTER_MS = 300;

/** Opens an agent's email. */
export const openAgentEmail = (id: string) => router.push({ pathname: "/agent-email/[id]", params: { id } });

/** Copies an email address, and says so where the system doesn't. */
export function useCopyAddress() {
  const { t } = useTranslation();
  const toast = useToast();
  return (address: string) =>
    void copyText(address, { confirm: () => toast({ title: t("agentEmail.copied"), icon: "check" }) });
}

/** The names a stranger's email can't pass for here (`emailWho`): the workspace's, its people's and its agents'. */
export function useEmailNames() {
  const { org } = useOrg();
  const { agents, memberById } = useDirectory();
  return useMemo(
    () =>
      emailNames([
        { name: org?.name ?? "" },
        ...agents.map((agent) => ({ name: agent.name, email: agent.email?.address ?? undefined })),
        ...memberById.values(),
      ]),
    [org?.name, agents, memberById],
  );
}

/** A conversation to Spam, with the way back in the toast. */
export function useMoveToSpam(agentId: string) {
  const { t } = useTranslation();
  const toast = useToast();
  const failed = useFailed();
  const { setSpam } = useAgentEmailActions(useOrg().orgId, agentId);
  // Not in the call's own callbacks, which go with the screen that made it.
  const move = (id: string, spam: boolean) => setSpam.mutateAsync({ id, spam });
  return (id: string) =>
    void move(id, true).then(
      () =>
        toast({
          title: t("agentEmail.spam.done"),
          action: { label: t("agentPage.undo"), onPress: () => void move(id, false).catch(failed) },
        }),
      failed,
    );
}

/** Many of the workspace's emails come back or are marked as spam, or sending stopped for it. `gap`: room above it. */
export function EmailHealthNotice({ health, gap = false }: { health: AgentEmailHealth | undefined; gap?: boolean }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const notice = emailHealthNotice(t, i18n.language, health, org?.name ?? "");
  if (!notice) return null;
  return (
    <>
      {gap ? <Gap /> : null}
      <Notice icon="info" tone={notice.paused ? "danger" : "neutral"} style={styles.notice}>
        <Text variant="small" tone="ink" style={styles.strong}>
          {notice.title}
        </Text>
        <Text variant="small" tone="ink2">
          {notice.text}
        </Text>
      </Notice>
    </>
  );
}

/** In place of an agent's email that can't be shown: the agents still load, they didn't, or it isn't there. */
export function NoAgentEmail({ rows }: { rows: number }) {
  const { t } = useTranslation();
  const agents = useAllAgents(useOrg().orgId);
  if (useDirectory().loading) return <SkeletonList rows={rows} />;
  if (agents.isError && !agents.data) return <LoadFailed size="page" onRetry={() => void agents.refetch()} />;
  return <EmptyState size="page" icon="mail" title={t("common.gone")} />;
}

/** What waits for the person's decision, in one line that opens that very request. */
export function AsksLine({ approvalId, children }: { approvalId: string; children: string }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push(`/approval/${approvalId}`)}
      style={({ pressed }) => [styles.note, styles.asks, pressed ? styles.pressed : null]}
    >
      <LineIcon name="clock" variant="small" size={16} color={c.amberInk} />
      <Text variant="small" tone="ink" style={styles.grow}>
        {children}
      </Text>
      <Disclosure />
    </Pressable>
  );
}

/** The plate what stops the email and what waits stand on, a line each. */
export function EmailNotes({ children }: { children: ReactNode }) {
  return <View style={[styles.notes, { backgroundColor: useColors().plate }]}>{children}</View>;
}

/**
 * An agent's own email (ADR 0333), as the web's Email tab: its address, the folders every mail app has, one open at a
 * time, and a conversation in two lines, who with and when, then what about. What stops the email or waits for the
 * person is said over them. For who edits the agent (the server refuses the rest). Every name, subject and text here
 * was typed by a stranger: shown as text, the characters that turn its direction written out. `from`: the folder it
 * opens on.
 */
export function AgentEmailScreen({ id, from = "inbox" }: { id: string; from?: EmailFolder }) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const dir = useDirectory();
  const c = useColors();
  const meId = useMeId();
  const failed = useFailed();
  const agent = dir.agentById.get(id);
  const reads = Boolean(agent?.email) && editsAgent(agent);
  const settings = useAgentEmailSettings(orgId, id, reads);
  const { update } = useAgentEmailMutations(orgId);
  const { markRead, markUnread, markAllRead } = useAgentEmailActions(orgId, id);
  const moveToSpam = useMoveToSpam(id);
  const copyAddress = useCopyAddress();
  const names = useEmailNames();
  const [folder, setFolder] = useState<EmailFolder>(from);
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");
  const search = useSettled(q, SEARCH_AFTER_MS).trim();
  const list = useAgentEmail(orgId, id, { filter: EMAIL_FILTER[folder], q: search, enabled: reads });
  useRefetchOnReturn(list.refetch);
  const pull = usePullRefresh(() => Promise.allSettled([settings.refetch(), list.refetch()]));
  const threads = useMemo(() => list.data?.pages.flatMap((p) => p.threads) ?? [], [list.data]);
  const title = t("agentPage.tabs.email");

  if (!agent || !reads) {
    return (
      <PushedLargeTitle title={title}>
        <NoAgentEmail rows={5} />
      </PushedLargeTitle>
    );
  }

  const first = list.data?.pages[0];
  const counts = first?.counts;
  const state = settings.data?.state ?? agent.email?.state ?? "off";
  const address = settings.data?.address ?? agent.email?.address ?? "";
  const writers = settings.data?.writers;
  const facts = { ...agentGrammar(agent.name), org: org?.name ?? "" };
  // On its way back from a folder or a search with nothing in it, the list isn't empty: it hasn't come yet.
  const coming = list.isPending || (list.isPlaceholderData && threads.length === 0);
  const any = threads.length > 0 || coming || folder !== "inbox" || Boolean(search) || Boolean(counts?.all);
  const turnOn =
    state === "off" || state === "failed"
      ? {
          label: t(state === "failed" ? "common.retry" : "agentEmail.off.turnOn"),
          loading: update.isPending,
          onPress: () => update.mutate({ agentId: id, enabled: true }, { onError: failed }),
        }
      : undefined;
  const elsewhere = folder === "inbox" ? "sent" : "inbox";
  const health = emailHealthNotice(t, i18n.language, first?.health, facts.org);
  const count = { inbox: counts?.unread, sent: 0, spam: counts?.held };

  // One at a time, the one that stops the most first.
  const note =
    first?.notice === "workspace_paused" && (state === "on" || state === "creating") ? (
      <EmailNote icon="pause">{t("agentEmail.notice.workspacePaused", facts)}</EmailNote>
    ) : any && state !== "on" ? (
      <EmailNote icon="mail" action={turnOn}>
        {t(`agentEmail.${state}.title`, facts)}
      </EmailNote>
    ) : first?.notice === "plan" && state === "on" && !health?.paused ? (
      <EmailNote
        icon="info"
        why={t("agentEmail.notice.outsideWhy")}
        action={
          changesAgentAi(dir.memberById, meId, agent)
            ? { label: t("agentEmail.notice.changePlan"), onPress: () => openAgentAi(id) }
            : undefined
        }
      >
        {t("agentEmail.notice.outside", facts)}
      </EmailNote>
    ) : health ? (
      <EmailNote icon="info" why={health.text} urgent={health.paused}>
        {health.title}
      </EmailNote>
    ) : null;
  const asks = folder === "inbox" && !search ? first?.asks : null;

  const menu = (thread: AgentEmailThread) =>
    chooseAction(
      emailWho(thread.name, thread.address, names),
      [
        thread.unread
          ? {
              label: t("contextMenu.markRead"),
              icon: "read" as const,
              onPress: () => markRead.mutate({ id: thread.id, asOf: first?.asOf }),
            }
          : {
              label: t("contextMenu.markUnread"),
              icon: "unread" as const,
              onPress: () => markUnread.mutate(thread.id, { onError: failed }),
            },
        ...(folder === "inbox"
          ? [{ label: t("agentEmail.spam.move"), icon: "eyeoff" as const, onPress: () => moveToSpam(thread.id) }]
          : []),
        ...(folder === "inbox" && counts?.unread
          ? [
              {
                label: t("notifications.readAll"),
                icon: "checks" as const,
                onPress: () => markAllRead.mutate(first?.asOf, { onError: failed }),
              },
            ]
          : []),
      ],
      t("common.cancel"),
    );
  const endSearch = () => {
    setQ("");
    setSearching(false);
  };
  const actions: HeaderAction[] = [
    { icon: "gear", sf: "gearshape", label: t("agentEmail.settings"), onPress: () => openAgentEmailSettings(id) },
  ];
  if (any)
    actions.unshift({
      icon: "search",
      sf: "magnifyingglass",
      label: t("agentEmail.search"),
      onPress: searching ? endSearch : () => setSearching(true),
    });

  return (
    <PushedLargeTitle
      title={title}
      keyboard
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
      actions={actions}
    >
      <View style={styles.head}>
        {searching ? (
          <SearchField
            value={q}
            onChangeText={setQ}
            onCancel={endSearch}
            showCancel
            autoFocus
            placeholder={t(`agentEmail.searchIn.${folder}`)}
            maxLength={EMAIL_SEARCH_MAX}
          />
        ) : address ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t("agentEmail.copy")}: ${address}`}
            onPress={() => copyAddress(address)}
            style={({ pressed }) => [styles.address, pressed ? styles.pressed : null]}
          >
            <Text variant="callout" style={styles.strong}>
              {breaksAfterAt(address)}
              <InlineIcon name="copy" variant="callout" color={c.muted} after />
            </Text>
          </Pressable>
        ) : null}
        {any ? (
          <Segmented
            wide="fit"
            items={EMAIL_FOLDERS.map((key) => ({
              key,
              label: t(`agentEmail.folder.${key}`),
              ...(count[key] ? { count: count[key], max: 99 } : {}),
            }))}
            value={folder}
            onChange={(key) => setFolder(key as EmailFolder)}
          />
        ) : null}
        {note || asks ? (
          <EmailNotes>
            {note}
            {asks ? (
              <AsksLine approvalId={asks.approvalId}>
                {asks.count === 1
                  ? t("agentEmail.asksOne", { ...facts, subject: quotedSubject(t, asks.subject) })
                  : t("agentEmail.asks", { ...facts, count: asks.count })}
              </AsksLine>
            ) : null}
          </EmailNotes>
        ) : null}
      </View>
      <Refreshing busy={list.isPlaceholderData} label={t("common.loading")}>
        {coming && list.fetchStatus === "paused" ? (
          <LoadFailed title={t("common.offline")} onRetry={() => void list.refetch()} />
        ) : list.isError && !list.data ? (
          <LoadFailed onRetry={() => void list.refetch()} />
        ) : coming ? (
          <SkeletonList rows={5} />
        ) : threads.length > 0 ? (
          threads.map((thread) => (
            <ThreadRow
              key={thread.id}
              thread={thread}
              agent={agent.name}
              names={names}
              sent={folder === "sent"}
              onOpen={() => openAgentEmailThread(id, thread.id, folder)}
              // A server that says no `asOf` is older than all of it.
              {...(folder === "sent" || !first?.asOf ? {} : { onMenu: () => menu(thread) })}
            />
          ))
        ) : search ? (
          <EmptyState
            size="panel"
            icon="search"
            title={t(`agentEmail.notFound.${folder}`, { q: search })}
            action={
              <Button
                variant="secondary"
                size="sm"
                wrap
                label={t(`agentEmail.searchIn.${elsewhere}`)}
                onPress={() => setFolder(elsewhere)}
              />
            }
          />
        ) : any ? (
          <EmptyState
            size="panel"
            title={t(`agentEmail.empty.${folder}`)}
            {...(folder === "spam" ? { subtitle: t("agentEmail.dialog.whoHelp", facts) } : {})}
          />
        ) : state === "on" ? (
          <EmptyState
            size="panel"
            agent={agentLook(agent)}
            title={t("agentEmail.empty.title")}
            {...(writers
              ? {
                  subtitle: t(
                    writers === "team"
                      ? "agentEmail.empty.textTeam"
                      : writers !== "list"
                        ? "agentEmail.empty.text"
                        : settings.data?.writerRules.length
                          ? "agentEmail.empty.textList"
                          : "agentEmail.nobody",
                    facts,
                  ),
                }
              : {})}
          />
        ) : (
          <EmptyState
            size="panel"
            agent={agentLook(agent)}
            mood="thinking"
            title={t(`agentEmail.${state}.title`, facts)}
            subtitle={t(state === "off" ? "agentEmail.off.textNew" : `agentEmail.${state}.text`, facts)}
            {...(turnOn ? { action: <Button variant="primary" size="sm" wrap {...turnOn} /> } : {})}
          />
        )}
        {list.hasNextPage && !coming ? (
          <View style={styles.more}>
            <Button
              variant="secondary"
              size="sm"
              label={t("audit.loadMore")}
              loading={list.isFetchingNextPage}
              onPress={() => void list.fetchNextPage()}
            />
          </View>
        ) : null}
      </Refreshing>
    </PushedLargeTitle>
  );
}

/** What keeps the agent from its email, on one short line, the reason behind "Why" and the way out beside it. */
function EmailNote({
  icon,
  why,
  action,
  urgent = false,
  children,
}: {
  icon: IconName;
  why?: string;
  action?: { label: string; loading?: boolean; onPress: () => void };
  urgent?: boolean;
  children: string;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.note} accessibilityRole={urgent ? "alert" : undefined}>
      <LineIcon name={icon} variant="small" size={16} color={c.amberInk} />
      <View style={styles.grow}>
        <View style={[ACT_LINE.row, styles.line]}>
          <Text variant="small" tone="ink" style={ACT_LINE.text}>
            {children}
          </Text>
          {why ? (
            <Button
              variant="text"
              size="sm"
              muted
              label={t("agentEmail.notice.why")}
              expanded={open}
              onPress={() => setOpen(!open)}
            />
          ) : null}
          {action ? <Button variant="text" size="sm" {...action} /> : null}
        </View>
        {why && open ? (
          <Text variant="small" tone="muted">
            {why}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * One conversation: who and when, then what about and how it starts. Read or not is the dot and the weight of the name,
 * and the only other mark is that it waits for the person who looks.
 */
function ThreadRow({
  thread,
  agent,
  names,
  sent,
  onOpen,
  onMenu,
}: {
  thread: AgentEmailThread;
  agent: string;
  names: EmailNames;
  sent: boolean;
  onOpen: () => void;
  onMenu?: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const when = useWhen();
  const fontScale = useFontScale();
  const lines = rowLines(fontScale);
  const unread = Boolean(thread.unread) && !sent;
  const waits = thread.state === "waiting" && thread.mine === true;
  const who = emailWho(thread.name, thread.address, names);
  const name = sent ? t("agentEmail.sentTo", { name: isolate(who) }) : isolate(who);
  const subject = sentLine(thread.subject) || t("approval.email.noSubject");
  const start = startOf(thread.snippet);
  // A mark, not "Ada:", which a stranger's own words could start with. In Sent they are always the agent's.
  const ours = Boolean(start) && thread.lastIsOurs && !sent;
  const time = when.short(thread.at);
  const nameMiddle = textLineOf("body", fontScale).middle;
  return (
    <RowPressable
      style={styles.row}
      hold
      accessibilityRole="button"
      accessibilityLabel={[
        unread && t("agentEmail.unread"),
        name,
        subject,
        ours ? `${agent}: ${start}` : start,
        waits && t("agentEmail.waitingYou"),
        time,
      ]
        .filter(Boolean)
        .join(", ")}
      onPress={onOpen}
      {...(onMenu
        ? {
            onLongPress: onMenu,
            accessibilityActions: [{ name: "longpress", label: t("common.more") }],
            onAccessibilityAction: onMenu,
          }
        : {})}
    >
      {unread ? <View style={[styles.dot, { backgroundColor: c.info, top: DOT_TOP + nameMiddle }]} /> : null}
      <View style={styles.top}>
        <Text variant="body" numberOfLines={lines} style={[styles.grow, unread ? styles.unread : null]}>
          {name}
        </Text>
        <Text variant="footnote" tone="muted" style={LIST_TIME}>
          {waits ? <InlineIcon name="clock" variant="footnote" color={c.amberInk} /> : null}
          {waits ? ` ${time}` : time}
        </Text>
      </View>
      <Text variant="small" tone="ink2" numberOfLines={lines}>
        {isolate(subject)}
        {start ? (
          <Text variant="small" tone="muted">
            {"  "}
            {ours ? <InlineIcon name="replyTo" variant="small" color={c.muted} /> : null}
            {isolate(start)}
          </Text>
        ) : null}
      </Text>
    </RowPressable>
  );
}

/** The dot's room at a row's start, there for a read one too: nothing moves when it goes. */
const DOT = SPACE[2];
/** From the row's top to the dot's, less the middle of the name's first line. */
const DOT_TOP = SPACE[3] - DOT / 2;
const TEXT_X = SCREEN_X + DOT + SPACE[2];

const styles = StyleSheet.create({
  head: { paddingHorizontal: SCREEN_X, paddingBottom: SPACE[2], gap: SPACE[3] },
  notice: { marginBottom: 0 },
  strong: { fontWeight: "600" },
  address: { minHeight: TOUCH, justifyContent: "center" },
  pressed: { opacity: 0.6 },
  notes: { borderRadius: controlRadius(TOUCH), paddingVertical: SPACE[1] },
  note: { flexDirection: "row", gap: SPACE[2], paddingHorizontal: SPACE[3], paddingVertical: SPACE[2] },
  asks: { alignItems: "center" },
  line: { columnGap: SPACE[4] },
  grow: { flex: 1, minWidth: 0 },
  row: { paddingLeft: TEXT_X, paddingRight: SCREEN_X, paddingVertical: SPACE[3] },
  dot: { position: "absolute", left: SCREEN_X, width: DOT, height: DOT, borderRadius: DOT / 2 },
  top: { flexDirection: "row", alignItems: "baseline", gap: SPACE[3] },
  unread: { fontWeight: "700" },
  more: { alignItems: "center", paddingTop: SPACE[4] },
});
