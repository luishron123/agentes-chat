import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { organizationMembers } from "./tenancy";

// Storage only. Migration 0483 retires these schedules. Keep the original definitions so future
// schema generation, workspace reset and membership removal preserve the historical data boundary.
const owner = () => ({
  orgId: uuid().notNull(),
  userId: text().notNull(),
  agentId: uuid().notNull(),
});
const instant = () => timestamp({ withTimezone: true });
const fields = () => jsonb().$type<Record<string, unknown>>().notNull().default({});

export const initiativeProfiles = pgTable(
  "initiative_profiles",
  {
    ...owner(),
    mode: text().$type<"off" | "observe" | "active">().notNull().default("off"),
    revision: integer().notNull().default(1),
    // A job queued before a preference change, a reset or leaving and rejoining never becomes valid again.
    generation: uuid().notNull().defaultRandom(),
    preferences: fields(),
    checkpoints: fields(),
    enabledAt: instant().notNull(),
    nextCheck: instant(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId, t.agentId] }),
    foreignKey({
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    check("initiative_mode", sql`${t.mode} in ('off','observe','active')`),
    index("initiative_due").on(t.orgId, t.nextCheck).where(sql`${t.nextCheck} is not null`),
  ],
);

export const initiativeItems = pgTable(
  "initiative_items",
  {
    ...owner(),
    id: uuid().primaryKey().defaultRandom(),
    source: text().notNull(),
    topic: text().notNull(),
    fingerprint: text().notNull(),
    state: text().$type<"proposed" | "watching" | "later" | "ready" | "done" | "muted">().notNull(),
    revision: integer().notNull().default(1),
    // Minimal source references and the private preparation. Muting/deletion discards this projection.
    detail: fields(),
    reviewAt: instant(),
    expiresAt: instant().notNull(),
    updatedAt: instant().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.userId, t.agentId],
      foreignColumns: [initiativeProfiles.orgId, initiativeProfiles.userId, initiativeProfiles.agentId],
    }).onDelete("cascade"),
    uniqueIndex("initiative_topic").on(t.orgId, t.userId, t.agentId, t.topic),
    index("initiative_review").on(t.orgId, t.userId, t.reviewAt),
    index("initiative_expiry").on(t.orgId, t.expiresAt),
  ],
);

export const initiativeDecisions = pgTable(
  "initiative_decisions",
  {
    ...owner(),
    id: uuid().primaryKey().defaultRandom(),
    topic: text().notNull(),
    category: text().notNull(),
    reason: text().notNull(),
    simulated: boolean().notNull(),
    zone: text().notNull(),
    // How much of the useful decision window was still open. No content or place in metrics.
    secondsLeft: integer(),
    revision: integer().notNull(),
    // Set only for an interruption. The same fact must not be posted twice, even across a restart.
    effect: text(),
    messageId: uuid(),
    costNanoUsd: bigint({ mode: "number" }).notNull().default(0),
    createdAt: instant().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.userId, t.agentId],
      foreignColumns: [initiativeProfiles.orgId, initiativeProfiles.userId, initiativeProfiles.agentId],
    }).onDelete("cascade"),
    uniqueIndex("initiative_effect")
      .on(t.orgId, t.userId, t.agentId, t.simulated, t.effect)
      .where(sql`${t.effect} is not null`),
    index("initiative_attention").on(t.orgId, t.userId, t.agentId, t.createdAt),
  ],
);
