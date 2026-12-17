import { and, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import type { ModuleReport, ModuleState } from "@agenteschat/extensions";
import { machineOnline } from "./machines";
import { can, requirePermission } from "./organizations";

type Settings = { agy?: boolean; grok?: boolean } | null;
type RunnerReport = Pick<ModuleReport, "agy" | "grok">;

/** Configuration reported in the most recent hello, never a claim that a particular CLI is installed or running. */
export function reportedDrivers(online: Settings[], hasRunners: boolean): RunnerReport {
  const report = (key: keyof RunnerReport): ModuleState => {
    if (!online.length) return hasRunners ? "offline" : "unknown";
    const values = online.map((driver) => driver?.[key]);
    if (values.includes(true) && values.includes(false)) return "mixed";
    if (values.some((v) => typeof v !== "boolean")) return "unknown";
    return values[0] ? "configured" : "disabled";
  };
  return { agy: report("agy"), grok: report("grok") };
}

/** Aggregate only the caller's computers, or all computers here for an administrator. No names, paths or keys. */
export async function extensionDrivers(db: Database, userId: string, orgId: string): Promise<RunnerReport> {
  const member = await requirePermission(db, userId, orgId, "read");
  const { machines } = schema;
  const rows = await db
    .select({
      online: machines.online,
      lastSeenAt: machines.lastSeenAt,
      deletedAt: machines.deletedAt,
      acp: sql<Settings>`${machines.executors} #> '{copies,acp}'`,
    })
    .from(machines)
    .where(
      and(
        eq(machines.orgId, orgId),
        isNull(machines.deletedAt),
        can(member, "configure") ? undefined : eq(machines.pairedByUserId, userId),
      ),
    );
  return reportedDrivers(
    rows.filter((row) => machineOnline(row)).map((row) => row.acp),
    rows.length > 0,
  );
}
