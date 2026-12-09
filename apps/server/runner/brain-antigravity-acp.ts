import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { CommandProfile } from "@agenteschat/adapters/command-policy";
import { accountEnv, withoutContainers, withoutSignIns } from "./accounts";
import { ACP_METHOD_NOT_FOUND, ACP_PROTOCOL_VERSION, AcpConnection, AcpError } from "./acp";
import { AGY_CHAT_AGENT, prepareAgyHome } from "./agy-home";
import { awakeClock } from "./awake";
import {
  AGY_AUTH,
  AGY_REFUSED,
  AGY_RUN_ENV,
  type AntigravityTurnInput,
  type AntigravityTurnOptions,
  agyEffort,
  antigravityProblem,
  isOurAgyToolCall,
  keepStderr,
  parseAgyError,
  refusedWords,
} from "./brain-antigravity";
import { CODEX_TOOL_OUTPUT_MAX, type CodexBrainEvent, codexThreadKey } from "./brain-codex";
import { cursorPrompt, promptBytesOn, promptMaxOn } from "./brain-cursor";
import { opencodeBridge } from "./brain-opencode";
import { ConsoleDecoder } from "./console-text";
import { killTree } from "./exec";
import { AGY_BIN, cliSpawn } from "./executors";
import { readSmallJson } from "./json-file";
import { CODEX_MCP_ENV, CODEX_MCP_SERVER, type McpTaskInfo, newMcpToken, redactDeep } from "./mcp";
import type { Spawn } from "./scope-gate";

/**
 * Antigravity turns on a kept `agy acp` (ADR 0143, "Persistent ACP mode"): the same turn `brain-antigravity.ts` runs
 * with `agy -p`, on a process that stays open between turns, so the next message skips the CLI's start. Off unless
 * `<runner home>/brain/antigravity-acp.json` names the agent or the account (`readAgyAcpFlag`, read every turn); any
 * turn it can't take runs on `-p`, as before, and the log says why (`agy acp skipped: …`).
 *
 * - One `agy acp --sandbox` per (agent, account, chat or not, folder), `--agent agenteschat-chat` for the team's right
 *   hand. The account's folder is its `HOME` (`prepareAgyHome` before every turn, as `-p`). One turn at a time: a
 *   process busy with another conversation sends the turn to `-p`; turns of one conversation wait for each other.
 * - Our MCP bridge is the process's (`AGENTES_MCP_RUN` = its id, a local token), as `codex app-server`'s: idle between
 *   turns (every call refused), the turn's run and server token swapped in for the turn. It reaches the CLI both
 *   through the home's `mcp_config.json` and through `mcpServers` on the session, the same command, id and token.
 * - Our conversation → the CLI's lives in the same `antigravity-chats.json` as `-p`'s. A session loaded here is used
 *   as it is; a stored one is resumed (`session/resume`, else `session/load`, whose replayed history is skipped); none,
 *   or one the CLI no longer has, starts a new one with the engine's context leading the first prompt. A conversation
 *   that took a turn elsewhere (`-p`) is stale here: closed and loaded again before its next prompt.
 * - Model and effort only when the session offers them (`set_config_option`, `set_model`); otherwise `-p`, before any
 *   prompt. `work` asks for the CLI's accept-edits mode when it lists one; a request for permission is answered by
 *   `agyAcpPermission` (never "always"). A prompt that starts with "/" leads with a line, so it reaches the model.
 * - `chat`: every tool call that isn't our server's, a subagent, anything unknown or a request for permission that
 *   isn't ours stops the turn (`tools_not_locked`) and the process is killed and never used again.
 * - Errors as `-p` reads them (`AGY_ERROR` lines, `antigravityProblem`); "Authentication required" is
 *   `not_logged_in` (never `authenticate`). A process that doesn't start or answer `initialize` sends every turn of
 *   that binary to `-p` from then on; one that dies before a turn did anything sends that turn to `-p`.
 * - `trace` in the flag: one log line per ACP frame, with its shape only (methods, kinds, key names, tool names, option
 *   kinds, error codes, token counts), never what a message, a tool or the env holds.
 */

/** Sessions one process keeps loaded at most: past it, the least recently used one is closed. */
export const AGY_ACP_MAX_SESSIONS = 8;
export const AGY_ACP_IDLE_MS = 10 * 60_000;
export const AGY_ACP_MAX_PER_AGENT = 2;
export const AGY_ACP_MAX_TOTAL = 6;
/** What leads a prompt starting with "/": ACP has no `--disable-slash-commands`. */
export const AGY_ACP_PROMPT_LEAD = "Message:\n";
/** How long each step of starting (initialize, the session, its model) may take. */
const SETUP_TIMEOUT_MS = 120_000;
/** After `session/cancel`, how long the prompt has to end before the process is killed. */
const CANCEL_WAIT_MS = 8000;
const CLOSE_GRACE_MS = 3000;
/** A failed prompt waits this long for the CLI's `AGY_ERROR` line on stderr. */
const STDERR_SETTLE_MS = 50;
const FLAG_MAX_BYTES = 64 * 1024;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const rec = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
const cut = (text: string) =>
  text.length > CODEX_TOOL_OUTPUT_MAX ? `${text.slice(0, CODEX_TOOL_OUTPUT_MAX)}\n…` : text;

// ── The flag ────────────────────────────────────────────────────────────────

/** The switch: `{ "agents": […], "accounts": […], "chat", "trace", "idleMinutes", "maxPerAgent", "maxTotal" }`. */
export const agyAcpFlagFile = (runnerHome: string) => path.join(runnerHome, "brain", "antigravity-acp.json");

export interface AgyAcpFlag {
  agents: string[];
  accounts: string[];
  /** The team's right hand's turns too (off until a trace showed the CLI's tool calls). */
  chat: boolean;
  trace: boolean;
  idleMs: number;
  maxPerAgent: number;
  maxTotal: number;
}

const inRange = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
const idsOf = (v: unknown) => arr(v).filter((x): x is string => typeof x === "string" && x !== "");

/** The flag as the file says it; null (off) when it is missing, unreadable or names nobody. */
export function readAgyAcpFlag(runnerHome: string): AgyAcpFlag | null {
  const v = readSmallJson(agyAcpFlagFile(runnerHome), FLAG_MAX_BYTES);
  if (!isRecord(v)) return null;
  const agents = idsOf(v.agents);
  const accounts = idsOf(v.accounts);
  if (agents.length === 0 && accounts.length === 0) return null;
  return {
    agents,
    accounts,
    chat: v.chat === true,
    trace: v.trace === true,
    idleMs: inRange(v.idleMinutes, 1, 60, AGY_ACP_IDLE_MS / 60_000) * 60_000,
    maxPerAgent: Math.floor(inRange(v.maxPerAgent, 1, 4, AGY_ACP_MAX_PER_AGENT)),
    maxTotal: Math.floor(inRange(v.maxTotal, 1, 12, AGY_ACP_MAX_TOTAL)),
  };
}

/** Whether the flag takes this turn: its agent or its account is named. */
export const agyAcpOn = (flag: AgyAcpFlag | null, agentId: string, accountId: string) =>
  flag !== null && (flag.agents.includes(agentId) || flag.accounts.includes(accountId));

// ── Pure parts ──────────────────────────────────────────────────────────────

/** `agy acp`'s arguments: always the sandbox; the team's right hand as its locked agent. */
export const agyAcpArgs = (chat: boolean) => ["acp", "--sandbox", ...(chat ? ["--agent", AGY_CHAT_AGENT] : [])];

/** The prompt's text: one starting with "/" (after blanks) leads with a line, so the CLI never reads a command. */
export function agyAcpPromptText(text: string): string {
  return /^\s*\//.test(text) ? `${AGY_ACP_PROMPT_LEAD}${text}` : text;
}

/** The names a tool call may carry, in the shapes a CLI may use. Never its title: that can carry the model's words. */
function namesOf(call: Record<string, unknown>): string[] {
  const meta = rec(call._meta);
  const agy = rec(meta.antigravity);
  return [
    call.name,
    call.toolName,
    call.tool_name,
    agy.toolName,
    agy.tool_name,
    agy.name,
    meta.toolName,
    meta.tool_name,
  ]
    .map(str)
    .filter(Boolean);
}

const inputOf = (call: Record<string, unknown>) => rec(call.rawInput ?? call.raw_input);

/** Gemini CLI's title of an MCP tool's call (`post_message (agenteschat_agentes MCP Server)`). */
const MCP_TITLE = new RegExp(`^[\\w.-]+ \\(${CODEX_MCP_SERVER} MCP Server\\)$`);

/**
 * A tool call (or a request for permission's `toolCall`) of our server: every name it carries is ours (directly, or
 * `call_mcp_tool` with our `ServerName`); with no name, only a title in the exact shape of an MCP tool of ours.
 */
export function agyAcpToolIsOurs(call: Record<string, unknown>): boolean {
  const names = namesOf(call);
  const input = inputOf(call);
  if (names.length > 0) return names.every((n) => isOurAgyToolCall(n, { parameters: input }));
  return MCP_TITLE.test(str(call.title));
}

/** A call's name for the transcript and the log (cut). */
const labelOf = (call: Record<string, unknown>, max = 128) =>
  (namesOf(call)[0] ?? (str(call.title) || "tool")).slice(0, max);

/** Updates a `chat` turn lets by: text, thoughts, and what the CLI says of itself. Anything else stops it. */
const CHAT_QUIET = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "user_message_chunk",
  "usage_update",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
  "plan",
]);
const SUBAGENT = /sub.?agent|spawn.?agent|invoke.?agent|start.?agent|agent.?spawn/i;

/**
 * A `chat` turn's guard over one `session/update`: a tool call that isn't our server's, a subagent, or an update of a
 * kind it doesn't know stops the turn. `ours`: the ids of the turn's calls found to be ours (an update of one may come
 * without its name). Null when the update is fine.
 */
export function agyAcpChatBreach(update: unknown, ours: Set<string>): string | null {
  const stop = (why: string) => `${why}, so the turn stopped.`;
  if (!isRecord(update)) return null;
  const kind = str(update.sessionUpdate) || str(update.session_update);
  if (rec(rec(update._meta).antigravity).subagent !== undefined || SUBAGENT.test(kind)) {
    return stop("The Antigravity CLI started another agent");
  }
  if (kind === "tool_call" || kind === "tool_call_update") {
    const id = str(update.toolCallId) || str(update.tool_call_id);
    const named = namesOf(update).length > 0;
    if (kind === "tool_call_update" && id && ours.has(id) && !named) return null;
    if (agyAcpToolIsOurs(update)) {
      if (id) ours.add(id);
      return null;
    }
    const label = labelOf(update, 64);
    if (SUBAGENT.test(label)) return stop("The Antigravity CLI started another agent");
    return stop(`The Antigravity CLI used a tool of its own (${label})`);
  }
  if (CHAT_QUIET.has(kind)) return null;
  return stop(`The Antigravity CLI sent something this turn doesn't allow (${kind.slice(0, 64) || "unknown"})`);
}

/** Whether `p` is `root` or inside it. */
const within = (root: string, p: string) => {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** The files a call names: its locations and the usual path fields of its input. */
function pathsOf(call: Record<string, unknown>): string[] {
  const input = inputOf(call);
  const located = arr(call.locations).map((l) => str(rec(l).path));
  const named = ["file_path", "filePath", "path", "TargetFile", "AbsolutePath", "target_file"].map((k) =>
    str(input[k]),
  );
  return [...located, ...named].filter(Boolean);
}

const EDIT_TOOL = /(?:write|edit|replace|create)_?(?:to_)?file|multi_?edit|apply_?patch|str_?replace/i;

/**
 * The runner's answer to one `session/request_permission` (its `toolCall`): our server's tools are allowed; in a
 * `chat` turn nothing else; in `work` an edit of files that are all inside `roots` (absolute paths); anything else is
 * refused, as nobody approves anything on `-p`.
 */
export function agyAcpPermission(
  call: Record<string, unknown>,
  o: { chat: boolean; profile: CommandProfile; roots: readonly string[] },
): "allow" | "reject" {
  if (agyAcpToolIsOurs(call)) return "allow";
  if (o.chat || o.profile !== "work") return "reject";
  const edit = str(call.kind) === "edit" || namesOf(call).some((n) => EDIT_TOOL.test(n));
  if (!edit) return "reject";
  const files = pathsOf(call);
  if (files.length === 0) return "reject";
  return files.every((f) => path.isAbsolute(f) && o.roots.some((r) => within(r, f))) ? "allow" : "reject";
}

export type AgyAcpPermissionReply = {
  outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
};

/** The option that says the answer: `allow_once` only (never "always"), else a `reject…` one; none: cancelled. */
export function agyAcpPermissionReply(params: unknown, answer: "allow" | "reject"): AgyAcpPermissionReply {
  const options = arr(rec(params).options).filter(isRecord);
  const kind = (o: Record<string, unknown>) => str(o.kind);
  const pick =
    answer === "allow"
      ? options.find((o) => kind(o) === "allow_once")
      : (options.find((o) => kind(o) === "reject_once") ?? options.find((o) => kind(o).startsWith("reject")));
  const id = pick ? str(pick.optionId) || str(pick.option_id) : "";
  return id ? { outcome: { outcome: "selected", optionId: id } } : { outcome: { outcome: "cancelled" } };
}

/** The text of a tool call's ACP content, else its raw output. */
function toolText(update: Record<string, unknown>, failed: boolean): string {
  const blocks = arr(update.content);
  const text = blocks
    .map((b) => {
      const inner = rec(rec(b).content);
      return inner.type === "text" ? str(inner.text) : "";
    })
    .filter(Boolean)
    .join("\n");
  if (text) return text;
  if (typeof update.rawOutput === "string") return update.rawOutput;
  const raw = rec(update.rawOutput ?? update.raw_output);
  return (failed ? str(raw.error) : str(raw.output)) || "";
}

/** One turn's `session/update`s → brain events, plus what the turn's end needs. */
export class AgyAcpTurnReader {
  /** The text said so far (raw: `text()` redacts it). */
  private all = "";
  /** Redacted text kept back from the last delta, so a secret split between chunks never leaves in pieces. */
  private tail = "";
  /** Something was said. */
  said = false;
  /** A tool call was seen in any state: something may have run, so the turn is never sent again. */
  acted = false;
  /** A tool call ended. */
  worked = false;
  /** A `chat` turn met what it doesn't allow: why it stops. */
  breach?: string;
  private afterTool = false;
  private readonly ours = new Set<string>();
  private readonly tools = new Map<string, { call: Record<string, unknown>; output?: string }>();

  constructor(private readonly opts: { chat?: boolean; redact?: (text: string) => string; hold?: number } = {}) {}

  private clean(text: string) {
    return this.opts.redact ? this.opts.redact(text) : text;
  }

  private emitText(text: string, whole: boolean): CodexBrainEvent[] {
    if (!text && !(whole && this.tail)) return [];
    const out = this.clean(this.tail + text);
    const hold = this.opts.redact ? Math.max(0, this.opts.hold ?? 0) : 0;
    const at = whole ? out.length : Math.max(0, out.length - hold);
    this.tail = out.slice(at);
    return at > 0 ? [{ type: "text_delta", text: out.slice(0, at) }] : [];
  }

  update(update: unknown): CodexBrainEvent[] {
    if (!isRecord(update) || this.breach) return [];
    if (this.opts.chat) {
      const breach = agyAcpChatBreach(update, this.ours);
      if (breach) {
        this.breach = breach;
        return [];
      }
    }
    const kind = str(update.sessionUpdate) || str(update.session_update);
    if (kind === "agent_message_chunk") {
      const content = rec(update.content);
      if (content.type !== undefined && content.type !== "text") return [];
      const text = str(content.text);
      if (!text) return [];
      this.said = true;
      // Text after a tool call is a paragraph of its own.
      const lead = this.afterTool && this.all && !this.all.endsWith("\n") ? "\n\n" : "";
      this.afterTool = false;
      this.all += lead + text;
      return this.emitText(lead + text, false);
    }
    if (kind !== "tool_call" && kind !== "tool_call_update") return [];
    const id = str(update.toolCallId) || str(update.tool_call_id);
    if (!id) return [];
    this.acted = true;
    this.afterTool = true;
    const was = this.tools.get(id);
    const call: Record<string, unknown> = { ...(was?.call ?? {}), ...update };
    const tool: { call: Record<string, unknown>; output?: string } = { call };
    // The CLI may send a call's output while it runs, and its last update carry none.
    const output = toolText(update, false) || was?.output;
    if (output !== undefined) tool.output = output;
    this.tools.set(id, tool);
    const status = str(update.status);
    if (status !== "completed" && status !== "failed") return [];
    this.tools.delete(id);
    this.worked = true;
    // Our server's calls: the engine ran them.
    if (agyAcpToolIsOurs(call) || this.ours.has(id)) return [];
    const failed = status === "failed";
    return [
      ...this.emitText("", true),
      {
        type: "tool_call",
        id,
        name: labelOf(call),
        input: redactDeep(inputOf(call), (t) => this.clean(t)),
        executed: {
          content: cut(this.clean(failed ? toolText(update, true) || "The tool failed." : (tool.output ?? ""))),
          ...(failed ? { isError: true } : {}),
        },
      },
    ];
  }

  /** What was held back, at the turn's end. */
  flush(): CodexBrainEvent[] {
    return this.emitText("", true);
  }

  /** The turn's whole answer, redacted. */
  text(): string {
    return this.clean(this.all).trimEnd();
  }

  /**
   * The turn's usage from the prompt's answer (`usage`, or its `_meta`): every input token (the CLI's may already
   * leave the cache out), thinking as output. Never the conversation's running total: only the prompt's own answer.
   */
  usage(result: unknown, model?: string): CodexBrainEvent[] {
    const r = rec(result);
    const meta = rec(r._meta);
    const u = [r.usage, meta.usage, rec(meta.antigravity).usage].find(isRecord);
    if (!u) return [];
    const cacheRead = num(u.cachedReadTokens ?? u.cached_read_tokens ?? u.cache_read_tokens);
    const cacheWrite = num(u.cachedWriteTokens ?? u.cached_write_tokens ?? u.cache_write_tokens);
    const given = num(u.inputTokens ?? u.input_tokens);
    const input = given >= cacheRead ? given : given + cacheRead;
    const output =
      num(u.outputTokens ?? u.output_tokens) + num(u.thoughtTokens ?? u.thought_tokens ?? u.thinking_tokens);
    if (!input && !output) return [];
    return [
      {
        type: "usage",
        input,
        output,
        source: "plan",
        ...(model ? { model } : {}),
        ...(cacheRead ? { cacheRead } : {}),
        ...(cacheWrite ? { cacheWrite } : {}),
      },
    ];
  }
}

/**
 * One trace line (`trace` in the flag): a frame's shape only. Methods, update kinds, key names, a tool's names, title
 * and kind (cut), permission options' kinds, error codes and words (redacted, cut), token counts, and the ids of the
 * models, modes and options a session offers. Never a message's text, a tool's input or output, an env or a token.
 */
export function agyAcpTraceLine(
  dir: "in" | "out",
  method: string,
  payload: unknown,
  clean: (text: string) => string = (t) => t,
): string {
  const p = rec(payload);
  const short = (s: string, n = 64) => clean(s).replace(/\s+/g, " ").slice(0, n);
  const keys = (o: Record<string, unknown>) => Object.keys(o).slice(0, 24).join(",");
  const parts = [`agy acp trace ${dir} ${method}`, `keys=${keys(p)}`];
  const update = isRecord(p.update) ? p.update : null;
  if (update) parts.push(`update=${short(str(update.sessionUpdate) || str(update.session_update))}`);
  const call = update ?? (isRecord(p.toolCall) ? p.toolCall : isRecord(p.tool_call) ? p.tool_call : null);
  if (call) {
    parts.push(`ukeys=${keys(call)}`);
    const names = namesOf(call);
    if (names.length) parts.push(`names=${names.map((n) => short(n)).join("|")}`);
    if (str(call.title)) parts.push(`title=${short(str(call.title))}`);
    if (str(call.kind)) parts.push(`kind=${short(str(call.kind), 32)}`);
    if (str(call.status)) parts.push(`status=${short(str(call.status), 32)}`);
    const input = inputOf(call);
    if (Object.keys(input).length) parts.push(`inputKeys=${keys(input)}`);
    const meta = rec(call._meta);
    if (Object.keys(meta).length) parts.push(`metaKeys=${keys(meta)}`);
    const content = rec(call.content);
    if (str(content.type)) parts.push(`content=${short(str(content.type), 32)}`);
  }
  const options = arr(p.options).filter(isRecord);
  if (options.length) parts.push(`options=${options.map((o) => short(str(o.kind), 32)).join(",")}`);
  const error = rec(p.error);
  if (error.code !== undefined || error.message !== undefined) {
    const code = typeof error.code === "number" ? String(error.code) : short(str(error.code), 32);
    parts.push(`error=${code}:${short(str(error.message), 160)}`);
  }
  const usage = [p.usage, rec(p._meta).usage].find(isRecord);
  if (usage) {
    const counts = Object.entries(usage)
      .filter(([, v]) => typeof v === "number")
      .map(([k, v]) => `${k.slice(0, 32)}:${v}`);
    parts.push(`usage=${counts.join(",")}`);
  }
  if (str(p.stopReason)) parts.push(`stop=${short(str(p.stopReason), 32)}`);
  const models = rec(p.models);
  if (Object.keys(models).length) {
    const ids = arr(models.availableModels ?? models.available_models).map((m) =>
      short(str(rec(m).modelId) || str(rec(m).model_id) || str(rec(m).id), 48),
    );
    parts.push(`models=${short(str(models.currentModelId) || str(models.current_model_id), 48)}[${ids.join(",")}]`);
  }
  const modes = rec(p.modes);
  if (Object.keys(modes).length) {
    const ids = arr(modes.availableModes ?? modes.available_modes).map((m) => short(str(rec(m).id), 48));
    parts.push(`modes=${short(str(modes.currentModeId) || str(modes.current_mode_id), 48)}[${ids.join(",")}]`);
  }
  const config = arr(p.configOptions ?? p.config_options).filter(isRecord);
  if (config.length) {
    parts.push(
      `config=${config
        .map(
          (c) =>
            `${short(str(c.id), 32)}:${short(str(c.category), 32)}=${short(str(c.currentValue ?? c.current_value), 32)}[${valuesOf(
              c,
            )
              .map((v) => short(v, 32))
              .join("|")}]`,
        )
        .join(";")}`,
    );
  }
  const caps = rec(p.agentCapabilities ?? p.agent_capabilities);
  if (Object.keys(caps).length) {
    parts.push(`caps=${keys(caps)}`, `session=${keys(rec(caps.sessionCapabilities ?? caps.session_capabilities))}`);
  }
  return parts.join(" ");
}

// ── What a session offers ───────────────────────────────────────────────────

/** A config option's values (`options`, maybe in groups). */
function valuesOf(option: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const o of arr(option.options).filter(isRecord)) {
    if (Array.isArray(o.options)) out.push(...valuesOf(o));
    else {
      const v = str(o.value) || str(o.id);
      if (v) out.push(v);
    }
  }
  return out;
}

interface AgySession {
  id: string;
  lastUsed: number;
  /** A turn of its conversation ran elsewhere (`-p`): closed and loaded again before its next prompt. */
  stale: boolean;
  model?: string;
  /** How its model is chosen: a config option, or `session/set_model` over `models`. */
  modelOption?: { configId: string; values: string[] };
  models: string[];
  effort?: { configId: string; current?: string; values: string[] };
  mode?: string;
  modes: string[];
}

/** What a session's answer (`session/new`, `load`, `resume`, a `set_*`) says it offers, over what was known. */
function sessionOf(id: string, answer: unknown, was?: AgySession): AgySession {
  const o = rec(answer);
  const s: AgySession = was ? { ...was } : { id, lastUsed: Date.now(), stale: false, models: [], modes: [] };
  const models = rec(o.models);
  const listed = arr(models.availableModels ?? models.available_models)
    .map((m) => str(rec(m).modelId) || str(rec(m).model_id) || str(rec(m).id))
    .filter(Boolean);
  if (listed.length) s.models = listed;
  const currentModel = str(models.currentModelId) || str(models.current_model_id);
  if (currentModel) s.model = currentModel;
  const modes = rec(o.modes);
  const modeIds = arr(modes.availableModes ?? modes.available_modes)
    .map((m) => str(rec(m).id))
    .filter(Boolean);
  if (modeIds.length) s.modes = modeIds;
  const currentMode = str(modes.currentModeId) || str(modes.current_mode_id);
  if (currentMode) s.mode = currentMode;
  const config = arr(o.configOptions ?? o.config_options).filter(isRecord);
  const model = config.find((c) => str(c.id) === "model" || str(c.category) === "model");
  if (model) {
    s.modelOption = { configId: str(model.id), values: valuesOf(model) };
    const current = str(model.currentValue ?? model.current_value);
    if (current) s.model = current;
  }
  const effort = config.find((c) => /effort|thought|thinking|reasoning/i.test(`${str(c.id)} ${str(c.category)}`));
  if (effort) {
    const current = str(effort.currentValue ?? effort.current_value);
    s.effort = { configId: str(effort.id), values: valuesOf(effort), ...(current ? { current } : {}) };
  }
  const mode = config.find((c) => str(c.id) === "mode" || str(c.category) === "mode");
  if (mode && !modeIds.length) {
    s.modes = valuesOf(mode);
    const current = str(mode.currentValue ?? mode.current_value);
    if (current) s.mode = current;
  }
  return s;
}

/** The CLI's mode that takes edits without asking (`--mode accept-edits` on `-p`). */
const EDITS_MODE = /accept.?edits|auto.?edit/i;
/** Modes that would let anything run unasked: never ours. */
const LOOSE_MODE = /yolo|bypass|dangerous|full.?access|skip.?perm/i;

// ── The processes ───────────────────────────────────────────────────────────

interface AgyCaps {
  load: boolean;
  resume: boolean;
  close: boolean;
  version: string;
}

/** What `initialize` announces, in camelCase or snake_case (1.5.25 sends both). */
export function agyAcpCaps(init: unknown): AgyCaps {
  const r = rec(init);
  const a = rec(r.agentCapabilities ?? r.agent_capabilities);
  const s = rec(a.sessionCapabilities ?? a.session_capabilities);
  return {
    load: a.loadSession === true || a.load_session === true || isRecord(s.load),
    resume: isRecord(s.resume),
    close: isRecord(s.close),
    version: str(rec(r.agentInfo ?? r.agent_info).version),
  };
}

interface TurnHooks {
  sessionId: string;
  update(update: unknown): void;
  permission(params: unknown): AgyAcpPermissionReply;
}

interface AgyLive {
  key: string;
  /** Also the MCP bridge's run id (`AGENTES_MCP_RUN`). */
  id: string;
  token: string;
  agentId: string;
  account: string;
  chat: boolean;
  cwd: string;
  sig: string;
  child: ChildProcess;
  conn: AcpConnection;
  caps: AgyCaps;
  exited: Promise<void>;
  /** The process exited. */
  gone: boolean;
  /** Out of the pool (closed, or killed). */
  dropped: boolean;
  bridge: McpTaskInfo | null;
  sessions: Map<string, AgySession>;
  busy: boolean;
  lastUsed: number;
  idleSince: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  hooks: {
    turn: TurnHooks | null;
    trace: boolean;
    clean: (text: string) => string;
    stderr: ((text: string) => void) | null;
  };
}

export interface AgyAcpServersOptions {
  /** The MCP bridge's registry (the daemon's Codex runs): each process's server is its own entry. */
  runs: Map<string, McpTaskInfo>;
  spawn?: Spawn;
  log?: (line: string) => void;
  /** Tests: how long `initialize` may take, how long a canceled prompt has to end, and the idle time (over the flag's). */
  startTimeoutMs?: number;
  cancelWaitMs?: number;
  idleMs?: number;
}

/** What the handler adds to a turn for the pool. */
export interface AgyAcpTurn {
  agentId: string;
  /** The agent's folder (a `chat` turn's own empty one): the bridge resolves paths there. */
  folder: string;
  runnerHome: string;
  keepAlive?: boolean;
  /** The account came as a copy for this turn (`signIn.release`: system mode): `-p`, so no sign-in outlives it. */
  perTurnSignIn?: boolean;
  /** The turn ran on a process (`warm`: one already open), for its timings. */
  warm?: (warm: boolean) => void;
}

/** A snapshot of one process (tests, diagnostics). */
export interface AgyAcpProcessInfo {
  key: string;
  id: string;
  pid: number | undefined;
  agentId: string;
  account: string;
  chat: boolean;
  busy: boolean;
  sessions: string[];
}

/** `p`, or a rejection after `ms` (the timer cleared either way). */
function inTime<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** "Authentication required" (ACP's -32000) or words that say so: `not_logged_in`, never `-p` nor `broken`. */
const acpAuth = (err: unknown) => err instanceof AcpError && (err.code === -32000 || AGY_AUTH.test(err.message));

/** An ACP error's words without JSON-RPC's prefix, with its data when it says more. */
function acpWords(err: unknown): string {
  if (!(err instanceof AcpError)) return err instanceof Error ? err.message : String(err);
  const data = typeof err.data === "string" ? err.data : str(rec(err.data).message);
  const message = err.message.replace(/^(?:Internal error|Invalid params):\s*/i, "") || "The Antigravity CLI refused";
  return data && !message.includes(data) ? `${message}: ${data}` : message;
}

const canceledEvent: CodexBrainEvent = { type: "error", code: "canceled", message: "The turn was canceled." };

type Opened =
  | { kind: "ok"; session: AgySession; fresh: boolean }
  | { kind: "skip"; why: string }
  | { kind: "error"; events: CodexBrainEvent[] };

export class AgyAcpServers {
  private readonly live = new Map<string, AgyLive>();
  private readonly chains = new Map<string, Promise<unknown>>();
  /** Binaries whose `agy acp` didn't start or answer `initialize`: `-p` for them from then on. */
  private readonly broken = new Set<string>();
  private limits = { idleMs: AGY_ACP_IDLE_MS, maxPerAgent: AGY_ACP_MAX_PER_AGENT, maxTotal: AGY_ACP_MAX_TOTAL };
  private closed = false;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: AgyAcpServersOptions) {
    this.log = opts.log ?? (() => {});
  }

  /** Processes alive now. */
  get size() {
    return [...this.live.values()].filter((l) => !l.gone).length;
  }

  /** The processes (tests, diagnostics). */
  processes(): AgyAcpProcessInfo[] {
    return [...this.live.values()].map((l) => ({
      key: l.key,
      id: l.id,
      pid: l.child.pid,
      agentId: l.agentId,
      account: l.account,
      chat: l.chat,
      busy: l.busy,
      sessions: [...l.sessions.values()].map((s) => s.id),
    }));
  }

  /**
   * One Antigravity turn: on a kept `agy acp` when the flag takes it, else `viaP` (the `-p` turn, as before). Ends
   * with exactly one `done` or `error` either way. Never throws.
   */
  async turn(
    input: AntigravityTurnInput,
    opts: AntigravityTurnOptions,
    turn: AgyAcpTurn,
    viaP: () => Promise<void>,
  ): Promise<void> {
    const flag = readAgyAcpFlag(turn.runnerHome);
    if (!flag || !agyAcpOn(flag, turn.agentId, input.account.id)) {
      // Off (or off for them now): their idle processes go, and the turn runs as it always did.
      this.retire(turn.agentId, input.account.id);
      return viaP();
    }
    this.limits = {
      idleMs: this.opts.idleMs ?? flag.idleMs,
      maxPerAgent: flag.maxPerAgent,
      maxTotal: flag.maxTotal,
    };
    const chatKey = codexThreadKey(input.sessionId, input.account.id);
    const skip = async (why: string) => {
      this.log(`agy acp skipped: ${why}; -p (${input.sessionId.slice(0, 8)})`);
      // Its conversation goes on elsewhere: a copy loaded here is stale from now on.
      this.markStale(turn.agentId, chatKey);
      await viaP();
    };
    // What the process said of this turn: `-p` only for a turn it said nothing of, and always one end.
    let said = false;
    let ended = false;
    const tracked: AntigravityTurnOptions = {
      ...opts,
      emit: (e) => {
        said = true;
        if (e.type === "done" || e.type === "error") ended = true;
        opts.emit(e);
      },
    };
    const endless = (message: string) => {
      if (!ended) tracked.emit({ type: "error", code: "antigravity_failed", message, retryable: true });
      return null;
    };
    // Turns of one conversation wait for each other, whichever way they run.
    const convKey = `${turn.agentId}|${chatKey}`;
    const prev = this.chains.get(convKey) ?? Promise.resolve();
    const run = prev
      .catch(() => undefined)
      .then(async () => {
        const why = await this.decide(input, tracked, turn, flag, chatKey).then(
          (w) => (w === null ? endless("The Antigravity CLI ended without an answer.") : w),
          (err: unknown) => {
            this.log(`agy acp turn failed: ${err instanceof Error ? err.message : String(err)}`);
            return said ? endless("The Antigravity CLI's turn failed on this computer.") : "failed";
          },
        );
        if (why === null) return;
        // Never run again on `-p` what the process already began to say or do.
        if (said) endless("The Antigravity CLI stopped before the turn ended.");
        else await skip(why);
      });
    this.chains.set(convKey, run);
    try {
      await run;
    } finally {
      if (this.chains.get(convKey) === run) this.chains.delete(convKey);
    }
  }

  /** The turn on a process: null when it ran there (its events emitted), else why it goes to `-p`. */
  private async decide(
    input: AntigravityTurnInput,
    opts: AntigravityTurnOptions,
    turn: AgyAcpTurn,
    flag: AgyAcpFlag,
    chatKey: string,
  ): Promise<string | null> {
    const chat = input.chat === true;
    if (this.closed) return "closed";
    if (turn.perTurnSignIn) return "per-turn sign-in";
    if (turn.keepAlive === false) return "keepAlive";
    if (chat && !flag.chat) return "chat off";
    if (this.broken.has(opts.bin ?? AGY_BIN)) return "broken";
    if (opts.signal.aborted) {
      opts.emit(canceledEvent);
      return null;
    }
    const key = [turn.agentId, input.account.id, chat ? "chat" : "normal", input.cwd].join("|");
    const sig = this.signature(input, opts);
    let live = this.live.get(key);
    if (live && (live.gone || live.sig !== sig)) {
      if (live.busy) return "busy";
      this.drop(live, live.gone ? "exited" : "its settings changed");
      live = undefined;
    }
    if (live?.busy) return "busy";
    if (live && !live.caps.close) {
      // A stale copy can't be closed alone: the process goes, and the session loads in a new one.
      const s = live.sessions.get(chatKey);
      if (s && (s.stale || s.id !== opts.chats.get(chatKey))) {
        this.drop(live, "a stale conversation");
        live = undefined;
      }
    }
    try {
      prepareAgyHome(input.account.home, opts.mcpCommand);
      if (chat) {
        for (const name of [".agents", ".gemini"]) rmSync(path.join(input.cwd, name), { recursive: true, force: true });
        mkdirSync(input.cwd, { recursive: true });
      }
    } catch (err) {
      opts.emit({
        type: "error",
        code: "antigravity_failed",
        message: `Couldn't set up the agent's tools for the Antigravity CLI: ${(err as Error).message}`,
        retryable: true,
      });
      return null;
    }
    const warm = live !== undefined;
    if (!live) {
      if (!this.room(turn.agentId)) return "cap";
      const started = await this.start(key, sig, input, opts, turn, flag.trace);
      if (typeof started === "string") return started;
      live = started;
    }
    live.hooks.trace = flag.trace;
    return this.onLive(live, input, opts, turn, chatKey, warm);
  }

  /** What a process is started with: another value is another process. */
  private signature(input: AntigravityTurnInput, opts: AntigravityTurnOptions) {
    const env = Object.entries(opts.env ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return JSON.stringify({
      bin: opts.bin ?? AGY_BIN,
      mcp: opts.mcpCommand ?? null,
      socket: opts.socketPath ?? null,
      runnerHome: opts.runnerHome ?? null,
      home: input.account.home,
      // The agent's secrets and the turn's zone (`TZ`), hashed: never kept as they are.
      env: createHash("sha256").update(JSON.stringify(env)).digest("hex"),
      chat: input.chat === true,
      cwd: input.cwd,
      platform: opts.platform ?? process.platform,
    });
  }

  /** Room for one more process: the agent's cap, then the computer's, each by closing the least recently used idle one. */
  private room(agentId: string): boolean {
    const alive = (f: (l: AgyLive) => boolean) => [...this.live.values()].filter((l) => !l.gone && f(l)).length;
    const mine = (l: AgyLive) => l.agentId === agentId;
    while (alive(mine) >= this.limits.maxPerAgent) {
      const lru = this.lruIdle(mine);
      if (!lru) return false;
      this.drop(lru, "the agent's cap");
    }
    while (alive(() => true) >= this.limits.maxTotal) {
      const lru = this.lruIdle(mine) ?? this.lruIdle(() => true);
      if (!lru) return false;
      this.drop(lru, "the computer's cap");
    }
    return true;
  }

  private lruIdle(f: (l: AgyLive) => boolean): AgyLive | undefined {
    let lru: AgyLive | undefined;
    for (const l of this.live.values()) {
      if (l.busy || !f(l)) continue;
      if (!lru || l.lastUsed < lru.lastUsed) lru = l;
    }
    return lru;
  }

  /** A new `agy acp`, handshaken; why not (`-p`) as a string. */
  private async start(
    key: string,
    sig: string,
    input: AntigravityTurnInput,
    opts: AntigravityTurnOptions,
    turn: AgyAcpTurn,
    trace: boolean,
  ): Promise<AgyLive | string> {
    const platform = opts.platform ?? process.platform;
    const chat = input.chat === true;
    const bin = opts.bin ?? AGY_BIN;
    const id = randomUUID();
    const token = newMcpToken();
    // As `-p` builds it, with the process's bridge (its id and local token) instead of a run's.
    const base: NodeJS.ProcessEnv = {
      ...withoutContainers(chat ? withoutSignIns(process.env) : process.env),
      ...(opts.env ?? {}),
      [AGY_RUN_ENV]: id,
      [CODEX_MCP_ENV[0]]: token,
      ...(opts.socketPath ? { [CODEX_MCP_ENV[1]]: opts.socketPath } : {}),
      ...(opts.runnerHome ? { [CODEX_MCP_ENV[2]]: opts.runnerHome } : {}),
    };
    const env = accountEnv("antigravity", input.account.home, base, platform);
    let child: ChildProcess;
    try {
      const run = cliSpawn([bin], agyAcpArgs(chat), env.PATH, platform);
      child = (opts.spawn ?? this.opts.spawn ?? spawn)(run.file, run.args, {
        cwd: input.cwd,
        env: run.env ? { ...env, ...run.env } : env,
        stdio: ["pipe", "pipe", "pipe"],
        // Its own group, so `killTree` takes what it started along (not on Windows: a console of its own).
        detached: platform !== "win32",
        windowsHide: true,
        ...(run.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (err) {
      this.log(`agy acp didn't start: ${err instanceof Error ? err.message : String(err)}; using -p`);
      this.broken.add(bin);
      return "broken";
    }
    const hooks: AgyLive["hooks"] = { turn: null, trace, clean: (t) => t, stderr: null };
    const stderrText = new ConsoleDecoder();
    child.stderr?.on("data", (c: Buffer) => hooks.stderr?.(stderrText.write(c)));
    const conn = new AcpConnection(
      child.stdin as NonNullable<ChildProcess["stdin"]>,
      child.stdout as NonNullable<ChildProcess["stdout"]>,
      {
        onNotification: (method, params) => {
          if (hooks.trace) this.log(agyAcpTraceLine("in", method, params, hooks.clean));
          if (method !== "session/update" || !isRecord(params)) return;
          const t = hooks.turn;
          const sid = str(params.sessionId) || str(params.session_id);
          if (!t || sid !== t.sessionId) return;
          t.update(params.update ?? params.session_update);
        },
        onRequest: (method, params) => {
          if (hooks.trace) this.log(agyAcpTraceLine("in", method, params, hooks.clean));
          if (method !== "session/request_permission") {
            throw new AcpError(ACP_METHOD_NOT_FOUND, `Method not found: ${method}`);
          }
          // Between turns nobody asked for anything: refused.
          const reply = hooks.turn ? hooks.turn.permission(params) : agyAcpPermissionReply(params, "reject");
          if (hooks.trace) {
            const picked = reply.outcome.outcome === "selected" ? reply.outcome.optionId : "cancelled";
            const kind = str(
              arr(rec(params).options)
                .filter(isRecord)
                .find((o) => str(o.optionId) === picked)?.kind,
            );
            this.log(`agy acp trace answer ${method} ${kind || picked}`.slice(0, 200));
          }
          return reply;
        },
      },
    );
    const live: AgyLive = {
      key,
      id,
      token,
      agentId: turn.agentId,
      account: input.account.id,
      chat,
      cwd: input.cwd,
      sig,
      child,
      conn,
      caps: { load: false, resume: false, close: false, version: "" },
      exited: Promise.resolve(),
      gone: false,
      dropped: false,
      bridge: null,
      sessions: new Map(),
      busy: false,
      lastUsed: Date.now(),
      idleSince: awakeClock.read(),
      idleTimer: null,
      hooks,
    };
    live.exited = new Promise<void>((resolve) => {
      let settled = false;
      const end = (why: string) => {
        if (settled) return;
        settled = true;
        live.gone = true;
        conn.close(new Error(why));
        // Gone while idle: forgotten; the next turn starts another (its sessions load again).
        if (!live.busy && !live.dropped) this.drop(live, "exited");
        resolve();
      };
      const proc = child as unknown as EventEmitter;
      proc.on("error", (err: Error) => end(err.message));
      proc.on("close", (code: number | null) => end(`The Antigravity CLI exited with code ${code ?? "?"}`));
    });
    try {
      if (trace) this.log(agyAcpTraceLine("out", "initialize", {}, hooks.clean));
      const init = await inTime(
        conn.request<unknown>("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "agentes-runner", version: "1" },
        }),
        this.opts.startTimeoutMs ?? SETUP_TIMEOUT_MS,
        "The Antigravity CLI took too long to start",
      );
      if (trace) this.log(agyAcpTraceLine("in", "initialize result", init, hooks.clean));
      live.caps = agyAcpCaps(init);
    } catch (err) {
      // An older CLI without `acp`, a refused handshake, no answer: `-p` for this binary from now on.
      this.log(`agy acp handshake failed (${acpWords(err).slice(0, 200)}); using -p`);
      this.broken.add(bin);
      live.dropped = true;
      conn.close();
      killTree(child, "SIGKILL");
      return "broken";
    }
    // The runner began to stop during the handshake: nothing would close this process.
    if (this.closed) {
      live.dropped = true;
      conn.close();
      killTree(child, "SIGKILL");
      return "closed";
    }
    const bridge: McpTaskInfo = {
      token,
      missionId: "",
      running: false,
      idle: true,
      cwd: input.cwd,
      folder: turn.folder,
    };
    live.bridge = bridge;
    this.opts.runs.set(id, bridge);
    this.live.set(key, live);
    this.log(`agy acp for ${turn.agentId.slice(0, 8)} started (${live.caps.version || "?"})`);
    return live;
  }

  /** A request of ours, traced when the flag says so. */
  private rpc<T = unknown>(live: AgyLive, method: string, params: unknown): Promise<T> {
    const clean = live.hooks.clean;
    if (live.hooks.trace) this.log(agyAcpTraceLine("out", method, params, clean));
    return live.conn.request<T>(method, params).then(
      (r) => {
        if (live.hooks.trace) this.log(agyAcpTraceLine("in", `${method} result`, r, clean));
        return r;
      },
      (err: unknown) => {
        if (live.hooks.trace) {
          const error = err instanceof AcpError ? { code: err.code, message: err.message } : { message: "closed" };
          this.log(agyAcpTraceLine("in", `${method} error`, { error }, clean));
        }
        throw err;
      },
    );
  }

  /** Our bridge on a session (`mcpServers`): the process's, the same as its `mcp_config.json`. */
  private bridgeOf(live: AgyLive, opts: AntigravityTurnOptions) {
    return opencodeBridge({
      runId: live.id,
      token: live.token,
      ...(opts.mcpCommand ? { command: opts.mcpCommand } : {}),
      ...(opts.socketPath ? { socketPath: opts.socketPath } : {}),
      runnerHome: opts.runnerHome ?? "",
    });
  }

  private async onLive(
    live: AgyLive,
    input: AntigravityTurnInput,
    opts: AntigravityTurnOptions,
    turn: AgyAcpTurn,
    chatKey: string,
    warm: boolean,
  ): Promise<string | null> {
    live.busy = true;
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    const clean = (t: string) => (opts.redact ? opts.redact(t) : t);
    live.hooks.clean = clean;
    // The bridge relays for this run now, with its server token.
    this.opts.runs.set(live.id, {
      token: live.token,
      missionId: "",
      running: true,
      cwd: input.cwd,
      folder: turn.folder,
      runId: input.runId,
      serverToken: input.mcp.token,
      ...(opts.redact ? { redact: opts.redact } : {}),
    });
    try {
      return await this.runOn(live, input, opts, turn, chatKey, warm);
    } finally {
      live.busy = false;
      live.hooks.turn = null;
      live.hooks.stderr = null;
      live.hooks.clean = (t) => t;
      live.lastUsed = Date.now();
      if (live.bridge && this.opts.runs.has(live.id)) this.opts.runs.set(live.id, live.bridge);
      if (live.gone && !live.dropped) this.drop(live, "exited");
      else if (this.live.get(live.key) === live && !live.dropped) this.armIdle(live);
    }
  }

  /** The session of our conversation on this process: loaded already, resumed or loaded, or a new one. */
  private async openSession(
    live: AgyLive,
    input: AntigravityTurnInput,
    opts: AntigravityTurnOptions,
    chatKey: string,
  ): Promise<Opened> {
    const setup = <T>(p: Promise<T>) =>
      inTime(p, this.opts.startTimeoutMs ?? SETUP_TIMEOUT_MS, "The Antigravity CLI took too long to answer");
    const clean = live.hooks.clean;
    const authFailed = (err: unknown): Opened => ({
      kind: "error",
      events: antigravityProblem(clean(acpWords(err)), { auth: true }),
    });
    const stored = opts.chats.get(chatKey);
    let s = live.sessions.get(chatKey);
    if (s && (s.stale || s.id !== stored)) {
      // A copy older than the conversation (a turn ran on `-p` meanwhile): closed here, loaded again.
      const old = s;
      live.sessions.delete(chatKey);
      s = undefined;
      if (live.caps.close) {
        try {
          await setup(this.rpc(live, "session/close", { sessionId: old.id }));
        } catch (err) {
          if (!(err instanceof AcpError)) return { kind: "skip", why: "died" };
        }
      }
    }
    if (s) return { kind: "ok", session: s, fresh: false };
    const mcpServers = [this.bridgeOf(live, opts)];
    if (stored) {
      const method = live.caps.resume ? "session/resume" : live.caps.load ? "session/load" : null;
      // Nothing to take it up with: a new session would leave its turns behind.
      if (!method) return { kind: "skip", why: "no load" };
      try {
        // A load replays the history as updates: none of them is this turn's (no hooks yet).
        const r = await setup(this.rpc(live, method, { sessionId: stored, cwd: input.cwd, mcpServers }));
        this.fit(live);
        const loaded = sessionOf(stored, r);
        live.sessions.set(chatKey, loaded);
        return { kind: "ok", session: loaded, fresh: false };
      } catch (err) {
        if (!(err instanceof AcpError)) return { kind: "skip", why: "died" };
        if (acpAuth(err)) return authFailed(err);
        // Lost (another home, a cleaned folder): a new session, with the context again, as `-p` does.
        this.log(`agy acp: conversation ${stored.slice(0, 8)} not loaded (${clean(acpWords(err)).slice(0, 120)})`);
        opts.chats.delete(chatKey);
      }
    }
    try {
      const r = await setup(this.rpc(live, "session/new", { cwd: input.cwd, mcpServers }));
      const id = str(rec(r).sessionId) || str(rec(r).session_id);
      if (!id) return { kind: "skip", why: "no session" };
      return { kind: "ok", session: sessionOf(id, r), fresh: true };
    } catch (err) {
      if (!(err instanceof AcpError)) return { kind: "skip", why: "died" };
      if (acpAuth(err)) return authFailed(err);
      this.log(`agy acp: no new session (${clean(acpWords(err)).slice(0, 120)})`);
      return { kind: "skip", why: "session" };
    }
  }

  /** Room for one more loaded session: the least recently used one closes. */
  private fit(live: AgyLive) {
    while (live.sessions.size >= AGY_ACP_MAX_SESSIONS) {
      let lru: [string, AgySession] | undefined;
      for (const entry of live.sessions) if (!lru || entry[1].lastUsed < lru[1].lastUsed) lru = entry;
      if (!lru) return;
      live.sessions.delete(lru[0]);
      if (live.caps.close) void this.rpc(live, "session/close", { sessionId: lru[1].id }).catch(() => undefined);
    }
  }

  /**
   * The turn's model, effort and mode on the session, each changed only when it differs. Null when set; else why the
   * turn goes to `-p` (before any prompt: it never thinks with another model).
   */
  private async tune(
    live: AgyLive,
    s: AgySession,
    input: AntigravityTurnInput,
    profile: CommandProfile,
  ): Promise<string | null> {
    const sessionId = s.id;
    const ask = async (method: string, params: Record<string, unknown>): Promise<boolean> => {
      try {
        const r = await inTime(
          this.rpc(live, method, { sessionId, ...params }),
          this.opts.startTimeoutMs ?? SETUP_TIMEOUT_MS,
          "The Antigravity CLI took too long to answer",
        );
        Object.assign(s, sessionOf(sessionId, r, s));
        return true;
      } catch {
        return false;
      }
    };
    // Everything the turn needs is checked before anything changes: a turn that goes to `-p` leaves the session as it was.
    const model = input.model && s.model !== input.model ? input.model : undefined;
    const modelBy = !model
      ? undefined
      : s.modelOption?.values.includes(model)
        ? "config"
        : s.models.includes(model)
          ? "set_model"
          : null;
    if (modelBy === null) return "model";
    const level = agyEffort(input.effort, input.model);
    let effortValue: string | undefined;
    if (level) {
      if (!s.effort) return "effort";
      if (s.effort.current?.toLowerCase() !== level) {
        effortValue = s.effort.values.find((v) => v.toLowerCase() === level);
        if (!effortValue) return "effort";
      }
    }
    // `work` takes edits without asking when the CLI has such a mode; nothing else may run unasked.
    const work = profile === "work" && input.chat !== true;
    const fine = (m: string) => !LOOSE_MODE.test(m) && (work || !EDITS_MODE.test(m));
    const want = work ? s.modes.find((m) => EDITS_MODE.test(m)) : undefined;
    const modeTo = want
      ? s.mode !== want
        ? want
        : undefined
      : s.mode !== undefined && !fine(s.mode)
        ? (s.modes.find(fine) ?? null)
        : undefined;
    if (modeTo === null) return "mode";

    const failed = (why: string) => (live.gone ? "died" : why);
    if (model && modelBy === "config" && s.modelOption) {
      if (!(await ask("session/set_config_option", { configId: s.modelOption.configId, value: model }))) {
        return failed("model");
      }
      s.model = model;
    } else if (model && modelBy === "set_model") {
      if (!(await ask("session/set_model", { modelId: model }))) return failed("model");
      s.model = model;
    }
    if (effortValue && s.effort) {
      const configId = s.effort.configId;
      if (!(await ask("session/set_config_option", { configId, value: effortValue }))) return failed("effort");
      if (s.effort) s.effort.current = effortValue;
    }
    if (modeTo) {
      if (!(await ask("session/set_mode", { modeId: modeTo }))) return failed("mode");
      s.mode = modeTo;
    }
    return null;
  }

  /** One turn on the process: its session, the prompt, its events; one `done` or `error`, or why it goes to `-p`. */
  private async runOn(
    live: AgyLive,
    input: AntigravityTurnInput,
    opts: AntigravityTurnOptions,
    turn: AgyAcpTurn,
    chatKey: string,
    warm: boolean,
  ): Promise<string | null> {
    const platform = opts.platform ?? process.platform;
    const chat = input.chat === true;
    const profile = input.profile ?? "work";
    const clean = live.hooks.clean;
    const hold = opts.redact ? (opts.redactHold ?? 0) : 0;
    let emitted = false;
    const emit = (event: CodexBrainEvent) => {
      if (!emitted) turn.warm?.(warm);
      emitted = true;
      opts.emit(event);
    };
    let stderr = "";
    live.hooks.stderr = (text) => {
      stderr = keepStderr(stderr, text, clean, hold);
    };

    // One retry, as a new session, when Google refused a resumed conversation before the turn did anything.
    for (let attempt = 0; ; attempt++) {
      // A retry reads only its own `AGY_ERROR` lines.
      stderr = "";
      const opened = await this.openSession(live, input, opts, chatKey);
      if (opened.kind === "skip") {
        if (opened.why === "died") this.drop(live, "died");
        return emitted ? this.failed(emit, "The Antigravity CLI stopped before the turn began.") : opened.why;
      }
      if (opened.kind === "error") {
        for (const e of opened.events) emit(e);
        return null;
      }
      const { session, fresh } = opened;
      const tuned = await this.tune(live, session, input, profile);
      if (tuned !== null) {
        if (tuned === "died") this.drop(live, "died");
        return emitted ? this.failed(emit, "The Antigravity CLI stopped before the turn began.") : tuned;
      }
      if (opts.signal.aborted) {
        emit(canceledEvent);
        return null;
      }
      const sessionId = session.id;
      const reader = new AgyAcpTurnReader({
        ...(chat ? { chat: true } : {}),
        ...(opts.redact ? { redact: opts.redact, hold } : {}),
      });
      const st = {
        admitted: !fresh,
        refused: null as string | null,
        stopping: null as "canceled" | "breach" | null,
        killed: false,
        killTimer: undefined as ReturnType<typeof setTimeout> | undefined,
      };
      // The session holds the prompt (and the context it led with) once the CLI took it: kept for the next turn.
      const admit = () => {
        session.lastUsed = Date.now();
        if (st.admitted) return;
        st.admitted = true;
        this.fit(live);
        live.sessions.set(chatKey, session);
        opts.chats.set(chatKey, sessionId);
      };
      const stop = (why: "canceled" | "breach") => {
        if (st.stopping) return;
        st.stopping = why;
        live.conn.notify("session/cancel", { sessionId });
        const kill = () => {
          st.killed = true;
          killTree(live.child, "SIGKILL");
        };
        // A tool of its own in a `chat` turn: no waiting for it to run.
        if (why === "breach") kill();
        else st.killTimer = setTimeout(kill, this.opts.cancelWaitMs ?? CANCEL_WAIT_MS);
      };
      live.hooks.turn = {
        sessionId,
        update: (u) => {
          if (st.stopping === "breach") return;
          admit();
          const events = reader.update(u);
          if (reader.breach) return stop("breach");
          for (const e of events) emit(e);
        },
        permission: (params) => {
          const p = rec(params);
          const sid = str(p.sessionId) || str(p.session_id);
          if (sid && sid !== sessionId) return agyAcpPermissionReply(params, "reject");
          const call = rec(p.toolCall ?? p.tool_call);
          const answer = agyAcpPermission(call, { chat, profile, roots: [input.cwd] });
          if (answer === "reject") {
            st.refused ??= labelOf(call, 120);
            if (chat) {
              reader.breach ??= `The Antigravity CLI asked to use a tool of its own (${labelOf(call, 64)}), so the turn stopped.`;
              stop("breach");
            }
          }
          return agyAcpPermissionReply(params, answer);
        },
      };
      const onAbort = () => stop("canceled");
      opts.signal.addEventListener("abort", onAbort, { once: true });
      const text = agyAcpPromptText(
        cursorPrompt(input.system, input.prompt, fresh, promptMaxOn(platform), promptBytesOn(platform)),
      );
      const answer = await this.rpc<unknown>(live, "session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      }).then(
        (result) => ({ ok: true as const, result }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      opts.signal.removeEventListener("abort", onAbort);
      clearTimeout(st.killTimer);
      live.hooks.turn = null;

      if (st.stopping === "breach") {
        // Never used again after a breach, whatever it did since.
        this.drop(live, "a tool of its own in a chat turn", true);
        emit({
          type: "error",
          code: "tools_not_locked",
          message: reader.breach ?? "The Antigravity CLI used a tool of its own, so the turn stopped.",
        });
        return null;
      }
      for (const e of reader.flush()) emit(e);
      if (st.stopping === "canceled") {
        // Stopped in time: the process stays; killed: it goes.
        if (st.killed || live.gone) this.drop(live, "canceled", true);
        emit(canceledEvent);
        return null;
      }
      if (answer.ok) {
        admit();
        for (const e of reader.usage(answer.result, input.model)) emit(e);
        const r = rec(answer.result);
        const stopReason = str(r.stopReason) || str(r.stop_reason);
        const said = reader.text();
        if (stopReason === "cancelled") {
          const asked = st.refused ? clean(st.refused).slice(0, 120) : "";
          emit({
            type: "error",
            code: "antigravity_failed",
            message: asked
              ? `The Antigravity CLI asked for permission (${asked}), which this agent may not do here, so the turn stopped.`
              : "The Antigravity CLI stopped the turn by itself.",
            retryable: true,
          });
          return null;
        }
        if (stopReason === "refusal" && !said) {
          emit({ type: "error", code: "model_refused", message: "The model refused to answer." });
          return null;
        }
        emit({ type: "done", text: said, session: { id: input.sessionId } });
        return null;
      }
      const err = answer.error;
      if (!(err instanceof AcpError) || live.gone) {
        // The process went mid-turn. Nothing out of the turn yet: `-p` once. Something done: never again.
        this.drop(live, "died mid-turn");
        if (!emitted && !reader.acted && !reader.said) return "died";
        emit({
          type: "error",
          code: "antigravity_failed",
          message: "The Antigravity CLI stopped in the middle of the turn, after it had begun to act.",
          retryable: true,
          worked: true,
        });
        return null;
      }
      // Its `AGY_ERROR` line comes on stderr, another pipe than the answer: a moment for it to arrive.
      await new Promise((r) => setTimeout(r, STDERR_SETTLE_MS));
      const shown = clean(stderr);
      const agyError = parseAgyError(shown, clean);
      const said = agyError?.message ?? acpWords(err);
      const why = refusedWords(said);
      if (agyError?.refused || AGY_REFUSED.test(why)) {
        // That conversation can't go on: forgotten, so the next turn starts a new one with the context. A resumed
        // one refused before it did anything starts over at once.
        opts.chats.delete(chatKey);
        live.sessions.delete(chatKey);
        if (live.caps.close) void this.rpc(live, "session/close", { sessionId }).catch(() => undefined);
        if (!fresh && attempt === 0 && !emitted && !reader.acted && !reader.said) continue;
      }
      for (const e of antigravityProblem(clean(why), {
        worked: reader.worked || reader.acted || emitted,
        limit: agyError?.limit ?? false,
        auth: (agyError?.auth ?? false) || acpAuth(err),
        ...(opts.now ? { now: opts.now() } : {}),
      }))
        emit(e);
      return null;
    }
  }

  private failed(emit: (e: CodexBrainEvent) => void, message: string): null {
    emit({ type: "error", code: "antigravity_failed", message, retryable: true });
    return null;
  }

  /** A turn of this conversation ran elsewhere: the copies loaded here are stale. */
  private markStale(agentId: string, chatKey: string) {
    for (const l of this.live.values()) {
      if (l.agentId !== agentId) continue;
      const s = l.sessions.get(chatKey);
      if (s) s.stale = true;
    }
  }

  /** The flag no longer takes an agent or account: its idle processes close. */
  private retire(agentId: string, account: string) {
    for (const l of [...this.live.values()]) {
      if (l.busy || l.agentId !== agentId || l.account !== account) continue;
      this.drop(l, "the flag is off");
    }
  }

  private armIdle(live: AgyLive) {
    live.idleSince = awakeClock.read();
    this.checkIdle(live, this.limits.idleMs);
  }

  /** Idle time is awake time: a timer that fires after the computer slept finds less and waits on. */
  private checkIdle(live: AgyLive, waitMs: number) {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = setTimeout(() => {
      live.idleTimer = null;
      if (live.busy || live.dropped) return;
      const left = this.limits.idleMs - (awakeClock.read() - live.idleSince);
      if (left > 0) return this.checkIdle(live, left);
      this.drop(live, "idle");
    }, waitMs);
    live.idleTimer.unref?.();
  }

  /** Memory is short: the least recently used idle process closes. False when none is idle. */
  reclaimIdle(): boolean {
    const lru = this.lruIdle(() => true);
    if (!lru) return false;
    this.drop(lru, "memory");
    return true;
  }

  /** Out of the pool: its bridge entry goes, its input ends, and its tree is killed if it lingers (at once: `now`). */
  private drop(live: AgyLive, why: string, now = false) {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    if (this.live.get(live.key) === live) this.live.delete(live.key);
    this.opts.runs.delete(live.id);
    live.bridge = null;
    if (live.dropped) return;
    live.dropped = true;
    live.hooks.turn = null;
    this.log(`agy acp for ${live.agentId.slice(0, 8)} closed (${why})`);
    live.conn.close();
    if (live.gone) return;
    if (now) {
      killTree(live.child, "SIGKILL");
      return;
    }
    try {
      live.child.stdin?.end();
    } catch {}
    const t = setTimeout(() => {
      if (live.gone) return;
      killTree(live.child, "SIGTERM");
      const k = setTimeout(() => {
        if (!live.gone) killTree(live.child, "SIGKILL");
      }, CLOSE_GRACE_MS);
      k.unref?.();
    }, CLOSE_GRACE_MS);
    t.unref?.();
  }

  /** The runner is exiting: every process is killed with its tree, and its bridge entry goes. */
  close() {
    this.closed = true;
    for (const l of [...this.live.values()]) {
      this.drop(l, "the runner is stopping", true);
    }
  }
}
