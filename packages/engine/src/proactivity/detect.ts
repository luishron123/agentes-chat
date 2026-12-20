import { isTimeZone, localClock, nextBoundary } from "@agenteschat/extensions/proactivity";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import {
  type Candidate,
  type Detail,
  day,
  detailOf,
  type Item,
  key,
  minute,
  type Policy,
  proposal,
  type Signal,
} from "./policy";
import { before, different, indexOf, type State } from "./state";

export type Observation = { p: Policy; now: Date; locale: AppLocale; previous: State; signals: Signal[] };
export function words(locale: AppLocale, zone: string) {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", timeZone: zone });
  return {
    format: (at: number) => `${date.format(at)} (${zone})`,
    t: (name: string, params?: Record<string, string>) => serverText(locale, `proactivity.facts.${name}`, params),
  };
}
export const finished = (s: Signal) => (s.state === "done" && !s.action) || s.state === "canceled";
type Timed = Signal & { start: number; end: number };
export const event = (s: Signal): s is Timed => s.state === "timed" && !!s.start && !!s.end && s.start < s.end;
export const mayPrepare = (p: Policy, refs: Detail["refs"]) => refs.every((s) => p.sources[s.source].prepare);

/** Show a named event zone alongside the person's clock. A time zone is never proof of location. */
export function eventTime(locale: AppLocale, zone: string, event: Signal, at: number) {
  const local = words(locale, zone).format(at);
  return event.zone && event.zone !== zone && isTimeZone(event.zone)
    ? `${local} / ${words(locale, event.zone).format(at)}`
    : local;
}

/** The estimate and margin are supplied by the owner for this specific event version, never inferred.
 * If its destination changes, discard the estimate instead of reusing it for another place. */
export function planJourney(detail: Detail, s: Signal, p: Policy, locale: AppLocale, now: Date, changed: boolean) {
  const trip = detail.journey;
  if (!trip || !event(s) || !s.start || !s.end || s.source !== "calendar" || trip.destination !== key(s.snippet))
    return false;
  const leave = s.start - (trip.minutes + trip.margin) * minute;
  if (leave <= +now) return false;
  const { t } = words(locale, p.zone);
  const date = eventTime(locale, p.zone, s, s.start),
    by = eventTime(locale, p.zone, s, leave);
  detail.fact = t(changed ? "eventChanged" : "start", { date });
  detail.why = t("travelWhy", { minutes: String(trip.minutes), margin: String(trip.margin) });
  detail.next = t("leaveBy", { time: by });
  detail.prepared = mayPrepare(p, [s]) ? t("travelPlan", { title: s.label, date, time: by }) : "";
  detail.earliest = changed ? +now : leave - p.leadMinutes * minute;
  detail.latest = Math.min(trip.until, leave);
  detail.importance = 4;
  detail.passive = false;
  detail.urgent = changed;
  return true;
}

/** One question per conflict, even if a busy calendar has several hundred overlapping events. */
export function detect({ p, now, locale, previous, signals }: Observation): Candidate[] {
  const { t } = words(locale, p.zone),
    at = +now,
    lead = p.leadMinutes * minute;
  const format = (s: Signal, at: number) => eventTime(locale, p.zone, s, at);
  const out: Candidate[] = [];
  const agenda: Timed[] = [];
  const copies = new Set<string>();
  for (const s of signals
    .filter(event)
    .filter((s) => s.start > at)
    .sort((a, b) => a.start - b.start || indexOf(a).localeCompare(indexOf(b)))) {
    const id = key(s.start, s.end, s.label.toLowerCase().trim());
    if (!copies.has(id)) agenda.push(s);
    copies.add(id);
  }
  const conflicted = new Set<string>();
  for (const [i, a] of agenda.entries()) {
    if (conflicted.has(indexOf(a))) continue;
    const b = agenda
      .slice(i + 1)
      .find(
        (b) =>
          b.start < a.end &&
          indexOf(a) !== indexOf(b) &&
          !(a.start === b.start && a.end === b.end && a.label.trim().toLowerCase() === b.label.trim().toLowerCase()),
      );
    if (!b) continue;
    conflicted.add(indexOf(a));
    conflicted.add(indexOf(b));
    const names = { first: a.label, second: b.label };
    out.push(
      proposal({
        signals: [a, b],
        category: "conflict",
        title: `${a.label} · ${b.label}`,
        fact: t("overlap", { ...names, date: format(b, b.start) }),
        next: t("compare"),
        why: t("compareWhy"),
        prepared: mayPrepare(p, [a, b])
          ? t("comparePlan", { ...names, endFirst: format(a, a.end), endSecond: format(b, b.end) })
          : "",
        earliest: a.start - Math.max(lead, day),
        latest: a.start,
        importance: 4,
        urgent: true,
      }),
    );
  }
  for (const s of agenda) {
    if (conflicted.has(indexOf(s))) continue;
    const old = before(previous, s);
    const changed = !!old && (s.material ? old.material !== s.material : different(previous, s));
    if (!changed && !s.snippet) continue;
    const date = format(s, s.start);
    out.push(
      proposal({
        signals: [s],
        category: changed ? "change" : "preparation",
        title: s.label,
        fact: t(changed ? "eventChanged" : "eventNow", { date }),
        why: t("eventWhy"),
        next: t(changed ? "changeNext" : "eventNext"),
        prepared: mayPrepare(p, [s]) ? t("eventPlan", { date, title: s.label }) : "",
        earliest: changed ? at : s.start - lead,
        latest: s.start,
        importance: changed ? 3 : 2,
        urgent: changed,
        // A changed event must not turn into another reminder in the following round.
        topic: key("event", indexOf(s)),
        fingerprint: s.material ?? s.version,
      }),
    );
  }
  const tasks = new Map(signals.filter((s) => s.source === "tasks").map((s) => [s.ref, s]));
  const handled = new Set(signals.filter((s) => s.source === "work" && s.group).map((s) => s.group));
  for (const s of tasks.values()) {
    if (finished(s) || s.state === "done" || s.assigned || handled.has(s.ref)) continue;
    const old = before(previous, s);
    const other = s.group && tasks.get(s.group);
    const oldStep = other ? before(previous, other) : undefined;
    if (
      other &&
      other.state === "done" &&
      !other.action &&
      oldStep &&
      (oldStep.state !== "done" || oldStep.pending) &&
      s.state === "todo"
    ) {
      out.push(
        proposal({
          signals: [s, other],
          category: "dependency",
          title: s.label,
          fact: t("dependency", { name: other.label }),
          why: t("dependencyWhy"),
          next: t("dependencyNext"),
          earliest: at,
          latest: at + day,
          importance: 2,
          topic: key("step", s.ref, other.ref),
        }),
      );
    }
    // A date is not an appointment. Never invent a time, count it overdue or allow urgent overrides.
    if (
      old?.deadline &&
      s.deadline &&
      s.deadline < old.deadline &&
      Date.parse(s.deadline) >= localClock(now, p.zone).date &&
      s.action
    ) {
      const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(
        Date.parse(s.deadline),
      );
      out.push(
        proposal({
          signals: [s],
          category: "deadline",
          title: s.label,
          fact: t("deadline", { date }),
          next: t("deadlineNext"),
          why: t("deadlineWhy"),
          earliest: at,
          latest:
            Date.parse(s.deadline) === localClock(now, p.zone).date ? nextBoundary(now, p.zone, "date") : at + day,
          prepared: mayPrepare(p, [s]) ? t("remaining", { title: s.label, qty: s.action }) : "",
        }),
      );
    }
  }
  for (const s of signals) {
    if (
      (s.source === "documents" || s.source === "web" || s.state === "file") &&
      before(previous, s) &&
      different(previous, s)
    ) {
      const chosen = p.sources[s.source].include.some((id) => id === s.ref || id === s.scope) || s.source === "web";
      const c = proposal({
        signals: [s],
        title: s.label,
        category: "change",
        fact: t("updated"),
        next: t("reviewNext"),
        why: chosen ? t("watchWhy") : t("reviewNext"),
        earliest: at,
        latest: at + day,
        importance: 2,
      });
      // A changed file or volatile page, by itself, need not interrupt anyone.
      if (!chosen || s.source === "web") c.detail.passive = true;
      out.push(c);
    }
  }
  return out;
}

/** An explicitly bound question. A normal report or delegated job never gets a second notification. */
export function revisit(item: Item, s: Signal | undefined, ctx: Observation): Candidate | null {
  const detail = detailOf(item);
  if (!detail?.manual || +ctx.now >= detail.latest) return null;
  const { t } = words(ctx.locale, ctx.p.zone);
  const c = { topic: item.topic, fingerprint: item.fingerprint, detail };
  const old = detail.refs[0];
  if (!old) return c;
  if (
    !s ||
    indexOf(s) !== indexOf(old) ||
    s.state === "canceled" ||
    (s.state === "done" && !s.action && !detail.linked)
  )
    return null;
  const isReport = s.source === "routines",
    expected = detail.expectedAt;
  if (isReport) {
    // Do not infer a missing run. Only a sealed, expected slot with an unconfirmed delivery qualifies.
    const tolerance = ctx.p.toleranceMinutes * minute;
    if (s.action !== "always" || !expected) return null;
    if (!detail.slot || s.start !== detail.slot || s.state === "delivered") return null;
    const missing = s.state === "unconfirmed" && s.end && Math.max(s.end, expected) + tolerance <= +ctx.now;
    detail.passive = !missing;
    detail.fact = missing ? t("noReport") : (detail.condition ?? "");
    detail.why = missing ? t("reportWhy") : t("watchWhy");
    detail.next = missing ? t("reportNext") : t("watch");
  } else if (old.version !== s.version) {
    detail.passive = s.source === "work" || s.state === "done" || (s.source === "tasks" && !!s.group);
    detail.fact = t(s.state === "done" && s.action ? "openChecks" : "updated");
    detail.next = t("reviewNext");
  }
  if (s.version !== old.version) {
    detail.prepared = "";
    detail.refs = [
      { ...old, at: s.at, version: s.version, label: s.label, validUntil: s.validUntil },
      ...detail.refs.slice(1),
    ];
    c.fingerprint = key(indexOf(s), s.version);
    delete detail.delivered;
    delete detail.reminder;
  }
  if (detail.journey && s.version !== old.version && !planJourney(detail, s, ctx.p, ctx.locale, ctx.now, true))
    return null;
  if (detail.refs[0]) detail.refs[0].validUntil = s.validUntil;
  return c;
}

export function preparePlain(d: Detail, p: Policy, locale: AppLocale) {
  const { t, format } = words(locale, p.zone);
  return t("manualPlan", { title: d.title, fact: d.fact, next: d.next, date: format(d.latest) });
}
