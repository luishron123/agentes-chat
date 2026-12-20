import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, type Executor, eq, gt, gte, isNotNull, or, schema, sql } from "@agenteschat/db";
import type { Reason, Source } from "@agenteschat/extensions/proactivity";
import type { ModelGateway } from "../gateway";
import { forPerson, lockOwner, policyOf, readProfile, resolveOwner, type Switch } from "./access";
import type { ExternalDeps } from "./external";
import { day, eligible, hour, owner, type Person, type Profile } from "./policy";
import { type State, stateOf } from "./state";

const { initiativeDecisions: decisions, initiativeProfiles: profiles } = schema;
export interface InitiativeDeps extends ExternalDeps {
  db: Database;
  selection: Switch;
  pubsub?: PubSub;
  gateway?: Pick<ModelGateway, "stream">;
  now?: () => Date;
}
export type Claim = { profile: Profile; lease: string };
export const clock = (deps: InitiativeDeps) => deps.now?.() ?? new Date();
export function context(db: Database, profile: Profile, now: Date, state = stateOf(profile)) {
  return {
    db,
    ...owner(profile),
    now,
    p: policyOf(profile),
    enabledAt: profile.enabledAt,
    starts: Object.fromEntries(Object.entries(state.readings).map(([s, c]) => [s, c.start])) as Partial<
      Record<Source, string>
    >,
  };
}
export const history = (db: Executor, who: Person, now: Date, intervalHours = 0) =>
  db
    .select()
    .from(decisions)
    .where(
      and(
        forPerson(decisions, who),
        or(isNotNull(decisions.effect), gt(decisions.costNanoUsd, 0)),
        gte(decisions.createdAt, new Date(+now - Math.max(32 * day, intervalHours * hour))),
      ),
    )
    .orderBy(desc(decisions.createdAt));
export async function record(
  db: Executor,
  profile: Profile,
  at: Date,
  reason: Reason,
  topic = "",
  category = "",
  extra: { effect?: string; messageId?: string; costNanoUsd?: number; secondsLeft?: number } = {},
) {
  const [r] = await db
    .insert(decisions)
    .values({
      ...owner(profile),
      topic,
      category,
      revision: profile.revision,
      reason,
      zone: policyOf(profile).zone,
      simulated: profile.mode === "observe",
      createdAt: at,
      ...extra,
    })
    .onConflictDoNothing()
    .returning();
  return r;
}
export async function validClaim(db: Database, deps: InitiativeDeps, claim: Claim, lock = false) {
  const who = claim.profile;
  if (lock) await lockOwner(db, deps.selection, who);
  else if ((await resolveOwner(db, deps.selection, who.orgId, who.userId))?.agentId !== who.agentId) return null;
  const live = await readProfile(db, who, lock),
    now = clock(deps);
  if (!live || who.generation !== live.generation || who.revision !== live.revision || !eligible(policyOf(live), now))
    return null;
  const state = stateOf(live);
  if (state.lease !== claim.lease || (state.leasedUntil ?? 0) <= +now) return null;
  return { profile: live, state, now };
}
export async function storeState(db: Executor, profile: Profile, checkpoints: State, nextCheck?: Date | null) {
  await db
    .update(profiles)
    .set({ checkpoints, nextCheck })
    .where(
      and(
        forPerson(profiles, profile),
        eq(profiles.generation, profile.generation),
        eq(profiles.revision, profile.revision),
      ),
    );
}
export async function invalidate(db: Executor, p: Profile, now: Date, checkpoints?: State) {
  const state = checkpoints ?? stateOf(p);
  delete state.lease;
  delete state.leasedUntil;
  await db
    .update(profiles)
    .set({
      generation: crypto.randomUUID(),
      checkpoints: state,
      nextCheck: p.mode === "off" ? null : now,
      updatedAt: now,
      revision: sql`${profiles.revision}+1`,
    })
    .where(forPerson(profiles, p));
}
