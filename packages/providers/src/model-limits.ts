/** The fields a model list can tell us about a model. No prices or routing decisions come from an endpoint. */
export interface ModelLimits {
  contextWindow?: number;
  maxOutputTokens?: number;
  /** The selectable levels. An explicit lack of support is different from a list that says nothing. */
  efforts?: ReasoningEffort[];
  /** Chat Completions asks for this field back on later tool calls. */
  reasoningContent?: true;
}

/** Ultra and Persistent require explicit opt-in on a supported first-party connection. */
export const STANDARD_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const REASONING_EFFORTS = [...STANDARD_EFFORTS, "ultra", "persistent"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** The closest level the endpoint takes. On a tie, medium goes to high and xhigh stays below max. */
export function listedEffort(wanted: ReasoningEffort, levels: readonly string[]): ReasoningEffort | undefined {
  if (wanted === "ultra" || wanted === "persistent") return levels.includes(wanted) ? wanted : undefined;
  const at = STANDARD_EFFORTS.indexOf(wanted);
  let best: ReasoningEffort | undefined;
  let distance = Infinity;
  for (const [i, level] of STANDARD_EFFORTS.entries()) {
    if (!levels.includes(level)) continue;
    const d = Math.abs(at - i);
    if (d < distance || (d === distance && wanted === "medium")) {
      best = level;
      distance = d;
    }
  }
  return best;
}

type Row = Record<string, unknown>;
const object = (value: unknown): Row | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : undefined;

// No out-of-range limits from an untrusted list. The runner also accepts windows up to 10M tokens.
const tokens = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 10_000_000 ? value : undefined;

/** OpenCode Go, OpenAI-compatible routers and local servers, Anthropic and Google. Ignore unknown fields and levels. */
export function readModelLimits(row: unknown): ModelLimits {
  const r = object(row);
  if (!r) return {};
  const limit = object(r.limit);
  const contextWindow =
    tokens(limit?.context) ??
    tokens(r.context_length) ??
    tokens(r.context_window) ??
    tokens(r.max_model_len) ??
    tokens(r.max_context_length) ??
    tokens(r.max_input_tokens) ??
    tokens(r.inputTokenLimit);
  const output =
    tokens(limit?.output) ??
    tokens(r.max_output_tokens) ??
    tokens(r.max_completion_tokens) ??
    tokens(object(r.top_provider)?.max_completion_tokens) ??
    tokens(r.max_tokens) ??
    tokens(r.output_token_limit) ??
    tokens(r.outputTokenLimit);
  const capabilities = object(r.capabilities);
  // Anthropic includes independent support flags in Models API responses.
  const effort = object(capabilities?.effort);
  const flags = effort && STANDARD_EFFORTS.filter((e) => e !== "minimal" && object(effort[e])?.supported === true);
  const reasoning = object(capabilities?.reasoning) ?? object(r.reasoning);
  const levels =
    reasoning?.effort ??
    reasoning?.supported_efforts ??
    r.reasoning_efforts ??
    r.supportedReasoningEfforts ??
    r.supported_reasoning_efforts ??
    r.supportedThinkingLevels ??
    (flags?.length ? flags : undefined);
  const values = Array.isArray(levels)
    ? levels
        .map((v) => object(v)?.reasoningEffort ?? object(v)?.effort ?? v)
        .map((v) => (typeof v === "string" ? v.toLowerCase() : v))
    : [];
  const efforts = STANDARD_EFFORTS.filter((level) => values.includes(level));
  const api = object(object(r.api)?.["chat-completions"]);
  return {
    ...(contextWindow ? { contextWindow } : {}),
    ...(output ? { maxOutputTokens: Math.min(contextWindow ?? output, output) } : {}),
    ...(effort?.supported === false || reasoning?.supported === false || (Array.isArray(levels) && !levels.length)
      ? { efforts: [] }
      : efforts.length
        ? { efforts }
        : {}),
    ...(reasoning?.supported !== false && object(api?.compatibility)?.reasoning_field === "reasoning_content"
      ? { reasoningContent: true }
      : {}),
  };
}
