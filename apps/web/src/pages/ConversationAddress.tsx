import { type AgentConversation, useAgentConversations, useApi, useChannels, useDms } from "@agenteschat/client";
import { roomName } from "@agenteschat/client/lib/agent-conversations";
import { whenAt } from "@agenteschat/client/lib/format";
import { Button, EmptyState, Icon } from "@agenteschat/ui";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useConversationDialog } from "@/components/agent-conversations/ConversationDialog";
import { ErrorState, LoadingList } from "@/components/Loading";
import { NavToggle } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { usePageTitle } from "@/lib/page-title";
import { ChannelPage, ChannelSkeleton } from "./ChannelPage";
import { DmPage } from "./DmPage";

/** The channel id stays in the URL, including when the app is opened directly from a push.
 * The existing conversation pool, drafts, read positions and panel links already use this identity. */
export function ConversationAddress(props: { channelId: string; focusMessageId?: string; adjustThreadId?: string }) {
  const { org } = useOrg();
  const index = useAgentConversations(org.id);
  const channels = useChannels(org.id);
  const dms = useDms(org.id);
  const room = index.data?.conversations.find((c) => c.channelId === props.channelId);
  if (!room) {
    const ordinary =
      channels.data?.some((c) => c.id === props.channelId) || dms.data?.some((dm) => dm.channelId === props.channelId);
    if (!ordinary && index.isPending) return <ChannelSkeleton />;
    if (!ordinary && index.isError)
      return (
        <main className="shell__main">
          <ErrorState error={index.error} onRetry={() => void index.refetch()} />
        </main>
      );
    return <ChannelPage {...props} />;
  }
  if (room.state !== "active")
    return <InactiveConversation key={room.channelId} room={room} focus={props.focusMessageId} />;
  return (
    <DmPage
      key={room.channelId}
      target={{ agentId: room.agentId }}
      conversation={room}
      focusMessageId={props.focusMessageId}
      adjustThreadId={props.adjustThreadId}
    />
  );
}

function InactiveConversation({ room, focus }: { room: AgentConversation; focus?: string }) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const dir = useDirectory(org.id);
  const { restore, dialog } = useConversationDialog(room.agentId, room.channelId);
  const name = roomName(t, room);
  usePageTitle([name, dir.anyAgent(room.agentId)?.name]);
  return (
    <main className="shell__main shell__main--chat">
      <header className="channel__header chat-archive__head">
        <NavToggle />
        <Link
          to="/org/$orgId/dm/agent/$agentId"
          params={{ orgId: org.id, agentId: room.agentId }}
          title={t("conversation.main")}
          aria-label={t("conversation.main")}
        >
          <Icon name="chevronLeft" />
        </Link>
        <h1 className="channel__title" title={name}>
          {name}
        </h1>
        <Button size="sm" icon="undo" onClick={() => restore(room)}>
          {t("conversation.restore")}
        </Button>
      </header>
      {room.state === "trash" ? (
        <EmptyState icon="trash" size="page">
          {t("conversation.trashNote")}
        </EmptyState>
      ) : (
        <section className="chat-archive">
          <p>{t("conversation.readOnly")}</p>
          <History channelId={room.channelId} focus={focus} />
        </section>
      )}
      {dialog}
    </main>
  );
}

/** No composer, activity subscription, read receipt or interactive tool cards while archived. */
function History({ channelId, threadId, focus }: { channelId: string; threadId?: string; focus?: string }) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const dir = useDirectory(org.id);
  const api = useApi();
  const [expanded, expand] = useState<string>();
  const limit = 40;
  const history = useInfiniteQuery({
    queryKey: ["org", org.id, "channel", channelId, "archived-history", threadId ?? "", focus ?? ""],
    queryFn: ({ pageParam }) =>
      api.chat.messages(org.id, channelId, {
        threadId,
        limit,
        includeReplies: !threadId,
        before: pageParam || undefined,
        around: pageParam ? undefined : focus,
      }),
    initialPageParam: "",
    getNextPageParam: (page) => (page.length === limit ? page[0]?.createdAt : undefined),
    retry: false,
  });
  if (history.isPending) return <LoadingList />;
  if (history.isError) return <ErrorState error={history.error} onRetry={() => void history.refetch()} />;
  return (
    <>
      {history.hasNextPage && (
        <Button loading={history.isFetchingNextPage} size="sm" onClick={() => void history.fetchNextPage()}>
          {t("conversation.earlier")}
        </Button>
      )}
      {history.data.pages
        .slice()
        .reverse()
        .flat()
        .map((m) => (
          <article key={m.id} data-active={focus === m.id || undefined}>
            <strong>{dir.authorName(m.author, m.meta)}</strong>{" "}
            <time dateTime={m.createdAt}>{whenAt(t, i18n.language, m.createdAt)}</time>
            <p>{m.body || t("conversation.attachment")}</p>
            {!!m.replies?.count && !threadId && (
              <>
                <Button
                  variant="quiet"
                  icon="thread"
                  size="sm"
                  aria-expanded={expanded === m.id}
                  onClick={() => expand((now) => (now === m.id ? undefined : m.id))}
                >
                  {t("conversation.replies", { number: m.replies.count })}
                </Button>
                {expanded === m.id && <History channelId={channelId} threadId={m.id} />}
              </>
            )}
          </article>
        ))}
    </>
  );
}
