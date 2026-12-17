import { type AgentConversation as Room, useAgentConversations } from "@agenteschat/client";
import { recentConversations, roomName } from "@agenteschat/client/lib/agent-conversations";
import { slotEnabled } from "@agenteschat/extensions";
import { Button, Icon } from "@agenteschat/ui";
import { Link, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { markOpen } from "@/lib/perf";
import { useOrg } from "../org-context";
import { ConversationMenu, useConversationDialog } from "./ConversationDialog";
import "./conversations.css";

function Unread() {
  const { t } = useTranslation();
  return <span role="img" aria-label={t("conversation.unread")} className="chat-switch__dot" />;
}

export function ConversationSwitch({
  agentId,
  current,
  canCreate = true,
}: {
  agentId: string;
  current?: string;
  canCreate?: boolean;
}) {
  const { org } = useOrg();
  const orgId = org.id;
  const { t } = useTranslation();
  const { data } = useAgentConversations(orgId);
  const rooms = data?.conversations.filter((c) => c.agentId === agentId) ?? [];
  const { manage, create, actOnRoom, dialog } = useConversationDialog(agentId, current);
  const quick = slotEnabled(org.chatPrefs?.extensions, "chat.newConversation");
  const createHere = quick && canCreate && data?.enabled;
  // With quick access off, keep a single picker for existing history, unread replies, archives and trash.
  const recent = quick ? recentConversations(rooms, 2, current) : [];
  const selectedRoom = rooms.find((room) => room.channelId === current);
  const otherUnread = rooms.some((c) => c.unread && c.channelId !== current);
  const tab = (room?: Room) => {
    const title = roomName(t, room);
    const selected = current === room?.channelId;
    const menu = room && <ConversationMenu room={room} onAction={actOnRoom} />;
    const words = <span className="chat-switch__title ac-chip__text">{title}</span>;
    if (selected)
      return (
        <div key={room?.channelId ?? "main"} className="chat-switch__selected">
          <Button
            variant="ghost"
            size="sm"
            title={title}
            className="chat-switch__current"
            onClick={manage}
            aria-haspopup="dialog"
            aria-label={t("conversation.switch", { name: title })}
          >
            {words}
            {otherUnread && <Unread />}
            {!room && <Icon name="chevronDown" size={14} />}
          </Button>
          {menu}
        </div>
      );
    return room ? (
      <div key={room.channelId} className="chat-switch__other">
        <Link
          title={title}
          className="chat-switch__link"
          to="/org/$orgId/c/$channelId"
          params={{ orgId, channelId: room.channelId }}
          onClick={() => markOpen(room.channelId)}
        >
          {words}
          {room.unread > 0 && <Unread />}
        </Link>
        {menu}
      </div>
    ) : (
      <Link
        key="main"
        className="chat-switch__other chat-switch__main chat-switch__link"
        to="/org/$orgId/dm/agent/$agentId"
        params={{ orgId, agentId }}
      >
        {title}
      </Link>
    );
  };
  if (!rooms.length && !createHere && !dialog) return null;
  return (
    <nav className="chat-switch" aria-label={t("conversation.all")}>
      {!quick && rooms.length > 0 && tab(selectedRoom)}
      {quick && rooms.length > 0 && (
        <>
          {tab()}
          {recent.map(tab)}
        </>
      )}
      {createHere && (
        <Button
          size="sm"
          iconOnly
          variant="ghost"
          icon="plus"
          className="chat-switch__add channel__icon"
          title={t("conversation.create")}
          aria-label={t("conversation.create")}
          aria-haspopup="dialog"
          onClick={create}
        />
      )}
      {dialog}
    </nav>
  );
}

/** Keep every existing action mounted, including the search shortcut and any open picker. On compact
 * headers the same controls open in a single tray instead of forcing the name and chats onto another row. */
export function ChatTools({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const tray = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const inside = (node: Node) => tray.current?.contains(node) || trigger.current?.contains(node);
    const away = (event: Event) => {
      if (event.target instanceof Node && !inside(event.target)) setExpanded(false);
    };
    const onEscapeKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && inside(event.target as Node)) {
        setExpanded(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("focusin", away);
    document.addEventListener("keydown", onEscapeKey);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("focusin", away);
      document.removeEventListener("keydown", onEscapeKey);
    };
  }, [expanded]);
  return (
    <>
      <Button
        ref={trigger}
        aria-label={t("conversation.tools")}
        title={t("conversation.tools")}
        size="sm"
        iconOnly
        aria-controls={id}
        aria-expanded={expanded}
        className="channel__icon chat-tools__trigger"
        icon="settings"
        variant="ghost"
        onClick={() => setExpanded((open) => !open)}
      />
      <div id={id} className="channel__acts chat-tools" ref={tray} data-open={expanded || undefined}>
        {children}
      </div>
    </>
  );
}

/** A single sidebar row per bot. Only bots with extra conversations have a disclosure. */
export function ConversationBranch({
  agentId,
  rooms,
  children,
}: {
  agentId: string;
  rooms: Room[];
  children: ReactNode;
}) {
  const { org } = useOrg();
  const orgId = org.id;
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const current = useRouterState({
    select: (s) => {
      const path = s.location.pathname;
      return rooms.find((c) => path === `/org/${orgId}/c/${c.channelId}`)?.channelId;
    },
  });
  const { manage, actOnRoom, dialog } = useConversationDialog(agentId, current);
  const recent = recentConversations(rooms, 3, current);
  const unread = rooms.some((c) => c.unread > 0 && (!expanded || !recent.includes(c)));
  const label = t(expanded ? "conversation.collapse" : "conversation.expand");
  return (
    <div className="chat-branch" data-agent-conversations={agentId} data-current={current ? true : undefined}>
      <div className="chat-branch__head">
        {children}
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={expanded ? "chevronDown" : "chevronRight"}
          onClick={() => setExpanded((v) => !v)}
          className="chat-branch__toggle"
          aria-label={label}
          title={label}
          aria-expanded={expanded}
          aria-controls={id}
        />
        {unread && <Unread />}
      </div>
      <div id={id} className="chat-branch__items" hidden={!expanded}>
        {expanded && (
          <>
            <Link className="chat-branch__link" to="/org/$orgId/dm/agent/$agentId" params={{ orgId, agentId }}>
              {t("conversation.main")}
            </Link>
            {recent.map((c) => (
              <div key={c.channelId} className="chat-branch__room">
                <Link
                  className="chat-branch__link"
                  title={roomName(t, c)}
                  to="/org/$orgId/c/$channelId"
                  params={{ orgId, channelId: c.channelId }}
                  onClick={() => markOpen(c.channelId)}
                >
                  <span className="chat-switch__title">{roomName(t, c)}</span>
                  {c.unread > 0 && <Unread />}
                </Link>
                <ConversationMenu room={c} onAction={actOnRoom} />
              </div>
            ))}
            <Button className="chat-branch__all" variant="ghost" size="sm" onClick={manage} aria-haspopup="dialog">
              {t("conversation.all")}
              <Icon name="message" size={14} />
            </Button>
          </>
        )}
      </div>
      {dialog}
    </div>
  );
}
