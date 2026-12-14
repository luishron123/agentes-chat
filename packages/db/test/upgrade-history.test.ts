import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { drizzle } from "drizzle-orm/pglite";
import { migrateInSteps, migrationsFolder } from "../src/client";
import { checkMigrations, knownMigrations } from "../src/migration-guard";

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
    await migrateInSteps(db, migrationsFolder);
    await migrateInSteps(db, migrationsFolder);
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
