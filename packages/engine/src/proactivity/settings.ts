import { and, type Database, ne, schema } from "@agenteschat/db";
import {
  future,
  type InitiativeEdit,
  initialPreferences,
  initiativeEditSchema,
  sources,
} from "@agenteschat/extensions/proactivity";
import { rightHandLearnsFrom } from "../context/learn";
import { ConflictError, ValidationError } from "../errors";
import { publishUserEvent } from "../events";
import { readLodiPrefs } from "../right-hand-prefs";
import { forPerson, lockOwner, policyOf, readProfile, requireOwner } from "./access";
import { mayPrepare } from "./detect";
import { activeItem, itemsOf, ownItem, updateItem } from "./items";
import { requestCheck } from "./jobs";
import { analysisAgent } from "./models";
import {
  detailOf,
  eligible,
  inputAllowed,
  key,
  needsLearning,
  owner,
  type Person,
  type Policy,
  type Profile,
} from "./policy";
import { clock, type InitiativeDeps, record } from "./service";
import { initialCursor, stateOf } from "./state";

const { initiativeProfiles: profiles, initiativeItems: items } = schema;

export function revision(actual: number, expected: number) {
  if (actual !== expected)
    throw new ConflictError("Preferences changed. Reload the current choices.", "version_conflict");
}
export const changed = (deps: InitiativeDeps, who: Person) =>
  publishUserEvent(deps.pubsub, who.orgId, who.userId, { type: "personal.changed" });
export async function defaults(db: Database, orgId: string, userId: string) {
  const prefs = await readLodiPrefs(db, orgId, userId);
  return initialPreferences(prefs.dayTimezone);
}
async function reconcile(tx: Database, prior: Profile, p: Policy, now: Date, resume?: boolean) {
  if (prior.mode === "off" && p.mode !== "off" && !resume) {
    // Keep opt-outs, including removed origins, even when starting with a new baseline.
    await tx.delete(items).where(and(forPerson(items, prior), ne(items.state, "muted")));
    return;
  }
  for (const item of await itemsOf(tx, prior)) {
    if (!activeItem(item)) continue;
    const d = detailOf(item);
    if (!d || d.latest <= +now || !inputAllowed(p, d) || (d.analysis && !p.ai)) {
      await tx.delete(items).where(ownItem(prior, item.id));
      continue;
    }
    if (!mayPrepare(p, d.refs)) d.prepared = "";
    if (p.mode !== prior.mode) {
      delete d.lastReason;
      if (prior.mode === "observe" && p.mode === "active" && d.earliest <= +now) {
        // Never replay a simulation, including a manually pinned report or journey.
        // A new material version can re-arm the watch, as can a future departure.
        if (d.delivered?.includes("observe") && !d.delivered.includes("active")) d.delivered.push("active");
        if (!d.manual) d.passive = true;
      }
    }
    await updateItem(tx, item, now, {
      detail: d,
      reviewAt: p.mode === "off" ? null : item.state === "later" ? item.reviewAt : now,
    });
  }
}

async function save(tx: Database, who: Person, prior: Profile | undefined, edit: InitiativeEdit, now: Date) {
  revision(prior?.revision ?? 0, edit.revision);
  const p = edit.preferences;
  const previous = prior ? policyOf(prior) : initialPreferences();
  const restarting = previous.mode === "off" && p.mode !== "off";
  if (p.mode !== "off") {
    if (p.ai) {
      if (!(await analysisAgent(tx, who, p))) throw new ValidationError("Confirm a supported workspace model.");
    }
    if (
      sources.some((s) => needsLearning(s) && p.sources[s].mode !== "off" && previous.sources[s].mode === "off") &&
      !(await rightHandLearnsFrom(tx, who.orgId, who.userId))
    )
      throw new ValidationError("Conversation learning is off.");
  }
  if (!p.followDevice) p.device = null;
  if (!future(p.silentUntil, now)) p.silentUntil = null;
  if (!future(p.pauseUntil, now)) p.pauseUntil = null;
  const reset = restarting || p.mode === "off";
  const state = reset ? stateOf() : stateOf(prior);
  delete state.lease;
  delete state.leasedUntil;
  if (!p.followDevice) delete state.deviceSeenAt;
  else if (previous.device !== p.device || previous.zone !== p.zone) state.deviceSeenAt = now.toISOString();
  for (const source of sources) {
    const a = previous.sources[source],
      b = p.sources[source];
    if (p.mode === "off" || b.mode === "off") {
      delete state.readings[source];
      continue;
    }
    if (
      reset ||
      a.mode === "off" ||
      key(a.include, a.exclude, a.lookbackDays) !== key(b.include, b.exclude, b.lookbackDays) ||
      (source === "memory" && previous.currentMemory !== p.currentMemory) ||
      (source === "notion" && key(previous.notionPages) !== key(p.notionPages)) ||
      (source === "web" && key(previous.pages, a.research) !== key(p.pages, b.research))
    ) {
      state.readings[source] = initialCursor(now);
    } else if (state.readings[source] && p.pauseUntil !== previous.pauseUntil) {
      const cursor = state.readings[source];
      if (cursor) delete cursor.next;
    }
  }
  if (!p.ai || p.ai !== previous.ai || p.analysisBinding !== previous.analysisBinding) {
    delete state.retry;
    delete state.assessmentRetry;
    delete state.analysis;
    delete state.evaluated;
  } else if (p.aiUnlimited !== previous.aiUnlimited || p.dailyCents !== previous.dailyCents) {
    // A larger allowance unblocks pending work without charging again for material already processed.
    delete state.retry;
    delete state.assessmentRetry;
  } else if (previous.sources.tools.mode === "off" && p.sources.tools.mode !== "off") {
    // Earlier versions also placed a malformed assessment on the shared timer.
    // Start the newly authorized planner with a fresh budget and permission check.
    delete state.retry;
  }
  if (
    state.readings.tools &&
    (p.ai !== previous.ai ||
      p.aiUnlimited !== previous.aiUnlimited ||
      p.analysisBinding !== previous.analysisBinding ||
      p.dailyCents !== previous.dailyCents)
  ) {
    delete state.readings.tools.next;
  }
  const fields = {
    mode: p.mode,
    preferences: p,
    revision: edit.revision + 1,
    generation: crypto.randomUUID(),
    updatedAt: now,
    enabledAt: reset || !prior ? now : prior.enabledAt,
    checkpoints: state,
    nextCheck: p.mode === "off" ? null : p.pauseUntil ? new Date(p.pauseUntil) : now,
  };
  const [profile] = prior
    ? await tx.update(profiles).set(fields).where(forPerson(profiles, who)).returning()
    : await tx
        .insert(profiles)
        .values({ ...owner(who), ...fields })
        .returning();
  if (!profile) throw Error("profile");
  if (prior) await reconcile(tx, prior, p, now, edit.resume);
  await record(tx, profile, now, p.mode === "off" ? "disabled" : eligible(p, now) ? "revised" : "paused");
  await requestCheck(tx, profile, now);
  return profile;
}
export async function saveInitiatives(
  deps: InitiativeDeps,
  orgId: string,
  userId: string,
  input: InitiativeEdit | "stop",
  earlierClient = false,
) {
  const who = await requireOwner(deps.db, deps.selection, orgId, userId);
  const result = await deps.db.transaction(async (tx) => {
    await lockOwner(tx, deps.selection, who);
    const prior = await readProfile(tx, who, true);
    const edit =
      input === "stop"
        ? {
            revision: prior?.revision ?? 0,
            preferences: { ...(prior ? policyOf(prior) : await defaults(tx, orgId, userId)), mode: "off" as const },
          }
        : initiativeEditSchema.parse(input);
    if (earlierClient && input !== "stop") {
      const p = prior ? policyOf(prior) : initialPreferences();
      edit.preferences.sources.tools = p.sources.tools;
      edit.preferences.sources.agents = p.sources.agents;
      edit.preferences.currentMemory = p.currentMemory;
    }
    return save(tx, who, prior, edit, clock(deps));
  });
  await changed(deps, who);
  return result.revision;
}
export async function confirmZone(tx: Database, profile: Profile, device: string, zone: string, now: Date) {
  const preferences = policyOf(profile);
  if (!preferences.followDevice || preferences.device !== device || !eligible(preferences, now))
    throw new ConflictError("This device does not control the time zone.");
  if (preferences.zone === zone) {
    const state = stateOf(profile);
    state.deviceSeenAt = now.toISOString();
    await tx.update(profiles).set({ checkpoints: state }).where(forPerson(profiles, profile));
    return;
  }
  preferences.zone = zone;
  await save(tx, profile, profile, { preferences, revision: profile.revision }, now);
}
