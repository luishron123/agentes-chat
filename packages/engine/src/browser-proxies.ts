import { type BrowserProxyRoute, isBrowserProxyKey, type MachineRequest } from "@agenteschat/adapters/machine-protocol";
import { parseProxyUrl, proxyUrlOf } from "@agenteschat/adapters/proxy-dial";
import { and, asc, type Database, type Executor, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { type AgentProxyDeps, checkProxyUrl, testProxyAddress } from "./agent-proxies";
import { ownsOrManagesAgent, REACH_COLUMNS } from "./audience";
import { recordAudit } from "./audit";
import { openSecret, sealSecret } from "./crypto";
import { publishDevicesChanged } from "./devices";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publicHostAddress } from "./net-guard";
import { can, requirePermission } from "./organizations";

const {
  browserProxies: proxies,
  browserProxyBindings: bindings,
  agents,
  agentRuns,
  browserHandoffs,
  browserProfiles: profiles,
  machines,
} = schema;
type ProxyRecord = typeof proxies.$inferSelect;
type Machine = Pick<typeof machines.$inferSelect, "kind" | "executors" | "deletedAt" | "access">;
type Target = { kind: "agent" | "profile"; id: string };
type Scope = Pick<AgentProxyDeps, "db" | "keyWrappers" | "resolveHost" | "pubsub" | "exit">;
export interface BrowserProxyDeps extends Scope {
  hub?: {
    call(
      machineId: string,
      request: Extract<MachineRequest, { op: "browser.proxy.idle" }>,
      options: { timeoutMs: number },
    ): Promise<{ idle: boolean }>;
  };
}
type Edit = Target & { machineId: string | null; proxyId: string | null; revision: string | null };
const aad = (orgId: string, id: string) => `browser-proxy|${orgId}|${id}`;
const keyOf = (target: Target) => (target.kind === "profile" ? `profile:${target.id}` : target.id);
const targetOf = (key: string): Target =>
  key.startsWith("profile:") ? { kind: "profile", id: key.slice(8) } : { kind: "agent", id: key };
const atTarget = (orgId: string, t: Target) =>
  and(eq(bindings.orgId, orgId), t.kind === "agent" ? eq(bindings.agentId, t.id) : eq(bindings.profileId, t.id));
const safeFields = { id: proxies.id, name: proxies.name, scheme: proxies.scheme, hasAuth: proxies.hasAuth };
const machineFields = {
  id: machines.id,
  name: machines.name,
  kind: machines.kind,
  executors: machines.executors,
  deletedAt: machines.deletedAt,
  access: machines.access,
};
const agentFields = () => ({
  id: agents.id,
  name: agents.name,
  machineId: agents.machineId,
  defaultProfileId: agents.browserProfileId,
  archivedAt: agents.archivedAt,
  ...REACH_COLUMNS,
});
const liveAgent = (orgId: string) => and(eq(agents.orgId, orgId), isNull(agents.builtin), isNull(agents.deletedAt));
const liveProfile = (orgId: string) => and(eq(profiles.orgId, orgId), isNull(profiles.deletedAt));

function supported(m: Machine | undefined) {
  return (
    !!m &&
    !m.deletedAt &&
    m.kind !== "managed" &&
    m.executors.mode !== "system" &&
    m.executors.browser?.proxyRoutes === true &&
    m.executors.browser.available &&
    m.access?.tools.browser !== false
  );
}
async function manager(db: Database, actorId: string, orgId: string) {
  const membership = await requirePermission(db, actorId, orgId, "configure");
  if (!can(membership, "manage_connectors"))
    throw new ForbiddenError("Managing browser proxies requires connection access");
  return membership;
}
const open = (deps: Scope, row: ProxyRecord) =>
  openSecret(
    deps.keyWrappers,
    { ciphertext: row.secretCiphertext, wrappedDataKey: row.wrappedDataKey, kekId: row.kekId },
    aad(row.orgId, row.id),
  );

// The idle check and the runner's read serialize even for the first assignment, when there is no binding row.
// The runner marks Chrome 'starting' before asking. It cannot start with a stale default between check and commit.
const lock = (tx: Executor, orgId: string, key: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`browser-proxy:${orgId}:${key}`}))`);

export async function listBrowserProxies(db: Database, actorId: string, orgId: string) {
  const membership = await manager(db, actorId, orgId);
  const [library, choices, people, shared, computers] = await Promise.all([
    db.select(safeFields).from(proxies).where(eq(proxies.orgId, orgId)).orderBy(asc(proxies.name)),
    db.select().from(bindings).where(eq(bindings.orgId, orgId)),
    db.select(agentFields()).from(agents).where(liveAgent(orgId)).orderBy(asc(agents.name)),
    db
      .select({ id: profiles.id, name: profiles.name, machineId: profiles.machineId })
      .from(profiles)
      .where(liveProfile(orgId))
      .orderBy(asc(profiles.name)),
    db.select(machineFields).from(machines).where(eq(machines.orgId, orgId)),
  ]);
  const byMachine = new Map(computers.map((m) => [m.id, m]));
  const byKey = new Map(choices.map((b) => [b.agentId ?? `profile:${b.profileId}`, b]));
  const target = (
    kind: Target["kind"],
    r: { id: string; name: string; machineId: string | null },
    defaultProfileId: string | null,
  ) => {
    const choice = byKey.get(keyOf({ kind, id: r.id }));
    const machine = r.machineId ? byMachine.get(r.machineId) : undefined;
    return {
      kind,
      id: r.id,
      name: r.name,
      machineId: r.machineId,
      machineName: machine?.name ?? null,
      supported: supported(machine),
      moved: !!choice && choice.pinnedMachineId !== r.machineId,
      proxyId: choice?.proxyId ?? null,
      revision: choice?.id ?? null,
      defaultProfileId,
    };
  };
  const targets = [
    ...people
      .filter((a) => (!a.archivedAt || byKey.has(a.id)) && ownsOrManagesAgent(a, actorId, membership))
      .map((a) => target("agent", a, a.defaultProfileId)),
    ...shared.map((p) => target("profile", p, null)),
  ];
  // Removal drops bindings for deleted browsers. Match that policy without disclosing hidden agent names.
  // Count archived browsers too, even when the viewer cannot edit them.
  const usage = new Map<string, number>();
  const count = (key: string) => {
    const id = byKey.get(key)?.proxyId;
    if (id) usage.set(id, (usage.get(id) ?? 0) + 1);
  };
  for (const a of people) count(a.id);
  for (const p of shared) count(`profile:${p.id}`);
  return { proxies: library.map((p) => ({ ...p, uses: usage.get(p.id) ?? 0 })), targets };
}

export async function addBrowserProxy(
  deps: Scope,
  actorId: string,
  orgId: string,
  input: { name: string; url: string },
) {
  await manager(deps.db, actorId, orgId);
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name || name.length > 64 || /[:@/\\\p{Cc}\p{Cf}]/u.test(name))
    throw new ValidationError("Use a short name without an address or credentials", "browser_proxy.name");
  const proxy = await checkProxyUrl(input.url, deps.resolveHost);
  if (!(await publicHostAddress(proxy.host, deps.resolveHost, { internet: true })).ok)
    throw new ValidationError("Use a public proxy address", "proxy.invalid");
  const wrapper = deps.keyWrappers[0];
  if (!wrapper) throw new Error("No key wrapper");
  const id = crypto.randomUUID();
  const sealed = await sealSecret(wrapper, proxyUrlOf(proxy), aad(orgId, id));
  const row = await deps.db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(proxies)
      .values({
        orgId,
        id,
        name,
        scheme: proxy.scheme,
        hasAuth: !!proxy.username,
        secretCiphertext: sealed.ciphertext,
        wrappedDataKey: sealed.wrappedDataKey,
        kekId: sealed.kekId,
      })
      .onConflictDoNothing()
      .returning(safeFields);
    if (!saved) throw new ConflictError("This name is in use", "browser_proxy.duplicate");
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "browser_proxy.created",
      target: { type: "browser_proxy", id },
    });
    return saved;
  });
  await publishDevicesChanged(deps.pubsub, orgId);
  return { ...row, uses: 0 };
}

async function findProxy(tx: Executor, orgId: string, id: string, write = false) {
  const q = tx
    .select()
    .from(proxies)
    .where(and(eq(proxies.orgId, orgId), eq(proxies.id, id)));
  const [row] = await (write ? q.for("update") : q);
  if (!row) throw new NotFoundError("Browser proxy not found");
  return row;
}
export async function testBrowserProxy(deps: Scope, actorId: string, orgId: string, id: string) {
  await manager(deps.db, actorId, orgId);
  const row = await findProxy(deps.db, orgId, id);
  const raw = await open(deps, row).catch(() => null);
  if (!raw) throw new ConflictError("Recreate this browser proxy", "browser_proxy.unavailable");
  return testProxyAddress(deps, raw, true);
}
export async function removeBrowserProxy(deps: Scope, actorId: string, orgId: string, id: string) {
  await manager(deps.db, actorId, orgId);
  await deps.db.transaction(async (tx) => {
    await findProxy(tx, orgId, id, true);
    // Tombstoned owners can no longer use or edit their binding. Archived agents must keep it.
    const assigned = and(eq(bindings.orgId, orgId), eq(bindings.proxyId, id));
    await tx.delete(bindings).where(
      and(
        assigned,
        sql`(
      exists(select 1 from ${agents} a where a.id=${bindings.agentId} and a.deleted_at is not null)
      or exists(select 1 from ${profiles} p where p.id=${bindings.profileId} and p.deleted_at is not null))`,
      ),
    );
    const [used] = await tx.select({ id: bindings.id }).from(bindings).where(assigned).limit(1);
    if (used)
      throw new ConflictError(
        "Switch every browser using this proxy to another connection first",
        "browser_proxy.used",
      );
    await tx.delete(proxies).where(and(eq(proxies.id, id), eq(proxies.orgId, orgId)));
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "browser_proxy.removed",
      target: { type: "browser_proxy", id },
    });
  });
  await publishDevicesChanged(deps.pubsub, orgId);
}

const busy = () =>
  new ConflictError("Finish the task and close this browser before changing its connection", "browser_proxy.busy");
const incompatible = () =>
  new ConflictError("Connect a compatible computer with a browser", "browser_proxy.incompatible");
const stale = () => new ConflictError("Reload this browser's connection before editing", "browser_proxy.stale");

export async function setBrowserProxy(deps: BrowserProxyDeps, actorId: string, orgId: string, input: Edit) {
  const membership = await manager(deps.db, actorId, orgId);
  const target = { kind: input.kind, id: input.id.toLowerCase() };
  const key = keyOf(target);
  if (!isBrowserProxyKey(key)) throw new ValidationError("Invalid browser");
  await deps.db.transaction(async (tx) => {
    await lock(tx, orgId, key);
    let machineId: string | null;
    if (target.kind === "agent") {
      const [a] = await tx
        .select(agentFields())
        .from(agents)
        .where(and(liveAgent(orgId), eq(agents.id, target.id)))
        .for("update");
      if (!a || !ownsOrManagesAgent(a, actorId, membership)) throw new NotFoundError("Agent not found");
      if (a.archivedAt && input.proxyId) throw new ConflictError("Restore this agent first", "browser_proxy.archived");
      machineId = a.machineId;
      const [run] = await tx
        .select({ id: agentRuns.id })
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.orgId, orgId),
            eq(agentRuns.agentId, a.id),
            inArray(agentRuns.status, ["queued", "running"]),
          ),
        )
        .limit(1);
      const [handoff] = await tx
        .select({ id: browserHandoffs.id })
        .from(browserHandoffs)
        .where(
          and(
            eq(browserHandoffs.orgId, orgId),
            eq(browserHandoffs.agentId, a.id),
            eq(browserHandoffs.screen, "browser"),
            inArray(browserHandoffs.status, ["pending", "active"]),
          ),
        )
        .limit(1);
      if (run || handoff) throw busy();
    } else {
      const [p] = await tx
        .select({ machineId: profiles.machineId, held: profiles.heldUntil })
        .from(profiles)
        .where(and(liveProfile(orgId), eq(profiles.id, target.id)))
        .for("update");
      if (!p) throw new NotFoundError("Browser profile not found");
      if (p.held && p.held.getTime() > Date.now()) throw busy();
      machineId = p.machineId;
    }
    const [before] = await tx.select().from(bindings).where(atTarget(orgId, target));
    if ((before?.id ?? null) !== input.revision || machineId !== input.machineId) throw stale();
    if (input.proxyId === (before?.proxyId ?? null) && (!before || machineId === before.pinnedMachineId)) return;
    if (input.proxyId) await findProxy(tx, orgId, input.proxyId, true);
    // Check the current target and any previous pin. browserMachineId is just a live-view hint that
    // may still point at an unrelated historical mission, including a runner that predates this feature.
    const ids = [...new Set([machineId, before?.pinnedMachineId].filter((id): id is string => !!id))];
    const hosts = ids.length
      ? await tx
          .select(machineFields)
          .from(machines)
          .where(and(eq(machines.orgId, orgId), inArray(machines.id, ids)))
      : [];
    if (input.proxyId && (!machineId || !supported(hosts.find((m) => m.id === machineId)))) throw incompatible();
    for (const host of hosts) {
      if (host.deletedAt) continue;
      if (!host.executors.browser?.proxyRoutes || !deps.hub) throw incompatible();
      const result = await deps.hub
        .call(host.id, { op: "browser.proxy.idle", key }, { timeoutMs: 3500 })
        .catch(() => null);
      if (!result || typeof result.idle !== "boolean") throw incompatible();
      if (!result.idle) throw busy();
    }
    if (before) await tx.delete(bindings).where(eq(bindings.id, before.id));
    if (input.proxyId && machineId)
      await tx.insert(bindings).values({
        orgId,
        proxyId: input.proxyId,
        pinnedMachineId: machineId,
        ...(target.kind === "agent" ? { agentId: target.id } : { profileId: target.id }),
      });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: input.proxyId ? "browser_proxy.assigned" : "browser_proxy.cleared",
      target: { type: target.kind === "profile" ? "browser_profile" : "agent", id: target.id },
      details: { proxyId: input.proxyId, machineId },
    });
  });
  await publishDevicesChanged(deps.pubsub, orgId);
}

const blocked = { mode: "blocked" } as const;
const normal = { mode: "default" } as const;

/** Only the authenticated socket gets this result, and only for its own org, computer and browser. */
export async function resolveBrowserProxy(
  deps: Scope,
  orgId: string,
  machineId: string,
  key: string,
): Promise<BrowserProxyRoute> {
  if (!isBrowserProxyKey(key)) return blocked;
  const target = targetOf(key.toLowerCase());
  try {
    const row = await deps.db.transaction(async (tx) => {
      await lock(tx, orgId, keyOf(target));
      const [binding] = await tx.select().from(bindings).where(atTarget(orgId, target));
      if (!binding) return null;
      if (binding.pinnedMachineId !== machineId) return false;
      const [owner] =
        target.kind === "agent"
          ? await tx
              .select({ machineId: agents.machineId })
              .from(agents)
              .where(and(liveAgent(orgId), eq(agents.id, target.id), isNull(agents.archivedAt)))
          : await tx
              .select({ machineId: profiles.machineId })
              .from(profiles)
              .where(and(liveProfile(orgId), eq(profiles.id, target.id)));
      if (owner?.machineId !== machineId) return false;
      const [host] = await tx
        .select(machineFields)
        .from(machines)
        .where(and(eq(machines.orgId, orgId), eq(machines.id, machineId)));
      if (!supported(host)) return false;
      return findProxy(tx, orgId, binding.proxyId);
    });
    if (row === null) return normal;
    if (!row) return blocked;
    const url = await open(deps, row);
    const proxy = parseProxyUrl(url);
    if (!proxy) return blocked;
    const at = await publicHostAddress(proxy.host, deps.resolveHost, { internet: true });
    return at.ok ? { mode: "proxy", url, address: at.address } : blocked;
  } catch {
    return blocked;
  }
}

/** Unsupported runners may still close a browser or free its profile. They must not open it on the default route. */
export async function checkBrowserProxyRequest(
  db: Database,
  orgId: string,
  machineId: string,
  capable: boolean,
  r: MachineRequest,
) {
  if (
    !r.op.startsWith("browser.") ||
    r.op === "browser.stop" ||
    r.op === "browser.stream.stop" ||
    r.op === "browser.profile.delete"
  )
    return true;
  if (r.op === "browser.proxy.idle") return capable;
  // Only a negotiated runner can keep a live input lane without another read on every key.
  if (capable && r.op === "browser.input") return true;
  const key = (r.profile ? `profile:${r.profile.id}` : r.agent?.id)?.toLowerCase();
  if (!key || !isBrowserProxyKey(key)) return true;
  const [b] = await db
    .select({ pin: bindings.pinnedMachineId })
    .from(bindings)
    .where(atTarget(orgId, targetOf(key)));
  return !b || (capable && b.pin === machineId);
}
