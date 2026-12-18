import { z } from "zod";
import {
  BUILTIN_IDS,
  EXTENSION_API,
  type ExtensionEdit,
  type ExtensionShelf,
  MAX_ACTIONS,
  MAX_PACK_BYTES,
  MAX_PACKS,
  type ShortcutPack,
} from "./index";

const builtin = z.enum(BUILTIN_IDS);
const identifier = z
  .string()
  .max(48)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
const packId = identifier.refine((id) => !builtin.safeParse(id).success && !id.startsWith("builtin-"));
const stable = z
  .string()
  .max(23)
  .regex(/^(?:0|[1-9][0-9]{0,6})(?:\.(?:0|[1-9][0-9]{0,6})){2}$/);
// No control sequences, bidi overrides, hidden instructions or unpaired surrogates. Text may have normal newlines.
const readable = (text: string) => !/[\p{Cc}\p{Cs}\p{Bidi_Control}\u200b\ufeff]/u.test(text);
const title = z.string().trim().min(1).max(64).refine(readable);
const action = z.strictObject({
  id: identifier,
  label: title,
  text: z
    .string()
    .transform((value) => value.replaceAll("\r\n", "\n").trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(2000)
        .refine((value) => readable(value.replaceAll("\n", "")) && !value.startsWith("/")),
    ),
});

function unique(ids: string[]) {
  return new Set(ids).size === ids.length;
}

const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;

/** Closed data format. No markup evaluation, scripts, permissions, endpoints, hooks or manifests from a URL. */
export const packSchema = z
  .strictObject({
    schemaVersion: z.literal(EXTENSION_API),
    id: packId,
    name: title,
    version: stable,
    actions: z.array(action).min(1).max(MAX_ACTIONS),
  })
  .refine((pack) => unique(pack.actions.map(({ id }) => id)))
  .refine((pack) => byteLength(JSON.stringify(pack)) <= MAX_PACK_BYTES);

const revision = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const pluginState = z.enum(["enabled", "disabled", "removed"]);
export const extensionPrefsSchema = z.object({
  revision,
  builtins: z.partialRecord(builtin, pluginState),
  shortcuts: z.boolean(),
});
const installed = z
  .strictObject({
    current: packSchema,
    previous: packSchema.optional(),
    enabled: z.boolean(),
  })
  .refine(
    ({ current, previous }) =>
      !previous || (current.id === previous.id && newerVersion(current.version, previous.version)),
  );

export const shelfSchema = z
  .strictObject({
    api: z.literal(EXTENSION_API),
    revision,
    builtins: z.partialRecord(builtin, pluginState),
    packs: z.array(installed).max(MAX_PACKS),
  })
  .refine((shelf) => unique(shelf.packs.map(({ current }) => current.id)));

export const editSchema = z.strictObject({
  expectedRevision: revision,
  command: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("builtin"), id: builtin, state: pluginState }),
    z.strictObject({ kind: z.literal("install"), pack: packSchema }),
    z.strictObject({ kind: z.literal("update"), pack: packSchema }),
    z.strictObject({ kind: z.literal("toggle"), id: packId, enabled: z.boolean() }),
    z.strictObject({ kind: z.literal("remove"), id: packId }),
    z.strictObject({ kind: z.literal("rollback"), id: packId }),
  ]),
});

export function readPack(text: string): ShortcutPack | null {
  if (byteLength(text) > MAX_PACK_BYTES) return null;
  try {
    return packSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

/** Distinguish "new member" from "newer app wrote a format we cannot edit". Never overwrite the latter. */
export function readShelf(stored: unknown): ExtensionShelf | null {
  if (stored === undefined) return { api: EXTENSION_API, revision: 0, builtins: {}, packs: [] };
  return shelfSchema.safeParse(stored).data ?? null;
}

export function newerVersion(candidate: string, installed: string) {
  if (!stable.safeParse(candidate).success || !stable.safeParse(installed).success) return false;
  const a = candidate.split(".").map(Number);
  const b = installed.split(".").map(Number);
  for (const [i, n] of a.entries()) {
    if (n !== b[i]) return n > (b[i] ?? 0);
  }
  return false;
}

type Transition = { next: ExtensionShelf } | { error: "stale" | "invalid" | "limit" | "version" };

/** Check the same transitions in the preview and on the server, under the membership lock. */
export function applyEdit(shelf: ExtensionShelf, edit: ExtensionEdit): Transition {
  if (shelf.revision !== edit.expectedRevision) return { error: "stale" };
  if (shelf.revision === Number.MAX_SAFE_INTEGER) return { error: "invalid" };
  const { command } = edit;
  const next = { ...shelf, revision: shelf.revision + 1, packs: [...shelf.packs] };
  if (command.kind === "builtin") {
    next.builtins = { ...shelf.builtins, [command.id]: command.state };
    return { next };
  }
  const id = "pack" in command ? command.pack.id : command.id;
  const index = shelf.packs.findIndex(({ current }) => current.id === id);
  const entry = shelf.packs[index];
  if (command.kind === "install") {
    if (entry) return { error: "invalid" };
    if (shelf.packs.length >= MAX_PACKS) return { error: "limit" };
    next.packs.push({ current: command.pack, enabled: true });
    return { next };
  }
  if (!entry) return { error: "invalid" };
  switch (command.kind) {
    case "toggle":
      next.packs[index] = { ...entry, enabled: command.enabled };
      break;
    case "remove":
      next.packs.splice(index, 1);
      break;
    case "update":
      if (!newerVersion(command.pack.version, entry.current.version)) return { error: "version" };
      next.packs[index] = { enabled: entry.enabled, current: command.pack, previous: entry.current };
      break;
    case "rollback":
      if (!entry.previous) return { error: "invalid" };
      next.packs[index] = { enabled: entry.enabled, current: entry.previous };
      break;
  }
  return { next };
}

/** These shapes may cross the web boundary. There is no read operation for a credential. */
export const browserProxySchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  scheme: z.enum(["http", "https", "socks5"]),
  hasAuth: z.boolean(),
  uses: z.int().nonnegative(),
});
export const browserProxyEditSchema = z.strictObject({
  kind: z.enum(["agent", "profile"]),
  id: z.uuid(),
  machineId: z.uuid().nullable(),
  proxyId: z.uuid().nullable(),
  revision: z.uuid().nullable(),
});
export const browserProxyPanelSchema = z.strictObject({
  proxies: z.array(browserProxySchema),
  targets: z.array(
    browserProxyEditSchema.extend({
      name: z.string(),
      machineName: z.string().nullable(),
      supported: z.boolean(),
      moved: z.boolean(),
      defaultProfileId: z.uuid().nullable(),
    }),
  ),
});
