import type { schema } from "@agenteschat/db";
import {
  type Category,
  categories,
  future,
  type InitiativePreferences,
  localClock,
  nextBoundary,
  nextOpen,
  quietAt,
  type Reason,
  type Source,
  sources,
} from "@agenteschat/extensions/proactivity";
import { z } from "zod";
import { sha256 } from "../crypto";

export type Profile = typeof schema.initiativeProfiles.$inferSelect;
export type Item = typeof schema.initiativeItems.$inferSelect;
export type Person = Pick<Profile, "orgId" | "agentId" | "userId">;
export type Decision = typeof schema.initiativeDecisions.$inferSelect;
export type Policy = InitiativePreferences;
export const minute = 60_000;
export const hour = 60 * minute;
export const day = 24 * hour;
export const cycle = 10 * minute;
export const stamp = (date: number) => new Date(date).toISOString();
export const key = (...parts: unknown[]) => sha256(JSON.stringify(parts));
export const owner = ({ orgId, userId, agentId }: Person): Person => ({ orgId, userId, agentId });

export const evidenceSchema = z.strictObject({
  source: z.enum(sources),
  ref: z.string(),
  scope: z.string(),
  version: z.string(),
  label: z.string(),
  at: z.string(),
  validUntil: z.number(),
  external: z.boolean(),
});
export type Evidence = z.infer<typeof evidenceSchema>;
/** Raw excerpts stay in memory only. A persisted watch can be invalidated by any contributing source. */
export type Signal = Evidence & {
  snippet: string;
  start?: number;
  end?: number;
  deadline?: string;
  state?: string;
  group?: string;
  action?: string;
  focus?: string;
  material?: string;
  origin?: string;
  slot?: number;
  assigned?: boolean;
  zone?: string;
};
export const evidenceOf = (s: Signal): Evidence => ({
  source: s.source,
  ref: s.ref,
  scope: s.scope,
  version: s.version,
  label: s.label,
  at: s.at,
  validUntil: s.validUntil,
  external: s.external,
});

const detailSchema = z.object({
  category: z.enum(categories),
  title: z.string(),
  fact: z.string(),
  next: z.string(),
  why: z.string(),
  prepared: z.string(),
  refs: z.array(evidenceSchema),
  earliest: z.number(),
  latest: z.number(),
  importance: z.number(),
  confidence: z.number(),
  urgent: z.boolean(),
  manual: z.boolean().optional(),
  linked: z.boolean().optional(),
  condition: z.string().optional(),
  expectedAt: z.number().optional(),
  slot: z.number().optional(),
  passive: z.boolean().optional(),
  requiresLink: z.boolean().optional(),
  analysis: z.boolean().optional(),
  feedback: z.enum(["more", "less"]).optional(),
  corrected: z.boolean().optional(),
  journey: z.object({ minutes: z.number(), margin: z.number(), destination: z.string(), until: z.number() }).optional(),
  reminder: z.object({ id: z.string(), at: z.string() }).optional(),
  delivered: z.enum(["active", "observe"]).array().optional(),
  accepted: z.boolean().optional(),
  lastReason: z.string().optional(),
  changedAt: z.number().optional(),
  digestAt: z.number().optional(),
});
export type Detail = z.infer<typeof detailSchema>;
export type Candidate = { topic: string; fingerprint: string; detail: Detail; covered?: boolean };
export function detailOf(item: Pick<Item, "detail">): Detail | null {
  const parsed = detailSchema.safeParse(item.detail);
  return parsed.success ? parsed.data : null;
}
export function allowed(policy: Policy, source: Source, ref: string, scope = ref) {
  const rule = policy.sources[source];
  if (rule.mode === "off" || rule.exclude.includes(ref) || rule.exclude.includes(scope)) return false;
  if (source === "tools") {
    // A stable connection id is followed by the current permission fingerprint and optional subaccount.
    const [connection, , account] = scope.split(".");
    if (!connection || rule.exclude.includes(connection) || (account && rule.exclude.includes(account))) return false;
    if (rule.include.length) return rule.include.includes(connection) || !!(account && rule.include.includes(account));
  }
  if (source === "notion" && ref !== scope && !policy.notionPages.some((page) => key(scope, page) === ref))
    return false;
  if (source === "web") {
    if (!rule.research || !policy.pages.some((url) => key(new URL(url).href) === ref)) return false;
    if (!rule.include.length) return true;
  }
  return rule.include.length === 0
    ? rule.mode !== "selected"
    : rule.include.includes(ref) || rule.include.includes(scope);
}
export function inputAllowed(policy: Policy, detail: Detail) {
  return (
    (detail.manual || detail.refs.length > 0) && detail.refs.every((e) => allowed(policy, e.source, e.ref, e.scope))
  );
}
export const sourceOf = (d: Detail): Source => d.refs[0]?.source ?? "conversation";
export const effectOf = (item: Pick<Item, "topic" | "fingerprint">) => key(item.topic, item.fingerprint);
export const eligible = (p: Policy, now: Date) => p.mode !== "off" && !future(p.pauseUntil, now);
export const manualId = "manual";

type Historical = Pick<Decision, "effect" | "simulated" | "topic" | "createdAt" | "category" | "costNanoUsd">;
export function usage(history: Historical[], p: Policy, now: Date) {
  const current = localClock(now, p.zone);
  const simulated = p.mode === "observe";
  let usedToday = 0,
    usedWeek = 0,
    costNanoUsd = 0;
  for (const entry of history) {
    const d = localClock(entry.createdAt, p.zone);
    if (current.date === d.date) costNanoUsd += entry.costNanoUsd;
    if (!entry.effect || entry.simulated !== simulated) continue;
    if (current.date === d.date) usedToday++;
    if (current.week === d.week) usedWeek++;
  }
  return { usedToday, usedWeek, costNanoUsd };
}

/** Build once per cycle. A full night of quiet hours costs one search, even with many candidates. */
export function attention(p: Policy, history: Historical[], now: Date) {
  const same = history.filter((h) => h.simulated === (p.mode === "observe") && h.effect);
  const effects = new Set(same.map((h) => h.effect));
  const latest = new Map<string, number>(),
    counts = new Map<string, number>();
  const today = localClock(now, p.zone).date;
  for (const h of same) {
    latest.set(h.topic, Math.max(latest.get(h.topic) ?? 0, +h.createdAt));
    if (localClock(h.createdAt, p.zone).date === today) counts.set(h.category, (counts.get(h.category) ?? 0) + 1);
  }
  let opening: Date | null | undefined, tomorrow: number | undefined, monday: number | undefined;
  return {
    effects,
    latest,
    counts,
    ...usage(same, p, now),
    quiet: quietAt(p, now),
    opens: () => {
      if (opening === undefined) opening = nextOpen(p, now);
      return opening?.getTime();
    },
    day: () => (tomorrow ??= nextBoundary(now, p.zone, "date")),
    week: () => (monday ??= nextBoundary(now, p.zone, "week")),
  };
}
export type Outcome = { reason: Reason; next?: number; deliver?: boolean };
export function decide(
  p: Policy,
  c: Candidate,
  history: Historical[],
  now: Date,
  busy = false,
  ledger = attention(p, history, now),
): Outcome {
  const d = c.detail,
    at = now.getTime(),
    region = p.categories[d.category],
    source = p.sources[sourceOf(d)];
  const wait = (reason: Reason, next: number): Outcome =>
    next < d.latest ? { reason, next } : { reason: "wrongTime" };
  if (p.mode === "off" || !inputAllowed(p, d) || region.muted) return { reason: "restricted" };
  if (p.pauseUntil && future(p.pauseUntil, now)) return wait("paused", Date.parse(p.pauseUntil));
  if (at >= d.latest || d.refs.some((ref) => ref.validUntil <= at)) return { reason: "stale" };
  if (d.earliest > at) return wait("wait", d.earliest);
  if (d.delivered?.includes(p.mode) || ledger.effects.has(effectOf(c))) return { reason: "seen" };
  if (!d.accepted && !d.manual && (d.requiresLink || d.refs.some((e) => p.sources[e.source].mode === "suggest")))
    return { reason: "proposed" };
  if (c.covered) return { reason: "duplicate" };
  if (d.passive || d.requiresLink) return { reason: "watching" };
  if (d.confidence < 3 || d.importance < 2 || !d.next.trim()) return { reason: "low" };
  // Combining sources must never upgrade a panel-only authorization to an interruption.
  const routes = d.refs.map((r) => p.sources[r.source].delivery ?? p.delivery);
  const routing = routes.includes("panel")
    ? "panel"
    : routes.includes("digest")
      ? "digest"
      : d.manual
        ? p.delivery
        : (source.delivery ?? p.delivery);
  if (routing !== "now") return { reason: routing };
  const urgent =
    d.urgent &&
    d.importance >= 3 &&
    d.confidence >= 3 &&
    d.latest > at &&
    d.latest - at <= Math.max(p.leadMinutes * minute, hour);
  if (p.silentUntil && future(p.silentUntil, now)) return wait("silent", Date.parse(p.silentUntil));
  if (ledger.quiet) {
    const next = ledger.opens();
    if (!urgent || !region.allowQuiet || (next && next < d.latest))
      return next ? wait("silent", next) : { reason: "silent" };
  }
  if (busy) return wait("busy", at + cycle);
  const { usedToday, usedWeek } = ledger;
  const holds: { reason: Reason; next: number }[] = [];
  if (p.daily !== null && usedToday >= p.daily) holds.push({ reason: "limit", next: ledger.day() });
  if (p.weekly !== null && usedWeek >= p.weekly) holds.push({ reason: "weeklyLimit", next: ledger.week() });
  if (region.max !== null && (ledger.counts.get(d.category) ?? 0) >= region.max)
    holds.push({ reason: "categoryLimit", next: ledger.day() });
  const last = ledger.latest.get(c.topic);
  if (last && last + p.intervalHours * hour > at)
    holds.push({ reason: "topicLimit", next: last + p.intervalHours * hour });
  const hold = holds.sort((a, b) => b.next - a.next)[0];
  if (hold && !(urgent && region.allowQuota && hold.next >= d.latest))
    return { reason: hold.reason, next: Math.min(hold.next, d.latest) };
  return { reason: p.mode === "observe" ? "wouldSend" : "sent", deliver: true };
}

/** Neutral comparison. The subject, profession, or number of emails has no weight. */
export function rank(c: Candidate, p: Policy, now: Date, preference = 0) {
  const d = c.detail;
  const urgency = Math.max(
    0,
    Math.min(4, 4 - Math.floor((d.latest - now.getTime()) / Math.max(hour, p.leadMinutes * minute))),
  );
  return d.importance * 3 + urgency * 2 + d.confidence * 2 + (d.next ? 2 : 0) + Math.max(-2, Math.min(2, preference));
}

export function cleanText(text: string, n = 240) {
  return text
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
}
export const needsLearning = (s: Source) => s === "memory" || s === "conversation" || s === "agents";
export function proposal(input: {
  signals: Signal[];
  category: Category;
  title: string;
  fact: string;
  next: string;
  why: string;
  earliest: number;
  latest: number;
  prepared?: string;
  importance?: number;
  confidence?: number;
  urgent?: boolean;
  topic?: string;
  fingerprint?: string;
}): Candidate {
  const refs = input.signals.map(evidenceOf);
  return {
    topic: input.topic ?? key(input.category, refs.map((e) => [e.source, e.ref]).sort()),
    fingerprint: input.fingerprint ?? key(refs.map((e) => [e.source, e.ref, e.version]).sort()),
    detail: {
      category: input.category,
      refs,
      title: cleanText(input.title),
      fact: cleanText(input.fact, 500),
      next: cleanText(input.next, 300),
      why: cleanText(input.why, 300),
      prepared: cleanText(input.prepared ?? "", 1800),
      earliest: input.earliest,
      latest: input.latest,
      importance: input.importance ?? 3,
      confidence: input.confidence ?? 4,
      urgent: input.urgent ?? false,
    },
  };
}
