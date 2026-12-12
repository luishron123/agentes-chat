import { and, type Database, eq, inArray, isNull, rowsOf, schema, sql } from "@agenteschat/db";
import { readableChannelIds } from "./channels";
import { snippetOf } from "./message-preview";
import { requirePermission } from "./organizations";

const { messages, agentRuns } = schema;

/** Only anchor ids survive closing the browser. Resolve them again under the current account and channel rights.
 * A revision must be the same agent answering this person's quoted request or posting the same file in place.
 * A different conversation, another reader's request or another answer from the same DM is never a revision. */
export async function reviewItems(db: Database, userId: string, orgId: string, ids: readonly string[]) {
  await requirePermission(db, userId, orgId, "read");
  if (!ids.length) return [];
  const marked = await db
    .select({ id: messages.id, channel: messages.channelId })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), inArray(messages.id, [...new Set(ids)]), isNull(messages.deletedAt)));
  const channels = await readableChannelIds(
    db,
    orgId,
    userId,
    marked.map((m) => m.channel),
  );
  const allowed = marked.filter((m) => channels.has(m.channel)).map((m) => m.id);
  if (!allowed.length) return [];
  const rows = rowsOf<{
    source: string;
    source_thread: string | null;
    id: string;
    channel_id: string;
    thread_id: string | null;
    author_agent_id: string | null;
    agent_run_id: string | null;
    body: string;
    created_at: string | Date;
    file_id: string | null;
    progress: boolean;
  }>(
    await db.execute(sql`
    with recursive seeds as (
      select id,channel_id,thread_id,author_agent_id,created_at,meta->'artifacts'->0->>'id' file_id
      from ${messages}
      where ${inArray(messages.id, allowed)} and org_id=${orgId}::uuid and deleted_at is null
    ), chain(source,id,channel_id,thread_id,agent,at,depth) as (
      select id,id,channel_id,thread_id,author_agent_id,created_at,0 from seeds
      union all
      select l.source,answer.id,l.channel_id,answer.thread_id,l.agent,answer.created_at,l.depth+1
      from chain l
      join ${messages} p on p.org_id=${orgId}::uuid and p.channel_id=l.channel_id
        and p.author_user_id=${userId} and p.deleted_at is null and p.created_at>=l.at
        and p.meta->'replyTo'->>'messageId'=l.id::text
      join ${agentRuns} r on r.org_id=p.org_id and r.channel_id=p.channel_id and r.agent_id=l.agent and r.trigger_message_id=p.id
      join ${messages} answer on answer.org_id=p.org_id and answer.channel_id=l.channel_id and answer.agent_run_id=r.id
        and answer.author_agent_id=l.agent and answer.deleted_at is null and answer.created_at>l.at
        and answer.meta->>'mediaAfter' is null
      where l.depth<32
    ), latest as (
      select source,id,at from chain
      union all
      select s.id,m.id,m.created_at from seeds s
      join ${messages} m on m.org_id=${orgId}::uuid and m.channel_id=s.channel_id
        and m.author_agent_id=s.author_agent_id and m.thread_id is not distinct from s.thread_id
        and m.deleted_at is null and m.created_at>s.created_at
        and s.file_id is not null and m.meta->'artifacts'->0->>'id'=s.file_id
    ), chosen as (
      select distinct on (source) source,id from latest order by source,at desc,id desc
    )
    select c.source,s.thread_id source_thread,m.id,m.channel_id,m.thread_id,m.author_agent_id,m.agent_run_id,
      case when m.meta->>'confidential'='true' then '' else left(m.body,400) end body,
      m.created_at,m.meta->'artifacts'->0->>'id' file_id,
      exists(select 1 from ${messages} p join ${agentRuns} r on r.org_id=p.org_id and r.channel_id=p.channel_id
        and r.trigger_message_id=p.id and r.agent_id=m.author_agent_id and r.status in ('queued','running')
        where p.org_id=m.org_id and p.channel_id=m.channel_id and p.author_user_id=${userId}
          and p.deleted_at is null and p.created_at>=m.created_at and p.meta->'replyTo'->>'messageId'=m.id::text) progress
    from chosen c join seeds s on s.id=c.source join ${messages} m on m.id=c.id and m.org_id=${orgId}::uuid and m.deleted_at is null
  `),
  );
  return rows.map((r) => ({
    sourceId: r.source,
    sourceThreadId: r.source_thread,
    messageId: r.id,
    channelId: r.channel_id,
    threadId: r.thread_id,
    agentId: r.author_agent_id,
    runId: r.agent_run_id,
    text: snippetOf(r.body, 140),
    at: new Date(r.created_at).toISOString(),
    fileId: r.file_id,
    working: r.progress,
  }));
}
