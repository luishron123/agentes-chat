import { AcpPool } from "./acp-pool";
import type { McpTaskInfo } from "./mcp";

/** Operator settings. Report them independently of CLI availability, credentials and current work. */
export function acpSettings(env: Readonly<Record<string, string | undefined>> = process.env) {
  return { agy: env.AGENTES_AGY_ACP !== "0", grok: env.AGENTES_GROK_ACP !== "0" };
}

/** One decision for turn dispatch and steering. Restricted chat and an external Grok bridge keep command mode. */
export function usePersistentDriver(kind: "agy" | "grok", chat: unknown, bridge?: string) {
  return !chat && (kind !== "grok" || !bridge) && acpSettings()[kind];
}

/** Both the daemon and its per-user worker use the same lifecycle. A new binary never kills a busy driver. */
export function startAcpDrivers(runs: Map<string, McpTaskInfo>) {
  const settings = acpSettings();
  const pool = settings.agy || settings.grok ? new AcpPool(runs) : undefined;
  return {
    settings,
    pool,
    /** The copy of a CLI to run changed: idle sessions close now, busy ones once their turn ends. */
    binaryChanged() {
      pool?.retire("antigravity");
      pool?.retire("grok");
    },
    close() {
      pool?.close();
    },
  };
}
