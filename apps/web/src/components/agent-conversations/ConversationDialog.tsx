import {
  ApiError,
  cacheAgentConversation,
  hasPendingConversationSend,
  keys,
  type AgentConversation as Room,
  useAgentConversations,
  useApi,
} from "@agenteschat/client";
import { recentConversations, roomName } from "@agenteschat/client/lib/agent-conversations";
import { Button, Dialog, DialogBody, DialogFooter, Field, Icon, Input, MenuItem, MoreMenu } from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { hasConversationUpload } from "@/hooks/useFileDraft";
import { useOrg } from "../org-context";

type Page =
  | { mode: "all" }
  | { mode: "create"; requestId: string }
  | { mode: "rename" | "archive" | "trash" | "restore"; room: Room };

export function useConversationDialog(agentId: string, current?: string, onLeave?: () => void) {
  const [page, setPage] = useState<Page | null>(null);
  return {
    create: () => setPage({ mode: "create", requestId: crypto.randomUUID() }),
    manage: () => setPage({ mode: "all" }),
    restore: (room: Room) => setPage({ mode: "restore", room }),
    dialog: page ? (
      <ConversationDialog agentId={agentId} page={page} change={setPage} current={current} onLeave={onLeave} />
    ) : null,
  };
}

function ConversationDialog({
  agentId,
  page,
  current,
  change,
  onLeave,
}: {
  agentId: string;
  page: Page;
  current?: string;
  change: (page: Page | null) => void;
  onLeave?: () => void;
}) {
  const { org, me } = useOrg();
  const orgId = org.id;
  const api = useApi();
  const router = useRouter();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { t } = useTranslation();
  const { data } = useAgentConversations(orgId);
  const rooms = data?.conversations.filter((c) => c.agentId === agentId) ?? [];
  const [filter, setFilter] = useState("");
  const [name, setName] = useState("");
  const titleField = useRef<HTMLInputElement>(null);
  const form = useId();
  const room = "room" in page ? page.room : undefined;
  const naming = page.mode === "create" || page.mode === "rename";
  const invalid = Array.from(name.trim()).length > 80;
  const submit = useMutation({
    meta: { silent: true },
    retry: false,
    mutationFn: async (from: string) => {
      if (page.mode === "all" || !api.dms.createConversation || !api.dms.changeConversation)
        throw new Error("Unavailable");
      if (
        (page.mode === "archive" || page.mode === "trash") &&
        (hasPendingConversationSend(qc, orgId, page.room.channelId) ||
          hasConversationUpload(me.user.id, page.room.channelId))
      )
        throw new ApiError(409, "conversation.busy", "Message still sending", { reason: "sending" });
      const updated =
        page.mode === "create"
          ? await api.dms.createConversation(orgId, { agentId, requestId: page.requestId, title: name.trim() })
          : await api.dms.changeConversation(
              orgId,
              page.room.channelId,
              page.mode === "rename"
                ? { revision: page.room.revision, action: "rename", title: name.trim() }
                : { revision: page.room.revision, action: page.mode },
            );
      return { updated, from };
    },
    onSuccess: ({ updated, from }) => {
      cacheAgentConversation(qc, orgId, updated);
      // The request can finish after a switch or the dialog has unmounted. Never pull a person back.
      change(null);
      if (router.state.location.pathname !== from) return;
      if (page.mode === "create" || page.mode === "restore") {
        onLeave?.();
        void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId, channelId: updated.channelId } });
      } else if ((page.mode === "archive" || page.mode === "trash") && current === updated.channelId) {
        onLeave?.();
        void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId, agentId }, replace: true });
      }
    },
    onError: () => void qc.invalidateQueries({ queryKey: keys.conversations(orgId) }),
  });
  const error = submit.error;
  const reason = error instanceof ApiError ? error.params?.reason : undefined;
  const issue =
    error instanceof ApiError && error.code === "conversation.busy"
      ? t(
          reason === "sending"
            ? "conversation.sending"
            : reason === "call"
              ? "conversation.call"
              : reason === "approval"
                ? "conversation.approval"
                : reason === "scheduled"
                  ? "conversation.scheduled"
                  : "conversation.busy",
        )
      : error instanceof ApiError && error.code === "conversation.stale"
        ? t("conversation.stale")
        : error instanceof ApiError && error.code === "conversation.invalidTitle"
          ? t("conversation.invalidTitle")
          : t("conversation.failed");
  const move = (next: Page) => {
    if (submit.isPending) return;
    submit.reset();
    setName(next.mode === "rename" ? roomName(t, next.room) : "");
    change(next);
  };
  const close = () => {
    if (!submit.isPending) change(null);
  };
  const leave = () => {
    close();
    onLeave?.();
  };
  const matches = (c?: Room) => roomName(t, c).toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase());
  const active = recentConversations(rooms, rooms.length).filter(matches);
  const inactive = (state: Room["state"]) => rooms.filter((c) => c.state === state && matches(c));
  const archived = inactive("archived");
  const trash = inactive("trash");
  const label = roomName(t, room);
  const row = (c: Room) => {
    const name = roomName(t, c);
    return (
      <li key={c.channelId} className="chat-picker__row" data-state={c.state} data-conversation-id={c.channelId}>
        {c.state === "trash" ? (
          <span className="chat-picker__target">{name}</span>
        ) : (
          <Link
            className="chat-picker__target"
            to="/org/$orgId/c/$channelId"
            params={{ orgId, channelId: c.channelId }}
            onClick={leave}
          >
            {current === c.channelId && <Icon name="check" size={16} />}
            <span>{name}</span>
            {c.unread > 0 && <span className="chat-switch__dot" role="img" aria-label={t("conversation.unread")} />}
          </Link>
        )}
        {c.state !== "active" && (
          <Button size="sm" icon="undo" onClick={() => move({ mode: "restore", room: c })}>
            {t("conversation.restore")}
          </Button>
        )}
        {c.state !== "trash" && (
          <MoreMenu label={t("conversation.options", { name })}>
            {c.state === "active" && (
              <>
                <MenuItem icon="edit" onSelect={() => move({ mode: "rename", room: c })}>
                  {t("conversation.rename")}
                </MenuItem>
                <MenuItem icon="archiveBox" onSelect={() => move({ mode: "archive", room: c })}>
                  {t("conversation.archive")}
                </MenuItem>
              </>
            )}
            <MenuItem icon="trash" danger onSelect={() => move({ mode: "trash", room: c })}>
              {t("conversation.trash")}
            </MenuItem>
          </MoreMenu>
        )}
      </li>
    );
  };
  const disabled =
    invalid ||
    (page.mode === "rename" && !name.trim()) ||
    (error instanceof ApiError && error.code === "conversation.stale");
  return (
    <Dialog
      open
      size={page.mode === "all" ? "md" : "sm"}
      title={t(`conversation.${page.mode}`)}
      closable={!submit.isPending}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      initialFocus={naming ? titleField : undefined}
    >
      {page.mode === "all" ? (
        <>
          <DialogBody className="chat-picker">
            <Input
              type="search"
              aria-label={t("conversation.search")}
              placeholder={t("conversation.search")}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <ul className="chat-picker__list">
              {matches() && (
                <li className="chat-picker__row">
                  <Link
                    className="chat-picker__target"
                    to="/org/$orgId/dm/agent/$agentId"
                    params={{ orgId, agentId }}
                    onClick={leave}
                  >
                    {!current && <Icon name="check" size={16} />} {t("conversation.main")}
                  </Link>
                </li>
              )}
              {active.map(row)}
            </ul>
            {archived.length > 0 && (
              <section>
                <h3>{t("conversation.archived")}</h3>
                <ul className="chat-picker__list">{archived.map(row)}</ul>
              </section>
            )}
            {trash.length > 0 && (
              <section>
                <h3>{t("conversation.bin")}</h3>
                <ul className="chat-picker__list">{trash.map(row)}</ul>
              </section>
            )}
            {!matches() && !active.length && !archived.length && !trash.length && (
              <p role="status">{t("conversation.noResults")}</p>
            )}
          </DialogBody>
          {data?.enabled && (
            <DialogFooter>
              <Button
                icon="plus"
                variant="primary"
                onClick={() => move({ mode: "create", requestId: crypto.randomUUID() })}
              >
                {t("conversation.create")}
              </Button>
            </DialogFooter>
          )}
        </>
      ) : (
        <>
          <DialogBody className="chat-picker">
            <form
              id={form}
              onSubmit={(e) => {
                e.preventDefault();
                if (!submit.isPending && !disabled) submit.mutate(router.state.location.pathname);
              }}
            >
              {naming ? (
                <Field label={t("conversation.name")} error={invalid ? t("conversation.invalidTitle") : undefined}>
                  <Input
                    ref={titleField}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t("conversation.placeholder")}
                    disabled={submit.isPending}
                    autoComplete="off"
                    maxLength={160}
                  />
                </Field>
              ) : (
                <strong>{label}</strong>
              )}
              {page.mode === "create" && <p>{t("conversation.explain")}</p>}
              {page.mode === "archive" && <p>{t("conversation.archiveNote")}</p>}
              {page.mode === "trash" && <p>{t("conversation.trashNote")}</p>}
              {page.mode === "restore" && <p>{t("conversation.restoreNote")}</p>}
              {error && (
                <>
                  <p className="chat-picker__error" role="alert">
                    {issue}
                  </p>
                  {room && error instanceof ApiError && error.code === "conversation.busy" && (
                    <Button asChild variant="link">
                      <Link to="/org/$orgId/c/$channelId" params={{ orgId, channelId: room.channelId }} onClick={leave}>
                        {t("conversation.go")}
                      </Link>
                    </Button>
                  )}
                </>
              )}
            </form>
          </DialogBody>
          <DialogFooter>
            <Button onClick={close} disabled={submit.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              form={form}
              variant={page.mode === "trash" ? "danger" : "primary"}
              loading={submit.isPending}
              disabled={disabled}
            >
              {t(
                page.mode === "create"
                  ? "conversation.start"
                  : page.mode === "rename"
                    ? "common.save"
                    : `conversation.${page.mode}`,
              )}
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  );
}
