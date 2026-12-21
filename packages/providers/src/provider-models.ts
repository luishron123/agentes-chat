import { isOlderModelLine, MODEL_CATALOG } from "./catalog";
import { readModelList } from "./custom";
import { readModelLimits } from "./model-limits";

/**
 * Providers whose models a workspace's own key lists live (`listProviderModels`): a model they add shows the same day,
 * priced by estimate until its catalog row lands (`estimatedModelInfo`).
 */
export const LISTED_PROVIDERS = ["anthropic", "openai", "gemini", "deepseek", "moonshot", "minimax"] as const;
export type ListedProvider = (typeof LISTED_PROVIDERS)[number];
export const isListedProvider = (p: string): p is ListedProvider => LISTED_PROVIDERS.includes(p as ListedProvider);

export interface ListedModel {
  id: string;
  label?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  efforts?: string[];
}

/** What a key is sent with besides itself (`provider_credentials.workspace_id` and `options`). */
export interface ListKey {
  apiKey: string;
  workspaceId?: string;
  organization?: string;
  project?: string;
}

const MAX_LISTED = 200;
const MODEL_ID = /^[\w.:/@+-]{1,200}$/;
const DATED = /-(\d{8}|\d{4}-\d{2}-\d{2})$/;

/**
 * Chat models the adapters can run, less the catalog's older lines (`isOlderModelLine`). OpenAI's list also has audio,
 * speech, image, embedding and moderation models, and `-pro` ones priced far above any catalog row.
 */
const CHAT: Record<ListedProvider, (id: string) => boolean> = {
  openai: (id) =>
    /^(gpt-|o\d)/.test(id) &&
    !/(audio|realtime|^gpt-live(?:-|$)|tts|transcribe|image|search|embedding|moderation|deep-research|-pro\b)/.test(id),
  anthropic: (id) => id.startsWith("claude-"),
  gemini: (id) => id.startsWith("gemini-") && !/(embedding|image|tts|audio|live)/.test(id),
  deepseek: (id) => id.startsWith("deepseek-"),
  moonshot: (id) => id.startsWith("kimi-") && !id.includes("vision"),
  // Its list also has other makers' models it serves (`DeepSeek-Flash`), priced by none of its rows.
  minimax: (id) => /^MiniMax-M\d/.test(id),
};

/** The listing provider whose ids look like `id`; undefined for none. */
export const listedProviderOf = (id: string) => LISTED_PROVIDERS.find((p) => CHAT[p](id));

const LIST: Record<ListedProvider, (key: ListKey) => { url: string; headers: Record<string, string> }> = {
  openai: (k) => ({
    url: "https://api.openai.com/v1/models",
    headers: {
      authorization: `Bearer ${k.apiKey}`,
      ...(k.organization ? { "openai-organization": k.organization } : {}),
      ...(k.project ? { "openai-project": k.project } : {}),
    },
  }),
  anthropic: (k) => ({
    url: "https://api.anthropic.com/v1/models?limit=1000",
    headers: {
      "x-api-key": k.apiKey,
      "anthropic-version": "2023-06-01",
      ...(k.workspaceId ? { "anthropic-workspace-id": k.workspaceId } : {}),
    },
  }),
  gemini: (k) => ({
    url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    headers: { "x-goog-api-key": k.apiKey },
  }),
  deepseek: (k) => ({ url: "https://api.deepseek.com/models", headers: { authorization: `Bearer ${k.apiKey}` } }),
  moonshot: (k) => ({ url: "https://api.moonshot.ai/v1/models", headers: { authorization: `Bearer ${k.apiKey}` } }),
  minimax: (k) => ({ url: "https://api.minimax.io/v1/models", headers: { authorization: `Bearer ${k.apiKey}` } }),
};

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null);
const positive = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined);
const text = (v: unknown) => (typeof v === "string" && v.trim() && v.length <= 120 ? v.trim() : undefined);

/**
 * A provider's model list as chat models: `{ data: [{ id, display_name?, max_input_tokens?, max_tokens? }] }`
 * (OpenAI-shaped and Anthropic's) or Gemini's `{ models: [{ name: "models/…", displayName, inputTokenLimit,
 * outputTokenLimit, supportedGenerationMethods }] }`. A dated snapshot goes when its undated id is listed too or is a
 * catalog row.
 */
export function parseProviderModels(provider: ListedProvider, body: unknown): ListedModel[] {
  const root = obj(body);
  const rows = (Array.isArray(root?.data) ? root.data : Array.isArray(root?.models) ? root.models : []).map(obj);
  const out = new Map<string, ListedModel>();
  for (const r of rows) {
    if (!r) continue;
    const raw = typeof r.id === "string" ? r.id : typeof r.name === "string" ? r.name.replace(/^models\//, "") : "";
    if (!MODEL_ID.test(raw) || !CHAT[provider](raw) || isOlderModelLine(provider, raw) || out.has(raw)) continue;
    const methods = r.supportedGenerationMethods;
    if (Array.isArray(methods) && !methods.some((m) => m === "generateContent" || m === "interactions")) continue;
    const { efforts } = readModelLimits(r);
    const label = text(r.display_name) ?? text(r.displayName);
    const window = positive(r.max_input_tokens) ?? positive(r.inputTokenLimit) ?? positive(r.context_length);
    const output = positive(r.max_tokens) ?? positive(r.outputTokenLimit);
    out.set(raw, {
      id: raw,
      ...(label ? { label } : {}),
      ...(window ? { contextWindow: window } : {}),
      ...(efforts ? { efforts } : {}),
      ...(output ? { maxOutputTokens: output } : {}),
    });
  }
  const undatedKnown = (id: string) => out.has(id) || Object.hasOwn(MODEL_CATALOG, id);
  return [...out.values()]
    .filter((m) => !(DATED.test(m.id) && undatedKnown(m.id.replace(DATED, ""))))
    .slice(0, MAX_LISTED);
}

/** The chat models a provider lists for this key (`parseProviderModels`); throws a `ProviderError` when it can't. */
export async function listProviderModels(provider: ListedProvider, key: ListKey, http: typeof fetch) {
  const { url, headers } = LIST[provider](key);
  // Read pages as one list with one timeout. A bad continuation must never replace the last good result.
  const signal = AbortSignal.timeout(10_000);
  const rows: unknown[] = [];
  const seen = new Set<string>();
  const endpoint = new URL(url);
  for (;;) {
    const page = obj(await readModelList(endpoint.href, { ...headers, accept: "application/json" }, http, signal));
    const batch = page?.data ?? page?.models;
    if (!Array.isArray(batch)) return [];
    for (const row of batch) rows.push(row);
    const more =
      provider === "gemini"
        ? page?.nextPageToken
        : provider === "anthropic" && page?.has_more === true
          ? page.last_id
          : null;
    if (more == null || more === "") {
      if (provider === "anthropic" && page?.has_more === true) return [];
      return parseProviderModels(provider, { data: rows });
    }
    if (typeof more !== "string" || more.length > 4096 || seen.has(more) || seen.size >= 3) return [];
    // Never accept a URL or host from the response, including when a cursor looks like one.
    endpoint.searchParams.set(provider === "gemini" ? "pageToken" : "after_id", more);
    seen.add(more);
  }
}
