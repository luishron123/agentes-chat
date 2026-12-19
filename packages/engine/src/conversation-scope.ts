import { and, type Executor, eq, isNull, type SQL, schema, sql } from "@agenteschat/db";
import { audienceSql } from "./audience";
import { caches } from "./cache";
import { NotFoundError } from "./errors";

const { channels, channelMembers, agents, agentRuns } = schema;

/** Ordinary DMs and channels keep their existing checks. Tasks still require task access. A named DM follows current agent access.
 * Private rooms between agents have no creator. Their internal hand-offs are never human-visible channels. */
export function conversationReaderSql(alias: string, user: SQL, resource: "chat" | "drive" = "chat") {
  const c = sql.raw(alias);
  return sql<boolean>`(${c}.conversation_id is null or ${c}.kind in ('task', 'file') or (
    ${c}.conversation_id = ${c}.id and ${c}.created_by_user_id = ${user}
    and (${c}.conversation_trashed_at is null ${resource === "drive" ? sql`or ${c}.deleted_at is not null` : sql``})
    and exists (select 1 from ${channelMembers} participant join ${agents} bot on bot.id = participant.agent_id
      where participant.channel_id = ${c}.id and bot.org_id = ${c}.org_id
        and bot.archived_at is null and ${audienceSql("bot", sql`(${user})::text`, { plan: false })})))`;
}

/** Only the run, never a tool argument or the currently selected chat, determines where a helper works. */
export async function conversationForRun(db: Executor, orgId: string, runId: string) {
  const [origin] = await db
    .select({ id: channels.conversationId, archivedAt: channels.archivedAt })
    .from(agentRuns)
    .innerJoin(channels, eq(channels.id, agentRuns.channelId))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId), eq(channels.orgId, orgId)));
  if (!origin || (origin.id && origin.archivedAt)) throw new NotFoundError("Conversation not found");
  return origin.id;
}

/** The boundary is immutable for the lifetime of the room. Cache it separately from membership and access. */
export async function conversationScope(db: Executor, orgId: string, channelId: string) {
  // Synthetic contexts (tool discovery before the first message) have no room.
  if (!channelId || !/^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(channelId)) return null;
  const found = (await caches.scopes.getOrLoad(
    `${orgId}:room:${channelId}`,
    async () => {
      const [room] = await db
        .select({ id: channels.conversationId })
        .from(channels)
        .where(and(eq(channels.orgId, orgId), eq(channels.id, channelId)));
      return room;
    },
    Boolean,
  )) as { id: string | null } | undefined;
  return found?.id ?? null;
}

/** Files and voice clips share the same boundary, even with an explicit id and a common requester. */
export async function fileInScope(db: Executor, orgId: string, from: string, target: string | null) {
  if (!target || from === target) return true;
  const [left, right] = await Promise.all([conversationScope(db, orgId, from), conversationScope(db, orgId, target)]);
  if (left === right) return true;
  if (right) return false;
  const [publicRoom] = await db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.orgId, orgId),
        eq(channels.id, target),
        eq(channels.kind, "channel"),
        eq(channels.visibility, "public"),
        isNull(channels.archivedAt),
      ),
    );
  return !!publicRoom;
}

/** Agent reads cannot widen a task through the requester's membership in another DM. Ordinary public rooms
 * and deliberately shared Drive files keep their normal permission checks. */
export function sameConversationSql(id: SQL, scope: string | null) {
  return scope
    ? sql`(${id} is null or exists (select 1 from ${channels} home where home.id = ${id}
         and home.archived_at is null and (home.conversation_id = ${scope}::uuid
           or (home.kind = 'channel' and home.visibility = 'public'))))`
    : sql`not exists (select 1 from ${channels} home where home.id = ${id} and home.conversation_id is not null)`;
}
