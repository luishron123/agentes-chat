import { and, type Database, eq, schema } from "@agenteschat/db";
import {
  type InitiativeAction,
  type InitiativeReply,
  initiativeActionSchema,
  type Reason,
} from "@agenteschat/extensions/proactivity";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { personLocale } from "../requester";
import { forPerson, lockOwner, policyOf, readProfile, requireOwner, validDate } from "./access";
import { finished, mayPrepare, planJourney, preparePlain, words } from "./detect";
import { activeItem, itemsOf, ownItem, saveItem, updateItem } from "./items";
import { requestCheck } from "./jobs";
import { cleanText, day, detailOf, eligible, evidenceOf, key, owner, type Profile, proposal } from "./policy";
import { reminder } from "./reminder";
import { rate } from "./reviews";
import { visibility } from "./scan";
import { clock, context, type InitiativeDeps, invalidate, record } from "./service";
import { changed, confirmZone, revision, saveInitiatives } from "./settings";
import { indexOf, stateOf } from "./state";

const { initiativeItems: items } = schema;
async function add(
  tx: Database,
  deps: InitiativeDeps,
  profile: Profile,
  now: Date,
  input: Extract<InitiativeAction, { op: "add" }>,
) {
  const topic = key("manual", input.requestId);
  const [existing] = await tx
    .select({ id: items.id })
    .from(items)
    .where(and(forPerson(items, profile), eq(items.topic, topic)));
  if (existing) return false;
  revision(profile.revision, input.revision);
  const ctx = context(tx, profile, now);
  const { source, ref } = input;
  const locale = await personLocale(tx, profile.userId);
  const { t } = words(locale, ctx.p.zone);
  const latest = validDate(input.until, now);
  if (latest > +now + 366 * day) throw new ValidationError("Pick a date within one year.");
  if (!!source !== !!ref) throw new ValidationError("Choose an item from that source.");
  const auth = await visibility(ctx, deps, stateOf(profile), source ? [source] : []);
  const s = source && ref ? auth.entries.get(key(source, ref)) : undefined;
  if (source && (!s || finished(s))) throw new NotFoundError();
  const expectedAt = input.expectedAt ? validDate(input.expectedAt, now) : undefined;
  if (
    source === "routines" &&
    (!expectedAt || !s?.slot || s.slot <= +now || s.slot > expectedAt || expectedAt >= latest || s.action !== "always")
  )
    throw new ValidationError("Choose an expected report time before your decision.");
  const c = proposal({
    topic,
    signals: s ? [s] : [],
    title: input.title,
    category: source === "routines" ? "dependency" : "change",
    fact: input.condition,
    next: t("watch"),
    why: t("watchWhy"),
    earliest: +now,
    latest,
    fingerprint: key(topic, s?.version),
  });
  c.detail.manual = true;
  c.detail.passive = true;
  c.detail.condition = cleanText(input.condition);
  c.detail.expectedAt = expectedAt;
  c.detail.slot = s?.slot;
  if (input.travel) {
    if (s?.source !== "calendar" || s.version !== input.travel.version)
      throw new ConflictError("Check the current event first.");
    c.detail.category = "preparation";
    c.detail.journey = {
      minutes: input.travel.minutes,
      margin: input.travel.margin,
      destination: key(s.snippet),
      until: latest,
    };
    if (!planJourney(c.detail, s, ctx.p, locale, now, false)) throw new ValidationError("Check the departure time.");
  }
  await saveItem(tx, profile, now, c, undefined, "manual", now, "watching");
  await record(tx, profile, now, "manual", topic, c.detail.category);
  return true;
}

export async function actInitiative(
  deps: InitiativeDeps,
  orgId: string,
  userId: string,
  raw: InitiativeAction,
): Promise<InitiativeReply> {
  const input = initiativeActionSchema.parse(raw);
  if (input.op === "stop") return { revision: await saveInitiatives(deps, orgId, userId, "stop") };
  const who = await requireOwner(deps.db, deps.selection, orgId, userId);
  const preview = await deps.db.transaction(async (tx) => {
    await lockOwner(tx, deps.selection, who);
    const profile = await readProfile(tx, who, true),
      now = clock(deps);
    if (!profile || !eligible(policyOf(profile), now)) throw new ConflictError("Follow-ups are stopped.");
    if (input.op === "device") {
      revision(profile.revision, input.revision);
      await confirmZone(tx, profile, input.device, input.zone, now);
      return;
    }
    if (input.op === "restoreMuted") {
      revision(profile.revision, input.revision);
      await tx
        .delete(items)
        .where(and(forPerson(items, profile), eq(items.state, "muted"), eq(items.source, "optout")));
    } else if (input.op === "add") {
      if (!(await add(tx, deps, profile, now, input))) return;
    } else {
      const [item] = await tx.select().from(items).where(ownItem(profile, input.id)).for("update");
      if (!item) throw new NotFoundError();
      revision(item.revision, input.revision);
      const detail = detailOf(item);
      if (!activeItem(item) || !detail) throw new NotFoundError();
      const p = policyOf(profile);
      let reason: Reason;
      if (input.op === "mute" || input.op === "remove" || input.op === "resolve") {
        const done = input.op === "resolve";
        reason = done ? "resolve" : input.op === "mute" ? "muted" : "removed";
        await updateItem(tx, item, now, {
          source: input.op === "mute" ? "optout" : item.source,
          state: done ? "done" : "muted",
          detail: {},
          reviewAt: null,
        });
        if (!done) {
          const origins = new Set(detail.refs.map(indexOf));
          // One fact can contribute both to a manual watch and a suggestion.
          // Erase every dependent preparation as part of the same removal transaction.
          if (input.op === "remove" && origins.size) {
            for (const other of await itemsOf(tx, profile)) {
              if (
                other.id !== item.id &&
                activeItem(other) &&
                detailOf(other)?.refs.some((r) => origins.has(indexOf(r)))
              )
                await updateItem(tx, other, now, { state: "done", detail: {}, reviewAt: null });
            }
          }
          for (const r of detail.refs) {
            await tx
              .insert(items)
              .values({
                ...owner(profile),
                topic: key("exclude", indexOf(r)),
                source: input.op === "mute" ? "optout" : "origin",
                state: "muted",
                fingerprint: key(r.version),
                detail: {},
                expiresAt: item.expiresAt,
                updatedAt: now,
              })
              .onConflictDoNothing();
          }
        }
      } else {
        const sources = detail.refs.map((r) => r.source);
        if (input.op === "bind") sources.push(input.source);
        const auth = await visibility(context(tx, profile, now), deps, stateOf(profile), sources);
        if (!auth.sees(detail) || detail.latest <= +now) throw new NotFoundError();
        let state = item.state,
          reviewAt = item.reviewAt;
        switch (input.op) {
          case "rate":
            await rate(tx, profile, item, now, input.rating, detail.category);
            return;
          case "previewReminder":
          case "confirmReminder": {
            const preview = await reminder(tx, deps, profile, item, detail, now, input);
            if (preview) return { revision: profile.revision, preview };
            state = "watching";
            reason = "confirmed";
            break;
          }
          case "bind": {
            if (!detail.requiresLink || state !== "proposed") throw new ConflictError("This proposal changed.");
            const target = auth.entries.get(key(input.source, input.ref));
            if (!target || finished(target) || target.validUntil <= +now) throw new NotFoundError();
            const ref = evidenceOf(target);
            detail.refs = [ref, ...detail.refs.filter((r) => indexOf(r) !== indexOf(target))];
            detail.manual = true;
            detail.linked = true;
            detail.requiresLink = false;
            detail.accepted = true;
            detail.passive = true;
            detail.condition = detail.fact;
            detail.prepared = "";
            detail.next = words(await personLocale(tx, userId), p.zone).t("watch");
            state = "watching";
            reason = "accepted";
            reviewAt = now;
            break;
          }
          case "accept":
            if (state !== "proposed" || detail.requiresLink) throw new ConflictError("This proposal changed.");
            detail.accepted = true;
            state = "watching";
            reason = "accepted";
            reviewAt = now;
            break;
          case "later": {
            const until = input.until && validDate(input.until, now);
            if (!until || until >= detail.latest)
              throw new ValidationError("Pick a time before the follow-up expires.");
            detail.earliest = until;
            state = "later";
            reason = "later";
            reviewAt = new Date(until);
            break;
          }
          case "more":
          case "less":
            detail.feedback = input.op === detail.feedback ? undefined : input.op;
            reason = input.op;
            break;
          case "correct":
            if (!input.title) throw new ValidationError("Enter a correction.");
            detail.title = cleanText(input.title);
            detail.corrected = true;
            delete detail.journey;
            detail.changedAt = +now;
            detail.prepared = "";
            detail.fact = detail.title;
            detail.condition = detail.title;
            detail.passive = true;
            detail.next = words(await personLocale(tx, userId), p.zone).t("watch");
            reason = "correct";
            break;
          case "prepare":
            if (!mayPrepare(p, detail.refs)) throw new ConflictError("Preparation is disabled.");
            detail.prepared = detail.prepared || preparePlain(detail, p, await personLocale(tx, userId));
            reason = "prepared";
            break;
          default:
            throw new ValidationError("Unknown action.");
        }
        await updateItem(tx, item, now, {
          state,
          reviewAt,
          detail,
          ...(input.op === "bind" ? { source: input.source } : {}),
        });
      }
      await record(tx, profile, now, reason, item.topic, detail.category);
    }
    await invalidate(tx, profile, now);
    const updated = await readProfile(tx, who);
    if (updated) await requestCheck(tx, updated, now);
  });
  if (preview) return preview;
  await changed(deps, who);
  return { revision: (await readProfile(deps.db, who))?.revision ?? 0 };
}
