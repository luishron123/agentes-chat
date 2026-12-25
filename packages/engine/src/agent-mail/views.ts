import type { PubSub } from "@agenteschat/adapters";
import {
  and,
  type Database,
  type Executor,
  eq,
  inArray,
  isNull,
  ne,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { type Agent, getAgent } from "../agents";
import { replyAllowsSql } from "../ai-accounts/reply";
import { listApprovals } from "../approvals";
import { ACCESS_COLUMNS, editsAgent, hidesAgentPage, listsAgentTo } from "../audience";
import { recordAudit } from "../audit";
import { isComputerBrain } from "../brains/types";
import { decodeCursor, encodeCursor } from "../cursor";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { publishAgentsChanged } from "../events";
import { pgSafeText } from "../format";
import { fileAt } from "../mail/preview";
import { normalizeAddressRule, oneLine } from "../mail/text";
import { escapeLike } from "../notifications";
import { micros, olderThan, UuidCursor } from "../operator-paging";
import { agentEmailSuffix, type Membership, newAgentsDomain, requirePermission } from "../organizations";
import { isRightHand, rightHandPlanRefusal, thinkingAgent } from "../right-hand";
import { standingRefusal } from "../standing";
import {
  type AgentAddress,
  agentMailFor,
  giveAddress,
  holdAgents,
  inboxAt,
  provisionAgain,
  setAddressEnabled,
  setAddressWriters,
} from "./addresses";
import { isGoneThread } from "./domains";
import { type EmailHealth, emailHealth } from "./limits";

/**
 * What people see and set of the agents' own email (ADR 0333), one check for every way in: the app's routes, `/mcp`
 * and the right hand. Reading an agent's email and changing it take editing the agent (`editsAgent`): outsiders write
 * there, so whoever may only talk to the agent sees its address and nothing else.
 */

const {
  agentAddresses,
  agentConsultations,
  agentMailDomains,
  agentMailItems,
  agentMailReads,
  agentMailThreads,
  agentRunSteps,
  agents,
  approvals,
  messages,
  organizationMembers,
  organizationSettings,
} = schema;

export const AGENT_EMAIL_WRITERS = ["anyone", "team", "list"] as const;
export type AgentEmailWriters = (typeof AGENT_EMAIL_WRITERS)[number];
/** `inbox`: an email came in and isn't held. `sent`: the agent wrote in it. `held`: Spam. One can be in several. */
export const AGENT_EMAIL_FILTERS = ["all", "waiting", "held", "inbox", "sent"] as const;
export type AgentEmailFilter = (typeof AGENT_EMAIL_FILTERS)[number];
export const AGENT_EMAIL_STATES = ["creating", "on", "off", "failed"] as const;
export type AgentEmailState = (typeof AGENT_EMAIL_STATES)[number];
/** Addresses and `@domains` an agent's list holds. */
export const EMAIL_WRITER_RULES_MAX = 200;
/** Conversations a page holds. */
export const EMAIL_THREADS_PAGE = 30;
const SNIPPET = 120;
/** The newest emails received, and as many sent, whose texts a search reads. */
export const EMAIL_SEARCH_TEXTS = 1_000;
/** The newest emails of a conversation that are read. */
const THREAD_ITEMS = 200;

/** An agent's address as everyone who sees the agent reads it. */
export interface AgentEmailLine {
  address: string;
  state: AgentEmailState;
}

const stateOf = (row: Pick<AgentAddress, "enabled" | "state">): AgentEmailState =>
  !row.enabled ? "off" : row.state === "ready" ? "on" : row.state;

/** The email adapter of a workspace whose agents have email; 404 `agent_mail.off` everywhere else. */
function requireAgentMail(orgId: string) {
  const mail = agentMailFor(orgId);
  if (!mail) throw new NotFoundError("Agents have no email here", "agent_mail.off");
  return mail;
}

/** An agent whose email this person reads and sets: 404 for one they don't see, 403 for one they may not edit. */
export async function emailAgent(db: Database, actorId: string, orgId: string, agentId: string): Promise<Agent> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  requireAgentMail(orgId);
  const agent = await getAgent(db, orgId, agentId);
  if (!agent || hidesAgentPage(agent, actorId, membership)) throw new NotFoundError("Agent not found");
  if (!editsAgent(agent, actorId, membership))
    throw new ForbiddenError(`Only who edits ${agent.name} reads and sets its email`, "agent_mail.not_allowed", {
      agentName: agent.name,
    });
  return agent;
}

/** The workspace's agents' addresses (or one agent's), in one query; empty where agents have no email. */
export async function agentEmails(db: Executor, orgId: string, agentId?: string): Promise<Map<string, AgentEmailLine>> {
  if (!agentMailFor(orgId)) return new Map();
  const rows = await db
    .select({
      agentId: agentAddresses.agentId,
      address: agentAddresses.address,
      enabled: agentAddresses.enabled,
      state: agentAddresses.state,
    })
    .from(agentAddresses)
    .where(
      and(
        eq(agentAddresses.orgId, orgId),
        agentAddresses.isCurrent,
        agentId === undefined ? undefined : eq(agentAddresses.agentId, agentId),
      ),
    );
  return new Map(rows.map((r) => [r.agentId, { address: r.address, state: stateOf(r) }]));
}

/** `emailHealth` of the whole workspace as the app reads it. */
export type AgentEmailHealth = Omit<EmailHealth, "resumesAt"> & { resumesAt: string | null };

export async function agentEmailHealth(db: Executor, orgId: string): Promise<AgentEmailHealth> {
  const health = await emailHealth(db, orgId);
  return { ...health, resumesAt: health.resumesAt?.toISOString() ?? null };
}

// ── Its email ────────────────────────────────────────────────────────────────

/** Why the agent answers nobody outside now, whatever its settings say. */
export type AgentEmailNotice = "plan" | "workspace_paused";

export interface AgentEmailThread {
  id: string;
  /** Who it is with. */
  name: string | null;
  address: string;
  subject: string;
  /** These three are of the newest email of the folder that was asked for. */
  snippet: string;
  at: string;
  lastIsOurs: boolean;
  /** An email came into that folder since this person last read the conversation, or they marked it unread. */
  unread: boolean;
  files: number;
  /**
   * `waiting`: something in it waits for a person's approval. `held`: an email in it was set aside unread. `failed`:
   * the last email the agent sent did not arrive. `not_answered`: the last one that came in got no answer.
   */
  state: "waiting" | "held" | "not_answered" | "failed" | null;
  /** Why it is `held`, `not_answered` or `failed`, as a code. */
  reason: string | null;
  /** On one that is `waiting`: this person may decide what waits in it. */
  mine?: boolean;
}

export interface AgentEmailItem {
  id: string;
  direction: "in" | "out";
  fromName: string | null;
  fromAddress: string;
  to: string[];
  cc: string[];
  at: string;
  /** Null while held: `readHeldEmail` has it, for a person in the app. */
  text: string | null;
  state: string;
  reason: string | null;
  /** It came in since this person last read the conversation. */
  unread: boolean;
  /** Only while held: whether `releaseHeldEmail` can let it out. */
  releasable?: boolean;
  /** With the Drive's `id` and `version` on what the agent attached. */
  attachments: { id?: string; version?: number | null; name: string; size: number }[];
  /** Who let it out: the agent by itself, or the person who approved it. Null for one that came in. */
  sentBy: "itself" | { userId: string } | null;
}

/** One conversation opened: what its line says of its state, and its emails. */
export interface AgentEmailConversation
  extends Pick<AgentEmailThread, "id" | "subject" | "state" | "reason" | "mine" | "unread"> {
  /** Only on one that is `mine`: the request that has waited longest. */
  approvalId?: string;
  /** How far these emails go: read up to here, one that comes later stays unread. */
  asOf: string;
  items: AgentEmailItem[];
  /** It has earlier emails than these. */
  more: boolean;
}

export interface AgentEmailPage {
  threads: AgentEmailThread[];
  /** Conversations, whatever the filter. `unread`: in the inbox, by this person. `all`: in any folder. */
  counts: { waiting: number; held: number; unread: number; all: number };
  /** What this person may decide: in how many conversations, and of the request that has waited longest, its subject too. */
  asks: { count: number; approvalId: string; subject: string } | null;
  /** How far this answer goes: read up to here, an email that comes later stays unread. */
  asOf: string;
  nextCursor: string | null;
  notice: AgentEmailNotice | null;
  health: AgentEmailHealth;
}

async function noticeOf(db: Database, agent: Agent): Promise<AgentEmailNotice | null> {
  if (await standingRefusal(db, agent.orgId, agent.id)) return "workspace_paused";
  // Asked for an integration app's id, which is nobody's: only a plan that answers everyone answers a stranger.
  const [row] = await db
    .select({ answers: replyAllowsSql("agents", sql`'app:'`), writers: agentAddresses.writers })
    .from(agents)
    .leftJoin(agentAddresses, and(eq(agentAddresses.agentId, agents.id), agentAddresses.isCurrent))
    .where(and(eq(agents.orgId, agent.orgId), eq(agents.id, agent.id)));
  if (!row || row.writers === "team") return null;
  return row.answers && !(await rightHandRefusesNobody(db, agent)) ? null : "plan";
}

/** Whether the right hand's plan refuses a run no person is behind, as a stranger's email starts one. */
async function rightHandRefusesNobody(db: Database, agent: Agent): Promise<boolean> {
  if (!isRightHand(agent)) return false;
  const thinks = await thinkingAgent(db, agent, null);
  if (!isComputerBrain(thinks.brain) || !(thinks.brainAccountId || thinks.machineId)) return false;
  return (await rightHandPlanRefusal(thinks, null, null)) !== null;
}

type ThreadRow = {
  id: string;
  name: string | null;
  address: string | null;
  subject: string | null;
  at: string;
  files: number;
  held: boolean;
  unread: boolean;
  item_id: string;
  last_direction: "in" | "out" | null;
  last_state: string | null;
  last_reason: string | null;
  last_text: string | null;
  in_reason: string | null;
  /**
   * `expired`: its answer waited for a yes that never came. `refused`: a person said no to it. `canceled`: that request
   * was taken back undecided. `not_sent`: approved, and it could not go out any more. `not_needed`: the agent read it and
   * ended without trying to answer, not stopped for going in circles, nothing it asked refused, nothing it still waits
   * for and no later run in its room, whose work the answer then is.
   */
  in_unanswered: "run_failed" | "sender_left" | "expired" | "refused" | "canceled" | "not_sent" | "not_needed" | null;
  held_reason: string | null;
};

function threadState(r: ThreadRow, waiting: boolean): Pick<AgentEmailThread, "state" | "reason"> {
  if (waiting) return { state: "waiting", reason: null };
  if (r.held) return { state: "held", reason: r.held_reason };
  if (r.last_direction === "out")
    return r.last_state === "failed" || r.last_state === "bounced"
      ? { state: "failed", reason: r.last_reason ?? r.last_state }
      : { state: null, reason: null };
  if (r.in_reason) return { state: "not_answered", reason: r.in_reason };
  return r.in_unanswered ? { state: "not_answered", reason: r.in_unanswered } : { state: null, reason: null };
}

/** One of the agent's requests that waits for a person, and the conversation whose email it came from. */
interface MailAsk {
  approvalId: string;
  threadId: string;
}

/** Every one there is, the one that has waited longest first. What an email in Spam led to isn't asked for here. */
async function mailAsks(db: Database, { id: agentId, orgId }: Agent): Promise<MailAsk[]> {
  const w = agentMailItems;
  const rows = await db
    .selectDistinct({ approvalId: approvals.id, threadId: w.threadId, at: approvals.createdAt })
    .from(approvals)
    .innerJoin(w, eq(w.runId, approvals.runId))
    .where(
      and(
        eq(approvals.orgId, orgId),
        eq(approvals.agentId, agentId),
        eq(approvals.status, "pending"),
        eq(w.agentId, agentId),
        eq(w.direction, "in"),
        ne(w.state, "held"),
      ),
    )
    .orderBy(approvals.createdAt, approvals.id);
  return rows.flatMap(({ approvalId, threadId }) => (threadId ? [{ approvalId, threadId }] : []));
}

/** Of these, the ones this person may decide. */
async function decidable(db: Database, actorId: string, agent: Agent, asks: MailAsk[]): Promise<MailAsk[]> {
  if (asks.length === 0) return [];
  const theirs = await listApprovals(db, actorId, agent.orgId, { agentId: agent.id, status: "pending", limit: 500 });
  const may = new Set(theirs.filter((a) => a.canDecide).map((a) => a.id));
  return asks.filter((ask) => may.has(ask.approvalId));
}

/** An email stored at `storedAt` is new to a person who read its conversation up to `readAt`: null, never. */
const isNewTo = (actorId: string, orgId: string, storedAt = sql`i.stored_at`, readAt = sql`r.read_at`) =>
  sql<boolean>`coalesce(${storedAt} > coalesce(${readAt}, (select m.created_at from ${organizationMembers} m
    where m.org_id = ${orgId} and m.user_id = ${actorId})), false)`;

/**
 * The conversations in an agent's inbox that a person hasn't read, as a query of their ids. Every email that ever counted
 * is looked at, on `agent_mail_items_unread` alone: its columns are all that is asked of `i` here.
 */
export const unreadInInbox = (actorId: string, { id: agentId, orgId }: Agent) => sql`select i.thread_id
    from ${agentMailItems} i left join ${agentMailReads} r on r.thread_id = i.thread_id and r.user_id = ${actorId}
    where i.agent_id = ${agentId} and i.stored_at is not null and i.state <> 'held' and i.thread_id is not null
      and ${isNewTo(actorId, orgId)}
  union select r.thread_id
    from ${agentMailReads} r join ${agentMailThreads} t on t.id = r.thread_id and t.agent_id = ${agentId}
    where r.org_id = ${orgId} and r.user_id = ${actorId} and r.unread and exists (select 1 from ${agentMailItems} c
      where c.thread_id = r.thread_id and c.direction = 'in' and c.state <> 'held')`;

/** The `asOf` of an answer with no email that counts as new to anybody. */
const NOTHING_NEW = new Date(0).toISOString();

/**
 * The newest email of each conversation in a folder, `limit` of them, the newest first: it walks the agent's emails
 * from the newest down an index and stops at the page's end, however many there are. What came in and what went out are
 * walked together: apart, an agent that answers everything has every email that came in looked at for nothing. `more`:
 * what else `i` has to be.
 */
export function newestIn(folder: AgentEmailFilter, agent: Agent, more: SQL, limit: number): SQL {
  const i = agentMailItems;
  const later = sql`(n.at, n.id) > (i.at, i.id)`;
  /** Of the emails of a `kind`, those with no other in their conversation that `peers` picks. */
  const branch = (kind: SQL, peers: SQL) => sql`(select i.id, i.thread_id, i.at from ${i} i
    where i.agent_id = ${agent.id} and i.org_id = ${agent.orgId} and ${kind}
      and i.thread_id is not null ${more}
      and not exists (select 1 from ${i} n where n.thread_id = i.thread_id and ${peers})
    order by i.at desc, i.id desc limit ${limit})`;
  const held = sql`i.direction = 'in' and i.state = 'held'`;
  if (folder === "sent") return branch(sql`i.direction = 'out'`, sql`n.direction = 'out' and ${later}`);
  if (folder === "held") return branch(held, sql`n.state = 'held' and ${later}`);
  const cameIn = sql`exists (select 1 from ${i} c where c.thread_id = i.thread_id and c.direction = 'in' and c.state <> 'held')`;
  const newest = branch(
    folder === "inbox" ? sql`i.state <> 'held' and ${cameIn}` : sql`i.state <> 'held'`,
    sql`n.state <> 'held' and ${later}`,
  );
  // One with nothing but Spam in it is in none of the others.
  return folder === "all" ? sql`${newest} union all ${branch(held, sql`(n.state <> 'held' or ${later})`)}` : newest;
}

/**
 * Its conversations in a folder, the newest first, each as its line in the list says it. `more`: which of them, said of
 * their newest email there (`newestIn`), where `matched` is a query of the conversations it may name.
 */
async function emailThreads(
  db: Database,
  actorId: string,
  agent: Agent,
  {
    folder,
    matched,
    more = sql``,
    limit,
    asks,
    mine,
  }: { folder: AgentEmailFilter; matched?: SQL; more?: SQL; limit: number; asks: MailAsk[]; mine: Promise<MailAsk[]> },
): Promise<{ threads: AgentEmailThread[]; nextCursor: string | null }> {
  const [t, i] = [agentMailThreads, agentMailItems];
  const waits = new Set(asks.map((ask) => ask.threadId));
  const only = folder === "waiting" ? sql`${more} and ${inArray(sql`i.thread_id`, [...waits])}` : more;
  const inFolder = folder === "held" ? sql`i.state = 'held'` : folder === "sent" ? sql`false` : sql`i.state <> 'held'`;
  const found = await db.execute(sql`with ${matched ? sql`matched(id) as materialized (${matched}),` : sql``}
      page as materialized (select * from (${newestIn(folder, agent, only, limit + 1)}) b
        order by b.at desc, b.id desc limit ${limit + 1})
      select ${t.id} as id, ${t.counterpartName} as name, ${t.counterpart} as address, ${t.subject} as subject,
        ${micros(sql`page.at`)} as at, page.id as item_id,
        (select coalesce(sum(jsonb_array_length(f.attachments)), 0)::int from ${i} f where f.thread_id = ${t.id}) as files,
        exists (select 1 from ${i} h where h.thread_id = ${t.id} and h.direction = 'in' and h.state = 'held') as held,
        ${
          folder === "sent"
            ? sql`false`
            : sql`(coalesce(r.unread, false) or exists (select 1 from ${i} i where i.thread_id = ${t.id} and i.direction = 'in' and ${inFolder}
          and ${isNewTo(actorId, agent.orgId)}))`
        } as unread,
        last.direction as last_direction, last.state as last_state, last.reason as last_reason,
        left(last.text, 1000) as last_text, newest_in.reason as in_reason, newest_in.unanswered as in_unanswered,
        (select h.reason from ${i} h where h.thread_id = ${t.id} and h.direction = 'in' and h.state = 'held'
          order by h.at desc, h.id desc limit 1) as held_reason
      from page
      join ${t} on ${t.id} = page.thread_id
      join ${i} last on last.id = page.id
      left join ${agentMailReads} r on r.thread_id = ${t.id} and r.user_id = ${actorId}
      left join lateral (select n.reason, (select case r.status
          when 'failed' then case r.error when 'sender_left' then r.error else 'run_failed' end
          when 'done' then coalesce((select case when a.status = 'approved' then 'not_sent' else a.status::text end from ${approvals} a
            where a.org_id = r.org_id and a.agent_id = r.agent_id and a.run_id = r.id
              and a.tool in ('mail_own_reply', 'mail_own_send')
              and (a.status in ('expired', 'refused') or (a.status = 'canceled' and a.superseded_by_id is null)
                or (a.status = 'approved' and a.result->>'isError' = 'true'))
              and not exists (select 1 from ${i} o where o.thread_id = n.thread_id and o.answers_id = n.id)
            order by a.created_at desc limit 1),
            case when not exists (select 1 from ${i} o where o.thread_id = n.thread_id and o.answers_id = n.id)
              and not exists (select 1 from ${approvals} a where a.org_id = r.org_id and a.agent_id = r.agent_id
                and a.run_id = r.id and (a.status in ('pending', 'expired', 'refused') or a.result->>'isError' = 'true'))
              and not exists (select 1 from ${agentRunSteps} s where s.run_id = r.id and (s.kind = 'tool_call'
                and s.data->>'name' in ('mail_own_reply', 'mail_own_send')
                or s.kind = 'context' and s.data->'stuckCheck'->>'action' = 'end'))
              and not exists (select 1 from agent_runs l where l.channel_id = r.channel_id and l.created_at > r.created_at)
              and not exists (select 1 from ${agentConsultations} c where c.asker_run_id = r.id and c.status = 'open')
              and not exists (select 1 from ${messages} m where m.org_id = r.org_id and m.channel_id = r.channel_id
                and m.created_at >= r.created_at and m.deleted_at is null
                and m.meta->'notice'->'refs'->>'runId' = r.id::text and m.meta->'notice'->'refs'->>'state' = 'pending')
              then 'not_needed' end) end
          from agent_runs r where r.id = n.run_id) as unanswered
        from ${i} n where n.thread_id = ${t.id} and n.direction = 'in' order by n.at desc, n.id desc limit 1) newest_in on true
      order by page.at desc, page.id desc`);
  const rows = rowsOf<ThreadRow>(found);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const decides = new Set((await mine).map((ask) => ask.threadId));
  return {
    threads: page.map((r) => ({
      id: r.id,
      name: r.name,
      address: r.address ?? "",
      subject: oneLine(r.subject ?? ""),
      snippet: r.last_state === "held" ? "" : oneLine(r.last_text ?? "", SNIPPET),
      at: new Date(r.at).toISOString(),
      lastIsOurs: r.last_direction === "out",
      unread: r.unread,
      files: r.files,
      ...threadState(r, waits.has(r.id)),
      ...(waits.has(r.id) ? { mine: decides.has(r.id) } : {}),
    })),
    nextCursor: rows.length > limit && last ? encodeCursor([last.at, last.item_id]) : null,
  };
}

/**
 * An agent's email conversations, the newest first. `q` is looked for in the names, addresses and subjects of them all,
 * and in the texts of the newest emails (`EMAIL_SEARCH_TEXTS`).
 */
export async function listAgentEmail(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  query: { filter?: AgentEmailFilter; q?: string; cursor?: string; limit?: number } = {},
): Promise<AgentEmailPage> {
  const agent = await emailAgent(db, actorId, orgId, agentId);
  const limit = Math.min(query.limit ?? EMAIL_THREADS_PAGE, EMAIL_THREADS_PAGE);
  const after = query.cursor ? decodeCursor(query.cursor, UuidCursor) : null;
  const q = pgSafeText(query.q ?? "").trim();
  const like = q ? `%${escapeLike(q)}%` : null;
  const folder = query.filter ?? "all";
  const [t, i] = [agentMailThreads, agentMailItems];
  const newest = (direction: "in" | "out") => sql`(select n.thread_id, n.text from ${i} n
    where n.agent_id = ${agentId} and n.direction = ${direction} and n.state <> 'held' order by n.at desc limit ${EMAIL_SEARCH_TEXTS})`;
  // Read once: no index serves it, and the emails of a busy agent take seconds to read whole.
  const texts = folder === "sent" ? newest("out") : sql`${newest("in")} union all ${newest("out")}`;
  const worded = sql`(select s.thread_id from (${texts}) s where s.text ilike ${like})`;
  const matched = like
    ? sql`select ${t.id} from ${t} where ${t.agentId} = ${agentId}
        and (${t.subject} ilike ${like} or ${t.counterpart} ilike ${like} or ${t.counterpartName} ilike ${like}
          or array_to_string(${t.participants}, ' ') ilike ${like}
          ${folder === "held" ? sql`` : sql`or ${t.id} in ${worded}`})`
    : undefined;
  const more = sql`${matched ? sql`and i.thread_id in (select id from matched)` : sql``} ${after ? sql`and ${olderThan(sql`i.at`, sql`i.id`, after)}` : sql``}`;
  // Before the conversations: an email that comes in between is on the page and stays unread, never the other way round.
  const [asks, counted] = await Promise.all([
    mailAsks(db, agent),
    db.execute(sql`select
      (select count(*) from ${t} where ${t.agentId} = ${agentId})::int as all,
      (select count(distinct h.thread_id) from ${i} h where h.agent_id = ${agentId} and h.state = 'held')::int as held,
      (select count(*) from (${unreadInInbox(actorId, agent)}) u)::int as unread,
      (select ${micros(sql`max(n.stored_at)`)} from ${i} n where n.agent_id = ${agentId} and n.stored_at is not null) as "asOf"`),
  ]);
  const mine = decidable(db, actorId, agent, asks);
  const [page, asked, notice, health] = await Promise.all([
    emailThreads(db, actorId, agent, { folder, matched, more, limit, asks, mine }),
    mine.then((theirs) => askOf(db, theirs)),
    noticeOf(db, agent),
    agentEmailHealth(db, orgId),
  ]);
  const { asOf, ...counts } = rowsOf<{ all: number; held: number; unread: number; asOf: string | null }>(
    counted,
  )[0] ?? { all: 0, held: 0, unread: 0, asOf: null };
  return {
    ...page,
    counts: { ...counts, waiting: new Set(asks.map((ask) => ask.threadId)).size },
    asks: asked,
    asOf: asOf ?? NOTHING_NEW,
    notice,
    health,
  };
}

/** What waits for one person's decision, as the list says it over its inbox. */
async function askOf(db: Database, asks: MailAsk[]): Promise<AgentEmailPage["asks"]> {
  const [first] = asks;
  if (!first) return null;
  const [thread] = await db
    .select({ subject: agentMailThreads.subject })
    .from(agentMailThreads)
    .where(eq(agentMailThreads.id, first.threadId));
  return {
    count: new Set(asks.map((ask) => ask.threadId)).size,
    approvalId: first.approvalId,
    subject: oneLine(thread?.subject ?? ""),
  };
}

/** One email conversation of an agent, the oldest email first. `more`: it has earlier ones than these. */
export async function readAgentEmailThread(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  threadId: string,
): Promise<AgentEmailConversation> {
  const agent = await emailAgent(db, actorId, orgId, agentId);
  const asks = (await mailAsks(db, agent)).filter((ask) => ask.threadId === threadId);
  const mine = decidable(db, actorId, agent, asks);
  const more = sql`and i.thread_id = ${threadId}`;
  const [[thread], theirs] = await Promise.all([
    emailThreads(db, actorId, agent, { folder: "all", more, limit: 1, asks, mine }).then((page) => page.threads),
    mine,
  ]);
  if (!thread) throw noThread();
  const readAt = sql`(select r.read_at from ${agentMailReads} r where r.thread_id = ${threadId} and r.user_id = ${actorId})`;
  const rows = await db
    .select({
      item: agentMailItems,
      decidedBy: approvals.decidedByUserId,
      isNew: isNewTo(actorId, orgId, sql`${agentMailItems.storedAt}`, readAt),
      asOf: sql<string | null>`${micros(sql`max(${agentMailItems.storedAt}) over ()`)}`,
      address: agentAddresses,
      providerThreadId: agentMailThreads.providerThreadId,
    })
    .from(agentMailItems)
    .innerJoin(agentMailThreads, eq(agentMailThreads.id, agentMailItems.threadId))
    .leftJoin(agentAddresses, eq(agentAddresses.id, agentMailItems.addressId))
    .leftJoin(approvals, and(eq(approvals.id, agentMailItems.approvalId), eq(approvals.orgId, orgId)))
    .where(eq(agentMailItems.threadId, threadId))
    .orderBy(sql`${agentMailItems.at} desc, ${agentMailItems.id} desc`)
    .limit(THREAD_ITEMS + 1);
  // One marked unread by hand: its last email that came in is what they meant.
  const marked = thread.unread && !rows.some((row) => row.isNew);
  const newestIn = marked && rows.find((row) => row.item.direction === "in")?.item.id;
  return {
    id: thread.id,
    unread: thread.unread || rows.some((row) => row.isNew),
    asOf: rows[0]?.asOf ?? NOTHING_NEW,
    subject: thread.subject,
    state: thread.state,
    reason: thread.reason,
    ...(thread.mine !== undefined && { mine: thread.mine }),
    ...(theirs[0] && { approvalId: theirs[0].approvalId }),
    more: rows.length > THREAD_ITEMS,
    items: rows
      .slice(0, THREAD_ITEMS)
      .reverse()
      .map(({ item: m, decidedBy, isNew, ...at }) => {
        const isHeld = m.direction === "in" && m.state === "held";
        return {
          id: m.id,
          direction: m.direction,
          fromName: m.fromName,
          fromAddress: m.fromAddress ?? "",
          to: m.toAddresses,
          cc: m.ccAddresses,
          at: m.at.toISOString(),
          text: isHeld ? null : (m.text ?? ""),
          state: m.state,
          reason: m.reason,
          unread: isNew || m.id === newestIn,
          ...(isHeld && { releasable: isReleasable(m, at) }),
          attachments: isHeld
            ? []
            : m.attachments.map(({ id, pin, name, size }) => ({
                ...(m.direction === "out" && fileAt(id, pin)),
                name,
                size,
              })),
          sentBy: m.direction === "in" ? null : decidedBy ? { userId: decidedBy } : "itself",
        };
      }),
  };
}

export const noThread = () => new NotFoundError("Email conversation not found", "agent_mail.thread_not_found");

/**
 * Whether a held email can be let out. One that had been taken in before a person put it in Spam only goes back; any
 * other is taken in now, by an address that takes email and took it when this one arrived.
 */
export const isReleasable = (
  item: Pick<typeof agentMailItems.$inferSelect, "setAside" | "reason" | "at">,
  { address, providerThreadId }: { address: AgentAddress | null; providerThreadId: string },
): boolean =>
  Boolean(item.setAside?.was) ||
  (item.reason !== "virus" &&
    Boolean(address?.enabled && address.inboxId && item.at >= address.receivesFrom) &&
    !isGoneThread({ providerThreadId }));

// ── One agent's settings ─────────────────────────────────────────────────────

export interface AgentEmailSettings {
  /** Null while its address is on the way. */
  address: string | null;
  enabled: boolean;
  state: AgentEmailState;
  writers: AgentEmailWriters;
  writerRules: string[];
  health: AgentEmailHealth;
}

export interface AgentEmailInput {
  enabled?: boolean;
  writers?: AgentEmailWriters;
  writerRules?: string[];
}

/** `newAgents`: what an agent with no address yet gets when the sweep reaches it. */
const settingsOf = (row: AgentAddress | null, newAgents: boolean, health: AgentEmailHealth): AgentEmailSettings => ({
  address: row?.address ?? null,
  enabled: row?.enabled ?? newAgents,
  state: stateOf(row ?? { enabled: newAgents, state: "creating" }),
  writers: row?.writers ?? "anyone",
  writerRules: row?.writerRules ?? [],
  health,
});

const workspaceSettings = async (db: Executor, orgId: string) => {
  const [row] = await db
    .select({
      slug: organizationSettings.mailSlug,
      newAgents: organizationSettings.mailNewAgents,
      own: agentMailDomains.domain,
    })
    .from(organizationSettings)
    .leftJoin(agentMailDomains, newAgentsDomain)
    .where(eq(organizationSettings.orgId, orgId));
  return { slug: row?.slug ?? null, own: row?.own ?? null, newAgents: row?.newAgents ?? true };
};

const currentOf = async (db: Executor, orgId: string, agentId: string) =>
  (
    await db
      .select()
      .from(agentAddresses)
      .where(and(eq(agentAddresses.orgId, orgId), eq(agentAddresses.agentId, agentId), agentAddresses.isCurrent))
  )[0] ?? null;

const readSettings = async (db: Executor, orgId: string, agentId: string) => {
  const row = await currentOf(db, orgId, agentId);
  const newAgents = row ? row.enabled : (await workspaceSettings(db, orgId)).newAgents;
  return settingsOf(row, newAgents, await agentEmailHealth(db, orgId));
};

export async function getAgentEmail(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<AgentEmailSettings> {
  await emailAgent(db, actorId, orgId, agentId);
  return readSettings(db, orgId, agentId);
}

/** Each entry as it is stored; 422 `agent_mail.rule` on one that is neither an address nor a domain. */
function writerRulesOf(raw: string[]): string[] {
  const rules = raw.map((entry) => {
    const rule = normalizeAddressRule(entry);
    if (!rule) throw new ValidationError(`Not an address or @domain: ${entry}`, "agent_mail.rule", { entry });
    return rule;
  });
  return [...new Set(rules)];
}

/**
 * `setAddressEnabled` for many of the workspace's agents in a few statements (`which`: some of them; archived ones too):
 * at every address each has, since an old one that still answers is as much its email as the one it writes from. The caller checked who asks. `moved`: whose current address changed; `given`: who had
 * no address yet.
 */
async function switchEmails(tx: Database, orgId: string, enabled: boolean, which?: SQL) {
  await holdAgents(tx, orgId, which);
  const theirs = and(eq(agents.orgId, orgId), isNull(agents.deletedAt), which);
  const none = await tx
    .select({ id: agents.id })
    .from(agents)
    .leftJoin(agentAddresses, and(eq(agentAddresses.agentId, agents.id), agentAddresses.isCurrent))
    .where(and(theirs, isNull(agentAddresses.id)));
  const ofThem = and(
    eq(agentAddresses.orgId, orgId),
    inArray(agentAddresses.agentId, tx.select({ id: agents.id }).from(agents).where(theirs)),
  );
  const now = new Date();
  // One workspace's agents never take a whole hour of the inboxes the provider makes for the server.
  let asked = 0;
  const switched = await tx
    .update(agentAddresses)
    .set({ enabled, updatedAt: now, ...(enabled ? { receivesFrom: now } : {}) })
    .where(and(ofThem, ne(agentAddresses.enabled, enabled)))
    .returning({
      id: agentAddresses.id,
      agentId: agentAddresses.agentId,
      isCurrent: agentAddresses.isCurrent,
      inboxId: agentAddresses.inboxId,
    });
  if (enabled) {
    const failed = await tx
      .select({ id: agentAddresses.id })
      .from(agentAddresses)
      .where(and(ofThem, eq(agentAddresses.state, "failed"), isNull(agentAddresses.inboxId)));
    const make = new Set([...switched.filter((row) => !row.inboxId), ...failed].map((row) => row.id));
    for (const id of make) await provisionAgain(tx, id, "creating", inboxAt(now, asked++));
  }
  for (const { id } of none) await setAddressEnabled(tx, { id, orgId }, enabled, inboxAt(now, asked++));
  return { moved: switched.filter((row) => row.isCurrent).map((row) => row.agentId), given: none.map(({ id }) => id) };
}

/** Who edits the agent turns its email on or off and says who may write to it, for all of its addresses. */
export async function updateAgentEmail(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  input: AgentEmailInput,
  pubsub?: PubSub,
): Promise<AgentEmailSettings> {
  await emailAgent(db, actorId, orgId, agentId);
  if (Object.values(input).every((v) => v === undefined)) return readSettings(db, orgId, agentId);
  const writers = {
    ...(input.writers !== undefined ? { writers: input.writers } : {}),
    ...(input.writerRules !== undefined ? { writerRules: writerRulesOf(input.writerRules) } : {}),
  };
  const agent = { id: agentId, orgId };
  const saved = await db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    if (input.enabled !== undefined) await setAddressEnabled(tx, agent, input.enabled);
    // Its rules need an address to be kept on: the one the sweep would give it later. Not `addressForNewAgent`, which
    // hides a failure: the rules would be saved nowhere.
    else if (!(await currentOf(tx, orgId, agentId)))
      await giveAddress(tx, agent, (await workspaceSettings(tx, orgId)).newAgents);
    if (Object.keys(writers).length > 0) await setAddressWriters(tx, agent, writers);
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "agent.email_changed",
      target: { type: "agent", id: agentId },
      details: { ...(input.enabled !== undefined ? { enabled: input.enabled } : {}), ...writers },
    });
    return readSettings(tx, orgId, agentId);
  });
  if (input.enabled !== undefined) await publishAgentsChanged(pubsub, orgId);
  return saved;
}

// ── The workspace's ──────────────────────────────────────────────────────────

export interface WorkspaceEmail {
  domain: string;
  suffix: string | null;
  /** Whether a new agent's email starts on. */
  newAgents: boolean;
  agents: { agentId: string; address: string | null; enabled: boolean; state: AgentEmailState }[];
  health: AgentEmailHealth;
}

export interface WorkspaceEmailInput {
  newAgents?: boolean;
  /** With `enabled`: the agents it turns on or off. */
  agentIds?: string[] | "all";
  enabled?: boolean;
}

/** The agents not archived that this person sees, each with its current address. */
async function addressedAgents(db: Executor, orgId: string, actorId: string, membership: Membership) {
  const rows = await db
    .select({
      agent: { id: agents.id, ...ACCESS_COLUMNS },
      row: { address: agentAddresses.address, enabled: agentAddresses.enabled, state: agentAddresses.state },
    })
    .from(agents)
    .leftJoin(agentAddresses, and(eq(agentAddresses.agentId, agents.id), agentAddresses.isCurrent))
    .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)))
    .orderBy(agents.id);
  return rows.filter(({ agent }) => listsAgentTo(agent, actorId, membership));
}

/** Which of these agents' email is on, archived ones and those the person doesn't see too; one deleted is left out. */
export async function emailSwitches(db: Executor, orgId: string, agentIds: string[]): Promise<Map<string, boolean>> {
  const [{ newAgents }, rows] = await Promise.all([
    workspaceSettings(db, orgId),
    db
      .select({ id: agents.id, enabled: agentAddresses.enabled })
      .from(agents)
      .leftJoin(agentAddresses, and(eq(agentAddresses.agentId, agents.id), agentAddresses.isCurrent))
      .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt), inArray(agents.id, agentIds))),
  ]);
  return new Map(rows.map((r) => [r.id, r.enabled ?? newAgents]));
}

export async function getWorkspaceEmail(db: Database, actorId: string, orgId: string): Promise<WorkspaceEmail> {
  const membership = await requirePermission(db, actorId, orgId, "configure");
  const { domain } = requireAgentMail(orgId);
  const [{ slug, own, newAgents }, rows, health] = await Promise.all([
    workspaceSettings(db, orgId),
    addressedAgents(db, orgId, actorId, membership),
    agentEmailHealth(db, orgId),
  ]);
  return {
    domain,
    suffix: agentEmailSuffix(domain, slug, own),
    newAgents,
    agents: rows.map(({ agent, row }) => ({
      agentId: agent.id,
      address: row?.address ?? null,
      enabled: row?.enabled ?? newAgents,
      state: stateOf(row ?? { enabled: newAgents, state: "creating" }),
    })),
    health,
  };
}

/**
 * Whether new agents get an address that is on, and the switch of several agents at once. `all` is every agent there
 * is, archived ones and those this person doesn't see too: it is the workspace's switch, and email to an archived agent
 * is still kept. Named, only ones they see, unless `unseen`: what puts a switch back. `changed`: the agents whose
 * switch moved, for that; not for the person to read.
 */
export async function updateWorkspaceEmail(
  db: Database,
  actorId: string,
  orgId: string,
  input: WorkspaceEmailInput,
  pubsub?: PubSub,
  unseen = false,
): Promise<WorkspaceEmail & { changed: string[] }> {
  const membership = await requirePermission(db, actorId, orgId, "configure");
  requireAgentMail(orgId);
  const { newAgents, agentIds, enabled } = input;
  if ((agentIds === undefined) !== (enabled === undefined))
    throw new ValidationError("`agentIds` and `enabled` go together");
  if (newAgents === undefined && enabled === undefined)
    return { ...(await getWorkspaceEmail(db, actorId, orgId)), changed: [] };
  const changed = await db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    const before = await workspaceSettings(tx, orgId);
    if (newAgents !== undefined) {
      const values = { mailNewAgents: newAgents, updatedAt: new Date() };
      await tx
        .insert(organizationSettings)
        .values({ orgId, ...values })
        .onConflictDoUpdate({ target: organizationSettings.orgId, set: values });
    }
    let moved: string[] = [];
    if (agentIds !== undefined && enabled !== undefined) {
      if (agentIds !== "all" && !unseen) {
        const seen = new Set((await addressedAgents(tx, orgId, actorId, membership)).map(({ agent }) => agent.id));
        if (agentIds.some((id) => !seen.has(id))) throw new NotFoundError("Agent not found");
      }
      const which = agentIds === "all" ? undefined : inArray(agents.id, agentIds);
      const done = await switchEmails(tx, orgId, enabled, which);
      // One with no address yet was as new agents start.
      moved = before.newAgents === enabled ? done.moved : [...done.moved, ...done.given];
    }
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "workspace.email_changed",
      target: { type: "organization", id: orgId },
      details: {
        ...(newAgents !== undefined ? { newAgents } : {}),
        ...(enabled !== undefined ? { enabled, agentIds: agentIds === "all" ? "all" : moved } : {}),
      },
    });
    return moved;
  });
  if (enabled !== undefined) await publishAgentsChanged(pubsub, orgId);
  return { ...(await getWorkspaceEmail(db, actorId, orgId)), changed };
}
