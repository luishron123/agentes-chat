import { and, type Database, type Executor, eq, isNull, schema } from "@agenteschat/db";
import { initialPreferences, preferencesSchema } from "@agenteschat/extensions/proactivity";
import { personAgentDmKey } from "../dms";
import { NotFoundError, ValidationError } from "../errors";
import { can, getMembership } from "../organizations";
import { RIGHT_HAND } from "../right-hand";
import { lodiFor } from "../right-hand-proactive";
import { workRefusal } from "../standing";
import type { Person, Policy, Profile } from "./policy";

const {
  initiativeProfiles: profiles,
  channels,
  channelMembers,
  channelReads,
  organizationSettings,
  agents,
  organizationMembers,
} = schema;

export type Switch = string | undefined;
export function selected(value: Switch, orgId: string, userId: string) {
  return !!value && value === `${orgId}:${userId}`;
}

export function forPerson(
  t:
    | Pick<typeof profiles, "orgId" | "userId" | "agentId">
    | typeof schema.initiativeItems
    | typeof schema.initiativeDecisions,
  who: Person,
) {
  return and(eq(t.orgId, who.orgId), eq(t.userId, who.userId), eq(t.agentId, who.agentId));
}

/** Never trust a requested agent, workspace mode alone, or the display name. Resolve the current built-in. */
export async function resolveOwner(
  db: Database,
  selection: Switch,
  orgId: string,
  userId: string,
): Promise<Person | null> {
  if (!selected(selection, orgId, userId)) return null;
  const member = await getMembership(db, userId, orgId, { fresh: true });
  if (!member || !can(member, "read") || !can(member, "post") || workRefusal(member.standing)) return null;
  const [config] = await db
    .select({ mode: organizationSettings.mode })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  if (config?.mode !== "personal") return null;
  const agent = await lodiFor(db, orgId, userId);
  return agent && !agent.deletedAt && !agent.archivedAt && !agent.operatorHoldAt
    ? { orgId, userId, agentId: agent.id }
    : null;
}

export async function requireOwner(db: Database, selection: Switch, orgId: string, userId: string) {
  const owner = await resolveOwner(db, selection, orgId, userId);
  if (!owner) throw new NotFoundError();
  return owner;
}

export async function readProfile(db: Executor, who: Person, lock = false) {
  const q = db.select().from(profiles).where(forPerson(profiles, who));
  return (await (lock ? q.for("update") : q))[0];
}

export function policyOf(profile: Profile): Policy {
  const result = preferencesSchema.safeParse(profile.preferences);
  if (!result.success || result.data.mode !== profile.mode) return initialPreferences();
  return result.data;
}

/** Take membership first on every mutating path, including a legacy stop. Avoid cached membership reads. */
export async function lockOwner(tx: Database, selection: Switch, who: Person) {
  const { orgId, userId, agentId } = who;
  const [member] = await tx
    .select({ id: organizationMembers.userId })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)))
    .for("update");
  if (!member) throw new NotFoundError();
  const [personal] = await tx
    .select({ mode: organizationSettings.mode })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId))
    .for("share");
  if (personal?.mode !== "personal") throw new NotFoundError();
  const [builtIn] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, orgId),
        eq(agents.id, agentId),
        eq(agents.builtin, RIGHT_HAND),
        isNull(agents.deletedAt),
        isNull(agents.archivedAt),
        isNull(agents.operatorHoldAt),
      ),
    )
    .for("share");
  if (!builtIn || (await requireOwner(tx, selection, orgId, userId)).agentId !== agentId) throw new NotFoundError();
}

/** Only an existing main DM. Never call openPersonAgentDm here: it can unarchive or create a destination. */
export async function privateRoom(db: Executor, who: Person, lock = false) {
  const { orgId, userId, agentId } = who;
  const q = db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.orgId, orgId),
        eq(channels.kind, "dm"),
        eq(channels.visibility, "private"),
        eq(channels.dmKey, personAgentDmKey(userId, agentId)),
        isNull(channels.conversationId),
        isNull(channels.conversationTrashedAt),
        isNull(channels.archivedAt),
        isNull(channels.deletedAt),
      ),
    );
  const [room] = await (lock ? q.for("update") : q);
  if (!room) return null;
  const membersQuery = db
    .select({ p: channelMembers.userId, a: channelMembers.agentId })
    .from(channelMembers)
    .where(and(eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, room.id)));
  const members = await (lock ? membersQuery.for("share") : membersQuery);
  if (members.length !== 2 || !members.some((m) => m.p === userId) || !members.some((m) => m.a === agentId))
    return null;
  const readQuery = db
    .select({ muted: channelReads.muted })
    .from(channelReads)
    .where(and(eq(channelReads.orgId, orgId), eq(channelReads.channelId, room.id), eq(channelReads.userId, userId)));
  const [read] = await (lock ? readQuery.for("share") : readQuery);
  return { id: room.id, muted: read?.muted === true };
}

export function validDate(iso: string, now: Date) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at) || at <= now.getTime()) throw new ValidationError("Choose a future date");
  return at;
}
