import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { drizzle } from "drizzle-orm/pglite";
import { migrateInSteps, migrationsFolder } from "../src/client";
import { checkMigrations, knownMigrations } from "../src/migration-guard";

test("the latest schema snapshot keeps the private conversation columns, index and checks", () => {
  // Generating the next migration compares against this snapshot, even when all applied SQL is intact.
  const latest = knownMigrations(migrationsFolder).at(-1)?.tag.split("_")[0];
  const snapshot = JSON.parse(readFileSync(`${migrationsFolder}/meta/${latest}_snapshot.json`, "utf8"));
  expect(snapshot.tables["public.channels"]).toMatchObject({
    columns: {
      conversation_id: { type: "uuid" },
      conversation_trashed_at: { type: "timestamp with time zone" },
      conversation_revision: { type: "integer", notNull: true, default: 0 },
    },
    indexes: { conversation_rooms: { columns: [{ expression: "org_id" }, { expression: "conversation_id" }] } },
    checkConstraints: {
      conversation_private: { name: "conversation_private" },
      conversation_trash: { name: "conversation_trash" },
    },
  });
});

test("an installation with cost estimates and threaded hand-offs keeps its history and rollback columns", async () => {
  const known = knownMigrations(migrationsFolder);
  const checkpoint = known.findIndex((m) => m.tag === "0421_handed_thread_works") + 1;
  expect(checkpoint).toBe(417);
  const applied = known.slice(0, checkpoint).map(({ hash, when }) => ({ hash, createdAt: when }));
  expect(applied.slice(-2)).toEqual([
    { hash: "ab1f341ba3e8c88b635b064a39e6cae89e1be315076551f4c2f27f684cd71dcb", createdAt: 1796905002115 },
    { hash: "951d491b06f4db434333f7845cecd63715b5fb926d0b525c5a7b0bae890a19a6", createdAt: 1797157110026 },
  ]);
  expect(checkMigrations(applied, known)).toBeNull();
  for (const { hash } of applied.slice(-2)) expect(known.filter((m) => m.hash === hash)).toHaveLength(1);
  const pg = new PGlite({ extensions: { vector } });
  try {
    const db = drizzle(pg);
    await migrateInSteps(db, migrationsFolder, checkpoint);
    await pg.exec(
      "INSERT INTO organizations (name) VALUES ('Studio'); INSERT INTO channels (org_id, name) SELECT id, 'team' FROM organizations WHERE name = 'Studio'",
    );
    // An existing installation has already used 0456 for named conversations. The call update
    // must follow it without changing either SQL file's digest or running one twice.
    const named = known.findIndex((m) => m.tag === "0456_named_agent_conversations");
    expect(known[named]).toMatchObject({
      hash: "3d2e06114459c417bbaa694aff5ddd1f56247dca69f8d748d6058bf9714995f7",
      when: 1797417889548,
    });
    expect(known[named + 1]).toMatchObject({
      hash: "6c20318a83f1c962c93847c5476ff7d5cb589c5690290a4399413d6992ff60e1",
      when: 1797430847821,
    });
    await migrateInSteps(db, migrationsFolder, named + 1);
    await pg.exec(`
      insert into channels (org_id, name, visibility, kind, conversation_id, conversation_revision)
      select id, 'draft', 'private', 'dm', gen_random_uuid(), 3 from organizations where name = 'Studio';
      update channels set conversation_id=id, archived_at=now(), conversation_trashed_at=now() where name='draft'
    `);
    await migrateInSteps(db, migrationsFolder);
    await migrateInSteps(db, migrationsFolder);
    expect(
      (
        await pg.query(`select conversation_revision from channels where name='draft' and id=conversation_id
        and archived_at is not null and conversation_trashed_at is not null`)
      ).rows,
    ).toEqual([{ conversation_revision: 3 }]);
    await pg.exec(`
      select mic_on, camera_on, screen_on from call_participants;
      select stage_agent_id, stage_file_id from calls;
      select captions, state from call_recordings;
      select camera_scene from agents;
      select retired_at from oauth_clients;
      select approve_always_off from approvals;
      select dropped from routing_decisions
    `);
    const history = await pg.query<{ hash: string; createdAt: number }>(
      'select hash, created_at::float8 as "createdAt" from drizzle.__drizzle_migrations order by created_at, id',
    );
    expect(history.rows.slice(0, checkpoint)).toEqual(applied);
    expect(history.rows).toHaveLength(known.length);
    expect(checkMigrations(history.rows, known)).toBeNull();
    // The old server selects the complete row even for a single item.
    expect((await pg.query("select category_id from channels where name='team'")).rows).toEqual([
      { category_id: null },
    ]);
    await pg.exec(
      "select spill_others from machines; select assignee_id, assignee_type from issues; select role from organization_invite_links",
    );
    await pg.exec(
      "select cost_estimated from usage_records; select link from context_items; select progress_note from agent_works; select progress_note from missions",
    );
  } finally {
    await pg.close();
  }
}, 180_000);
