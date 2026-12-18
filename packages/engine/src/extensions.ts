import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import { applyEdit, editSchema, readShelf } from "@agenteschat/extensions/schema";
import { chatPrefsOf } from "./chat-prefs";
import { ConflictError, ForbiddenError, ValidationError } from "./errors";
import { publishUserEvent } from "./events";
import { requirePermission } from "./organizations";

const { organizationMembers: members } = schema;
const mine = (orgId: string, userId: string) => and(eq(members.orgId, orgId), eq(members.userId, userId));

function shelfOf(row: { chatPrefs: Record<string, unknown> } | undefined) {
  if (!row) throw new ForbiddenError();
  const shelf = readShelf(row.chatPrefs.extensionShelf);
  if (!shelf) throw new ConflictError("This extension format requires a different app version");
  return shelf;
}

/** Load the text and rollback copy only on an explicit request by their owner. */
export async function getExtensions(db: Database, userId: string, orgId: string) {
  await requirePermission(db, userId, orgId, "read");
  const [row] = await db.select({ chatPrefs: members.chatPrefs }).from(members).where(mine(orgId, userId));
  return shelfOf(row);
}

export async function editExtensions(db: Database, userId: string, orgId: string, input: unknown, pubsub?: PubSub) {
  await requirePermission(db, userId, orgId, "read");
  const edit = editSchema.safeParse(input);
  if (!edit.success) throw new ValidationError("Invalid extension change");
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ chatPrefs: members.chatPrefs })
      .from(members)
      .where(mine(orgId, userId))
      .for("update");
    const transition = applyEdit(shelfOf(row), edit.data);
    if ("error" in transition) {
      if (transition.error === "stale") throw new ConflictError("Reload the latest extensions before saving");
      throw new ValidationError("This extension change is not available");
    }
    const { next } = transition;
    const [updated] = await tx
      .update(members)
      .set({ chatPrefs: sql`jsonb_set(${members.chatPrefs}, '{extensionShelf}', ${JSON.stringify(next)}::jsonb)` })
      .where(mine(orgId, userId))
      .returning({ chatPrefs: members.chatPrefs });
    if (!updated) throw new ForbiddenError();
    return { next, chatPrefs: chatPrefsOf(updated.chatPrefs) };
  });
  await publishUserEvent(pubsub, orgId, userId, { type: "chat.prefs", chatPrefs: result.chatPrefs });
  return result.next;
}
