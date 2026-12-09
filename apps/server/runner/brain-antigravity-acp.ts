import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import { lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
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
 *   process busy with another conversation (or still starting) sends the turn to `-p`; turns of one conversation wait
 *   for each other, on `-p` too. A key and a place under the caps are taken before the process is spawned.
 * - Our MCP bridge is the process's (`AGENTES_MCP_RUN` = its id, a local token), as `codex app-server`'s: idle (every
 *   call refused) except while a prompt runs, when the turn's run and server token are swapped in. It reaches the CLI
 *   both through the home's `mcp_config.json` and through `mcpServers` on the session, the same command, id and token.
 *   A call it relayed means the turn acted: never sent again on `-p`.
 * - Our conversation → the CLI's lives in the same `antigravity-chats.json` as `-p`'s. A session loaded here is used
 *   as it is; a stored one is resumed (`session/resume`, else `session/load`, whose replayed history is skipped); none,
 *   or one the CLI no longer has, starts a new one with the engine's context leading the first prompt. A conversation
 *   that took a turn elsewhere (`-p`, another process) is stale here: closed and loaded again before its next prompt.
 *   A session the CLI holds is let go only by a `session/close` it confirmed; else the process retires.
 * - Model and effort only when the session offers them (`set_config_option`, `set_model`); otherwise `-p`, before any
 *   prompt. The session's mode must be one it lists; `work` asks for the CLI's accept-edits mode when it lists one
 *   that isn't loose. A request for permission is answered by `agyAcpPermission` (never "always"). A prompt that
 *   starts with "/" leads with a line, so it reaches the model as text.
 * - `chat`: every tool call that isn't our server's, a subagent, anything unknown or unreadable, a frame of another
 *   method or session, or a request for permission that isn't ours stops the turn (`tools_not_locked`) and the
 *   process is killed and never used again; before the prompt too, except a load's replayed history.
 * - Errors as `-p` reads them (`AGY_ERROR` lines, `antigravityProblem`); "Authentication required" is
 *   `not_logged_in` (never `authenticate`). A process that doesn't start or answer `initialize` sends every turn of
 *   that binary to `-p` from then on; one that dies before a turn did anything sends that turn to `-p`.
 * - `trace` in the flag: one log line per ACP frame, with its shape only (known methods, key names, types, lengths,
 *   counts, labels of closed lists), never an id, a title, the CLI's words or a value. Errors in the log likewise.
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
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

/** A step that took too long (`inTime`). */
class TimeUp extends Error {}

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

/** The CLI's mode that takes edits without asking (`--mode accept-edits` on `-p`). */
const EDITS_MODE = /accept.?edits|auto.?edit/i;
/** Modes that would let anything run unasked: never ours. */
const LOOSE_MODE = /yolo|bypass|dangerous|full.?access|skip.?perm/i;

/** A mode a turn may run in: never a loose one, and one that takes edits unasked only in `work` (not `chat`). */
export function agyAcpModeFine(mode: string, work: boolean): boolean {
  return !LOOSE_MODE.test(mode) && (work || !EDITS_MODE.test(mode));
}

const kindOf = (update: Record<string, unknown>) => str(update.sessionUpdate) || str(update.session_update);
const callIdOf = (call: Record<string, unknown>) => str(call.toolCallId) || str(call.tool_call_id);
/** The mode a `current_mode_update` says the session is in now; "" for anything else. */
const modeOf = (update: unknown) =>
  isRecord(update) && kindOf(update) === "current_mode_update"
    ? str(update.currentModeId) || str(update.current_mode_id) || str(update.modeId)
    : "";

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
const hasInput = (call: Record<string, unknown>) => call.rawInput !== undefined || call.raw_input !== undefined;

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

/** A call's name for the transcript and the turn's error (cut). */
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

/** What a `chat` turn saw of a call of ours when it let it by: every later update of it must say the same. */
export interface AgyAcpCallIdentity {
  kind: string;
  title: string;
  /** `ServerName` of its input (`call_mcp_tool`), "" when none. */
  server: string;
}

const identityOf = (call: Record<string, unknown>): AgyAcpCallIdentity => {
  const input = inputOf(call);
  return {
    kind: str(call.kind),
    title: str(call.title),
    server: str(input.ServerName) || str(input.serverName) || str(input.server_name),
  };
};

/**
 * A `chat` turn's guard over one `session/update`, closed on doubt: an update it can't read, a tool call that isn't
 * our server's (or has no id), a subagent, or an update of a kind it doesn't know stops the turn. `ours`: the turn's
 * calls found to be ours, with what they said then; a later update of one may come without its name, but whatever
 * else it says (kind, title, server) must still match. Null when the update is fine.
 */
export function agyAcpChatBreach(update: unknown, ours: Map<string, AgyAcpCallIdentity>): string | null {
  const stop = (why: string) => `${why}, so the turn stopped.`;
  if (!isRecord(update)) return stop("The Antigravity CLI sent an update this turn can't read");
  const kind = kindOf(update);
  if (rec(rec(update._meta).antigravity).subagent !== undefined || SUBAGENT.test(kind)) {
    return stop("The Antigravity CLI started another agent");
  }
  if (kind === "tool_call" || kind === "tool_call_update") {
    const id = callIdOf(update);
    if (!id) return stop("The Antigravity CLI sent a tool call without its id");
    const was = ours.get(id);
    if (was) {
      const now = identityOf(update);
      const same =
        (!now.kind || now.kind === was.kind) &&
        (!now.title || now.title === was.title) &&
        (!hasInput(update) || now.server === was.server);
      if (!same) return stop("The Antigravity CLI changed what one of our tool calls was");
      if (namesOf(update).length === 0 || agyAcpToolIsOurs(update)) return null;
    } else if (agyAcpToolIsOurs(update)) {
      ours.set(id, identityOf(update));
      return null;
    }
    const label = labelOf(update, 64);
    if (SUBAGENT.test(label)) return stop("The Antigravity CLI started another agent");
    return stop(`The Antigravity CLI used a tool of its own (${label})`);
  }
  if (CHAT_QUIET.has(kind)) return null;
  return stop(`The Antigravity CLI sent something this turn doesn't allow (${kind.slice(0, 64) || "unknown"})`);
}

/** Whether `p` is `root` or inside it (as written). */
const within = (root: string, p: string) => {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/**
 * Where `p` lands on disk: every link followed as far as something exists, the rest as written. Null when it can't be
 * told (a link that leads nowhere, which a write would follow out; an unreadable link).
 */
function realOf(p: string): string | null {
  const rest: string[] = [];
  let at = path.resolve(p);
  for (;;) {
    let there = false;
    try {
      lstatSync(at);
      there = true;
    } catch {}
    if (there) {
      try {
        return path.join(realpathSync(at), ...rest);
      } catch {
        return null;
      }
    }
    const up = path.dirname(at);
    if (up === at) return null;
    rest.unshift(path.basename(at));
    at = up;
  }
}

/** A `..` step anywhere: the kernel takes it after a link, `path.resolve` before; never let one by. */
const UP_STEP = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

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
 * `chat` turn nothing else; in `work` an edit of files that are all inside `roots` (absolute, no `..`, inside both as
 * written and once every link is followed); anything else is refused, as nobody approves anything on `-p`. Beside
 * `--sandbox`, never instead of it.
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
  const realRoots = o.roots.map(realOf).filter((r): r is string => r !== null);
  const confined = (f: string) => {
    if (!path.isAbsolute(f) || UP_STEP.test(f) || !o.roots.some((r) => within(r, f))) return false;
    const real = realOf(f);
    return real !== null && realRoots.some((r) => within(r, real));
  };
  return files.every(confined) ? "allow" : "reject";
}

export type AgyAcpPermissionReply = {
  outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
};

const optionIdOf = (o: Record<string, unknown>) => str(o.optionId) || str(o.option_id);

/** The option that says the answer: `allow_once` only (never "always"), else a `reject…` one; none: cancelled. */
export function agyAcpPermissionReply(params: unknown, answer: "allow" | "reject"): AgyAcpPermissionReply {
  const options = arr(rec(params).options).filter(isRecord);
  const kind = (o: Record<string, unknown>) => str(o.kind);
  const pick =
    answer === "allow"
      ? options.find((o) => kind(o) === "allow_once")
      : (options.find((o) => kind(o) === "reject_once") ?? options.find((o) => kind(o).startsWith("reject")));
  const id = pick ? optionIdOf(pick) : "";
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
  private readonly ours = new Map<string, AgyAcpCallIdentity>();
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
    if (this.breach) return [];
    if (this.opts.chat) {
      // Before anything else, an update it can't read included.
      const breach = agyAcpChatBreach(update, this.ours);
      if (breach) {
        this.breach = breach;
        return [];
      }
    }
    if (!isRecord(update)) return [];
    const kind = kindOf(update);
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
    const id = callIdOf(update);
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

// ── The trace ───────────────────────────────────────────────────────────────

/** ACP's methods this runner speaks or answers: any other is "other" in the trace. */
const TRACE_METHODS = new Set([
  "initialize",
  "authenticate",
  "session/new",
  "session/load",
  "session/resume",
  "session/close",
  "session/prompt",
  "session/cancel",
  "session/set_mode",
  "session/set_model",
  "session/set_config_option",
  "session/update",
  "session/request_permission",
]);
const TRACE_UPDATES = new Set([...CHAT_QUIET, "tool_call", "tool_call_update"]);
/** The Antigravity CLI's own tools a trace may name (read off its catalog); ours are "ours", the rest "other". */
const TRACE_TOOLS = new Set([
  "run_command",
  "command_status",
  "send_command_input",
  "read_terminal",
  "view_file",
  "view_file_outline",
  "view_code_item",
  "list_dir",
  "find_by_name",
  "grep_search",
  "codebase_search",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "read_url_content",
  "search_web",
  "browser_subagent",
  "invoke_subagent",
  "generate_image",
  "call_mcp_tool",
]);
const TOOL_KINDS = new Set(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode"]);
const TOOL_STATUS = new Set(["pending", "in_progress", "completed", "failed"]);
const OPTION_KINDS = new Set(["allow_once", "allow_always", "reject_once", "reject_always"]);
const STOP_REASONS = new Set(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]);
const CONTENT_TYPES = new Set(["text", "image", "audio", "resource", "resource_link", "content", "diff", "terminal"]);
const CONFIG_IDS = new Set(["model", "mode", "thought_level", "effort", "reasoning", "thinking"]);
const TRACE_MODES = new Set(["default", "plan", "ask", "code", "architect", "agent"]);

/** A value of a closed list, or "other"; "" when there is none. */
const labelIn = (v: unknown, known: ReadonlySet<string>) => {
  const s = str(v);
  return s ? (known.has(s) ? s : "other") : "";
};
/** A method for the trace: one of `TRACE_METHODS` (with " result" or " error" after it), else "other". */
function traceMethod(method: string): string {
  const [base = "", phase, ...more] = method.split(" ");
  if (!TRACE_METHODS.has(base) || more.length > 0) return "other";
  if (phase === undefined) return base;
  return phase === "result" || phase === "error" ? `${base} ${phase}` : "other";
}
const keyName = (k: string) => (/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(k) ? k : "?");
const keysOf = (o: Record<string, unknown>) => Object.keys(o).slice(0, 24).map(keyName).join(",");
const modeLabel = (m: string) =>
  LOOSE_MODE.test(m) ? "loose" : EDITS_MODE.test(m) ? "edits" : TRACE_MODES.has(m) ? m : "other";

/**
 * One trace line (`trace` in the flag): a frame's shape only. Its direction and method (known ones, else "other"), key
 * names, types, lengths, counts and labels of closed lists (update kinds, the CLI's own tool names, a tool's kind and
 * status, permission options' kinds, stop reasons, kinds of mode). Never an id (session, call, option, model), a
 * title, the CLI's words in an error, a message, a tool's input or output, an env or a token.
 */
export function agyAcpTraceLine(dir: "in" | "out", method: string, payload: unknown): string {
  const p = rec(payload);
  const parts = [`agy acp trace ${dir} ${traceMethod(method)}`, `keys=${keysOf(p)}`];
  const raw = p.update ?? p.session_update;
  const update = isRecord(raw) ? raw : null;
  if (update) parts.push(`update=${labelIn(kindOf(update), TRACE_UPDATES) || "none"}`);
  else if (raw !== undefined) parts.push(`update=${raw === null ? "null" : typeof raw}`);
  const call = update ?? (isRecord(p.toolCall) ? p.toolCall : isRecord(p.tool_call) ? p.tool_call : null);
  if (call) {
    parts.push(`ukeys=${keysOf(call)}`);
    const input = inputOf(call);
    const names = namesOf(call).map((n) =>
      isOurAgyToolCall(n, { parameters: input }) ? "ours" : TRACE_TOOLS.has(n) ? n : "other",
    );
    if (names.length) parts.push(`names=${names.join("|")}`);
    if (str(call.title)) parts.push(`title=${str(call.title).length}`);
    if (str(call.kind)) parts.push(`kind=${labelIn(call.kind, TOOL_KINDS)}`);
    if (str(call.status)) parts.push(`status=${labelIn(call.status, TOOL_STATUS)}`);
    if (Object.keys(input).length) parts.push(`inputKeys=${keysOf(input)}`);
    const meta = rec(call._meta);
    if (Object.keys(meta).length) parts.push(`metaKeys=${keysOf(meta)}`);
    if (Array.isArray(call.content)) parts.push(`content=${call.content.length}`);
    else if (isRecord(call.content)) parts.push(`content=${labelIn(call.content.type, CONTENT_TYPES) || "none"}`);
  }
  const options = arr(p.options).filter(isRecord);
  if (options.length) parts.push(`options=${options.map((o) => labelIn(o.kind, OPTION_KINDS) || "none").join(",")}`);
  const error = rec(p.error);
  if (error.code !== undefined || error.message !== undefined) {
    const code = typeof error.code === "number" && Number.isFinite(error.code) ? String(error.code) : "?";
    parts.push(`error=${code}:${str(error.message).length}`);
  }
  const usage = [p.usage, rec(p._meta).usage].find(isRecord);
  if (usage) {
    const counts = Object.entries(usage)
      .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
      .map(([k, v]) => `${keyName(k)}:${v}`);
    parts.push(`usage=${counts.join(",")}`);
  }
  const stop = p.stopReason ?? p.stop_reason;
  if (str(stop)) parts.push(`stop=${labelIn(stop, STOP_REASONS)}`);
  const models = rec(p.models);
  if (Object.keys(models).length) {
    const listed = arr(models.availableModels ?? models.available_models).length;
    const current = str(models.currentModelId) || str(models.current_model_id);
    parts.push(`models=${listed}${current ? "+current" : ""}`);
  }
  const modes = rec(p.modes);
  if (Object.keys(modes).length) {
    const ids = arr(modes.availableModes ?? modes.available_modes).map((m) => modeLabel(str(rec(m).id)));
    const current = str(modes.currentModeId) || str(modes.current_mode_id);
    parts.push(`modes=${current ? modeLabel(current) : "none"}[${ids.join(",")}]`);
  }
  const config = arr(p.configOptions ?? p.config_options).filter(isRecord);
  if (config.length) {
    const shown = config.map(
      (c) =>
        `${labelIn(c.id, CONFIG_IDS) || "none"}:${labelIn(c.category, CONFIG_IDS) || "none"}=${valuesOf(c).length}`,
    );
    parts.push(`config=${shown.join(";")}`);
  }
  const caps = rec(p.agentCapabilities ?? p.agent_capabilities);
  if (Object.keys(caps).length) {
    const session = rec(caps.sessionCapabilities ?? caps.session_capabilities);
    parts.push(`caps=${keysOf(caps)}`, `session=${keysOf(session)}`);
  }
  return parts.join(" ");
}

/** An error for the log: a label of a closed list, never its words. */
function errorLabel(err: unknown): string {
  if (err instanceof AcpError) return `code ${Number.isFinite(err.code) ? err.code : "?"}`;
  if (err instanceof TimeUp) return "timeout";
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^E[A-Z]{2,20}$/.test(code)) return code;
  return "no answer";
}

/** A version for the log: only when it looks like one. */
const versionLabel = (v: string) => (/^[\w.+-]{1,32}$/.test(v) ? v : "?");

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
  /** A turn of its conversation ran elsewhere (`-p`, another process): closed and loaded again before the next. */
  stale: boolean;
  model?: string;
  /** How its model is chosen: a config option, or `session/set_model` over `models`. */
  modelOption?: { configId: string; values: string[] };
  models: string[];
  effort?: { configId: string; current?: string; values: string[] };
  /** The mode it says it is in (undefined: it said none, so nothing is assumed). */
  mode?: string | undefined;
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

/** While a prompt runs: where its session's frames go. */
interface TurnHooks {
  sessionId: string;
  update(update: unknown): void;
  permission(params: unknown): AgyAcpPermissionReply;
  /** A frame of another method or session, or a request nobody serves: a `chat` turn stops. */
  strange(): void;
}

/** While a turn's session is opened and set (before its prompt). */
interface SetupHooks {
  /** The session a `session/load` replays now: its updates are history, skipped (nothing runs, nothing shows). */
  replay: string | null;
  /** The mode each session announced meanwhile (`current_mode_update`). */
  modes: Map<string, string>;
  /** A `chat` process acted meanwhile: why the turn stops before its prompt. */
  breach: string | null;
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
  /** Its handshake ended and it is in the pool (until it is dropped). */
  ready: boolean;
  /** The process exited. */
  gone: boolean;
  /** Out of the pool (closed, or killed): until it exits it still holds its place under the caps. */
  dropped: boolean;
  /** Why it leaves once its turn ends (the flag went off, a session it couldn't close). */
  retire: string | null;
  bridge: McpTaskInfo | null;
  /** Our conversations' sessions here (`codexThreadKey`). */
  sessions: Map<string, AgySession>;
  /** Every session the CLI holds in memory, kept or not (a new one whose turn failed first): `close` lets one go. */
  held: Set<string>;
  busy: boolean;
  lastUsed: number;
  idleSince: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  hooks: {
    turn: TurnHooks | null;
    setup: SetupHooks | null;
    trace: boolean;
    stderr: ((text: string) => void) | null;
  };
}

/** A key taken before its process is spawned: `live` once it is. */
interface AgyStarting {
  agentId: string;
  account: string;
  live: AgyLive | null;
  /** The flag stopped taking its agent or account meanwhile: never pooled, its turn goes to `-p`. */
  retired: boolean;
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
      timer = setTimeout(() => reject(new TimeUp(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** "Authentication required" (ACP's -32000) or words that say so: `not_logged_in`, never `-p` nor `broken`. */
const acpAuth = (err: unknown) => err instanceof AcpError && (err.code === -32000 || AGY_AUTH.test(err.message));

/** An ACP error's words without JSON-RPC's prefix, with its data when it says more (for the turn's error only). */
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
  /** Processes in the pool, by key. */
  private readonly live = new Map<string, AgyLive>();
  /** Keys taken by a process on its way (reserved, spawned, handshaking). */
  private readonly starting = new Map<string, AgyStarting>();
  /** Every process spawned and not exited yet: starting, in the pool, or dropped and on its way out. */
  private readonly procs = new Set<AgyLive>();
  private readonly chains = new Map<string, Promise<unknown>>();
  /** Binaries whose `agy acp` didn't start or answer `initialize`: `-p` for them from then on. */
  private readonly broken = new Set<string>();
  private limits = { idleMs: AGY_ACP_IDLE_MS, maxPerAgent: AGY_ACP_MAX_PER_AGENT, maxTotal: AGY_ACP_MAX_TOTAL };
  private closed = false;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: AgyAcpServersOptions) {
    this.log = opts.log ?? (() => {});
  }

  /** Processes alive in the pool now. */
  get size() {
    return [...this.live.values()].filter((l) => !l.gone).length;
  }

  /** Processes not exited yet, whatever their state (starting, in the pool, on their way out). */
  get running() {
    return [...this.procs].filter((l) => !l.gone).length;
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
    const account = input.account.id;
    const read = () => {
      const flag = readAgyAcpFlag(turn.runnerHome);
      return flag !== null && agyAcpOn(flag, turn.agentId, account) ? flag : null;
    };
    const chatKey = codexThreadKey(input.sessionId, account);
    const convKey = `${turn.agentId}|${chatKey}`;
    // The flag off for them, nothing of theirs queued or running: the turn as it always ran, nothing waits.
    if (!read() && !this.chains.has(convKey) && !this.holds(turn.agentId, account)) return viaP();
    // Turns of one conversation wait for each other while the pool has something of theirs.
    const prev = this.chains.get(convKey) ?? Promise.resolve();
    const run = prev
      .catch(() => undefined)
      .then(async () => {
        // Read again after the wait: the flag may have changed meanwhile, and the new reading counts.
        const flag = read();
        if (flag) {
          await this.onTurn(input, opts, turn, viaP, flag, chatKey);
          return;
        }
        // Off (or off for them now): their processes go (a busy one once its turn ends), a copy of this conversation
        // they hold is stale, and the turn runs as it always did.
        this.retire(turn.agentId, account);
        this.markStale(turn.agentId, chatKey);
        await viaP();
      });
    this.chains.set(convKey, run);
    try {
      await run;
    } finally {
      if (this.chains.get(convKey) === run) this.chains.delete(convKey);
    }
  }

  private async onTurn(
    input: AntigravityTurnInput,
    opts: AntigravityTurnOptions,
    turn: AgyAcpTurn,
    viaP: () => Promise<void>,
    flag: AgyAcpFlag,
    chatKey: string,
  ): Promise<void> {
    this.limits = {
      idleMs: this.opts.idleMs ?? flag.idleMs,
      maxPerAgent: flag.maxPerAgent,
      maxTotal: flag.maxTotal,
    };
    const skip = async (why: string) => {
      this.log(`agy acp skipped: ${why}; -p`);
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
    const why = await this.decide(input, tracked, turn, flag, chatKey).then(
      (w) => (w === null ? endless("The Antigravity CLI ended without an answer.") : w),
      (err: unknown) => {
        this.log(`agy acp turn failed (${err instanceof Error ? err.name : "error"})`);
        return said ? endless("The Antigravity CLI's turn failed on this computer.") : "failed";
      },
    );
    if (why === null) return;
    // Never run again on `-p` what the process already began to say or do.
    if (said) endless("The Antigravity CLI stopped before the turn ended.");
    else await skip(why);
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
    // One process per key: a key another turn is starting is busy, as a busy process is.
    if (!live && this.starting.has(key)) return "busy";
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
      // Taken before anything waits: a turn starting meanwhile finds the key taken and counts the place.
      const slot: AgyStarting = { agentId: turn.agentId, account: input.account.id, live: null, retired: false };
      this.starting.set(key, slot);
      let started: AgyLive | string;
      try {
        started = !(await this.room(turn.agentId))
          ? this.closed
            ? "closed"
            : "cap"
          : slot.retired
            ? "flag off"
            : await this.start(key, sig, input, opts, turn, flag.trace, slot);
      } finally {
        if (this.starting.get(key) === slot) this.starting.delete(key);
      }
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

  /** Something of this agent and account in the pool: a key being started, or a process not exited. */
  private holds(agentId: string, account: string): boolean {
    for (const s of this.starting.values()) if (s.agentId === agentId && s.account === account) return true;
    for (const l of this.procs) if (!l.gone && l.agentId === agentId && l.account === account) return true;
    for (const l of this.live.values()) if (!l.gone && l.agentId === agentId && l.account === account) return true;
    return false;
  }

  /** Places held under the caps: keys taken and not spawned yet, and every process not exited (whatever its state). */
  private held(f: (agentId: string) => boolean): number {
    let n = 0;
    for (const s of this.starting.values()) if (!s.live && f(s.agentId)) n++;
    for (const l of this.procs) if (!l.gone && f(l.agentId)) n++;
    return n;
  }

  /**
   * Room for the place the caller already took (counted in `held`): the agent's cap, then the computer's, each by
   * closing the least recently used idle process (the agent's own first). A process on its way out holds its place
   * until it exits: it is killed and waited for, a few times at most. False when nothing idle is left to close.
   */
  private async room(agentId: string): Promise<boolean> {
    const mine = (a: string) => a === agentId;
    let waits = 0;
    for (;;) {
      if (this.closed) return false;
      const overMine = this.held(mine) - this.limits.maxPerAgent;
      const overAll = this.held(() => true) - this.limits.maxTotal;
      if (overMine <= 0 && overAll <= 0) return true;
      const own = overMine > 0;
      const over = own ? overMine : overAll;
      const leaving = [...this.procs].filter((l) => l.dropped && !l.gone && (!own || mine(l.agentId)));
      if (leaving.length >= over) {
        if (waits++ >= 3) return false;
        for (const l of leaving) killTree(l.child, "SIGKILL");
        await Promise.race([Promise.all(leaving.map((l) => l.exited)), sleep(CLOSE_GRACE_MS)]);
        continue;
      }
      const lru = this.lruIdle((l) => mine(l.agentId)) ?? (own ? undefined : this.lruIdle(() => true));
      if (!lru) return false;
      this.drop(lru, own ? "the agent's cap" : "the computer's cap", true);
    }
  }

  private lruIdle(f: (l: AgyLive) => boolean): AgyLive | undefined {
    let lru: AgyLive | undefined;
    for (const l of this.live.values()) {
      if (l.busy || l.dropped || !f(l)) continue;
      if (!lru || l.lastUsed < lru.lastUsed) lru = l;
    }
    return lru;
  }

  /** A new `agy acp` on the key `slot` holds, handshaken; why not (`-p`) as a string. */
  private async start(
    key: string,
    sig: string,
    input: AntigravityTurnInput,
    opts: AntigravityTurnOptions,
    turn: AgyAcpTurn,
    trace: boolean,
    slot: AgyStarting,
  ): Promise<AgyLive | string> {
    if (this.closed) return "closed";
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
      this.log(`agy acp didn't start (${errorLabel(err)}); using -p`);
      this.broken.add(bin);
      return "broken";
    }
    const hooks: AgyLive["hooks"] = { turn: null, setup: null, trace, stderr: null };
    // The process, once there is one (the handlers below run only after it is).
    let self: AgyLive | null = null;
    /** A `chat` process may say quiet things outside a prompt, nothing more: one that acts is never used again. */
    const outside = () => {
      if (hooks.setup) hooks.setup.breach ??= "The Antigravity CLI acted before the turn began, so the turn stopped.";
      if (self) this.drop(self, "a chat process acted outside its turn", true);
    };
    const stderrText = new ConsoleDecoder();
    child.stderr?.on("data", (c: Buffer) => hooks.stderr?.(stderrText.write(c)));
    const conn = new AcpConnection(
      child.stdin as NonNullable<ChildProcess["stdin"]>,
      child.stdout as NonNullable<ChildProcess["stdout"]>,
      {
        onNotification: (method, params) => {
          if (hooks.trace) this.log(agyAcpTraceLine("in", method, params));
          const p = isRecord(params) ? params : null;
          const sid = p ? str(p.sessionId) || str(p.session_id) : "";
          const update: unknown = p ? (p.update ?? p.session_update) : undefined;
          const t = hooks.turn;
          if (t) {
            // The turn's session's updates go to it (an unreadable one included); anything else is strange.
            if (method === "session/update" && p && sid === t.sessionId) t.update(update);
            else t.strange();
            return;
          }
          const s = hooks.setup;
          if (method === "session/update" && p) {
            // A load's replay is the history: never run, never shown, never a breach.
            if (s && s.replay !== null && sid === s.replay) return;
            const mode = modeOf(update);
            if (s && sid && mode) s.modes.set(sid, mode);
            if (isRecord(update) && CHAT_QUIET.has(kindOf(update))) return;
          }
          if (chat) outside();
        },
        onRequest: (method, params) => {
          if (hooks.trace) this.log(agyAcpTraceLine("in", method, params));
          const t = hooks.turn;
          if (method !== "session/request_permission") {
            if (t) t.strange();
            else if (chat) outside();
            throw new AcpError(ACP_METHOD_NOT_FOUND, "Method not found");
          }
          // Outside a prompt nobody asked for anything: refused (and in `chat`, the process goes).
          if (!t && chat) outside();
          const reply = t ? t.permission(params) : agyAcpPermissionReply(params, "reject");
          if (hooks.trace) {
            const picked = reply.outcome.outcome === "selected" ? reply.outcome.optionId : "";
            const option = arr(rec(params).options)
              .filter(isRecord)
              .find((o) => optionIdOf(o) === picked);
            const label = picked ? labelIn(option?.kind, OPTION_KINDS) || "other" : "cancelled";
            this.log(`agy acp trace answer ${traceMethod(method)} ${label}`);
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
      ready: false,
      gone: false,
      dropped: false,
      retire: null,
      bridge: null,
      sessions: new Map(),
      held: new Set(),
      busy: false,
      lastUsed: Date.now(),
      idleSince: awakeClock.read(),
      idleTimer: null,
      hooks,
    };
    self = live;
    slot.live = live;
    this.procs.add(live);
    live.exited = new Promise<void>((resolve) => {
      let settled = false;
      const end = (why: string) => {
        if (settled) return;
        settled = true;
        live.gone = true;
        this.procs.delete(live);
        conn.close(new Error(why));
        // Gone while idle in the pool: forgotten; the next turn starts another (its sessions load again).
        if (live.ready && !live.busy && !live.dropped) this.drop(live, "exited");
        resolve();
      };
      const proc = child as unknown as EventEmitter;
      proc.on("error", () => end("The Antigravity CLI couldn't run"));
      proc.on("close", (code: number | null) => end(`The Antigravity CLI exited with code ${code ?? "?"}`));
    });
    try {
      if (trace) this.log(agyAcpTraceLine("out", "initialize", {}));
      const init = await inTime(
        conn.request<unknown>("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: "agentes-runner", version: "1" },
        }),
        this.opts.startTimeoutMs ?? SETUP_TIMEOUT_MS,
        "The Antigravity CLI took too long to start",
      );
      if (trace) this.log(agyAcpTraceLine("in", "initialize result", init));
      live.caps = agyAcpCaps(init);
    } catch (err) {
      // The runner stopping killed it: nothing wrong with the binary.
      if (this.closed) {
        this.drop(live, "the runner is stopping", true);
        return "closed";
      }
      // An older CLI without `acp`, a refused handshake, no answer: `-p` for this binary from now on.
      this.log(`agy acp handshake failed (${errorLabel(err)}); using -p`);
      this.broken.add(bin);
      this.drop(live, "its handshake failed", true);
      return "broken";
    }
    // The runner began to stop during the handshake.
    if (this.closed || live.dropped) {
      this.drop(live, "the runner is stopping", true);
      return "closed";
    }
    // The flag stopped taking them during the handshake: never pooled, the turn goes to `-p`.
    const flag = readAgyAcpFlag(turn.runnerHome);
    if (slot.retired || flag === null || !agyAcpOn(flag, turn.agentId, input.account.id)) {
      this.drop(live, "the flag is off", true);
      return "flag off";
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
    live.ready = true;
    // Its first turn is the one that started it: nobody else takes it meanwhile.
    live.busy = true;
    this.opts.runs.set(id, bridge);
    this.live.set(key, live);
    this.log(`agy acp for ${turn.agentId.slice(0, 8)} started (${versionLabel(live.caps.version)})`);
    return live;
  }

  /** A request of ours, traced when the flag says so. */
  private rpc<T = unknown>(live: AgyLive, method: string, params: unknown): Promise<T> {
    if (live.hooks.trace) this.log(agyAcpTraceLine("out", method, params));
    return live.conn.request<T>(method, params).then(
      (r) => {
        if (live.hooks.trace) this.log(agyAcpTraceLine("in", `${method} result`, r));
        return r;
      },
      (err: unknown) => {
        if (live.hooks.trace) {
          const error = err instanceof AcpError ? { code: err.code, message: err.message } : { message: "closed" };
          this.log(agyAcpTraceLine("in", `${method} error`, { error }));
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

  /** The bridge back to idle (every call refused), while the process is in the pool. */
  private idleBridge(live: AgyLive) {
    if (live.bridge && !live.dropped) this.opts.runs.set(live.id, live.bridge);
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
    try {
      return await this.runOn(live, input, opts, turn, chatKey, warm);
    } finally {
      live.busy = false;
      live.hooks.turn = null;
      live.hooks.setup = null;
      live.hooks.stderr = null;
      live.lastUsed = Date.now();
      this.idleBridge(live);
      if (live.gone && !live.dropped) this.drop(live, "exited");
      else if (live.retire && !live.dropped) this.drop(live, live.retire);
      else if (this.live.get(live.key) === live && !live.dropped) this.armIdle(live);
    }
  }

  /** Lets one of the CLI's sessions go: true only when it confirmed `session/close`. */
  private async unload(live: AgyLive, sessionId: string): Promise<boolean> {
    if (!live.caps.close || live.gone || live.dropped) return false;
    try {
      await inTime(
        this.rpc(live, "session/close", { sessionId }),
        this.opts.startTimeoutMs ?? SETUP_TIMEOUT_MS,
        "The Antigravity CLI took too long to answer",
      );
      live.held.delete(sessionId);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Room for one more session in the CLI's memory: past `AGY_ACP_MAX_SESSIONS` the least recently used one closes
   * (one no conversation keeps here first). False when one couldn't be closed: the process retires.
   */
  private async fit(live: AgyLive): Promise<boolean> {
    while (live.held.size >= AGY_ACP_MAX_SESSIONS) {
      const kept = new Set([...live.sessions.values()].map((s) => s.id));
      let victim = [...live.held].find((id) => !kept.has(id));
      if (!victim) {
        let lru: [string, AgySession] | undefined;
        for (const entry of live.sessions) if (!lru || entry[1].lastUsed < lru[1].lastUsed) lru = entry;
        if (!lru) return false;
        live.sessions.delete(lru[0]);
        victim = lru[1].id;
      }
      if (!(await this.unload(live, victim))) return false;
    }
    return true;
  }

  /** The session of our conversation on this process: loaded already, resumed or loaded, or a new one. */
  private async openSession(
    live: AgyLive,
    input: AntigravityTurnInput,
    opts: AntigravityTurnOptions,
    chatKey: string,
    setup: SetupHooks,
  ): Promise<Opened> {
    const ask = <T>(p: Promise<T>) =>
      inTime(p, this.opts.startTimeoutMs ?? SETUP_TIMEOUT_MS, "The Antigravity CLI took too long to answer");
    const clean = (t: string) => (opts.redact ? opts.redact(t) : t);
    const authFailed = (err: unknown): Opened => ({
      kind: "error",
      events: antigravityProblem(clean(acpWords(err)), { auth: true }),
    });
    const lost = (why: string): Opened => ({ kind: "skip", why: live.gone ? "died" : why });
    const stored = opts.chats.get(chatKey);
    const s = live.sessions.get(chatKey);
    if (s && !s.stale && s.id === stored) return { kind: "ok", session: s, fresh: false };
    if (s) {
      // A copy older than the conversation (a turn ran elsewhere meanwhile): closed here, else the process goes.
      live.sessions.delete(chatKey);
      if (!(await this.unload(live, s.id))) return lost("stale");
    }
    if (!(await this.fit(live))) return lost("sessions");
    const mcpServers = [this.bridgeOf(live, opts)];
    if (stored) {
      const method = live.caps.resume ? "session/resume" : live.caps.load ? "session/load" : null;
      // Nothing to take it up with: a new session would leave its turns behind.
      if (!method) return { kind: "skip", why: "no load" };
      // A load replays the history as updates: skipped while it runs (`replay`), none of them is this turn's.
      if (method === "session/load") setup.replay = stored;
      try {
        const r = await ask(this.rpc(live, method, { sessionId: stored, cwd: input.cwd, mcpServers }));
        live.held.add(stored);
        const loaded = sessionOf(stored, r);
        live.sessions.set(chatKey, loaded);
        return { kind: "ok", session: loaded, fresh: false };
      } catch (err) {
        if (!(err instanceof AcpError)) return lost("died");
        if (acpAuth(err)) return authFailed(err);
        // Lost (another home, a cleaned folder): a new session, with the context again, as `-p` does.
        this.log(`agy acp: a conversation didn't load (${errorLabel(err)})`);
        opts.chats.delete(chatKey);
      } finally {
        setup.replay = null;
      }
    }
    try {
      const r = await ask(this.rpc(live, "session/new", { cwd: input.cwd, mcpServers }));
      const id = str(rec(r).sessionId) || str(rec(r).session_id);
      if (!id) return { kind: "skip", why: "no session" };
      // Held from now on, kept or not: a turn that fails before the prompt is taken still leaves it in memory.
      live.held.add(id);
      return { kind: "ok", session: sessionOf(id, r), fresh: true };
    } catch (err) {
      if (!(err instanceof AcpError)) return lost("died");
      if (acpAuth(err)) return authFailed(err);
      this.log(`agy acp: no new session (${errorLabel(err)})`);
      return { kind: "skip", why: "session" };
    }
  }

  /**
   * The turn's model, effort and mode on the session, each changed only when it differs. Null when set; else why the
   * turn goes to `-p` (before any prompt: it never thinks with another model, nor in a mode nobody checked).
   */
  private async tune(
    live: AgyLive,
    s: AgySession,
    input: AntigravityTurnInput,
    profile: CommandProfile,
    setup: SetupHooks,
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
    // Nothing is assumed of a mode the session didn't say, or of one it doesn't list.
    const current = s.mode;
    if (current === undefined || !s.modes.includes(current)) return "mode";
    // `work` takes edits without asking when the CLI has such a mode that isn't loose; nothing else may run unasked.
    const work = profile === "work" && input.chat !== true;
    const fine = (m: string) => agyAcpModeFine(m, work);
    const want = work ? s.modes.find((m) => EDITS_MODE.test(m) && !LOOSE_MODE.test(m)) : undefined;
    const modeTo = want
      ? current !== want
        ? want
        : undefined
      : !fine(current)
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
      // What the CLI answers or announces is the mode it is in: another one than asked, and the turn goes to `-p`.
      // Away from a mode that isn't fine, it must say so: silence there is no switch.
      const must = !fine(current);
      s.mode = undefined;
      setup.modes.delete(sessionId);
      const done = await ask("session/set_mode", { modeId: modeTo });
      const told = s.mode ?? setup.modes.get(sessionId);
      if (!done || (told !== undefined && told !== modeTo) || (told === undefined && must)) {
        s.mode = told ?? current;
        // Loaded again before its next turn: what it says then is what counts.
        s.stale = true;
        return failed("mode");
      }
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
    const clean = (t: string) => (opts.redact ? opts.redact(t) : t);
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
    // The bridge relays for this run only while its prompt runs. A call it took (`relayed`) may have done something
    // the ACP frames never told: the turn acted.
    const active: McpTaskInfo = {
      token: live.token,
      missionId: "",
      running: true,
      cwd: input.cwd,
      folder: turn.folder,
      runId: input.runId,
      serverToken: input.mcp.token,
      relayed: 0,
      ...(opts.redact ? { redact: opts.redact } : {}),
    };
    const relayed = () => (active.relayed ?? 0) > 0;
    const breached = (why: string): null => {
      this.drop(live, "a chat process acted outside its turn", true);
      emit({ type: "error", code: "tools_not_locked", message: why });
      return null;
    };

    // One retry, as a new session, when Google refused a resumed conversation before the turn did anything.
    for (let attempt = 0; ; attempt++) {
      // A retry reads only its own `AGY_ERROR` lines.
      stderr = "";
      const setup: SetupHooks = { replay: null, modes: new Map(), breach: null };
      live.hooks.setup = setup;
      const opened = await this.openSession(live, input, opts, chatKey, setup);
      if (setup.breach) return breached(setup.breach);
      if (opened.kind === "skip") {
        if (opened.why === "died") this.drop(live, "died");
        else if (opened.why === "stale" || opened.why === "sessions") this.drop(live, "a session it couldn't close");
        return emitted ? this.failed(emit, "The Antigravity CLI stopped before the turn began.") : opened.why;
      }
      if (opened.kind === "error") {
        for (const e of opened.events) emit(e);
        return null;
      }
      const { session, fresh } = opened;
      const tuned = await this.tune(live, session, input, profile, setup);
      if (setup.breach) return breached(setup.breach);
      if (tuned !== null) {
        if (tuned === "died") this.drop(live, "died");
        return emitted ? this.failed(emit, "The Antigravity CLI stopped before the turn began.") : tuned;
      }
      live.hooks.setup = null;
      if (opts.signal.aborted) {
        emit(canceledEvent);
        return null;
      }
      const sessionId = session.id;
      // The conversation goes on here: a copy of it another process holds is stale from now on.
      this.markStale(turn.agentId, chatKey, live);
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
        live.sessions.set(chatKey, session);
        opts.chats.set(chatKey, sessionId);
      };
      const work = profile === "work" && !chat;
      const stop = (why: "canceled" | "breach") => {
        if (st.stopping === why || st.stopping === "breach") return;
        if (st.stopping === null) live.conn.notify("session/cancel", { sessionId });
        st.stopping = why;
        if (why === "breach") {
          // A breach outranks a cancel under way: killed now, and its bridge entry gone (every call refused).
          clearTimeout(st.killTimer);
          st.killed = true;
          this.drop(live, "a breach mid-turn", true);
          return;
        }
        st.killTimer = setTimeout(() => {
          st.killed = true;
          killTree(live.child, "SIGKILL");
        }, this.opts.cancelWaitMs ?? CANCEL_WAIT_MS);
      };
      const strange = () => {
        if (!chat || st.stopping === "breach") return;
        reader.breach ??= "The Antigravity CLI sent something this turn doesn't allow, so the turn stopped.";
        stop("breach");
      };
      live.hooks.turn = {
        sessionId,
        update: (u) => {
          if (st.stopping === "breach") return;
          admit();
          const mode = modeOf(u);
          if (mode) session.mode = mode;
          // A switch mid-turn to a mode this profile may not run in: the turn stops, nothing more of it goes out.
          if (mode && !agyAcpModeFine(mode, work)) {
            reader.breach ??= "The Antigravity CLI switched to a mode this agent may not run in, so the turn stopped.";
            return stop("breach");
          }
          const events = reader.update(u);
          if (reader.breach) return stop("breach");
          for (const e of events) emit(e);
        },
        strange,
        permission: (params) => {
          const p = rec(params);
          const sid = str(p.sessionId) || str(p.session_id);
          if (sid && sid !== sessionId) {
            strange();
            return agyAcpPermissionReply(params, "reject");
          }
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
      // The bridge relays for this run from now until the prompt ends.
      if (!live.dropped) this.opts.runs.set(live.id, active);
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
      this.idleBridge(live);

      if (st.stopping === "breach") {
        // Never used again after a breach, whatever it did since.
        this.drop(live, "a breach mid-turn", true);
        const message = reader.breach ?? "The Antigravity CLI used a tool of its own, so the turn stopped.";
        emit(
          chat
            ? { type: "error", code: "tools_not_locked", message }
            : { type: "error", code: "antigravity_failed", message, retryable: false },
        );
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
        // The process went mid-turn. Nothing out of the turn yet, and nothing through the bridge: `-p` once.
        // Something done: never again (and a call the bridge relayed may have done more than anyone saw).
        this.drop(live, "died mid-turn");
        if (!emitted && !reader.acted && !reader.said && !relayed()) return "died";
        emit({
          type: "error",
          code: "antigravity_failed",
          message: "The Antigravity CLI stopped in the middle of the turn, after it had begun to act.",
          retryable: !relayed(),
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
        if (!(await this.unload(live, sessionId))) live.retire ??= "a session it couldn't close";
        if (!fresh && attempt === 0 && !emitted && !reader.acted && !reader.said && !relayed()) continue;
      }
      for (const e of antigravityProblem(clean(why), {
        worked: reader.worked || reader.acted || emitted || relayed(),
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

  /** A turn of this conversation ran elsewhere: the copies loaded in the pool (but `except`) are stale. */
  private markStale(agentId: string, chatKey: string, except?: AgyLive) {
    for (const l of this.live.values()) {
      if (l === except || l.agentId !== agentId) continue;
      const s = l.sessions.get(chatKey);
      if (s) s.stale = true;
    }
  }

  /**
   * The flag no longer takes an agent or account: its idle processes close, a busy one once its turn ends, and one
   * still starting never enters the pool.
   */
  private retire(agentId: string, account: string) {
    for (const s of this.starting.values()) if (s.agentId === agentId && s.account === account) s.retired = true;
    for (const l of [...this.live.values()]) {
      if (l.agentId !== agentId || l.account !== account) continue;
      if (l.busy) l.retire ??= "the flag is off";
      else this.drop(l, "the flag is off");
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

  /**
   * Out of the pool: its bridge entry goes, its input ends, and its tree is killed if it lingers (at once: `now`, also
   * for one dropped before). Until it exits it holds its place under the caps (`procs`).
   */
  private drop(live: AgyLive, why: string, now = false) {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    if (this.live.get(live.key) === live) this.live.delete(live.key);
    this.opts.runs.delete(live.id);
    live.bridge = null;
    live.hooks.turn = null;
    live.hooks.setup = null;
    if (live.dropped) {
      if (now && !live.gone) killTree(live.child, "SIGKILL");
      return;
    }
    live.dropped = true;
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

  /**
   * The runner is exiting: every process is killed with its tree at once, in the pool, still in its handshake or on
   * its way out, and its bridge entry goes.
   */
  close() {
    this.closed = true;
    for (const l of [...this.procs, ...this.live.values()]) this.drop(l, "the runner is stopping", true);
  }
}
