import {
  and,
  type Database,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import type { Source } from "@agenteschat/extensions/proactivity";
import { audienceSql } from "../audience";
import { expandCalendarSeries } from "../calendar";
import { CONFIDENTIAL_META_KEY, confidentialThreadSql } from "../confidential";
import { rightHandLearnsFrom } from "../context/learn";
import { can, getMembership } from "../organizations";
import { routineSeer } from "../routines";
import { fileSeenSql, taskSeenSql } from "../task-access";
import { freshGrantedKeys, isAllowed, toolAccess } from "../tools/scopes";
import { privateRoom } from "./access";
import { allowed, cleanText, day, key, type Person, type Policy, type Signal } from "./policy";

const {
  messages,
  issues,
  calendarEvents: events,
  calendarAttendees: attendees,
  routines,
  routineRuns,
  agentWorks,
  artifacts,
  contextItems,
  channels,
} = schema;
export interface ReadContext extends Person {
  db: Database;
  p: Policy;
  now: Date;
  enabledAt: Date;
  listing?: boolean;
  starts?: Partial<Record<Source, string>>;
}
export type Reading = { signals: Signal[]; partial?: boolean; unavailable?: boolean };
export const EMPTY: Reading = { signals: [] };
export function signal(
  source: Source,
  ref: string,
  label: string,
  at: Date,
  validUntil: number,
  data: Partial<Signal> = {},
): Signal {
  return {
    source,
    ref,
    scope: ref,
    label: cleanText(label, 150),
    at: at.toISOString(),
    validUntil,
    external: false,
    snippet: "",
    version: key(label, at.getTime()),
    ...data,
  };
}
export const since = (ctx: ReadContext, source: Source) =>
  new Date(
    Math.max(
      ctx.now.getTime() - 30 * day,
      Date.parse(ctx.starts?.[source] ?? ctx.enabledAt.toISOString()) - ctx.p.sources[source].lookbackDays * day,
    ),
  );
const bound = 120;
const limited = (rows: Signal[]): Reading => ({ signals: rows.slice(0, bound), partial: rows.length > bound });

/** Filter before LIMIT. An excluded project must never push a selected item out of the window.
 * A picker is an explicit request for accessible names. Occurrence filtering runs again after expansion. */
function selectedRows(ctx: ReadContext, source: Source, id: SQL, group?: SQL) {
  if (ctx.listing) return undefined;
  const { mode, include, exclude } = ctx.p.sources[source];
  if (mode === "selected" && !include.length) return sql`false`;
  const series = source === "calendar" || source === "routines";
  const selected = series ? include.map((x) => x.split("@")[0] ?? x) : include;
  const scope = group ? sql`coalesce(${group}::text, ${id}::text)` : undefined;
  return and(
    selected.length ? or(inArray(sql`${id}::text`, selected), scope ? inArray(scope, selected) : undefined) : undefined,
    exclude.length ? notInArray(sql`${id}::text`, exclude) : undefined,
    exclude.length && scope ? notInArray(scope, exclude) : undefined,
  );
}

async function agenda(ctx: ReadContext) {
  const { db, userId, orgId, now } = ctx;
  const horizon = new Date(now.getTime() + 14 * day);
  // Reuse the calendar's expansion of overrides. A channel's audience or admin power is not attendance.
  const rows = await db
    .select({ e: events })
    .from(events)
    .innerJoin(
      attendees,
      and(
        eq(attendees.orgId, orgId),
        eq(attendees.eventId, events.id),
        eq(attendees.attendeeType, "person"),
        eq(attendees.attendeeId, userId),
        ne(attendees.status, "declined"),
      ),
    )
    .where(
      and(
        eq(events.orgId, orgId),
        selectedRows(ctx, "calendar", sql`${events.id}`, sql`${events.overrideOf}`),
        isNull(events.deletedAt),
        isNull(events.channelId),
        isNull(events.issueId),
        lt(events.startAt, horizon),
        or(gte(events.endAt, now), ne(events.recurrence, "none"), sql`${events.rule} is not null`),
      ),
    )
    .orderBy(events.startAt)
    .limit(bound + 1);
  const expanded = await expandCalendarSeries(
    db,
    orgId,
    rows.map((r) => r.e),
    now,
    horizon,
  );
  const result = limited(
    expanded
      .filter(({ start }) => start > now)
      .sort((a, b) => +a.start - +b.start)
      .map(({ row, start, end, occurrenceStart }) => {
        const scope = row.overrideOf ?? row.id;
        const ref = scope + (occurrenceStart ? `@${occurrenceStart}` : "");
        return signal("calendar", ref, row.title, row.updatedAt, +end, {
          scope,
          start: +start,
          end: +end,
          zone: row.timezone,
          state: row.allDay ? "allDay" : "timed",
          snippet: cleanText(row.location ?? ""),
          version: key(+start, +end, row.location, row.allDay, row.title, row.timezone),
          material: key(+start, +end, row.location, row.allDay, row.timezone),
          origin: row.id,
        });
      }),
  );
  return { ...result, partial: result.partial || rows.length > bound };
}

function ordinaryMessage() {
  return and(
    isNull(messages.threadId),
    isNull(messages.deletedAt),
    sql`not (${messages.meta} ?| array[${CONFIDENTIAL_META_KEY},'readOutside','confidential','sealedBody','routine','forwarded','surface','integration','replyTo','quotes','imported','forward','bot','webhook','automation','initiative','approvalId','handOffResult'])`,
    sql`not ${confidentialThreadSql(sql`${messages.orgId}`, sql`${messages.id}`)}`,
  );
}

/** Use the same filters before a turn requests an early scan and when reading private text. */
export function ownConversationMessage(userId: string) {
  return and(
    eq(messages.authorType, "person"),
    eq(messages.authorUserId, userId),
    eq(messages.origin, "app"),
    ordinaryMessage(),
  );
}

/** Exactly the member and one currently accessible agent. No named/isolated rooms, group or delegated chats. */
export async function otherRooms(ctx: ReadContext) {
  const { db, userId, orgId, agentId } = ctx;
  const { agents, channelMembers } = schema;
  const member = await getMembership(db, userId, orgId, { fresh: true });
  if (
    !member ||
    !can(member, "dm_agents") ||
    !(await rightHandLearnsFrom(db, orgId, userId)) ||
    !isAllowed(
      toolAccess(await freshGrantedKeys(db, orgId, agentId), { name: "search_context", scope: "context:read" }),
    )
  )
    return null;
  return db
    .select({ room: channels.id, id: agents.id, name: agents.name })
    .from(channels)
    .innerJoin(channelMembers, and(eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, channels.id)))
    .innerJoin(agents, and(eq(agents.orgId, orgId), eq(agents.id, channelMembers.agentId)))
    .where(
      and(
        eq(channels.orgId, orgId),
        eq(channels.kind, "dm"),
        eq(channels.visibility, "private"),
        isNull(channels.conversationId),
        isNull(channels.conversationTrashedAt),
        isNull(channels.archivedAt),
        isNull(channels.deletedAt),
        ne(agents.id, agentId),
        isNull(agents.deletedAt),
        isNull(agents.archivedAt),
        isNull(agents.operatorHoldAt),
        audienceSql("agents", sql`${userId}::text`, { channelId: sql`${channels.id}`, plan: false }),
        sql`${channels.dmKey} = 'a:' || ${agents.id}::text || '|u:' || ${userId}::text`,
        sql`exists (select 1 from channel_members cm where cm.org_id = ${orgId} and cm.channel_id = ${channels.id} and cm.user_id = ${userId})`,
        sql`(select count(*) from channel_members cm where cm.org_id = ${orgId} and cm.channel_id = ${channels.id}) = 2`,
      ),
    )
    .orderBy(agents.name, agents.id);
}

const ordinaryText = (body: string) => !!body.trim() && !/(?:^|\n)\s*(?:>|\x60\x60\x60)/.test(body);

async function otherConversations(ctx: ReadContext): Promise<Reading> {
  const { db, orgId, userId } = ctx;
  const rooms = await otherRooms(ctx);
  if (!rooms) return { ...EMPTY, unavailable: true };
  const byRoom = new Map(rooms.filter((r) => ctx.listing || allowed(ctx.p, "agents", r.id)).map((r) => [r.room, r]));
  if (!byRoom.size) return EMPTY;
  const fields = {
    id: messages.id,
    room: messages.channelId,
    body: messages.body,
    at: messages.createdAt,
    edited: messages.editedAt,
  };
  const own = await db
    .select(fields)
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        inArray(messages.channelId, [...byRoom.keys()]),
        ownConversationMessage(userId),
        gte(messages.createdAt, since(ctx, "agents")),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(bound + 1);
  const rows = own.filter((m) => ordinaryText(m.body));
  if (!rows.length) return EMPTY;
  const { agentRuns: runs } = schema;
  // A reply is context, never an instruction or the member's stated intent. Tie it to a visible, eligible turn.
  const replies = await db
    .select({ ...fields, agent: runs.agentId, trigger: runs.triggerMessageId })
    .from(messages)
    .innerJoin(
      runs,
      and(
        eq(runs.orgId, orgId),
        eq(runs.id, messages.agentRunId),
        eq(runs.replyMessageId, messages.id),
        eq(runs.channelId, messages.channelId),
        eq(runs.agentId, messages.authorAgentId),
        eq(runs.background, false),
        eq(runs.status, "done"),
        eq(runs.threadRootId, runs.triggerMessageId),
      ),
    )
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.authorType, "agent"),
        eq(messages.origin, "agent"),
        ordinaryMessage(),
        inArray(
          runs.triggerMessageId,
          rows.map((m) => m.id),
        ),
        gte(messages.createdAt, since(ctx, "agents")),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(bound + 1);
  const signals: Signal[] = [];
  for (const row of rows) {
    const room = byRoom.get(row.room);
    if (!room) continue;
    const add = (m: typeof row, author: "person" | "agent") =>
      signals.push(
        signal("agents", m.id, room.name, m.edited ?? m.at, +m.at + 30 * day, {
          scope: room.id,
          origin: row.id,
          state: author,
          snippet: cleanText(m.body, author === "person" ? 800 : 450),
          version: key(room.id, room.room, author, m.body, m.edited, row.edited),
        }),
      );
    add(row, "person");
    const answer = replies.find((r) => r.trigger === row.id && r.room === room.room && r.agent === room.id);
    if (answer && ordinaryText(answer.body)) add(answer, "agent");
  }
  return limited(signals);
}

async function conversation(ctx: ReadContext, room: string) {
  const { db, userId, orgId } = ctx;
  const data = await db
    .select({ id: messages.id, body: messages.body, at: messages.createdAt, edited: messages.editedAt })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, room),
        ownConversationMessage(userId),
        selectedRows(ctx, "conversation", sql`${messages.id}`, sql`${messages.channelId}`),
        gte(messages.createdAt, since(ctx, "conversation")),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(bound + 1);
  return limited(
    data
      .filter((m) => ordinaryText(m.body))
      .map((m) =>
        signal("conversation", m.id, "", m.edited ?? m.at, +m.at + 30 * day, {
          scope: room,
          snippet: cleanText(m.body, 800),
          version: key(m.body, m.edited),
          origin: room,
        }),
      ),
  );
}

async function memories(ctx: ReadContext, room: string) {
  const { db, orgId, userId, agentId } = ctx;
  const data = await db
    .select({
      id: contextItems.id,
      title: contextItems.title,
      content: contextItems.content,
      at: contextItems.updatedAt,
      version: contextItems.version,
    })
    .from(contextItems)
    .where(
      and(
        eq(contextItems.orgId, orgId),
        eq(contextItems.scopeType, "person"),
        eq(contextItems.scopeId, userId),
        selectedRows(ctx, "memory", sql`${contextItems.id}`, sql`${room}::text`),
        or(isNull(contextItems.agentId), eq(contextItems.agentId, agentId)),
        eq(contextItems.verified, true),
        eq(contextItems.disputed, false),
        eq(contextItems.status, "active"),
        isNull(contextItems.supersededBy),
        sql`${contextItems.channelIds} <@ array[${room}::uuid]`,
        ne(contextItems.trust, "low"),
        ctx.p.currentMemory ? undefined : gte(contextItems.updatedAt, since(ctx, "memory")),
      ),
    )
    .orderBy(desc(contextItems.updatedAt))
    .limit(bound + 1);
  return limited(
    data.map((m) =>
      signal("memory", m.id, m.title, m.at, ctx.p.currentMemory ? +ctx.now + day : +m.at + 30 * day, {
        snippet: cleanText(m.content, 450),
        version: key(m.id, m.version, m.at),
        scope: room,
      }),
    ),
  );
}

async function tasks(ctx: ReadContext, room: string | null) {
  const { db, userId, orgId } = ctx;
  const rows = await db
    .select({
      id: issues.id,
      title: issues.title,
      at: issues.updatedAt,
      project: issues.projectId,
      deadline: issues.dueDate,
      status: issues.status,
      criteria: issues.criteria,
      blocked: issues.blocked,
      after: issues.afterIssueId,
      assets: issues.artifactIds,
      // The native hand-off already starts the next assigned agent. Do not chase it in parallel.
      assigned: sql<boolean>`exists (select 1 from issue_assignees ia where ia.issue_id=issues.id
     and ia.org_id=${orgId} and ia.assignee_type='agent') or exists (
     select 1 from issue_activity a where a.org_id=${orgId} and a.issue_id=issues.id and a.event='agent_asked')`,
    })
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        selectedRows(ctx, "tasks", sql`${issues.id}`, sql`${issues.projectId}`),
        taskSeenSql("issues", sql`${userId}::text`),
        or(isNull(issues.channelId), room ? eq(issues.channelId, room) : undefined),
        or(
          and(eq(issues.createdByType, "person"), eq(issues.createdById, userId)),
          sql`exists (select 1 from issue_assignees ia where ia.issue_id=${issues.id} and ia.org_id=${orgId}
          and ia.assignee_type='person' and ia.assignee_id=${userId})`,
          sql`${userId} = any(${issues.audienceUserIds})`,
        ),
        sql`not exists (select 1 from channels c where c.org_id=${orgId} and c.id=${issues.conversationChannelId} and c.conversation_id is not null)`,
        or(sql`${issues.status} not in ('done','canceled')`, gte(issues.updatedAt, since(ctx, "tasks"))),
      ),
    )
    .orderBy(desc(issues.updatedAt))
    .limit(bound + 1);
  return limited(
    rows.map((r) => {
      const remaining = r.criteria.filter((c) => !c.done).length;
      const closed = r.status === "done" || r.status === "canceled";
      return signal("tasks", r.id, r.title, r.at, +ctx.now + 7 * day, {
        scope: r.project ?? r.id,
        state: closed ? r.status : r.blocked ? "blocked" : r.status,
        deadline: r.deadline ?? undefined,
        action: remaining ? String(remaining) : undefined,
        group: r.after ?? undefined,
        assigned: r.assigned,
        material: key(r.assets),
        version: key(r.title, r.status, r.deadline, remaining, r.blocked?.reason, r.after, r.assets, r.assigned),
      });
    }),
  );
}

async function routineData(ctx: ReadContext) {
  const { db, orgId, userId, now } = ctx;
  const visible = await routineSeer(db, orgId, userId);
  const rows = await db
    .select({
      id: routines.id,
      agentId: routines.agentId,
      name: routines.name,
      report: routines.report,
      nextRunAt: routines.nextRunAt,
      createdByUserId: routines.createdByUserId,
      updated: routines.updatedAt,
    })
    .from(routines)
    .innerJoin(
      schema.agents,
      and(
        eq(schema.agents.id, routines.agentId),
        eq(schema.agents.orgId, orgId),
        isNull(schema.agents.archivedAt),
        isNull(schema.agents.deletedAt),
        isNull(schema.agents.operatorHoldAt),
      ),
    )
    .where(
      and(
        eq(routines.orgId, orgId),
        eq(routines.createdByUserId, userId),
        selectedRows(ctx, "routines", sql`${routines.id}`),
        eq(routines.triggerType, "schedule"),
        eq(routines.report, "always"),
        eq(routines.active, true),
        isNull(routines.deletedAt),
        sql`${routines.target}->>'type'='dm' and coalesce(${routines.target}->>'reminder','false')<>'true'
    and not exists (select 1 from dashboard_widgets w where w.routine_id=${routines.id})`,
      ),
    )
    .orderBy(desc(routines.updatedAt))
    .limit(bound + 1);
  const eligible = rows.filter(visible);
  // Read the exact pinned occurrences. A manual run or a later firing must never replace them.
  const items = schema.initiativeItems;
  const watched = await db
    .select({ slot: sql<string>`${items.detail}->>'slot'`, scope: sql<string>`${items.detail}->'refs'->0->>'scope'` })
    .from(items)
    .where(
      and(
        eq(items.orgId, orgId),
        eq(items.userId, userId),
        eq(items.agentId, ctx.agentId),
        eq(items.source, "routines"),
        gte(items.expiresAt, now),
        sql`${items.detail} ? 'slot'`,
      ),
    )
    .limit(bound + 1);
  const pairs = watched.filter((w) => eligible.some((r) => r.id === w.scope) && Number.isSafeInteger(Number(w.slot)));
  const history = pairs.length
    ? await db
        .select({
          id: routineRuns.routineId,
          slot: routineRuns.at,
          ended: routineRuns.finishedAt,
          status: routineRuns.status,
          messageId: routineRuns.messageId,
        })
        .from(routineRuns)
        .where(
          and(
            eq(routineRuns.orgId, orgId),
            eq(routineRuns.trigger, "schedule"),
            or(
              ...pairs.map((w) =>
                and(eq(routineRuns.routineId, w.scope), eq(routineRuns.at, new Date(Number(w.slot)))),
              ),
            ),
          ),
        )
    : [];
  const active = eligible.flatMap((r) => {
    const at = r.nextRunAt?.getTime();
    const slots = new Set(pairs.filter((w) => w.scope === r.id).map((w) => Number(w.slot)));
    if (at && at > +now) slots.add(at);
    return [...slots].flatMap((slot) => {
      const run = history.find((h) => h.id === r.id && +h.slot === slot);
      if (!run && slot !== at) return [];
      const state = !run?.ended
        ? "pending"
        : run.status === "reported"
          ? run.messageId
            ? "delivered"
            : "unconfirmed"
          : run.status;
      return [
        signal("routines", `${r.id}@${slot}`, r.name, run?.ended ?? r.updated, +now + day, {
          state,
          action: r.report,
          scope: r.id,
          start: slot,
          slot,
          end: run?.ended?.getTime(),
          version: key(slot, state, r.report, r.name),
        }),
      ];
    });
  });
  return { ...limited(active), partial: active.length > bound || rows.length > bound || watched.length > bound };
}

async function documents(ctx: ReadContext, room: string | null) {
  const { db, orgId, userId, agentId } = ctx;
  const rows = await db
    .select({
      id: artifacts.id,
      label: artifacts.title,
      folder: artifacts.folderId,
      version: artifacts.currentVersion,
      at: artifacts.updatedAt,
    })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.orgId, orgId),
        eq(artifacts.inDrive, true),
        isNull(artifacts.deletedAt),
        selectedRows(ctx, "documents", sql`${artifacts.id}`, sql`${artifacts.folderId}`),
        or(isNull(artifacts.channelId), room ? eq(artifacts.channelId, room) : undefined),
        isNull(artifacts.threadId),
        fileSeenSql(sql`${userId}::text`),
        or(
          and(eq(artifacts.createdByType, "person"), eq(artifacts.createdById, userId)),
          sql`${userId} = any(${artifacts.shareUserIds})`,
        ),
        or(
          sql`${agentId}::uuid = any(${artifacts.agentViewIds} || ${artifacts.agentEditIds})`,
          sql`coalesce(${artifacts.agentBase}, 'view') <> 'none'`,
        ),
      ),
    )
    .orderBy(desc(artifacts.updatedAt))
    .limit(bound + 1);
  return limited(
    rows.map((r) =>
      signal("documents", r.id, r.label, r.at, +ctx.now + day, {
        scope: r.folder ?? r.id,
        version: key(r.id, r.version, r.label),
        state: String(r.version),
      }),
    ),
  );
}

async function works(ctx: ReadContext) {
  const { db, userId, orgId } = ctx;
  const rows = await db
    .select({
      id: agentWorks.id,
      agent: agentWorks.agentId,
      status: agentWorks.status,
      at: agentWorks.updatedAt,
      issue: agentWorks.issueId,
      title: agentWorks.title,
    })
    .from(agentWorks)
    .innerJoin(channels, and(eq(channels.id, agentWorks.channelId), eq(channels.orgId, orgId)))
    .where(
      and(
        eq(agentWorks.orgId, orgId),
        eq(agentWorks.requestedByUserId, userId),
        selectedRows(ctx, "work", sql`${agentWorks.id}`, sql`${agentWorks.agentId}`),
        isNull(channels.archivedAt),
        isNull(channels.deletedAt),
        isNull(channels.conversationId),
        eq(channels.kind, "dm"),
        eq(channels.visibility, "private"),
        sql`exists(select 1 from channel_members m where m.channel_id=${channels.id} and m.org_id=${orgId} and m.user_id=${userId})`,
        sql`not ${confidentialThreadSql(sql`${agentWorks.orgId}`, sql`coalesce(${agentWorks.homeThreadId},${agentWorks.anchorMessageId})`)}`,
        gte(agentWorks.updatedAt, since(ctx, "work")),
      ),
    )
    .orderBy(desc(agentWorks.updatedAt))
    .limit(bound + 1);
  return limited(
    rows.map((r) =>
      signal("work", r.id, r.title, r.at, +r.at + 7 * day, {
        scope: r.agent,
        state: r.status,
        group: r.issue ?? undefined,
        version: key(r.status, r.issue, r.title),
      }),
    ),
  );
}

const grants: Partial<Record<Source, [string, string]>> = {
  calendar: ["list_events", "calendar:read"],
  tasks: ["list_issues", "issues:read"],
  documents: ["list_artifacts", "drive:read"],
  memory: ["search_context", "context:read"],
  routines: ["list_routines", "schedule:write"],
  work: ["team_status", ""],
};
export const nativeSources: Source[] = [
  "conversation",
  "agents",
  "calendar",
  "tasks",
  "routines",
  "memory",
  "documents",
  "work",
];

export async function readNative(ctx: ReadContext, source: Source, selecting = false): Promise<Reading> {
  const { db, orgId, agentId, userId } = ctx;
  if (selecting) ctx = { ...ctx, listing: true };
  const grant = grants[source];
  if (grant && !isAllowed(toolAccess(await freshGrantedKeys(db, orgId, agentId), { name: grant[0], scope: grant[1] })))
    return { ...EMPTY, unavailable: true };
  const room = await privateRoom(db, ctx);
  let reading: Reading;
  switch (source) {
    case "agents":
      reading = room ? await otherConversations(ctx) : { ...EMPTY, unavailable: true };
      break;
    case "conversation":
    case "memory":
      if (!room || !(await rightHandLearnsFrom(db, orgId, userId))) return { ...EMPTY, unavailable: true };
      reading = source === "conversation" ? await conversation(ctx, room.id) : await memories(ctx, room.id);
      break;
    case "calendar":
      reading = await agenda(ctx);
      break;
    case "tasks":
      reading = await tasks(ctx, room?.id ?? null);
      break;
    case "routines":
      reading = await routineData(ctx);
      break;
    case "documents":
      reading = await documents(ctx, room?.id ?? null);
      break;
    case "work":
      reading = await works(ctx);
      break;
    default:
      return { ...EMPTY, unavailable: true };
  }
  if (!selecting) reading.signals = reading.signals.filter((s) => allowed(ctx.p, source, s.ref, s.scope));
  return reading;
}
