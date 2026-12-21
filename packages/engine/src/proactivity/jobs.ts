import { and, type Database, eq, isNull, lte, ne, schema, sql } from "@agenteschat/db";
import { localClock } from "@agenteschat/extensions/proactivity";
import { z } from "zod";
import { publishMessageCreated, publishUserEvent } from "../events";
import { getMessage, messageView } from "../messages";
import { enqueue, enqueueBatch, type OutboxJob } from "../outbox";
import { personLocale } from "../requester";
import {
  forPerson,
  lockOwner,
  policyOf,
  privateRoom,
  readProfile,
  resolveOwner,
  type Switch,
  selected,
} from "./access";
import { analyze } from "./analysis";
import { consult } from "./consult";
import { commitObservation, prune } from "./deliver";
import { otherRooms, ownConversationMessage } from "./native";
import { checkJob } from "./queue";

export { INITIATIVE_JOB, INITIATIVE_PUBLICATION } from "./queue";

import { detect, type Observation } from "./detect";
import { allowed, cycle, eligible, key, minute, type Profile } from "./policy";
import { collect, exclusions, visibility } from "./scan";
import { type Claim, clock, context, type InitiativeDeps, record, storeState, validClaim } from "./service";
import { stateOf } from "./state";

const { initiativeProfiles: profiles, agentRuns, channels, messages } = schema;
const payloadSchema = z.strictObject({
  userId: z.string(),
  agentId: z.uuid(),
  generation: z.uuid(),
  revision: z.int().positive(),
  early: z.boolean(),
});
function split(value: Switch) {
  if (!value) return null;
  const i = value.indexOf(":");
  if (i < 0 || !z.uuid().safeParse(value.slice(0, i)).success || !value.slice(i + 1)) return null;
  return { orgId: value.slice(0, i), userId: value.slice(i + 1) };
}
export async function requestCheck(db: Database, profile: Profile, now: Date) {
  if (!eligible(policyOf(profile), now)) return;
  await enqueue(db, checkJob(profile, now, "edit"));
}

/** The sweep only reads the exact allowlisted member's control row. An absent selector costs no query. */
export async function enqueueInitiatives(db: Database, selection: Switch, now = new Date()) {
  const who = split(selection);
  if (!who) return 0;
  const due = await db
    .select()
    .from(profiles)
    .where(
      and(
        eq(profiles.orgId, who.orgId),
        eq(profiles.userId, who.userId),
        ne(profiles.mode, "off"),
        lte(profiles.nextCheck, now),
      ),
    );
  return enqueueBatch(
    db,
    due.filter((r) => eligible(policyOf(r), now)).map((r) => checkJob(r, now)),
  );
}

/** Daily retention deals solely with local control rows. No reading of sources or creation of jobs. */
export async function expireInitiatives(db: Database, selection: Switch, now = new Date()) {
  const who = split(selection);
  if (!who) return;
  await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(profiles)
      .where(and(eq(profiles.orgId, who.orgId), eq(profiles.userId, who.userId)))
      .for("update");
    for (const row of rows) await prune(tx, row, now, policyOf(row).intervalHours);
  });
}

/** A finished main conversation can wake the sweep. The run job never reads message bodies. */
export async function afterPersonalTurn(
  db: Database,
  selection: Switch,
  orgId: string,
  runId: string,
  now = new Date(),
) {
  const who = split(selection);
  if (!who || who.orgId !== orgId) return;
  const [row] = await db
    .select({ p: profiles, room: channels.id, speaker: agentRuns.agentId, message: messages.id })
    .from(profiles)
    .innerJoin(
      agentRuns,
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.id, runId),
        eq(agentRuns.status, "done"),
        eq(agentRuns.background, false),
      ),
    )
    .innerJoin(
      channels,
      and(
        eq(channels.id, agentRuns.channelId),
        eq(channels.orgId, orgId),
        eq(channels.kind, "dm"),
        isNull(channels.conversationId),
      ),
    )
    .innerJoin(
      messages,
      and(
        eq(messages.orgId, orgId),
        eq(messages.id, agentRuns.triggerMessageId),
        eq(messages.channelId, channels.id),
        ownConversationMessage(who.userId),
      ),
    )
    .where(
      and(
        eq(profiles.orgId, orgId),
        eq(profiles.userId, who.userId),
        ne(profiles.mode, "off"),
        sql`(${profiles.preferences}->'sources'->'conversation'->>'mode' <> 'off'
          or ${profiles.preferences}->'sources'->'agents'->>'mode' <> 'off')`,
      ),
    );
  if (!row || !eligible(policyOf(row.p), now)) return;
  const ctx = context(db, row.p, now);
  const relevant =
    row.speaker === row.p.agentId
      ? allowed(ctx.p, "conversation", row.message, row.room) && (await privateRoom(db, row.p))?.id === row.room
      : allowed(ctx.p, "agents", row.speaker) &&
        (await otherRooms(ctx))?.some((r) => r.id === row.speaker && r.room === row.room);
  if (relevant) await enqueue(db, checkJob(row.p, new Date(+now + 45_000), "turn"));
}
async function claimWork(deps: InitiativeDeps, job: Pick<OutboxJob, "orgId" | "payload">): Promise<Claim | null> {
  const parsed = payloadSchema.safeParse(job.payload);
  if (!parsed.success || !job.orgId || !selected(deps.selection, job.orgId, parsed.data.userId)) return null;
  const p = parsed.data,
    who = await resolveOwner(deps.db, deps.selection, job.orgId, p.userId);
  if (!who || who.agentId !== p.agentId) return null;
  return deps.db.transaction(async (tx) => {
    await lockOwner(tx, deps.selection, who);
    const now = clock(deps),
      profile = await readProfile(tx, who, true);
    if (
      !profile ||
      profile.generation !== p.generation ||
      profile.revision !== p.revision ||
      !profile.nextCheck ||
      (!p.early && profile.nextCheck > now)
    )
      return null;
    const prefs = policyOf(profile),
      state = stateOf(profile);
    if (!eligible(prefs, now) || (state.leasedUntil ?? 0) > +now) return null;
    const lease = crypto.randomUUID();
    await storeState(tx, profile, { ...state, lease, leasedUntil: +now + 3 * minute });
    return { profile, lease };
  });
}

/** If publication fails after the DM commit, retry only the live event, using the existing message id. */
export async function repeatPublication(deps: InitiativeDeps, orgId: string, payload: Record<string, unknown>) {
  if (
    !deps.pubsub ||
    typeof payload.userId !== "string" ||
    typeof payload.receiptId !== "string" ||
    !z.uuid().safeParse(payload.receiptId).success
  )
    return;
  const who = await resolveOwner(deps.db, deps.selection, orgId, payload.userId);
  if (!who) return;
  const profile = await readProfile(deps.db, who);
  if (
    !profile ||
    profile.generation !== payload.generation ||
    profile.mode !== "active" ||
    !eligible(policyOf(profile), clock(deps))
  )
    return;
  const room = await privateRoom(deps.db, who);
  if (!room || room.muted) return;
  const d = schema.initiativeDecisions;
  const [receipt] = await deps.db
    .select({ messageId: d.messageId })
    .from(d)
    .where(
      and(
        forPerson(d, who),
        eq(d.id, payload.receiptId),
        eq(d.simulated, false),
        eq(d.reason, "sent"),
        eq(d.revision, profile.revision),
      ),
    );
  if (!receipt?.messageId) return;
  const m = await getMessage(deps.db, orgId, receipt.messageId);
  if (m && !m.deletedAt && m.channelId === room.id && m.authorAgentId === who.agentId && m.meta.initiative)
    await publishMessageCreated(deps.pubsub, messageView(m), { retryable: true });
}
export async function runInitiatives(deps: InitiativeDeps, job: Pick<OutboxJob, "orgId" | "payload">) {
  const claim = await claimWork(deps, job);
  if (!claim) return;
  const { profile } = claim;
  try {
    const now = clock(deps),
      p = policyOf(profile),
      previous = stateOf(profile),
      next = structuredClone(previous);
    const data = await collect(deps, claim, now, next);
    if (!data) return;
    const locale = await personLocale(deps.db, profile.userId);
    const local = localClock(now, p.zone);
    const daily =
      ["daily", "both"].includes(p.reviews) && localClock(new Date(previous.daily ?? 0), p.zone).date !== local.date;
    const weekly =
      ["weekly", "both"].includes(p.reviews) && localClock(new Date(previous.weekly ?? 0), p.zone).week !== local.week;
    if (daily) {
      next.dailyFrom = previous.daily;
      next.daily = now.toISOString();
    }
    if (weekly) {
      next.weeklyFrom = previous.weekly;
      next.weekly = now.toISOString();
    }
    const o: Observation = { now, p, previous, locale, signals: data.signals };
    const candidates = detect(o);
    const guard = async () => {
      const live = await validClaim(deps.db, deps, claim);
      if (!live) return false;
      const auth = await visibility(
        context(deps.db, profile, live.now, next),
        deps,
        next,
        data.signals.map((s) => s.source),
      );
      return data.signals.every((s) =>
        s.external ? auth.scopes.has(s.scope) : auth.entries.get(key(s.source, s.ref))?.version === s.version,
      );
    };
    if (p.sources.tools.mode !== "off") {
      const suppressed = await exclusions(context(deps.db, profile, now, next));
      await consult(
        deps,
        claim,
        o,
        data,
        next,
        daily || weekly,
        candidates.some((c) => c.detail.earliest <= +now),
        guard,
        suppressed,
      );
    }
    candidates.push(...(await analyze(deps, claim, o, daily || weekly, guard)));
    next.analysis = previous.analysis;
    next.retry = previous.retry;
    next.assessmentRetry = previous.assessmentRetry;
    next.evaluated = previous.evaluated;
    const result = await commitObservation(deps, claim, o, candidates, data, next);
    if (!result) return;
    await publishUserEvent(deps.pubsub, profile.orgId, profile.userId, { type: "personal.changed" });
  } catch {
    // A job failure cannot put excerpts, URLs or credentials in the public outbox error.
    await deps.db.transaction(async (tx) => {
      const live = await validClaim(tx, deps, claim, true);
      if (!live) return;
      const { state, now } = live;
      delete state.lease;
      delete state.leasedUntil;
      await record(tx, profile, now, "error");
      await storeState(tx, profile, state, new Date(+now + cycle));
    });
  }
}
