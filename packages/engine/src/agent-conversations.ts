import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, rowsOf, schema, sql } from "@agenteschat/db";
import { audienceSql } from "./audience";
import { recordAudit } from "./audit";
import { caches } from "./cache";
import { markChannelDeleted } from "./channel-deletion";
import { sha256 } from "./crypto";
import { noDmRefusal, openDm, personAgentDmKey } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishUserEvent } from "./events";
import { followsThreadSql, threadReadAtSql } from "./follows";
import { liveTaskSqlAs } from "./machine-tasks";
import { landedAfterSql } from "./message-place";
import { quietNoticeSql } from "./notices";
import { requireChangePermission, requirePermission } from "./organizations";

const { agents, channels, channelMembers, channelReads, messages } = schema;

export type ConversationChange = { action: "rename"; title: string } | { action: "archive" | "trash" | "restore" };

export type AgentConversation = {
  channelId: string;
  agentId: string;
  title: string;
  number: number;
  revision: number;
  state: "active" | "archived" | "trash";
  lastActivityAt: string;
  lastReadAt: string | null;
  unread: number;
};

type Deps = { db: Database; pubsub?: PubSub };

function titleOf(raw: string, optional = false) {
  const title = raw.trim().normalize("NFC");
  if (
    (!optional && !title) ||
    Array.from(title).length > 80 ||
    /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(title)
  ) {
    throw new ValidationError("Choose a short, single-line title", "conversation.invalidTitle");
  }
  return title;
}

/** One indexed list of names and read marks. No bodies, histories, or previews of inactive conversations. */
export async function listAgentConversations(
  db: Database,
  actor: string,
  orgId: string,
  only?: string,
): Promise<AgentConversation[]> {
  await requirePermission(db, actor, orgId, "read");
  const rows = rowsOf<{
    id: string;
    agent_id: string;
    topic: string;
    position: number;
    conversation_revision: number;
    state: AgentConversation["state"];
    active_at: string | Date;
    read_at: string | Date | null;
    unread: number;
  }>(
    await db.execute(sql`
    select c.id, a.id agent_id, c.topic, c.position, c.conversation_revision,
      case when c.conversation_trashed_at is not null then 'trash'
        when c.archived_at is not null then 'archived' else 'active' end as state,
      coalesce(last_post.created_at, c.created_at) as active_at, r.last_read_at as read_at,
      case when c.archived_at is null then (
        select count(*)::int from ${messages} where ${messages.orgId} = c.org_id and ${messages.channelId} = c.id
          and ${messages.deletedAt} is null and ${messages.authorUserId} is distinct from ${actor}
          and not ${quietNoticeSql(sql`${messages.meta}`)}
          and ${messages.meta}->>'mediaAfter' is null
          and ${landedAfterSql(messages, sql`coalesce(r.last_read_at, 'epoch'::timestamptz)`)}
          and (${messages.threadId} is null or ((${actor} = any(${messages.mentionedUserIds})
              or ${followsThreadSql(orgId, actor, sql`${messages.threadId}`)})
            and ${landedAfterSql(messages, threadReadAtSql(orgId, actor, sql`${messages.threadId}`))}))
      ) else 0 end as unread
    from ${channels} c
    join ${channelMembers} mine on mine.channel_id = c.id and mine.user_id = ${actor}
    join ${channelMembers} party on party.channel_id = c.id and party.agent_id is not null
    join ${agents} a on a.id = party.agent_id and a.org_id = c.org_id and a.archived_at is null
    left join ${channelReads} r on r.channel_id = c.id and r.user_id = ${actor}
    left join lateral (select created_at from ${messages} where channel_id = c.id and org_id = c.org_id
      and deleted_at is null and c.archived_at is null order by created_at desc limit 1) last_post on true
    where c.org_id = ${orgId}::uuid and c.conversation_id = c.id and c.created_by_user_id = ${actor}
      and c.kind = 'dm' and c.deleted_at is null and ${audienceSql("a", sql`${actor}::text`, { plan: false })}
      ${only ? sql`and c.id = ${only}::uuid` : sql``}
    order by active_at desc, c.id desc`),
  );
  return rows.map((r) => ({
    channelId: r.id,
    agentId: r.agent_id,
    title: r.topic,
    number: r.position,
    revision: r.conversation_revision,
    state: r.state,
    lastActivityAt: new Date(r.active_at).toISOString(),
    lastReadAt: r.read_at ? new Date(r.read_at).toISOString() : null,
    unread: Number(r.unread),
  }));
}

function invalidateRoom(orgId: string, actor: string, channelId: string) {
  caches.channels.delete(`${orgId}:${channelId}`);
  caches.channelMembers.delete(`${orgId}:${channelId}`);
  caches.channelAccess.delete(`${orgId}:${actor}:${channelId}`);
}

async function changed({ db, pubsub }: Deps, actor: string, orgId: string, channelId: string) {
  invalidateRoom(orgId, actor, channelId);
  const [conversation] = await listAgentConversations(db, actor, orgId, channelId);
  if (!conversation) throw new NotFoundError();
  await publishUserEvent(pubsub, orgId, actor, { type: "channels.changed" });
  return conversation;
}

/** Creation retries use the same opaque key, scoped to this workspace, person and agent. Opening a route never creates one. */
export async function createAgentConversation(
  deps: Deps,
  actor: string,
  orgId: string,
  input: {
    agentId: string;
    requestId: string;
    title?: string;
  },
) {
  const { db } = deps;
  const title = titleOf(input.title ?? "", true);
  const membership = await requireChangePermission(db, actor, orgId, "post");
  const [agent] = await db
    .select({ id: agents.id, name: agents.name, builtin: agents.builtin })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, orgId),
        eq(agents.id, input.agentId),
        isNull(agents.archivedAt),
        audienceSql("agents", sql`${actor}::text`, { plan: false }),
      ),
    );
  if (!agent) throw new ForbiddenError();
  const refusal = noDmRefusal(membership, agent);
  if (refusal) throw refusal;
  const primary = await openDm(db, actor, orgId, { agentId: input.agentId }, { pubsub: deps.pubsub });
  const key = `${personAgentDmKey(actor, input.agentId)}|s:${input.requestId}`;
  const id = await db.transaction(async (tx) => {
    // Serialize just this pair's creations. A new chat does not touch the main chat's history or its read mark.
    await tx.select({ id: channels.id }).from(channels).where(eq(channels.id, primary.id)).for("update");
    const [previous] = await tx
      .select({ id: channels.id, deleted: channels.deletedAt })
      .from(channels)
      .where(and(eq(channels.orgId, orgId), eq(channels.dmKey, key)));
    if (previous?.deleted) throw new NotFoundError();
    if (previous) return previous.id;
    const root = crypto.randomUUID();
    const [next] = await tx
      .select({ number: sql<number>`coalesce(max(${channels.position}),0) + 1` })
      .from(channels)
      .where(
        and(
          eq(channels.orgId, orgId),
          eq(channels.createdByUserId, actor),
          eq(channels.kind, "dm"),
          eq(channels.conversationId, channels.id),
          sql`exists (select 1 from ${channelMembers} bot
          where bot.channel_id = ${channels.id} and bot.agent_id = ${input.agentId}::uuid)`,
        ),
      );
    await tx.insert(channels).values({
      orgId,
      id: root,
      conversationId: root,
      dmKey: key,
      name: `dm-${sha256(`${orgId}|${key}`).slice(0, 20)}`,
      topic: title,
      position: next?.number ?? 1,
      kind: "dm",
      visibility: "private",
      createdByUserId: actor,
    });
    await tx.insert(channelMembers).values([
      { orgId, channelId: root, userId: actor },
      { orgId, channelId: root, agentId: input.agentId },
    ]);
    return root;
  });
  return changed(deps, actor, orgId, id);
}

/** Hold the room locks until the state change commits. Writers take the matching share lock in the message CTE.
 * The pending-delivery check closes the gap between writing a message and claiming the agent's job. */
async function ensureIdle(tx: Executor, orgId: string, ids: string[]) {
  const locked = await tx
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), inArray(channels.conversationId, ids)))
    .orderBy(channels.id)
    .for("update");
  const selected = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const [blocked] = rowsOf<{ reason: string }>(
    await tx.execute(sql`
    with rooms as (
      select id from ${channels} where org_id = ${orgId}::uuid and conversation_id in (${selected})
      union all select conversation_channel_id from ${schema.issues}
        where org_id = ${orgId}::uuid and channel_id in (${selected}) and conversation_channel_id is not null
      union all select conversation_channel_id from ${schema.artifacts}
        where org_id = ${orgId}::uuid and channel_id in (${selected}) and conversation_channel_id is not null
    )
    select reason from (
      select 'approval' reason from ${schema.approvals} where channel_id in (select id from rooms)
        and (status = 'pending' or (status = 'approved' and run_at is not null and executed_at is null))
      union all select 'approval' from ${schema.secretRequests} where channel_id in (select id from rooms) and status = 'pending'
      union all select 'approval' from ${schema.agentQuestions} where channel_id in (select id from rooms) and status = 'open'
      union all select 'approval' from ${schema.browserHandoffs} h where h.org_id = ${orgId}::uuid
        and h.status in ('pending','active') and exists (
          select 1 from ${schema.agentRuns} r where r.id = h.run_id and r.channel_id in (select id from rooms))
      union all select 'call' from ${schema.calls} where channel_id in (select id from rooms) and state = 'live'
      union all select 'work' from ${schema.agentRuns} where channel_id in (select id from rooms)
        and status in ('queued','running','waiting_approval','waiting_input')
      union all select 'work' from ${schema.agentWorks} where channel_id in (select id from rooms) and status in ('queued','live')
      union all select 'work' from ${schema.machineTasks} mt where mt.org_id = ${orgId}::uuid
        and mt.channel_id in (select id from rooms) and ${liveTaskSqlAs("mt")}
      -- The originating run can finish long before the connected app does. A revoked
      -- connection or an obsolete poll from before Stop must not lock a room forever.
      union all select 'work' from ${schema.codingTasks} t where t.org_id = ${orgId}::uuid
        and t.channel_id in (select id from rooms) and (
          t.state in ('starting','working','waiting') or t.lease_until > now()
          or (t.state = 'disconnected' and exists (
            select 1 from ${schema.outbox} j where j.org_id = t.org_id and j.kind = 'coding.poll'
            and j.status in ('pending','processing') and j.dedupe_key = 'coding.poll:' || t.id::text || ':' || t.revision::text
          )))
      union all select 'work' from ${schema.missions} where channel_id in (select id from rooms)
        and status in ('proposed','active','paused','awaiting_close')
      union all select 'work' from ${schema.agentConsultations} h where h.org_id = ${orgId}::uuid
        and h.status = 'open' and (h.channel_id in (select id from rooms) or exists (
          select 1 from ${schema.agentRuns} a where a.id = h.asker_run_id and a.channel_id in (select id from rooms)))
      union all select 'scheduled' from ${schema.routines} where org_id = ${orgId}::uuid and deleted_at is null and active
        and target->>'channelId' in (select id::text from rooms)
      union all select 'scheduled' from ${messages} where channel_id in (select id from rooms) and deleted_at is null
        and meta->'notice'->>'kind' = 'follow_up' and meta->'notice'->'refs'->>'state' = 'pending'
      union all select 'work' from ${schema.outbox} j where j.org_id = ${orgId}::uuid and j.status in ('pending','processing')
        and j.kind in ('agent_inbox.deliver','autonomy.later','mention.report_once','message.posted','agent_work.follow_up')
        and (j.payload->>'channelId' in (select id::text from rooms) or exists (
          select 1 from ${messages} m where m.channel_id in (select id from rooms)
            and m.id::text in (j.payload->>'messageId',j.payload->>'triggerId')))
    ) pending limit 1`),
  );
  if (blocked)
    throw new ConflictError("Finish pending activity before closing this conversation", "conversation.busy", {
      reason: blocked.reason,
    });
  return locked;
}

export async function changeAgentConversation(
  deps: Deps,
  actor: string,
  orgId: string,
  id: string,
  revision: number,
  change: ConversationChange,
) {
  await requireChangePermission(deps.db, actor, orgId, "post");
  const { action } = change;
  const rooms = await deps.db.transaction(async (tx) => {
    // Never accept a principal DM, an agent-only room or the conversation of a different user, even for an admin.
    const [room] = await tx
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.orgId, orgId),
          eq(channels.id, id),
          eq(channels.conversationId, id),
          eq(channels.kind, "dm"),
          eq(channels.createdByUserId, actor),
          isNull(channels.deletedAt),
          sql`exists (select 1 from ${channelMembers} m where m.channel_id = ${channels.id} and m.user_id = ${actor})`,
          sql`exists (select 1 from ${channelMembers} p join ${agents} a on a.id = p.agent_id where p.channel_id = ${channels.id}
        and a.org_id = ${orgId}::uuid and a.archived_at is null and ${audienceSql("a", sql`${actor}::text`, { plan: false })})`,
        ),
      )
      .for("update");
    if (!room) throw new NotFoundError();
    if (
      room.conversationRevision !== revision ||
      (room.conversationTrashedAt && action !== "restore") ||
      (room.archivedAt && (action === "archive" || action === "rename")) ||
      (!room.archivedAt && action === "restore")
    ) {
      throw new ConflictError("This conversation changed on another device", "conversation.stale");
    }
    const now = new Date();
    if (action === "archive" || action === "trash") await ensureIdle(tx, orgId, [id]);
    if (change.action === "rename") {
      await tx
        .update(channels)
        .set({ topic: titleOf(change.title), conversationRevision: revision + 1 })
        .where(eq(channels.id, id));
      return [id];
    }
    const affected = await tx
      .update(channels)
      .set({ archivedAt: action === "restore" ? null : now, conversationTrashedAt: null })
      .where(and(eq(channels.orgId, orgId), eq(channels.conversationId, id), isNull(channels.deletedAt)))
      .returning({ id: channels.id });
    await tx
      .update(channels)
      .set({
        conversationRevision: revision + 1,
        conversationTrashedAt: action === "trash" ? now : null,
      })
      .where(eq(channels.id, id));
    return affected.map((c) => c.id);
  });
  for (const other of rooms) if (other !== id) invalidateRoom(orgId, actor, other);
  return changed(deps, actor, orgId, id);
}

/** Empty only the trash the person actually confirmed. Each room is checked again while locked.
 * A restore (including a restore followed by a new deletion) invalidates the whole request.
 * A new arrival in the bin after confirmation stays there. The primary DM has no conversation id. */
export async function emptyAgentConversationTrash(
  deps: Deps,
  actor: string,
  orgId: string,
  input: { agentId: string; rooms: Pick<AgentConversation, "channelId" | "revision">[] },
) {
  await requireChangePermission(deps.db, actor, orgId, "post");
  const revisions = new Map(input.rooms.map((c) => [c.channelId, c.revision]));
  const ids = [...revisions.keys()];
  if (!ids.length || ids.length !== input.rooms.length) throw new ValidationError("Choose each conversation once");
  const affected = await deps.db.transaction(async (tx) => {
    // Lock roots before their helper rooms in the same order as changeAgentConversation.
    const roots = await tx
      .select({ id: channels.id, revision: channels.conversationRevision })
      .from(channels)
      .where(
        and(
          eq(channels.orgId, orgId),
          inArray(channels.id, ids),
          eq(channels.conversationId, channels.id),
          eq(channels.kind, "dm"),
          eq(channels.visibility, "private"),
          eq(channels.createdByUserId, actor),
          isNull(channels.deletedAt),
          sql`${channels.archivedAt} is not null and ${channels.conversationTrashedAt} is not null`,
          sql`exists (select 1 from ${channelMembers} m where m.channel_id = ${channels.id} and m.user_id = ${actor})`,
          sql`exists (select 1 from ${channelMembers} p join ${agents} a on a.id = p.agent_id
          where p.channel_id = ${channels.id} and a.id = ${input.agentId}::uuid and a.org_id = ${orgId}::uuid
          and a.archived_at is null and ${audienceSql("a", sql`${actor}::text`, { plan: false })})`,
        ),
      )
      .orderBy(channels.id)
      .for("update");
    if (roots.length !== ids.length || roots.some((r) => revisions.get(r.id) !== r.revision)) {
      throw new ConflictError("This conversation changed on another device", "conversation.stale");
    }
    const rooms = await ensureIdle(tx, orgId, ids);
    const removed = await tx
      .update(channels)
      .set({ topic: "", conversationRevision: sql`${channels.conversationRevision} + 1` })
      .where(
        and(
          eq(channels.orgId, orgId),
          inArray(
            channels.id,
            rooms.map((r) => r.id),
          ),
          eq(channels.kind, "dm"),
          eq(channels.visibility, "private"),
          isNull(channels.deletedAt),
          sql`${channels.archivedAt} is not null`,
        ),
      )
      .returning({ id: channels.id });
    if (removed.length !== rooms.length) throw new ConflictError("Conversation changed", "conversation.stale");
    for (const { id } of removed) {
      if (!(await markChannelDeleted(tx, orgId, id)))
        throw new ConflictError("Conversation changed", "conversation.stale");
    }
    // Only the owner sees the list event. Audit records carry no titles or messages.
    for (const { id } of roots) {
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: actor },
        action: "channel.deleted",
        target: { type: "channel", id },
        details: { visibility: "private" },
      });
    }
    return removed;
  });
  for (const { id } of affected) invalidateRoom(orgId, actor, id);
  await publishUserEvent(deps.pubsub, orgId, actor, { type: "channels.changed" });
  return { removed: ids };
}
