import { asc, type Executor, eq, schema } from "@agenteschat/db";
import { cameraSceneMeta, defaultCameraScenes, isCameraScene } from "@agenteschat/ui/camera/catalog";

const { agents } = schema;

/**
 * The room each agent's camera shows in calls: the one a person chose, else its default, which `defaultCameraScenes`
 * picks over every agent the workspace ever made (deleted ones keep their place, so nobody's room moves on its own).
 */
export async function cameraScenes(db: Executor, orgId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: agents.id, role: agents.role, chosen: agents.cameraScene })
    .from(agents)
    .where(eq(agents.orgId, orgId))
    .orderBy(asc(agents.createdAt), asc(agents.id));
  const defaults = defaultCameraScenes(rows);
  return new Map(rows.map((r, i) => [r.id, isCameraScene(r.chosen) ? r.chosen : (defaults[i] as string)]));
}

/** An agent's room with what it is told about it: its English name and one line of what the camera shows. */
export async function agentCamera(db: Executor, orgId: string, agentId: string) {
  const meta = cameraSceneMeta((await cameraScenes(db, orgId)).get(agentId));
  return meta ? { scene: meta.id, name: meta.name, line: meta.line } : null;
}
