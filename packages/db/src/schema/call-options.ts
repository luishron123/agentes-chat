import { foreignKey, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { calls } from "./calls";
import { artifacts } from "./storage";
import { organizations } from "./tenancy";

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
