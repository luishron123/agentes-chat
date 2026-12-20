import { and, asc, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import type { InitiativePanel, InitiativePreferences } from "@agenteschat/extensions/proactivity";
import {
  customModelsOf,
  estimatedModelsOf,
  isAutoModel,
  isCustomModel,
  listedModels,
  modelInfo,
  PROVIDERS,
  parseCustomModel,
} from "@agenteschat/providers";
import { antigravityLabel, planOf } from "@agenteschat/providers/plans";
import { type Agent, getAgent } from "../agents";
import { autoLine, autoModelFor, orgAutoModels } from "../auto-model";
import { defaultCredentials, loadListedModels, providerKeyOf } from "../credentials";
import { loadEndpointModels } from "../endpoints";
import { can, getMembership } from "../organizations";
import { withPersonalBrain } from "../right-hand";
import { key, type Person } from "./policy";

type Choice = NonNullable<InitiativePanel["analysisModels"]>[number];
type Entry = { choice: Choice; agent: Agent };
const { providerCredentials: keys } = schema;

/** The DM can use a personal computer plan even when an API model is configured for fallback. */
async function conversationModel(db: Database, who: Person, agent: Agent) {
  const { agent: own } = await withPersonalBrain(db, agent, who.userId);
  if (!own.brain || own.brain === "model") {
    if (isCustomModel(own.model)) return modelInfo(own.model)?.label ?? null;
    return modelInfo(own.model)?.label ?? own.model;
  }
  const name = planOf(own.brain)?.name ?? own.brain;
  const id = own.brainModel;
  if (!id) return name;
  const label = own.brain === "antigravity" ? antigravityLabel(id) : (modelInfo(id)?.label ?? id);
  return `${name} · ${label}`;
}

/** Read only the local catalog and this workspace's saved listings. No inference or remote discovery on a panel
 * read or under a settings lock. A model and account are approved together. A new default never inherits consent. */
async function catalog(db: Database, who: Person, only?: string) {
  const agent = await getAgent(db, who.orgId, who.agentId);
  const entries: Entry[] = [];
  if (!agent) return { entries, chatModel: null, preferred: null };
  const member = await getMembership(db, who.userId, who.orgId, { fresh: true });
  const admin = can(member, "administrator");
  const rows = await db
    .select({
      id: keys.id,
      provider: keys.provider,
      workspace: keys.workspaceId,
      revokedAt: keys.revokedAt,
      options: keys.options,
      // The opaque record version changes on a rotation. Never return key material or credential ids to the panel.
      version: sql<string>`md5(${keys.secretCiphertext})`,
    })
    .from(keys)
    .where(and(eq(keys.orgId, who.orgId), isNull(keys.revokedAt)))
    .orderBy(asc(keys.createdAt), asc(keys.id));
  const defaults = await defaultCredentials(db, who.orgId);
  if (rows.some((row) => row.provider === "custom") && admin) await loadEndpointModels(db, who.orgId);
  if (rows.some((row) => row.options.listed)) await loadListedModels(db, who.orgId);
  const base = isAutoModel(agent.model) ? (await autoLine(db, agent)).provider : modelInfo(agent.model)?.provider;
  const preferred =
    (!only || !admin) && base && base !== "custom"
      ? autoModelFor(base, "small", (await orgAutoModels(db, who.orgId))[base])
      : null;
  const own = rows.find((r) => r.id === agent.credentialId);
  const models = [...listedModels(), ...estimatedModelsOf(who.orgId), ...(admin ? customModelsOf(who.orgId) : [])];
  const seen = new Set<string>();
  for (const [raw, info] of models) {
    const provider = info.provider;
    if (!admin && (provider !== base || raw !== preferred)) continue;
    const custom = parseCustomModel(raw);
    const id = custom ? `endpoint:${key(raw)}` : raw;
    if (id.length > 180 || (only && id !== only) || seen.has(id)) continue;
    const credential = custom
      ? rows.find((r) => r.id === custom.credentialId && r.provider === "custom")
      : own?.provider === provider
        ? own
        : providerKeyOf(rows, defaults, provider);
    if (!credential || (info.estimated && !info.listedBy?.includes(credential.id))) continue;
    const { options } = credential;
    const endpoint = options.endpoint;
    if (custom && !endpoint?.models.some((m) => m.id === custom.model && m.check !== "failed")) continue;
    if (!custom && options.listed?.models.length && !options.listed.models.some((m) => m.id === raw)) continue;
    const pricing = info.unpriced ? "unknown" : info.estimated ? "estimated" : "known";
    const binding = key(
      agent.id,
      provider,
      raw,
      credential.id,
      credential.workspace,
      credential.version,
      options.organization,
      options.project,
      endpoint?.baseURL,
      endpoint?.style,
      pricing,
    );
    const label = info.endpoint ?? (provider === "anthropic" ? "Anthropic" : PROVIDERS[provider].label);
    entries.push({
      choice: { id, label: info.label, provider: label, binding, pricing },
      agent: { ...agent, model: raw, credentialId: credential.id },
    });
    seen.add(id);
    if (only) break;
  }
  return { entries, chatModel: only ? null : await conversationModel(db, who, agent), preferred };
}

export async function analysisChoices(db: Database, who: Person) {
  const { entries, preferred, chatModel } = await catalog(db, who);
  const models = entries.map((e) => e.choice);
  const defaultChoice =
    models.find((m) => m.id === preferred) ?? models.find((m) => m.pricing === "known") ?? models[0];
  models.sort((a, b) => a.provider.localeCompare(b.provider) || a.label.localeCompare(b.label));
  return { chatModel, models, defaultChoice };
}

/** Resolve the exact choice again before every call. Never silently route private excerpts to a replacement. */
export async function analysisAgent(db: Database, who: Person, p: InitiativePreferences) {
  if (!p.analysisModel || !p.analysisBinding) return null;
  const { entries } = await catalog(db, who, p.analysisModel);
  const chosen = entries.find((e) => e.choice.binding === p.analysisBinding);
  if (!chosen || (!p.aiUnlimited && chosen.choice.pricing !== "known" && p.dailyCents > 0)) return null;
  return chosen.agent;
}
