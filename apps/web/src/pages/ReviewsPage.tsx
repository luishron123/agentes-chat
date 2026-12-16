import { useAgentConversations } from "@agenteschat/client";
import { roomName } from "@agenteschat/client/lib/agent-conversations";
import { whenAt } from "@agenteschat/client/lib/format";
import { REVIEW_FILTERS, type ReviewDestination, type ReviewFilter } from "@agenteschat/client/lib/review-queue";
import { waitingNotification } from "@agenteschat/client/lib/waiting";
import { Button, EmptyState, PageHeader, Segmented } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentWho } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useNotificationOpener } from "@/components/NotificationOpen";
import { useOrg } from "@/components/org-context";
import { useReviewMarks } from "@/hooks/ReviewMarks";
import { useDirectory } from "@/hooks/useDirectory";
import { useOpenConversation } from "@/hooks/useOpenConversation";
import { useReviewQueue } from "@/hooks/useReviewQueue";
import { usePageTitle } from "@/lib/page-title";
import "./reviews.css";

interface Position {
  filter: ReviewFilter;
  top: number;
  anchor?: string;
  offset?: number;
}

/** Reading or opening is never a decision. In particular approvals always open their existing confirmation UI. */
export function ReviewsPage() {
  const { org, me } = useOrg();
  const { t, i18n } = useTranslation();
  usePageTitle([t("shell.reviews")]);
  const dir = useDirectory(org.id);
  const rooms = useAgentConversations(org.id).data?.conversations;
  const qc = useQueryClient();
  const marks = useReviewMarks();
  const inbox = useReviewQueue(true);
  const openChat = useOpenConversation();
  const openNotice = useNotificationOpener();
  const navigate = useNavigate();
  const [key] = useState(() => ["org", org.id, "review-position", me.user.id]);
  const [saved] = useState(() => qc.getQueryData<Position>(key));
  const [chosen, setChosen] = useState<ReviewFilter | undefined>(saved?.filter);
  const root = useRef<HTMLDivElement>(null);
  const filter =
    chosen ??
    inbox.list.find((row) => row.group === "needsMe")?.group ??
    (inbox.count ? "ready" : inbox.list.length ? "working" : "needsMe");
  const shown = inbox.list.filter((row) => row.group === filter);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (inbox.loading || !root.current || restored.current) return;
    restored.current = true;
    const main = root.current.closest("main");
    if (!main || !saved || saved.filter !== filter) return;
    const row = Array.from(main.querySelectorAll<HTMLElement>("[data-review]")).find(
      (el) => el.dataset.review === saved.anchor,
    );
    main.scrollTop = row
      ? main.scrollTop + row.getBoundingClientRect().top - main.getBoundingClientRect().top - (saved.offset ?? 0)
      : saved.top;
  }, [inbox.loading, filter, saved]);

  const place = useRef(filter);
  useLayoutEffect(() => {
    place.current = filter;
  }, [filter]);
  useLayoutEffect(() => {
    const main = root.current?.closest("main");
    return () => {
      if (!main) return;
      const top = main.getBoundingClientRect().top;
      const anchor = Array.from(main.querySelectorAll<HTMLElement>("[data-review]")).find(
        (el) => el.getBoundingClientRect().bottom > top,
      );
      qc.setQueryData<Position>(key, {
        filter: place.current,
        top: main.scrollTop,
        ...(anchor?.dataset.review
          ? { anchor: anchor.dataset.review, offset: anchor.getBoundingClientRect().top - top }
          : {}),
      });
    };
  }, [qc, key]);
  const visit = (dest: ReviewDestination) => {
    if (dest.kind === "notice") openNotice(waitingNotification(dest.item), org.id);
    else if (dest.kind === "issue")
      void navigate({ to: "/org/$orgId/issues/$number", params: { orgId: org.id, number: String(dest.number) } });
    else openChat(dest);
  };
  return (
    <div ref={root} className="page reviews">
      <PageHeader
        title={t("shell.reviews")}
        meta={t("reviewTools.reviewHint")}
        actions={
          <Link className="ac-link" to="/org/$orgId/notifications" params={{ orgId: org.id }}>
            {t("shell.waiting")}
          </Link>
        }
      />
      <div className="reviews__filters">
        <Segmented
          label={t("shell.reviews")}
          value={filter}
          onValueChange={setChosen}
          options={REVIEW_FILTERS.map((value) => ({
            value,
            label: t(`reviewTools.${value}`),
            count: inbox.list.filter((row) => row.group === value).length,
          }))}
        />
      </div>
      {inbox.error && <ErrorState error={inbox.error} onRetry={inbox.retry} />}
      {!shown.length &&
        (inbox.loading ? (
          <LoadingList count={3} />
        ) : (
          !inbox.error && (
            <EmptyState size="panel" title={t("reviewTools.clear")}>
              {t("reviewTools.markHint")}
            </EmptyState>
          )
        ))}
      <ul className="reviews__list">
        {shown.map((row) => {
          const agent = row.agentId ? dir.anyAgent(row.agentId) : null;
          const target =
            row.to.kind === "chat"
              ? row.to.channelId
              : row.to.kind === "notice"
                ? (row.to.item.source.channelId ?? row.to.item.source.dmId)
                : undefined;
          const room = rooms?.find((c) => c.channelId === target && c.state !== "trash");
          return (
            <li className="reviews__row" key={row.id} data-review={row.id}>
              <div className="reviews__detail">
                <div>
                  {agent ? <AgentWho agentId={agent.id} name={agent.name} /> : <b>{t(`reviewTools.${row.group}`)}</b>}{" "}
                  {room && (
                    <span className="chat-origin" title={roomName(t, room)}>
                      {" "}
                      · {roomName(t, room)}{" "}
                    </span>
                  )}
                  <time dateTime={row.at}>{whenAt(t, i18n.language, row.at)}</time>
                </div>
                <span>{row.title || t(`reviewTools.${row.group}`)}</span>
              </div>
              <div className="reviews__actions">
                {row.original && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (row.original) visit(row.original);
                    }}
                  >
                    {t("reviewTools.original")}
                  </Button>
                )}
                <Button size="sm" icon="arrowRight" onClick={() => visit(row.to)}>
                  {t("reviewTools.open")}
                </Button>
                {row.sources.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="dash"
                    iconOnly
                    title={t("reviewTools.unmark")}
                    aria-label={t("reviewTools.unmark")}
                    onClick={() => marks.change(row.sources, false)}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
