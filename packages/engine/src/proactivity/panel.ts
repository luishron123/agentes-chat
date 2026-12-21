import { and, desc, eq, isNull, schema, sql } from "@agenteschat/db";
import {
  type Browsing,
  browsingSchema,
  future,
  type InitiativeItem,
  type InitiativePanel,
  initialPreferences,
  nextOpen,
  type Reason,
  reasons,
  sources,
} from "@agenteschat/extensions/proactivity";
import { listAgents } from "../agents";
import { canTalkTo, speakerFor, viaAgent } from "../audience";
import { rightHandLearnsFrom } from "../context/learn";
import { readLodiPrefs } from "../right-hand-prefs";
import { freshGrantedKeys, isAllowed, toolAccess } from "../tools/scopes";
import { forPerson, policyOf, privateRoom, readProfile, requireOwner, resolveOwner } from "./access";
import { mayPrepare } from "./detect";
import { autoMail, remoteSources, remotes } from "./external";
import { connectionViews, inventory } from "./inventory";
import { activeItem, itemsOf } from "./items";
import { analysisChoices } from "./models";
import { cleanText, detailOf, eligible, key, needsLearning, sourceOf, stamp, usage } from "./policy";
import { activeRatings, recentReports } from "./reviews";
import { visibility } from "./scan";
import { clock, context, history, type InitiativeDeps } from "./service";
import { stateOf } from "./state";

const reason = (value: unknown): Reason => (reasons.includes(value as Reason) ? (value as Reason) : "watching");
const size = 25;
export async function getInitiativePanel(
  deps: InitiativeDeps,
  orgId: string,
  userId: string,
  query: Browsing = {},
): Promise<InitiativePanel> {
  const who = await requireOwner(deps.db, deps.selection, orgId, userId);
  const { offset = 0, scopeOffset = 0, decisionOffset = 0, source, item } = browsingSchema.parse(query);
  const { db } = deps,
    now = clock(deps);
  const profile = await readProfile(db, who);
  const native = await readLodiPrefs(db, orgId, userId);
  const p = profile ? policyOf(profile) : initialPreferences(native.dayTimezone);
  const open = eligible(p, now);
  const state = stateOf(profile);
  const study = await rightHandLearnsFrom(db, orgId, userId);
  const { chatModel, models, defaultChoice } = await analysisChoices(db, who);
  const model = defaultChoice?.id ?? null;
  const totals = profile ? await history(db, who, now) : [];
  const ledger = schema.initiativeDecisions;
  const records = profile
    ? await db
        .select({
          reason: ledger.reason,
          category: ledger.category,
          createdAt: ledger.createdAt,
          simulated: ledger.simulated,
        })
        .from(ledger)
        .where(forPerson(ledger, who))
        .orderBy(desc(ledger.createdAt), desc(ledger.id))
        .offset(decisionOffset)
        .limit(size + 1)
    : [];
  const rows = profile && open ? await itemsOf(db, who) : [];
  const items = schema.initiativeItems;
  const previous =
    profile && !open
      ? await db
          .select({ id: items.id })
          .from(items)
          .where(
            and(forPerson(items, who), sql`${items.state} not in ('done','muted') and ${items.expiresAt} > ${now}`),
          )
          .limit(1)
      : [];
  const active = rows.filter((r) => activeItem(r) && +r.expiresAt > +now);
  const ratingsById = await activeRatings(db, who, p.mode === "observe", active);
  const reports = query.reports && profile ? await recentReports(db, who, now) : undefined;
  const details = active.flatMap((r) => {
    const detail = detailOf(r);
    return detail ? [{ r, detail }] : [];
  });
  const ctx = profile ? context(db, profile, now) : { ...who, db, p, now, enabledAt: now };
  const needed = open ? details.flatMap(({ detail }) => detail.refs.map((e) => e.source)) : [];
  const auth = await visibility(ctx, deps, state, needed);
  const options =
    source && (open || (remoteSources.includes(source) && p.mode === "off"))
      ? (await visibility(ctx, deps, state, [source], { listing: true, link: query.link === "1" })).options
      : [];
  const digest =
    query.digest && profile && profile.mode === "active" && open && !native.prefs.dayOff
      ? await digestWindow(db, who)
      : null;
  const room = open && details.length ? await privateRoom(db, who) : null;
  const canAct = !!room && !room.muted && p.mode === "active";
  const shown: InitiativeItem[] = [];
  if (open)
    for (const { r, detail: d } of details.sort((a, b) => +b.r.updatedAt - +a.r.updatedAt)) {
      if ((item && item !== r.id) || !auth.sees(d)) continue;
      if (
        query.digest &&
        (!digest ||
          digest.id !== query.digest ||
          d.lastReason !== "digest" ||
          !d.digestAt ||
          d.digestAt <= +digest.after ||
          d.digestAt > +digest.at)
      )
        continue;
      if (query.review) {
        const { review } = query,
          until = state[review],
          after = review === "daily" ? state.dailyFrom : state.weeklyFrom;
        if (!until || !d.changedAt || d.changedAt > Date.parse(until) || (after && d.changedAt <= Date.parse(after)))
          continue;
      }
      const canPrepare = mayPrepare(p, d.refs);
      if (query.prepared && (!canPrepare || !d.prepared)) continue;
      shown.push({
        id: r.id,
        revision: r.revision,
        source: sourceOf(d),
        state: r.state,
        category: d.category,
        title: d.title,
        fact: d.fact,
        why: d.why,
        next: d.next,
        until: stamp(d.latest),
        reviewAt: r.reviewAt?.toISOString() ?? null,
        prepared: canPrepare ? d.prepared : "",
        references: d.refs.map((e) => ({ source: e.source, label: e.label, at: e.at })),
        reason: reason(d.lastReason),
        feedback: d.feedback ?? null,
        rating: ratingsById.get(r.id) ?? "unrated",
        condition: d.condition ?? "",
        confidence: d.confidence,
        canConsult: canAct && !!d.refs.length && d.refs.every((e) => p.sources[e.source].consult),
        canRemind: canAct && !native.prefs.remindOff && !!deps.pubsub && r.state !== "proposed" && !d.reminder,
        reminderAt: d.reminder?.at ?? null,
        canPrepare,
        requiresLink: !!d.requiresLink,
        manual: !!d.manual,
      });
    }
  const consultants: InitiativePanel["consultants"] = [];
  if (
    shown.some((i) => i.canConsult) &&
    isAllowed(toolAccess(await freshGrantedKeys(db, orgId, who.agentId), { name: "ask_agent", scope: "" }))
  ) {
    const speaker = await speakerFor(db, orgId, userId);
    for (const agent of await listAgents(db, userId, orgId)) {
      if (
        agent.builtin ||
        agent.id === who.agentId ||
        agent.deletedAt ||
        agent.operatorHoldAt ||
        !canTalkTo(agent, userId, speaker) ||
        !canTalkTo(agent, userId, viaAgent(speaker))
      )
        continue;
      consultants.push({
        key: key(agent.id, agent.handle, agent.model, agent.credentialId),
        handle: agent.handle,
        name: cleanText(agent.name),
      });
    }
  }
  const connections = connectionViews(ctx, await inventory(ctx, deps), state);
  const nativeMail = (await remotes(ctx, deps, "mail", true)).length > 0;
  const overview: InitiativePanel["overview"] = sources.map((s) => {
    const cursor = state.readings[s],
      disabled = p.mode === "off" || p.sources[s].mode === "off";
    const missing =
      auth.denied.has(s) ||
      (needsLearning(s) && !study) ||
      ((s === "mail" || s === "connected") && !(s === "mail" && autoMail(p)) && !p.sources[s].include.length) ||
      (s === "tools" && !connections.some((c) => c.state !== "off" && c.state !== "missing")) ||
      (s === "notion" && (!p.sources.notion.include.length || !p.notionPages.length)) ||
      (s === "web" && (!p.sources[s].research || !p.pages.length));
    const stale = cursor?.until && Date.parse(cursor.until) <= +now;
    const status = disabled
      ? "off"
      : !open
        ? "paused"
        : missing
          ? "missing"
          : stale && cursor.status === "ready"
            ? "waiting"
            : (cursor?.status ?? "waiting");
    return {
      source: s,
      status,
      checkedAt: cursor?.ok ?? null,
      validUntil: cursor?.until ?? null,
      count: disabled || missing ? 0 : (cursor?.count ?? 0),
      attempts: disabled ? 0 : (cursor?.attempts ?? 0),
      failures: disabled ? 0 : (cursor?.failures ?? 0),
      nextAt: disabled
        ? null
        : future(p.pauseUntil, now)
          ? p.pauseUntil
          : (cursor?.next ?? profile?.nextCheck?.toISOString() ?? null),
    };
  });
  const decisions = records.slice(0, size).map((r) => ({
    at: r.createdAt.toISOString(),
    simulated: r.simulated,
    reason: reason(r.reason),
    category: r.category,
  }));
  // Re-read the control row after building the view. A concurrent revocation must not return an old projection.
  if (
    (await requireOwner(db, deps.selection, orgId, userId)).agentId !== who.agentId ||
    (await readProfile(db, who))?.generation !== profile?.generation
  ) {
    const { ConflictError } = await import("../errors");
    throw new ConflictError("Preferences changed.");
  }
  return {
    preferences: p,
    agentId: who.agentId,
    room: canAct ? room.id : null,
    consultants,
    revision: profile?.revision ?? 0,
    overview,
    nativeMail,
    connections,
    reports,
    decisions,
    items: shown.slice(offset, offset + size),
    total: shown.length,
    options: options.slice(scopeOffset, scopeOffset + size),
    scopeMore: options.length > scopeOffset + size,
    decisionMore: records.length > size,
    hasMuted: rows.some((r) => r.state === "muted" && r.source === "optout"),
    hasPrevious: active.length > 0 || previous.length > 0,
    reviewing: !!state.lease && (state.leasedUntil ?? 0) > +now,
    digestEnabled: !native.prefs.dayOff,
    learningEnabled: study,
    hasAi: !!model,
    model,
    binding: defaultChoice?.binding ?? null,
    chatModel,
    analysisModels: models,
    nextCheck: profile?.nextCheck?.toISOString() ?? null,
    nextWindow: p.mode === "off" ? null : (nextOpen(p, now)?.toISOString() ?? null),
    deviceSeenAt: state.deviceSeenAt ?? null,
    lastReview: state.daily ?? null,
    lastWeek: state.weekly ?? null,
    ...usage(totals, p, now),
  };
}

/** Only this member's non-content controls, also used on foreground by an authorized device. */
export async function initiativeCapability(
  db: InitiativeDeps["db"],
  selection: InitiativeDeps["selection"],
  orgId: string,
  userId: string,
  now = new Date(),
) {
  const who = await resolveOwner(db, selection, orgId, userId);
  if (!who) return {};
  const profile = await readProfile(db, who);
  const p = profile && policyOf(profile);
  const personalClock =
    profile && p && eligible(p, now) && p.followDevice && p.device
      ? { device: p.device, revision: profile.revision, zone: p.zone }
      : undefined;
  let personalDigest: string | undefined;
  if (
    profile &&
    p?.mode === "active" &&
    eligible(p, now) &&
    (p.delivery === "digest" || sources.some((s) => p.sources[s].delivery === "digest"))
  ) {
    const period = await digestWindow(db, who);
    if (period && !(await readLodiPrefs(db, orgId, userId)).prefs.dayOff) {
      const i = schema.initiativeItems;
      const [pending] = await db
        .select({ id: i.id })
        .from(i)
        .where(
          and(
            forPerson(i, who),
            eq(i.state, "ready"),
            sql`${i.expiresAt} > ${now} and ${i.detail}->>'lastReason'='digest'
       and (${i.detail}->>'digestAt')::bigint > ${+period.after}
       and (${i.detail}->>'digestAt')::bigint <= ${+period.at}`,
          ),
        )
        .limit(1);
      if (pending) personalDigest = period.id;
    }
  }
  return {
    personalInitiatives: true as const,
    ...(personalClock ? { personalClock } : {}),
    ...(personalDigest ? { personalDigest } : {}),
  };
}

/** Bind the private view to a real, already posted daily card. Its body, payload, push and schedule stay unchanged. */
async function digestWindow(db: InitiativeDeps["db"], who: import("./policy").Person) {
  const room = await privateRoom(db, who);
  if (!room) return null;
  const m = schema.messages;
  const [last, earlier] = await db
    .select({ id: m.id, at: m.createdAt, dismissed: sql<string | null>`${m.meta}->'actionCard'->>'dismissedAt'` })
    .from(m)
    .where(
      and(
        eq(m.orgId, who.orgId),
        eq(m.channelId, room.id),
        eq(m.authorAgentId, who.agentId),
        isNull(m.deletedAt),
        isNull(m.threadId),
        sql`${m.meta}->'actionCard'->>'kind'='team_week' and ${m.meta}->'actionCard'->>'period'='day'
    and ${m.meta}->'actionCard'->>'forUserId'=${who.userId}`,
      ),
    )
    .orderBy(desc(m.createdAt))
    .limit(2);
  return last && !last.dismissed ? { ...last, after: earlier?.at ?? new Date(0) } : null;
}
