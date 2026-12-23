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
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { browserProfiles } from "./browser";
import { calls } from "./calls";
import { artifacts } from "./storage";
import { organizationMembers, organizations } from "./tenancy";

// Storage only: tables of features this fork retired. Nothing reads or writes them now. The definitions stay so that
// schema generation, workspace reset and membership removal keep the historical data boundary.

// Personal checks (migration 0483 stopped their schedules).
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

// Per-browser proxies (migration 0469).
/** Named browser-only routes. An entry owns a sealed URL and is never the workspace's default proxy. */
export const browserProxies = pgTable(
  "browser_proxies",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text().notNull(),
    scheme: text({ enum: ["http", "https", "socks5"] }).notNull(),
    hasAuth: boolean().notNull(),
    secretCiphertext: text().notNull(),
    wrappedDataKey: text().notNull(),
    kekId: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.orgId, t.id), uniqueIndex("browser_proxies_name").on(t.orgId, sql`lower(${t.name})`)],
);

/** One browser, one decision. Its id is the revision a second editor must still see when they save. */
export const browserProxyBindings = pgTable(
  "browser_proxy_bindings",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    proxyId: uuid().notNull(),
    agentId: uuid(),
    profileId: uuid(),
    // A pin, intentionally retained on machine removal. Moving the agent must neither copy a password nor go direct.
    pinnedMachineId: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.proxyId], foreignColumns: [browserProxies.orgId, browserProxies.id] }),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    foreignKey({
      columns: [t.orgId, t.profileId],
      foreignColumns: [browserProfiles.orgId, browserProfiles.id],
    }).onDelete("cascade"),
    check("browser_proxy_bindings_one_target", sql`(${t.agentId} is null) <> (${t.profileId} is null)`),
    uniqueIndex("browser_proxy_bindings_agent").on(t.agentId),
    uniqueIndex("browser_proxy_bindings_profile").on(t.profileId),
    index().on(t.orgId, t.proxyId),
  ],
);

// Call audio options and saved call copies (migration 0470).
/** Encrypted as one document per workspace. Absence means the original call pipeline. */
export const callAudioSettings = pgTable("call_audio_settings", {
  orgId: uuid()
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  revision: uuid().notNull(),
  ciphertext: text().notNull(),
  wrappedDataKey: text().notNull(),
  kekId: text().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedBy: text().references(() => users.id, { onDelete: "set null" }),
});

/** Explicit requests to keep a personal copy. The file and its receipt commit together. */
export const callSaves = pgTable(
  "call_saves",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid().notNull(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    artifactId: uuid().references(() => artifacts.id, { onDelete: "cascade" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    failedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.callId], foreignColumns: [calls.orgId, calls.id] }).onDelete("cascade"),
    unique().on(t.callId, t.userId),
    index().on(t.artifactId),
  ],
);
