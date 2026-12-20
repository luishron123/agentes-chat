import { and, type Database, eq, inArray, isNull, lt, lte, notInArray, or, schema, sql } from "@agenteschat/db";
import type { Reason, Source } from "@agenteschat/extensions/proactivity";
import { serverText } from "@agenteschat/i18n";
import { insertMessageWithRuns } from "../messages";
import { enqueue } from "../outbox";
import { forPerson, privateRoom } from "./access";
import type { Observation } from "./detect";
import { closeItem, itemsOf, nextCandidates, saveItem } from "./items";
import {
  attention,
  type Candidate,
  cycle,
  day,
  decide,
  detailOf,
  effectOf,
  hour,
  type Item,
  key,
  type Person,
  type Profile,
} from "./policy";
import { checkJob, INITIATIVE_PUBLICATION } from "./queue";
import { type Collection, visibility } from "./scan";
import { type Claim, context, history, type InitiativeDeps, record, storeState, validClaim } from "./service";
import type { State } from "./state";

const { agentRuns, initiativeDecisions: decisions, initiativeItems: items } = schema;
async function conversing(tx: Database, who: Person, room: string) {
  const [run] = await tx
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, who.orgId),
        eq(agentRuns.agentId, who.agentId),
        eq(agentRuns.channelId, room),
        inArray(agentRuns.status, ["running", "queued"]),
        eq(agentRuns.background, false),
      ),
    )
    .limit(1);
  return !!run;
}
export async function prune(tx: Database, profile: Profile, now: Date, intervalHours: number) {
  const cutoff = new Date(+now - 30 * day);
  await tx
    .delete(decisions)
    .where(
      and(
        forPerson(decisions, profile),
        or(
          and(eq(decisions.simulated, true), lt(decisions.createdAt, new Date(+now - 7 * day))),
          and(
            lt(decisions.createdAt, cutoff),
            or(isNull(decisions.effect), lt(decisions.createdAt, new Date(+now - intervalHours * hour))),
          ),
        ),
      ),
    );
  await tx.delete(items).where(and(forPerson(items, profile), eq(items.state, "done"), lt(items.updatedAt, cutoff)));
  // Expired drafts lose their content even while stopped or when a connector is unavailable.
  // User opt-outs are content-free and must survive restarts.
  await tx
    .update(items)
    .set({ state: "done", detail: {}, reviewAt: null, updatedAt: now, revision: sql`${items.revision}+1` })
    .where(and(forPerson(items, profile), notInArray(items.state, ["done", "muted"]), lte(items.expiresAt, now)));
}
function displayState(reason: Reason, prior?: Item): Item["state"] {
  if (reason === "proposed") return "proposed";
  if (prior?.state === "later" && reason === "wait") return "later";
  if (["sent", "wouldSend", "digest", "panel", "seen", "prepared", "noDestination"].includes(reason)) return "ready";
  return "watching";
}

/** Exactly one owner lock covers the fresh checks, attention ledger, DM insert and material receipt.
 * No outbound I/O, app creation, approval, task, run or push is initiated by this transaction. */
export async function commitObservation(
  deps: InitiativeDeps,
  claim: Claim,
  o: Observation,
  discovered: Candidate[],
  data: Collection,
  next: State,
) {
  return deps.db.transaction(async (tx) => {
    const live = await validClaim(tx, deps, claim, true);
    if (!live) return null;
    const { profile, now } = live;
    const ctx = context(tx, profile, now, next),
      { p } = ctx;
    const prior = await itemsOf(tx, profile);
    const { ordered, removed, existing } = nextCandidates(o, prior, discovered, data);
    const due = ordered.filter((c) => c.detail.earliest <= +now);
    const room = due.length ? await privateRoom(tx, profile, true) : null;
    const busy = !!room && (await conversing(tx, profile, room.id));
    const needs: Source[] = ordered.flatMap((c) => c.detail.refs.map((r) => r.source));
    const auth = await visibility(ctx, deps, next, needs);
    const events = await history(tx, profile, now, p.intervalHours);
    const ledger = attention(p, events, now);

    let interruption = false,
      changed = false;
    let wake = +now + cycle;
    for (const item of removed) {
      await closeItem(tx, profile, item, now, item.expiresAt <= now ? "expired" : "superseded");
      changed = true;
    }
    for (const c of ordered) {
      const last = existing.get(c.topic);
      if (!auth.sees(c.detail)) continue;
      const previous = last && detailOf(last);
      const same = last?.fingerprint === c.fingerprint;
      const decision = decide(p, c, events, now, busy || interruption, ledger);
      let reason = decision.reason;
      if (reason === "seen" && same) {
        const already = p.mode === "observe" ? "wouldSend" : "sent";
        reason = previous?.lastReason === already ? already : "seen";
      }
      const send = !!decision.deliver && !!room && !room.muted;
      if (decision.deliver && !send) reason = "noDestination";
      const reviewAt = send
        ? null
        : decision.next
          ? new Date(decision.next)
          : new Date(Math.min(c.detail.latest, +now + cycle));
      if (decision.next && decision.next > +now && decision.next < +now + cycle && decision.next < c.detail.latest) {
        wake = Math.min(wake, decision.next);
        // Recheck a linked calendar at the decision boundary rather than using its previous snapshot.
        for (const r of c.detail.refs) {
          const cursor = next.readings[r.source];
          if (cursor?.next && Date.parse(cursor.next) > decision.next && (!r.external || r.source === "connected"))
            cursor.next = new Date(decision.next).toISOString();
        }
      }
      if (send)
        c.detail.delivered = [
          ...new Set([
            ...(c.detail.delivered ?? []),
            p.mode === "observe" ? ("observe" as const) : ("active" as const),
          ]),
        ];
      const saved = await saveItem(tx, profile, now, c, last, reason, reviewAt, displayState(reason, last));
      changed ||= saved.changed;
      if (!send) {
        if (saved.changed) await record(tx, profile, now, reason, c.topic, c.detail.category);
        continue;
      }
      // One conversation interruption per pass. Additional facts remain queued and compete again while useful.
      interruption = true;
      let messageId: string | undefined;
      if (p.mode === "active") {
        const bodyCode = "personal_initiative";
        const posted = await insertMessageWithRuns(
          tx,
          {
            orgId: profile.orgId,
            channelId: room.id,
            author: { type: "agent", agentId: profile.agentId, runId: null, hop: 1, stretchId: null },
            body: serverText(o.locale, `chat.body.${bodyCode}`),
            meta: { bodyCode, initiative: saved.id },
          },
          { startRuns: false, deliver: false, handled: true, privateInitiative: true },
        );
        messageId = posted.message.id;
      }
      const receipt = await record(tx, profile, now, reason, c.topic, c.detail.category, {
        effect: effectOf(c),
        messageId,
        secondsLeft: Math.max(0, Math.floor((c.detail.latest - +now) / 1000)),
      });
      if (!receipt) throw Error("duplicate");
      if (messageId) {
        // Store the event with the receipt. A crash after commit can only replay the same DM, never insert a new one.
        await enqueue(tx, {
          orgId: profile.orgId,
          kind: INITIATIVE_PUBLICATION,
          dedupeKey: `${INITIATIVE_PUBLICATION}:${receipt.id}`,
          maxAttempts: 3,
          runAt: now,
          payload: { userId: profile.userId, generation: profile.generation, receiptId: receipt.id },
        });
      }
      // Subsequent candidates see the busy flag. The next pass reloads the durable receipt.
    }
    for (const source of data.blocked) {
      const status = next.readings[source]?.status;
      if (status !== o.previous.readings[source]?.status)
        await record(tx, profile, now, status === "error" ? "error" : "unavailable", key(source), source);
      if (status === "missing") {
        for (const item of prior) {
          const detail = detailOf(item);
          if (detail?.refs.some((r) => r.source === source)) await closeItem(tx, profile, item, now, "restricted");
        }
      }
    }
    for (const source of data.partial)
      if (o.previous.readings[source]?.status !== "limited")
        await record(tx, profile, now, "partial", key(source), source);
    if (next.daily !== o.previous.daily || next.weekly !== o.previous.weekly) await record(tx, profile, now, "review");
    delete next.lease;
    delete next.leasedUntil;
    const nextCheck = new Date(wake);
    await storeState(tx, profile, next, nextCheck);
    // Short decision windows (e.g. five minutes of lead time) cannot wait for the usual sweep.
    if (wake < +now + cycle) await enqueue(tx, checkJob({ ...profile, nextCheck }, nextCheck));

    return { changed };
  });
}
