import { type ApiClient, ApiError } from "@agenteschat/client";
import type { BrowserProxyPanel } from "@agenteschat/extensions";

/** A fake browser and shared profile. Never retain addresses, even in the test request log. */
export function fakeBrowserProxies(): NonNullable<ApiClient["browserProxies"]> {
  const base = {
    machineId: "computer",
    machineName: "Computer",
    supported: true,
    moved: false,
    revision: null,
    proxyId: null,
    defaultProfileId: null,
  };
  const state: BrowserProxyPanel = {
    proxies: [],
    targets: [
      { ...base, kind: "agent", id: "personal", name: "Ada", defaultProfileId: "team" },
      { ...base, kind: "profile", id: "team", name: "Team" },
    ],
  };
  let count = 0;
  return {
    async list() {
      return structuredClone(state);
    },
    async add(_, { name }) {
      if (state.proxies.some((p) => p.name === name)) throw new ApiError(409, "browser_proxy.duplicate", "Duplicate");
      const row = { id: `proxy-${++count}`, name, uses: 0, scheme: "https" as const, hasAuth: true };
      state.proxies.push(row);
      return structuredClone(row);
    },
    async assign(_, edit) {
      const t = state.targets.find((t) => t.id === edit.id && t.kind === edit.kind);
      if (!t || t.revision !== edit.revision) throw new ApiError(409, "browser_proxy.stale", "Stale");
      t.proxyId = edit.proxyId;
      t.revision = t.proxyId ? `revision-${++count}` : null;
      for (const p of state.proxies) p.uses = state.targets.filter((t) => t.proxyId === p.id).length;
    },
    async test() {
      return { ok: true, ip: "192.0.2.10", country: "DE" };
    },
    async remove(_, id) {
      if (state.targets.some((t) => t.proxyId === id)) throw new ApiError(409, "browser_proxy.used", "Assigned");
      state.proxies = state.proxies.filter((p) => p.id !== id);
    },
  };
}
