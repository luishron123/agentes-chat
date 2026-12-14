import type { Platform } from "@agenteschat/client/lib/machines";

// The router checks the parameter on startup. Keep the illustrated guide and its styles on the download page.
/** The systems as the `/download` page's address names them (`?system=`). */
export type InstallSystem = Platform;
export const INSTALL_SYSTEMS: InstallSystem[] = ["mac", "windows", "linux"];

export function systemOfParam(value: unknown): InstallSystem | undefined {
  return INSTALL_SYSTEMS.find((s) => s === value);
}
