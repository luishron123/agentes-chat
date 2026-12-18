/** Small enough for the chat hot path. Validation and file parsing live in /schema. */
import type { z } from "zod";
import type {
  browserProxyEditSchema,
  browserProxyPanelSchema,
  browserProxySchema,
  editSchema,
  packSchema,
  shelfSchema,
} from "./schema";

export const EXTENSION_API = 1;
export const MAX_PACK_BYTES = 8192;
export const MAX_PACKS = 4;
export const MAX_ACTIONS = 8;

export const BUILTIN_IDS = ["conversations", "replies", "side-files", "video-covers"] as const;
export type BuiltinId = (typeof BUILTIN_IDS)[number];
export type PluginState = "enabled" | "disabled" | "removed";

/** These are contracts with the *view*. No slot grants access to an object, changes delivery or runs code. */
const slots = {
  "chat.newConversation": "conversations",
  "sidebar.conversations": "conversations",
  "message.threadActions": "replies",
  "composer.threadCommand": "replies",
  "files.openBeside": "side-files",
  "drive.videoCover": "video-covers",
} as const satisfies Record<string, BuiltinId>;
export type PluginSlot = keyof typeof slots;
export const BUILTINS = BUILTIN_IDS.map((id) => ({
  id,
  kind: "plugin" as const,
  source: "bundled" as const,
  version: "1.0.0",
  api: EXTENSION_API,
  scope: "member" as const,
  initial: "enabled" as const,
  slots: (Object.keys(slots) as PluginSlot[]).filter((key) => slots[key] === id),
}));

/** Admin-managed plugins have a separate control path. A member's shelf can never bypass a workspace setting. */
export const BROWSER_PROXIES = {
  id: "browser-proxies",
  kind: "plugin",
  scope: "workspace",
  source: "bundled",
  api: EXTENSION_API,
  version: "1.0.0",
  slots: ["extensions.manage", "agent.browser", "browser.profile", "computer.proxy"],
} as const;
export type BrowserProxy = z.infer<typeof browserProxySchema>;
export type BrowserProxyPanel = z.infer<typeof browserProxyPanelSchema>;
export type BrowserProxyEdit = z.infer<typeof browserProxyEditSchema>;

export type ShortcutPack = z.infer<typeof packSchema>;
export type ExtensionShelf = z.infer<typeof shelfSchema>;
export type ExtensionEdit = z.infer<typeof editSchema>;

/** Only this projection goes in /me and user events. Never publish the text or the backup copy. */
export interface ExtensionPrefs {
  revision: number;
  builtins: Partial<Record<BuiltinId, PluginState>>;
  shortcuts: boolean;
}

export function extensionPrefs(shelf: ExtensionShelf): ExtensionPrefs {
  return {
    revision: shelf.revision,
    builtins: shelf.builtins,
    shortcuts: shelf.packs.some((pack) => pack.enabled),
  };
}

export function pluginState(prefs: Pick<ExtensionPrefs, "builtins"> | undefined, id: BuiltinId): PluginState {
  return prefs?.builtins?.[id] ?? "enabled";
}

export function slotEnabled(prefs: ExtensionPrefs | undefined, slot: PluginSlot) {
  return pluginState(prefs, slots[slot]) === "enabled";
}

export const MODULES = [
  { id: "agy", scope: "runner" },
  { id: "grok", scope: "runner" },
  { id: "cli", scope: "server" },
  { id: "speech", scope: "server" },
  { id: "meetings", scope: "workspace" },
] as const;
export type ModuleId = (typeof MODULES)[number]["id"];
export const MODULE_STATES = [
  "configured",
  "available",
  "disabled",
  "unknown",
  "offline",
  "mixed",
  "installing",
  "failed",
] as const;
export type ModuleState = (typeof MODULE_STATES)[number];
export type ModuleReport = Record<ModuleId, ModuleState> & {
  /** When present, the primary driver states are the server's. Connected devices report separately. */
  computers?: Record<"agy" | "grok", ModuleState>;
};
