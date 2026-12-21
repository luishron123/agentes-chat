import { and, desc, type Executor, eq, gt, isNull, rowsOf, type SQL, schema, sql } from "@agenteschat/db";
import { askedOfSql, decidableBySql } from "./approvals";
import { UUID } from "./authority";
import { CONFIDENTIAL_STUB, confidentialThreadSql } from "./confidential";
import { ago, cutText, fromNow } from "./format";
import { messageLink } from "./message-links";
import { type AgentRun, replyThreadOf } from "./runs";
import { channelReaderSql, everyReaderSql } from "./task-access";
import type { ToolContext } from "./tools/types";

const { agentQuestions, agents, approvals, browserHandoffs, channels, contextProposals, messages, secretRequests } =
  schema;

/** How far back a change the agent proposed still counts as waiting on a person here. */
const OPEN_CHANGE_DAYS = 30;

/**
 * A request for a person an agent made and nobody answered yet: help on one of its screens, a secret, a question, or a
 * change it proposed (settings, apps, instructions) that waits on a person's click, in whichever conversation.
 */
export interface OpenRequest {
  id: string;
  kind: "browser" | "desktop" | "secret" | "question" | "change";
  /** What it asked, in its words. */
  what: string;
  runId: string | null;
  channelName: string;
  channelKind: string;
  createdAt: Date;
}

type Caller = AgentRun | ToolContext;

// The prompt, listing and execution must agree. Two jobs can ask on the same timeline. Only the job
// itself or a reply addressed to it may take back one of its requests. A new ordinary turn can still
// retire an ordinary request here. A run keeps its own detached requests if its destination changes.
function requestHere(caller: Caller, askedBy: SQL, thread: SQL, card?: SQL) {
  const { orgId } = caller;
  const id = "runId" in caller ? caller.runId : caller.id;
  const runId = UUID.test(id) ? id : null;
  // Quoting someone else's work in a channel doesn't give the speaker control of its requests.
  const job = (run: SQL, actor = false) => sql`(select coalesce(r.work_id::text, ${
    actor
      ? sql`case when t.meta->>'replyToWorkId' is null then null
        when exists (select 1 from ${schema.agentWorks} w
          where w.org_id = t.org_id and w.id::text = t.meta->>'replyToWorkId'
            and w.agent_id = r.agent_id and w.channel_id = r.channel_id and w.requested_by_user_id = t.author_user_id
            and t.author_type = 'person' and t.deleted_at is null and w.finished_at is null)
        then t.meta->>'replyToWorkId' else 'unauthorized' end`
      : sql`t.meta->>'replyToWorkId'`
  })
    from ${schema.agentRuns} r join ${messages} t on t.org_id = r.org_id and t.id = r.trigger_message_id
    where r.org_id = ${orgId}::uuid and r.id = ${run})`;
  const sameCard = card
    ? sql`and (${card} is null or exists (select 1 from ${messages} c
        where c.org_id = ${orgId}::uuid and c.id = ${card} and c.channel_id = ${caller.channelId}::uuid
          and c.deleted_at is null and c.thread_id is not distinct from ${thread}))`
    : sql``;
  return sql`(${askedBy} = ${runId}::uuid or (
    ${thread} is not distinct from ${replyThreadOf(caller)}::uuid ${sameCard}
    and ${job(askedBy)} is not distinct from ${job(sql`${runId}::uuid`, true)}
  ))`;
}

/** Asked help counts only while nobody took control. The prompt and withdraw_request also select the destination. */
function openRequestQueries(db: Executor, caller: Caller) {
  const { orgId, agentId, channelId } = caller;
  const now = new Date();
  const place = { channelName: channels.name, channelKind: channels.kind };
  return {
    handoffs: db
      .select({
        id: browserHandoffs.id,
        kind: sql<OpenRequest["kind"]>`${browserHandoffs.screen}::text`.as("kind"),
        what: sql<string>`${browserHandoffs.instructions}`.as("what"),
        runId: sql<string | null>`${browserHandoffs.runId}`.as("run_id"),
        createdAt: browserHandoffs.createdAt,
        ...place,
      })
      .from(browserHandoffs)
      .innerJoin(messages, and(eq(messages.orgId, browserHandoffs.orgId), eq(messages.id, browserHandoffs.id)))
      .innerJoin(channels, eq(channels.id, messages.channelId))
      .where(
        and(
          eq(browserHandoffs.orgId, orgId),
          eq(browserHandoffs.agentId, agentId),
          eq(messages.channelId, channelId),
          isNull(messages.deletedAt),
          requestHere(caller, sql`${browserHandoffs.runId}`, sql`${messages.threadId}`),
          eq(browserHandoffs.kind, "ask"),
          sql`(${browserHandoffs.status} = 'pending' or (${browserHandoffs.status} = 'active' and ${browserHandoffs.controllerUserId} is null))`,
          gt(browserHandoffs.expiresAt, now),
        ),
      ),
    secrets: db
      .select({
        id: secretRequests.id,
        kind: sql<OpenRequest["kind"]>`'secret'`.as("kind"),
        what: sql<string>`${secretRequests.name} || ': ' || ${secretRequests.purpose}`.as("what"),
        runId: sql<string | null>`${secretRequests.runId}`.as("run_id"),
        createdAt: secretRequests.createdAt,
        ...place,
      })
      .from(secretRequests)
      .innerJoin(channels, eq(channels.id, secretRequests.channelId))
      .where(
        and(
          eq(secretRequests.orgId, orgId),
          eq(secretRequests.agentId, agentId),
          eq(secretRequests.channelId, channelId),
          requestHere(
            caller,
            sql`${secretRequests.runId}`,
            sql`${secretRequests.threadId}`,
            sql`${secretRequests.messageId}`,
          ),
          eq(secretRequests.status, "pending"),
          gt(secretRequests.expiresAt, now),
        ),
      ),
    questions: db
      .select({
        id: agentQuestions.id,
        kind: sql<OpenRequest["kind"]>`'question'`.as("kind"),
        // Keep confidential question text off the general request list (ADR 0190).
        what: sql<string>`case when ${confidentialThreadSql(sql`${agentQuestions.orgId}`, sql`${agentQuestions.threadId}`)}
          then ${CONFIDENTIAL_STUB} else ${agentQuestions.text} end`.as("what"),
        runId: sql<string | null>`${agentQuestions.runId}`.as("run_id"),
        createdAt: agentQuestions.createdAt,
        ...place,
      })
      .from(agentQuestions)
      .innerJoin(channels, eq(channels.id, agentQuestions.channelId))
      .where(
        and(
          eq(agentQuestions.orgId, orgId),
          eq(agentQuestions.agentId, agentId),
          eq(agentQuestions.channelId, channelId),
          requestHere(
            caller,
            sql`${agentQuestions.runId}`,
            sql`${agentQuestions.threadId}`,
            sql`${agentQuestions.messageId}`,
          ),
          eq(agentQuestions.status, "open"),
          gt(agentQuestions.expiresAt, now),
        ),
      ),
    // Waiting for a person's click: not decided yet, or left out by the review for a person to apply (`leftOutByReview`).
    changes: db
      .select({
        id: contextProposals.id,
        kind: sql<OpenRequest["kind"]>`'change'`.as("kind"),
        what: sql<string>`${contextProposals.target}::text || coalesce(' of ' || ${agents.name}, '')`.as("what"),
        runId: sql<string | null>`null::uuid`.as("run_id"),
        createdAt: contextProposals.createdAt,
        // No one conversation: its card goes where it was asked (null, which a union with the enum takes).
        channelName: sql<string>`null`.as("channel_name"),
        channelKind: sql<(typeof channels.$inferSelect)["kind"]>`null`.as("channel_kind"),
      })
      .from(contextProposals)
      .leftJoin(agents, eq(agents.id, contextProposals.agentId))
      .where(
        and(
          eq(contextProposals.orgId, orgId),
          eq(contextProposals.proposedByAgentId, agentId),
          openChangeSql,
          gt(contextProposals.createdAt, new Date(now.getTime() - OPEN_CHANGE_DAYS * 86_400_000)),
        ),
      ),
  };
}

/** A proposal that still waits on a person: undecided, or left out by its review for whoever may to apply. */
export const openChangeSql = sql`(${contextProposals.status} = 'pending' or (${contextProposals.status} = 'rejected'
  and ${contextProposals.decidedByUserId} is null and ${contextProposals.review} is not null
  and cardinality(${contextProposals.itemIds}) = 0))`;

/** A request a run waits on (help, a secret, a question): every kind but a proposed change, which no run waits on. */
export type AskRequest = OpenRequest & { kind: Exclude<OpenRequest["kind"], "change"> };
export const isAsk = (r: OpenRequest): r is AskRequest => r.kind !== "change";

/** Whether the agent has any open request in this conversation: one query, asked on every tool listing. */
export async function hasOpenRequest(db: Executor, caller: Caller) {
  const q = openRequestQueries(db, caller);
  const [row] = rowsOf<{ open: boolean }>(
    await db.execute(
      sql`select (exists(${q.handoffs}) or exists(${q.secrets}) or exists(${q.questions}) or exists(${q.changes})) as open`,
    ),
  );
  return row?.open === true;
}

/** The agent's open requests in this conversation (`openRequestQueries`), oldest first. */
export async function openRequestsOf(db: Executor, caller: Caller): Promise<OpenRequest[]> {
  // One statement: it is read before the model call on every turn with tools (packages/engine/test/budget-queries).
  const q = openRequestQueries(db, caller);
  const rows = await q.handoffs.unionAll(q.secrets).unionAll(q.questions).unionAll(q.changes);
  return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

const KIND_TEXT: Record<OpenRequest["kind"], string> = {
  browser: "help in your browser",
  desktop: "help on your desktop",
  secret: "a secret",
  question: "a question",
  change: "a change you proposed, waiting for a person's click",
};

/** One request as the agent reads it: id, what, where (a proposed change has no one place: its card goes where asked). */
export const openRequestLine = (r: OpenRequest) =>
  `- ${r.id}: ${KIND_TEXT[r.kind]}, "${cutText(r.what, 200)}"${
    r.kind === "change" ? "" : `, ${r.channelKind === "dm" ? "in a DM" : `in #${r.channelName}`}`
  }`;

export const WITHDRAW_REQUEST_TOOL = "withdraw_request";

export const WITHDRAW_RULE =
  "When the person picks another way, the need goes away, or you got what you needed another way, withdraw the request at once with `withdraw_request`: people stop waiting on it.";

/** An approval card the agent asked for and nobody decided yet, in this conversation scope. */
export interface OpenApproval {
  id: string;
  title: string;
  tool: string;
  channelName: string;
  channelKind: string;
  /** The decision card may be inside a thread even if its channel is a DM. */
  inThread: boolean;
  /** The card's permalink; null for a card with no message. */
  link: string | null;
  createdAt: Date;
  expiresAt: Date;
  /**
   * False when its thread is confidential (ADR 0190), or when someone who reads this run's conversation may not read
   * the one it was asked in (ADR 0017), or when no person reads this one (what is said there may reach whoever joins
   * later): then only that a card waits is said, not what or where.
   */
  shown: boolean;
}

/** The most approval cards the block lists; it reads one more to say older ones wait too. */
export const MAX_OPEN_APPROVALS = 8;

// Several rows can share a card. Its leading request can already be closed.
// Do not trust a dangling message id or metadata for a card from another room.
const cardPresent = () => sql`${messages.deletedAt} is null and (
  ${messages.meta}->>'approvalId' = ${approvals.id}::text or exists (
    select 1 from ${approvals} lead_card
    where lead_card.org_id = ${approvals.orgId} and lead_card.channel_id = ${approvals.channelId}
      and lead_card.message_id = ${approvals.messageId} and lead_card.agent_id = ${approvals.agentId}
      and lead_card.id = case when ${messages.meta}->>'approvalId' ~* ${UUID.source}
        then (${messages.meta}->>'approvalId')::uuid end
  )
)`;

/**
 * The agent's own pending approval cards across ordinary rooms or inside one separate chat, newest first: one statement on the approvals'
 * `(org_id, status, created_at)` index. Whether each may be described here is decided in it too, for the few rows read.
 */
function approvalRows(
  db: Executor,
  orgId: string,
  agentId: string,
  channelId: string,
  part: "own" | "here" | "settled",
  now: Date,
  personId?: string | null,
) {
  const own = part === "own";
  const sealed = confidentialThreadSql(sql`${approvals.orgId}`, sql`${approvals.threadRootId}`);
  const pending = and(eq(approvals.status, "pending"), gt(approvals.expiresAt, now));
  return db
    .select({
      part: sql<string>`${part}::text`,
      status: approvals.status,
      asked:
        part === "here" && personId
          ? sql<boolean>`(${askedOfSql(personId)} and ${decidableBySql(personId)})`
          : sql<boolean>`false`,
      id: approvals.id,
      title: approvals.title,
      tool: approvals.tool,
      channelId: approvals.channelId,
      messageId: sql<string | null>`case when ${messages.deletedAt} is null then ${messages.id} end`,
      threadId: messages.threadId,
      channelName: channels.name,
      channelKind: channels.kind,
      createdAt: approvals.createdAt,
      expiresAt: approvals.expiresAt,
      shown: !own
        ? sql<boolean>`true`
        : sql<boolean>`(not ${sealed}
        and (${approvals.channelId} = ${channelId}::uuid
          or (${channels.kind} = 'channel' and ${channels.visibility} = 'public')
          or (exists (select 1 from ${everyReaderSql(sql`${orgId}::uuid`, sql`${channelId}::uuid`)} h)
            and not exists (select 1 from ${everyReaderSql(sql`${orgId}::uuid`, sql`${channelId}::uuid`)} h
              where not ${channelReaderSql(sql`${approvals.channelId}`, sql`h.user_id`)}))))`,
    })
    .from(approvals)
    .innerJoin(channels, eq(channels.id, approvals.channelId))
    .leftJoin(
      messages,
      and(
        eq(messages.orgId, approvals.orgId),
        eq(messages.id, approvals.messageId),
        eq(messages.channelId, approvals.channelId),
      ),
    )
    .where(
      and(
        eq(approvals.orgId, orgId),
        part === "settled"
          ? and(gt(approvals.createdAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)), sql`not (${pending})`)
          : pending,
        own ? eq(approvals.agentId, agentId) : eq(approvals.channelId, channelId),
        own ? undefined : sql`not ${sealed} and ${cardPresent()}`,
        // A wake without a person can see this agent's live work, never a colleague's card.
        part === "here" && !personId ? eq(approvals.agentId, agentId) : undefined,
        // Apply the chat boundary before the limit and the audience check. Even the fact that a card
        // is waiting belongs to that chat. Two ordinary rooms both have a null conversation id.
        own
          ? sql`exists (select 1 from ${channels} origin
          where origin.id = ${channelId}::uuid and origin.org_id = ${approvals.orgId}
            and origin.conversation_id is not distinct from ${channels.conversationId})`
          : undefined,
      ),
    )
    .orderBy(desc(approvals.createdAt))
    .limit(part === "settled" ? 4 : MAX_OPEN_APPROVALS + 1);
}

type CardRow = Awaited<ReturnType<typeof approvalRows>>[number];

function asOpen(
  orgId: string,
  {
    channelId: cid,
    messageId,
    threadId,
    id,
    title,
    tool,
    channelName,
    channelKind,
    createdAt,
    expiresAt,
    shown,
  }: CardRow,
): OpenApproval {
  return {
    id,
    title,
    tool,
    channelName,
    channelKind,
    createdAt,
    expiresAt,
    shown: shown === true,
    inThread: threadId !== null && threadId !== messageId,
    link: messageId ? messageLink(orgId, { id: messageId, channelId: cid, threadId }) : null,
  };
}

export async function openApprovalsOf(
  db: Executor,
  orgId: string,
  agentId: string,
  channelId: string,
): Promise<OpenApproval[]> {
  return (await approvalRows(db, orgId, agentId, channelId, "own", new Date())).map((row) => asOpen(orgId, row));
}

export interface ApprovalPlace {
  orgId: string;
  channelId: string;
  agentId: string;
  personId?: string | null;
}

const CARD_RULE =
  "For approval cards use this check over earlier messages, tool output or a colleague's report. A card may have closed while you waited. Only direct this person to a matching live card below, with its link. A decision alone never proves the action ran. Never claim you opened a card before the tool actually does so.";
export const CARD_UNKNOWN =
  "Approval status could not be verified. Do not claim there is a card to click, assume consent or repeat a request based on an earlier report.";

/** Keep the ordinary turn at one database round trip, with separate bounds so other rooms
 * cannot crowd out the current chat. Never relay the contents of a colleague's closed card. */
export async function approvalContext(
  db: Executor,
  { orgId, agentId, channelId, personId }: ApprovalPlace,
  now = new Date(),
) {
  const rows = await approvalRows(db, orgId, agentId, channelId, "own", now)
    .unionAll(approvalRows(db, orgId, agentId, channelId, "here", now, personId))
    .unionAll(approvalRows(db, orgId, agentId, channelId, "settled", now));
  const by = (part: string) =>
    rows.filter((r) => r.part === part).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const own = by("own")
    .filter((r) => r.channelId !== channelId || !r.shown)
    .map((r) => asOpen(orgId, r));
  const here = by("here");
  const recent = by("settled");
  // An ordinary turn with no request history needs no extra prompt. The draft check
  // below is independent and still catches claims about a nonexistent card.
  if (!own.length && !here.length && !recent.length) return "";
  const lines = here
    .slice(0, MAX_OPEN_APPROVALS)
    .flatMap((row) => (!personId || row.asked ? [openApprovalLine(asOpen(orgId, row), now.getTime())] : []));
  return [
    openRequestsBlock([], own),
    "# Approval check in this conversation",
    CARD_RULE,
    ...(lines.length
      ? [
          personId
            ? "Pending cards addressed to the person who wrote, including colleagues' requests:"
            : "Your own cards already waiting here. Do not request them again. No person is verified to decide in this turn.",
          ...lines,
        ]
      : [
          here.length
            ? "No verified card to point this person to in this list. Someone else may need to decide."
            : "No visible approval card pending here at this check.",
        ]),
    here.length > MAX_OPEN_APPROVALS ? "Older cards omitted. Do not guess their status." : null,
    recent.length
      ? "Recent closed requests here, newest first: " +
        recent.map((r) => (r.status === "pending" ? "expired" : r.status)).join(", ") +
        ". Never ask to approve these again."
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/** A narrow second check for a draft explicitly claiming a clickable approval. A request
 * for feedback, permission in ordinary text, code, quotes and directions for other apps
 * are not evidence of an in-app card. These patterns never authorize or execute an action. */
function cardClaim(text: string, request: string) {
  if (!/aprov|approv/i.test(text)) return null;
  // Keep offsets in the original draft. Fences and quotations must survive a fallback verbatim.
  const masked = text.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|^[ \t]*>.*$/gm, (part) =>
    part.replace(/[^\r\n]/g, " "),
  );
  const words = masked.replace(/[*_]/g, "").trim();
  if (
    !words ||
    request.includes(words) ||
    /\b(?:exemplo|exemplos|tutorial|rascunho|example|draft)\s*[:\n]/i.test(words)
  )
    return null;
  const pt =
    /\b(?:abri|abriu|abriram|criei|criou|enviei|mandei|deixei|gerei)\s+(?:(?:um|o|os|dois|uma|a|novos?|agora|já|te|para você)\s+){0,3}(?:pedidos?|solicitaç(?:ão|ões)|cart(?:ão|ões)|caixas?|cards?) de aprovaç(?:ão|ões)\b/i;
  const click =
    /\b(?:clique|clica|toque|aperte|pressione)\s+(?:aqui\s+)?(?:em |n[oa] |no botão )?["“'‘]?aprovar\b|\baprov(?:e|a|ar) (?:n[oa]|pela) (?:aba de |aba |cartão de |caixa de )?aprovaç(?:ão|ões)\b/i;
  const inbox =
    /\b(?:aprovaç(?:ão|ões) pendentes? (?:aqui|na (?:aba|caixa|conversa))|(?:aprove|aprova|aprovar) (?:o |no |esse |este )?(?:meu )?(?:cartão|card|pedido) de aprovação|(?:cartão|pedido|card) de aprovação (?:está |ficou )?pendente)\b/i;
  const en =
    /\b(?:opened|sent|created|posted) (?:you )?(?:an? |the )?approval (?:requests?|cards?)\b|\b(?:click|tap) (?:on )?(?:the )?["“'‘]?approve\b/i;
  const external =
    /\b(?:github|gitlab|banco|paypal|e-mail|email|slack|whatsapp|extern[oa]|external|gerenciador de an[uú]ncios|ads manager|meta ads|google ads)\b/i;
  const claims = (s: string) => {
    if (external.test(s) || !s.trim() || request.includes(s.trim())) return false;
    if (
      /\b(?:expirou|aprovad[oa]s?|recusad[oa]s?|cancelad[oa]s?|aprovou|já decidiu|already approved|expired|denied|cancelled|canceled|rejected)\b/i.test(
        s,
      )
    )
      return false;
    if (
      /\b(?:não|nunca|quando|caso|se|como|when|if|how|never|don't|not)\s+(?:(?:você|eu|ele|ela|you|I)\s+)?(?:cliqu|abri|mandei|enviei|criei|aprovar|click|tap|sent|open)/i.test(
        s,
      )
    )
      return false;
    return pt.test(s) || click.test(s) || inbox.test(s) || en.test(s);
  };
  let language: "pt" | "en" | undefined;
  let offset = 0;
  const kept: string[] = [];
  for (const part of masked.split(/(?<=\n)|(?<=[.!?])(?=\s)/)) {
    const original = text.slice(offset, offset + part.length);
    offset += part.length;
    const sentence = part.replace(/[*_]/g, "");
    if (claims(sentence)) language ??= en.test(sentence) ? "en" : "pt";
    else kept.push(original);
  }
  return language ? { language, kept: kept.join("").trim() } : null;
}

/** Recheck before publishing. A concurrent decision can invalidate even a correct initial
 * snapshot. Omit the check for a real tool pause, which posts its card in the same transaction. */
export async function approvalClaimCheck(db: Executor, place: ApprovalPlace, text: string, request: string) {
  const claim = cardClaim(text, request);
  if (!claim) return null;
  const { language, kept } = claim;
  const rows = await approvalRows(
    db,
    place.orgId,
    place.agentId,
    place.channelId,
    "here",
    new Date(),
    place.personId,
  ).catch(() => null);
  const refs = Array.from(text.matchAll(/\/org\/[\da-f-]+\/(?:c|threads)\/[\da-f-]+\?m=([\da-f-]{36})/gi), (m) => m[1]);
  if (rows?.some((row) => row.asked && (!refs.length || refs.includes(row.messageId ?? "")))) return null;
  const verified = rows?.length === 0;
  // Never infer a decision from absence, including when a different person is responsible.
  const notice =
    language === "pt"
      ? verified
        ? "Não há uma caixa de aprovação pendente nesta conversa. Nenhum clique é necessário aqui."
        : "Não consegui confirmar uma caixa de aprovação para você nesta conversa."
      : verified
        ? "There is no pending approval card in this conversation. No click is needed here."
        : "I could not verify an approval card for you in this conversation.";
  return {
    nudge:
      "Not posted: your draft claims an approval card that is not currently verified for this person in this conversation. Rewrite the answer once without directing them to approve. Keep useful facts. Do not repeat an action, open a replacement request or call a tool. Absence of a card is neither consent nor proof of completion.",
    fallback: kept ? `${notice}\n\n${kept}` : notice,
  };
}

/** One card as the agent reads it: what, where, when; a hidden one only that it waits. */
export function openApprovalLine(a: OpenApproval, now = Date.now()) {
  const when = `asked ${ago(a.createdAt, now)}, expires ${fromNow(a.expiresAt, now)}`;
  if (!a.shown) return `- a card in a private conversation, ${when}`;
  const where =
    a.channelKind === "dm"
      ? a.inThread
        ? "in a DM thread"
        : "in a DM"
      : a.inThread
        ? `in a thread in #${a.channelName}`
        : `in #${a.channelName}`;
  return `- "${cutText(a.title, 200)}" (\`${a.tool}\`), ${where}${a.link ? ` (${a.link})` : ""}, ${when}`;
}

/** "# Your open requests", read every turn; null with none. */
export function openRequestsBlock(rows: OpenRequest[], cards: OpenApproval[] = [], now = Date.now()): string | null {
  if (rows.length === 0 && cards.length === 0) return null;
  return [
    "# Your open requests",
    ...(rows.length > 0
      ? ["What you asked people for and nobody answered yet:", ...rows.map(openRequestLine), WITHDRAW_RULE]
      : []),
    ...(cards.length > 0
      ? [
          "Your approval cards nobody decided yet, newest first. A person decides each on its card and it expires by itself: when someone asks about one, point to it instead of asking for the same action again.",
          ...cards.slice(0, MAX_OPEN_APPROVALS).map((a) => openApprovalLine(a, now)),
          ...(cards.length > MAX_OPEN_APPROVALS ? ["- and older ones"] : []),
        ]
      : []),
  ].join("\n");
}

/**
 * What a run reads, once, when it reached its answer with requests it made and stopped waiting on still open (a
 * person wrote meanwhile and it went on): it withdraws what it no longer needs, deterministically, without a judge.
 * "" with none.
 */
export function openRequestNudge(rows: OpenRequest[]): string {
  if (rows.length === 0) return "";
  return [
    "Your answer was posted. These requests of yours are still open, and people still see them waiting:",
    ...rows.map(openRequestLine),
    "If you no longer need one (the person chose another way, or you got it done otherwise), withdraw it now with `withdraw_request`. Either way, then end your turn without writing anything.",
  ].join("\n");
}

/** A wait that is help the agent withdrew: no result comes back for it. */
export async function isWithdrawnHandoff(db: Executor, orgId: string, waitId: string) {
  if (!UUID.test(waitId)) return false;
  const [row] = await db
    .select({ id: browserHandoffs.id })
    .from(browserHandoffs)
    .where(
      and(eq(browserHandoffs.orgId, orgId), eq(browserHandoffs.id, waitId), eq(browserHandoffs.status, "withdrawn")),
    );
  return Boolean(row);
}
