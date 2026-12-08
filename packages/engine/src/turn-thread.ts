import type { PubSub } from "@agenteschat/adapters";
import { type Executor, rowsOf, type SQL, sql } from "@agenteschat/db";
import { publishChannelEvent } from "./events";
import { FOLLOW_UP_JOB } from "./follow-through";

/**
 * A run that answered in a thread of its own (`reply_in_thread`: under the message that asked it in a channel that
 * replies in threads, ADR 0214, or under a "/thread" of a channel or a DM) ended done, and nothing there waits: no run
 * at work or waiting, no open question, no pending approval, no open request to another agent, no return (`follow_up`)
 * still to come. The thread closes itself, as "Fechar" does but by nobody (`closed_by` null), and anyone's reply
 * reopens it. A thread a person started with "Responder" is never the run's own (its runs answer there without
 * `reply_in_thread`), nor is a mission's, a work's or a background run's. The apps hear it at once. Returns the thread
 * that closed.
 */
export async function closeDoneTurnThread(
  db: Executor,
  pubsub: PubSub | undefined,
  runId: string,
): Promise<{ channelId: string; threadId: string } | null> {
  return closeQuietThread(
    db,
    pubsub,
    runId,
    sql`select r.org_id, r.channel_id, r.thread_root_id from agent_runs r
        join channels c on c.id = r.channel_id and c.kind in ('channel', 'dm')
        where r.id = ${runId}::uuid and r.status = 'done' and r.reply_in_thread and r.work_id is null
          and not r.background`,
  );
}

/**
 * A background work (ADR 0121) that opened a thread of its own for its updates (`own_thread`: it was asked in the
 * main timeline of a channel or a DM) ended done: the thread closes itself as a turn's does
 * (`closeDoneTurnThread`), once nothing waits there, and anyone's reply reopens it. A work that failed or was
 * stopped keeps its thread open (Continuar goes on there), and so does a handed one (it has no thread of its own).
 * `runId`: the run whose end ended the work. Returns the thread that closed.
 */
export async function closeDoneWorkThread(
  db: Executor,
  pubsub: PubSub | undefined,
  workId: string,
  runId: string,
): Promise<{ channelId: string; threadId: string } | null> {
  return closeQuietThread(
    db,
    pubsub,
    runId,
    sql`select w.org_id, w.channel_id, w.anchor_message_id as thread_root_id from agent_works w
        join channels c on c.id = w.channel_id and c.kind in ('channel', 'dm')
        where w.id = ${workId}::uuid and w.status = 'done' and w.finished_at is not null and w.own_thread
          and w.how <> 'handed'`,
  );
}

/**
 * Closes the thread `place` names (`org_id`, `channel_id`, `thread_root_id`) when it has messages and nothing waits
 * there besides the run `runId` that just ended: no run at work or waiting, no open question, no pending approval, no
 * open request to another agent, no return (`follow_up`) still to come. Only an open thread closes (one a person
 * archived stays so), by nobody (`closed_by` null), and the apps hear it at once.
 */
async function closeQuietThread(
  db: Executor,
  pubsub: PubSub | undefined,
  runId: string,
  place: SQL,
): Promise<{ channelId: string; threadId: string } | null> {
  const [row] = rowsOf<{ channel_id: string; root_message_id: string }>(
    await db.execute(sql`with r as (${place}), quiet as (
        select r.* from r
        where exists (select 1 from messages t where t.org_id = r.org_id and t.channel_id = r.channel_id
            and t.thread_id = r.thread_root_id and t.deleted_at is null)
          and not exists (select 1 from agent_runs o where o.org_id = r.org_id and o.thread_root_id = r.thread_root_id
            and o.id <> ${runId}::uuid and o.status in ('queued', 'running', 'waiting_approval', 'waiting_input'))
          and not exists (select 1 from agent_questions q where q.org_id = r.org_id and q.thread_id = r.thread_root_id
            and q.status = 'open' and q.expires_at > now())
          and not exists (select 1 from approvals a where a.org_id = r.org_id and a.thread_root_id = r.thread_root_id
            and a.status = 'pending')
          and not exists (select 1 from agent_consultations hc join agent_runs ar on ar.id = hc.asker_run_id
            where hc.org_id = r.org_id and hc.status = 'open' and ar.org_id = r.org_id
              and ar.thread_root_id = r.thread_root_id)
          and not exists (select 1 from messages fm where fm.org_id = r.org_id and fm.channel_id = r.channel_id
            and fm.thread_id = r.thread_root_id and fm.meta->'notice'->>'kind' = 'follow_up'
            and exists (select 1 from outbox o where o.kind = ${FOLLOW_UP_JOB} and o.status in ('pending', 'processing')
              and o.payload->>'messageId' = fm.id::text))
      )
      insert into threads (id, org_id, channel_id, root_message_id, state, closed_at)
      select gen_random_uuid(), org_id, channel_id, thread_root_id, 'closed', now() from quiet
      on conflict (org_id, root_message_id) do update set state = 'closed', closed_by = null, closed_at = now(),
        resolved_suggested_at = null, updated_at = now()
        where threads.state = 'open'
      returning channel_id, root_message_id`),
  );
  if (!row) return null;
  const closed = { channelId: row.channel_id, threadId: row.root_message_id };
  if (pubsub)
    await publishChannelEvent(pubsub, { type: "thread.updated", ...closed, change: "closed", state: "closed" });
  return closed;
}
