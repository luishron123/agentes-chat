import {
  ApiError,
  cacheAgentConversation,
  dropAgentConversations,
  hasPendingConversationSend,
  keys,
  type AgentConversation as Room,
  useAgentConversations,
  useApi,
} from "@agenteschat/client";
import { recentConversations, roomName } from "@agenteschat/client/lib/agent-conversations";
import { slotEnabled } from "@agenteschat/extensions";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Disclosure,
  Field,
  Icon,
  Input,
  MenuItem,
  MoreMenu,
} from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { hasConversationUpload } from "@/hooks/useFileDraft";
import { useOrg } from "../org-context";

type RoomAction = { mode: "rename" | "archive" | "trash" | "restore"; room: Room };

type Page =
  | { mode: "all" }
  | { mode: "create"; requestId: string }
  | { mode: "emptyTrash"; rooms: Room[] }
  | RoomAction;

/** Same choices on a tab, a branch and a picker row. The main DM never has a Room. */
export function ConversationMenu({ room, onAction }: { room: Room; onAction: (action: RoomAction) => void }) {
  const { t } = useTranslation();
  if (room.state === "trash") return null;
  return (
    <MoreMenu className="chat-actions" label={t("conversation.options", { name: roomName(t, room) })}>
      {room.state === "active" && (
        <>
          <MenuItem icon="edit" onSelect={() => onAction({ mode: "rename", room })}>
            {t("conversation.rename")}
          </MenuItem>
          <MenuItem icon="archiveBox" onSelect={() => onAction({ mode: "archive", room })}>
            {t("conversation.archive")}
          </MenuItem>
        </>
      )}
      <MenuItem icon="trash" danger onSelect={() => onAction({ mode: "trash", room })}>
        {t("conversation.trash")}
      </MenuItem>
    </MoreMenu>
  );
}

export function useConversationDialog(agentId: string, current?: string, onLeave?: () => void) {
  const [page, setPage] = useState<Page | null>(null);
  return {
    create: () => setPage({ mode: "create", requestId: crypto.randomUUID() }),
    manage: () => setPage({ mode: "all" }),
    actOnRoom: (action: RoomAction) => setPage(action),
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
  const creation = data?.enabled && slotEnabled(org.chatPrefs?.extensions, "chat.newConversation");
  const rooms = data?.conversations.filter((c) => c.agentId === agentId) ?? [];
  const [filter, setFilter] = useState("");
  const [name, setName] = useState(() => (page.mode === "rename" ? roomName(t, page.room) : ""));
  const titleField = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState({ archived: false, trash: false });
  const searching = !!filter.trim();
  const form = useId();
  // Moving from the picker to a confirmation keeps the same modal mounted.
  // A second Enter on the keyboard should never be enough to erase the bin.
  useLayoutEffect(() => {
    if (page.mode === "emptyTrash") cancel.current?.focus();
    if (page.mode === "rename") titleField.current?.select();
  }, [page.mode]);
  const room = "room" in page ? page.room : undefined;
  const naming = page.mode === "create" || page.mode === "rename";
  const invalid = Array.from(name.trim()).length > 80;
  const submit = useMutation({
    meta: { silent: true },
    retry: false,
    mutationFn: async (from: string) => {
      const sending = (c: Room) =>
        hasPendingConversationSend(qc, orgId, c.channelId) || hasConversationUpload(me.user.id, c.channelId);
      if (page.mode === "emptyTrash") {
        if (!api.dms.emptyConversationTrash) throw new Error("Unavailable");
        if (page.rooms.some(sending))
          throw new ApiError(409, "conversation.busy", "Message still sending", { reason: "sending" });
        return api.dms.emptyConversationTrash(orgId, {
          agentId,
          rooms: page.rooms.map(({ channelId, revision }) => ({ channelId, revision })),
        });
      }
      if (page.mode === "create") {
        if (!api.dms.createConversation) throw new Error("Unavailable");
        const updated = await api.dms.createConversation(orgId, {
          agentId,
          requestId: page.requestId,
          title: name.trim(),
        });
        return { updated, from };
      }
      if (page.mode === "all" || !api.dms.changeConversation) throw new Error("Unavailable");
      if ((page.mode === "archive" || page.mode === "trash") && sending(page.room))
        throw new ApiError(409, "conversation.busy", "Message still sending", { reason: "sending" });
      const updated = await api.dms.changeConversation(
        orgId,
        page.room.channelId,
        page.mode === "rename"
          ? { revision: page.room.revision, action: "rename", title: name.trim() }
          : { revision: page.room.revision, action: page.mode },
      );
      return { updated, from };
    },
    onSuccess: (result) => {
      if ("removed" in result) {
        dropAgentConversations(qc, orgId, result.removed);
        change(null);
        return;
      }
      const { updated, from } = result;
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
  const rowLabel = (title: string, selected: boolean) => (
    <span className="chat-picker__label">
      <span className="chat-picker__mark" aria-hidden="true">
        {selected && <Icon name="check" size={16} inline />}
      </span>
      <span>{title}</span>
    </span>
  );
  const row = (c: Room) => {
    const name = roomName(t, c);
    return (
      <li key={c.channelId} className="chat-picker__row" data-state={c.state} data-conversation-id={c.channelId}>
        {c.state === "trash" ? (
          <span className="chat-picker__target">{rowLabel(name, false)}</span>
        ) : (
          <Link
            className="chat-picker__target"
            to="/org/$orgId/c/$channelId"
            params={{ orgId, channelId: c.channelId }}
            onClick={leave}
          >
            {rowLabel(name, current === c.channelId)}
            {c.unread > 0 && <span className="chat-switch__dot" role="img" aria-label={t("conversation.unread")} />}
          </Link>
        )}
        {c.state !== "active" && (
          <Button size="sm" icon="undo" onClick={() => move({ mode: "restore", room: c })}>
            {t("conversation.restore")}
          </Button>
        )}
        <ConversationMenu room={c} onAction={move} />
      </li>
    );
  };
  const section = (kind: "archived" | "trash", list: Room[]) => {
    if (searching && !list.length) return null;
    const bin = kind === "trash";
    const id = `${form}-${kind}`;
    const open = searching || expanded[kind];
    const summary = (
      <>
        <span className="chat-picker__section-title">{t(bin ? "conversation.bin" : "conversation.archived")}</span>
        <span className="chat-picker__count">{list.length}</span>
      </>
    );
    return (
      <section className="chat-picker__section" data-section={kind}>
        {searching ? (
          <h3>{summary}</h3>
        ) : (
          <Disclosure
            controls={id}
            summary={summary}
            className="chat-picker__fold"
            open={open}
            onOpenChange={(value) => setExpanded((old) => ({ ...old, [kind]: value }))}
          />
        )}
        <div id={id} hidden={!open}>
          {open && (
            <>
              {bin && !searching && <p className="chat-picker__note">{t("conversation.trashNote")}</p>}
              {list.length ? (
                <ul className="chat-picker__list">{list.map(row)}</ul>
              ) : (
                !bin && <p>{t("conversation.noResults")}</p>
              )}
              {bin && list.length > 0 && !searching && data?.enabled && api.dms.emptyConversationTrash && (
                <Button
                  className="chat-picker__empty"
                  size="sm"
                  variant="ghost"
                  icon="trash"
                  onClick={() => move({ mode: "emptyTrash", rooms: list })}
                >
                  {t("conversation.emptyTrash")}
                </Button>
              )}
            </>
          )}
        </div>
      </section>
    );
  };
  const disabled =
    (page.mode === "create" && !creation) ||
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
      initialFocus={naming ? titleField : page.mode === "emptyTrash" ? cancel : undefined}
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
            <div className="chat-picker__groups">
              <ul className="chat-picker__list">
                {matches() && (
                  <li className="chat-picker__row">
                    <Link
                      className="chat-picker__target"
                      to="/org/$orgId/dm/agent/$agentId"
                      params={{ orgId, agentId }}
                      onClick={leave}
                    >
                      {rowLabel(t("conversation.main"), !current)}
                    </Link>
                  </li>
                )}
                {active.map(row)}
              </ul>
              {section("archived", archived)}
              {section("trash", trash)}
            </div>
            {!matches() && !active.length && !archived.length && !trash.length && (
              <p role="status">{t("conversation.noResults")}</p>
            )}
          </DialogBody>
          {creation && (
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
              ) : page.mode === "emptyTrash" ? (
                <>
                  <p>{t("conversation.emptyWarning")}</p>
                  <ul className="chat-picker__confirmed">
                    {page.rooms.map((c) => (
                      <li key={c.channelId}>{roomName(t, c)}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <strong>{label}</strong>
              )}
              {page.mode === "create" && <p>{t(creation ? "conversation.explain" : "extensions.creationOff")}</p>}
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
            <Button
              ref={cancel}
              onClick={page.mode === "emptyTrash" ? () => move({ mode: "all" }) : close}
              disabled={submit.isPending}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              form={form}
              variant={page.mode === "trash" || page.mode === "emptyTrash" ? "danger" : "primary"}
              loading={submit.isPending}
              disabled={disabled}
            >
              {t(
                page.mode === "create"
                  ? "conversation.start"
                  : page.mode === "rename"
                    ? "common.save"
                    : page.mode === "emptyTrash"
                      ? "conversation.erase"
                      : `conversation.${page.mode}`,
              )}
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  );
}
