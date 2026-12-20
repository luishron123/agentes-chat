import { and, type Executor, eq, schema, sql } from "@agenteschat/db";
import type { Reason } from "@agenteschat/extensions/proactivity";
import { forPerson } from "./access";
import { mayPrepare, type Observation, revisit } from "./detect";
import { type Candidate, detailOf, type Item, key, owner, type Person, type Profile, rank, sourceOf } from "./policy";
import { byRef, type Collection } from "./scan";
import { record } from "./service";
import { indexOf } from "./state";

const { initiativeItems: items } = schema;
export const ownItem = (who: Person, id: string) => and(forPerson(items, who), eq(items.id, id));
export const activeItem = (item: Item) => item.state !== "muted" && item.state !== "done";
export function itemsOf(db: Executor, who: Person) {
  return db.select().from(items).where(forPerson(items, who));
}
export async function updateItem(db: Executor, item: Item, now: Date, patch: Partial<Item>) {
  await db
    .update(items)
    .set({ ...patch, revision: sql`${items.revision}+1`, updatedAt: now })
    .where(ownItem(item, item.id));
}
export async function closeItem(db: Executor, profile: Profile, item: Item, now: Date, reason: Reason) {
  await updateItem(db, item, now, { state: "done", detail: {}, reviewAt: null });
  await record(db, profile, now, reason, item.topic, item.source);
}
export function nextCandidates(o: Observation, prior: Item[], detected: Candidate[], data: Collection) {
  const signals = byRef(data.signals);
  const removed: Item[] = [];
  const existing = new Map(prior.map((i) => [i.topic, i]));
  const candidates = new Map<string, Candidate>();
  const excluded = new Set(
    prior.filter((i) => i.state === "muted" && (i.source === "origin" || i.source === "optout")).map((i) => i.topic),
  );
  const suppress = (c: Candidate) => c.detail.refs.some((r) => excluded.has(key("exclude", indexOf(r))));
  for (const item of prior) {
    const detail = detailOf(item);
    if (!activeItem(item) || !detail) continue;
    if (detail.latest <= +o.now) {
      removed.push(item);
      continue;
    }
    if (detail.refs.some((r) => data.skipped.has(r.source) || data.blocked.has(r.source))) continue;
    if (detail.refs.some((r) => !signals.has(indexOf(r)) && data.partial.has(r.source))) continue;
    const first = detail.refs[0];
    if (detail.manual) {
      if (detail.refs.slice(1).some((r) => signals.get(indexOf(r))?.version !== r.version)) {
        removed.push(item);
        continue;
      }
      const c = revisit(item, first ? signals.get(indexOf(first)) : undefined, o);
      if (c && !suppress(c)) {
        for (const r of c.detail.refs) r.validUntil = signals.get(indexOf(r))?.validUntil ?? r.validUntil;
        candidates.set(c.topic, c);
      } else removed.push(item);
      continue;
    }
    if (detail.refs.some((r) => signals.get(indexOf(r))?.version !== r.version)) {
      removed.push(item);
      continue;
    }
    detail.refs = detail.refs.map((r) => ({ ...r, validUntil: signals.get(indexOf(r))?.validUntil ?? r.validUntil }));
    const c = { topic: item.topic, fingerprint: item.fingerprint, detail };
    if (!suppress(c)) candidates.set(item.topic, c);
  }
  for (const c of detected) {
    const last = existing.get(c.topic);
    if (last?.state === "muted" || (last?.state === "done" && last.fingerprint === c.fingerprint) || suppress(c))
      continue;
    const earlier = candidates.get(c.topic);
    if (earlier?.detail.manual) continue;
    if (earlier && earlier.fingerprint === c.fingerprint) continue;
    if (last?.fingerprint === c.fingerprint) c.detail.delivered = detailOf(last)?.delivered;
    if (!mayPrepare(o.p, c.detail.refs)) c.detail.prepared = "";
    const previous = last && detailOf(last);
    if (previous?.feedback) c.detail.feedback = previous.feedback;
    if (last?.state === "later" && previous && previous.earliest > +o.now)
      c.detail.earliest = Math.max(c.detail.earliest, previous.earliest);
    candidates.set(c.topic, c);
  }
  // A route with a verified departure covers the generic calendar reminder for this occurrence.
  const journeys = new Set(
    [...candidates.values()].flatMap((c) => (c.detail.journey ? c.detail.refs.map(indexOf) : [])),
  );
  for (const [topic, c] of candidates) {
    if (
      c.detail.manual ||
      c.detail.analysis ||
      c.detail.refs.length !== 1 ||
      !c.detail.refs[0] ||
      !journeys.has(indexOf(c.detail.refs[0]))
    )
      continue;
    const last = existing.get(topic);
    if (last && activeItem(last) && !removed.includes(last)) removed.push(last);
    candidates.delete(topic);
  }
  // Feedback has a small, reversible effect on the same category and set of sources while the watch is live.
  // Repeated feedback never accumulates into a permission or permanent lifestyle preference.
  const family = (d: Candidate["detail"]) => key(d.category, [...new Set(d.refs.map((r) => r.source))].sort());
  const weights = new Map<string, number>();
  const value = (feedback?: string) => (feedback === "more" ? 2 : feedback === "less" ? -2 : 0);
  for (const { detail: d } of candidates.values()) {
    if (d.feedback && d.refs.length) {
      const id = family(d);
      weights.set(id, (weights.get(id) ?? 0) + value(d.feedback));
    }
  }
  const preference = (c: Candidate) => value(c.detail.feedback) || Math.sign(weights.get(family(c.detail)) ?? 0);
  const score = (c: Candidate) => rank(c, o.p, o.now, preference(c));
  const ordered = [...candidates.values()].sort(
    (a, b) => score(b) - score(a) || a.detail.latest - b.detail.latest || a.topic.localeCompare(b.topic),
  );
  // Keep extra preparations available but do not turn the same change into several interruptions.
  // A newly detected conflict takes precedence over a generic preparation on an earlier scan.
  const covered = new Set<string>();
  for (const candidate of ordered) {
    const d = candidate.detail;
    if (
      d.earliest > +o.now ||
      d.latest <= +o.now ||
      d.passive ||
      d.requiresLink ||
      d.confidence < 3 ||
      o.p.categories[d.category].muted ||
      (!d.accepted && !d.manual && d.refs.some((r) => o.p.sources[r.source].mode === "suggest"))
    )
      continue;
    const facts = d.refs.map((r) => key(indexOf(r), r.version));
    if (facts.some((ref) => covered.has(ref))) candidate.covered = true;
    else for (const ref of facts) covered.add(ref);
  }
  return { existing, ordered, removed: removed.filter((i) => !candidates.has(i.topic)) };
}

export async function saveItem(
  db: Executor,
  profile: Profile,
  now: Date,
  c: Candidate,
  last: Item | undefined,
  reason: Reason,
  reviewAt: Date | null,
  state: Item["state"],
) {
  const detail = { ...c.detail, lastReason: reason };
  const old = last && detailOf(last);
  const prior =
    last?.fingerprint === c.fingerprint &&
    old &&
    old.refs.length === detail.refs.length &&
    old.refs.every(
      (r, i) => detail.refs[i] && r.version === detail.refs[i].version && indexOf(r) === indexOf(detail.refs[i]),
    )
      ? old
      : null;
  // Only a real change moves the item into the next review. Saving a preference or waiting for a quota does not.
  detail.changedAt = prior?.changedAt ?? +now;
  detail.digestAt = reason === "digest" ? (prior?.digestAt ?? +now) : undefined;
  const fields = {
    state,
    source: sourceOf(detail),
    fingerprint: c.fingerprint,
    detail,
    reviewAt,
    expiresAt: new Date(detail.latest),
  };
  if (last) {
    const unchanged = prior?.lastReason === reason && last.state === state && +last.expiresAt === detail.latest;
    // Refresh external validity without making the person race a revision on every poll.
    if (unchanged) {
      await db.update(items).set({ detail, reviewAt }).where(ownItem(profile, last.id));
    } else await updateItem(db, last, now, fields);
    return { id: last.id, changed: !unchanged };
  }
  const [row] = await db
    .insert(items)
    .values({ ...owner(profile), topic: c.topic, ...fields, updatedAt: now })
    .returning({ id: items.id });
  if (!row) throw Error("watch");
  return { id: row.id, changed: true };
}
