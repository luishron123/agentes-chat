import { and, type Executor, eq, schema, sql } from "@agenteschat/db";

const profiles = schema.initiativeProfiles;

/** The legacy "stop everything" cannot restore the feature on a subsequent partial save. */
export async function stopInitiatives(db: Executor, orgId: string, userId: string) {
  await db
    .update(profiles)
    .set({
      mode: "off",
      nextCheck: null,
      generation: crypto.randomUUID(),
      revision: sql`${profiles.revision}+1`,
      preferences: sql`jsonb_set(${profiles.preferences}, '{mode}', '"off"')`,
      checkpoints: {},
      updatedAt: new Date(),
    })
    .where(and(eq(profiles.orgId, orgId), eq(profiles.userId, userId)));
}
