import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { BrainSteerReply, BrainSteerRequest } from "@agenteschat/adapters/machine-protocol";
import { CLI_NO_SELF_UPDATE } from "@agenteschat/providers/cli-pins";
import { cliVersionAtLeast } from "@agenteschat/providers/plans";
import { ACP_PROTOCOL_VERSION, AcpConnection, AcpError } from "./acp";
import type { AntigravityTurnInput, AntigravityTurnOptions } from "./brain-antigravity";
import { type CodexBrainEvent, codexThreadKey } from "./brain-codex";
import { OpencodeTurnReader, opencodeBridge, opencodePrompt } from "./brain-opencode";
import type { IdleCli } from "./brain-route";
import { endTree } from "./exec";
import { cliSpawn } from "./executors";
import { CODEX_MCP_ENV, type McpTaskInfo, newMcpToken } from "./mcp";

type Kind = "antigravity" | "grok";
type RecordOf = Record<string, unknown>;
type Input = AntigravityTurnInput;
type Options = AntigravityTurnOptions;
type Rpc = (method: string, params: RecordOf) => Promise<RecordOf>;
export const record = (v: unknown): RecordOf =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as RecordOf) : {};
const string = (v: unknown) => (typeof v === "string" ? v : "");
const records = (v: unknown) => (Array.isArray(v) ? v.map(record) : []);
export const rpcMessage = (e: unknown) => {
  const data = e instanceof AcpError ? record(e.data) : {};
  return [
    e instanceof Error ? e.message : "",
    e instanceof AcpError ? string(e.data) : "",
    string(record(data.error).message),
    data.code === 401 || record(data.error).code === 401 ? "401" : "",
    string(data.message),
    string(data.details),
    string(data.status),
    string(data.error),
  ]
    .filter(Boolean)
    .join(" ");
};

export interface AcpDriver {
  kind: Kind;
  bin: string;
  args: string[];
  // A fingerprint for the account grant. Never the grant itself.
  identity?: string;
  borrowed?: boolean;
  ownTool(call: RecordOf): boolean;
  recover(error: unknown): boolean;
  formatToolResult?(raw: string, name: string): string;
  problem(error: unknown, stderr: string, worked: boolean): CodexBrainEvent[];
  configure?(session: RecordOf, rpc: Rpc): Promise<void>;
}
export class ModelRefused extends Error {}
function values(options: unknown): string[] {
  return records(options)
    .flatMap((o) => (o.options ? records(o.options).map((c) => string(c.value)) : [string(o.value)]))
    .filter(Boolean);
}
export function modelIds(session: RecordOf) {
  const config = records(session.configOptions).find((c) => c.id === "model" || c.category === "model");
  return [
    ...records(record(session.models).availableModels).map((m) => string(m.modelId)),
    ...values(config?.options),
  ].filter(Boolean);
}
export async function configureModel(session: RecordOf, rpc: Rpc, model?: string) {
  const models = record(session.models);
  const config = records(session.configOptions).find((c) => c.id === "model" || c.category === "model");
  const ids = modelIds(session);
  const current = config?.currentValue ?? models.currentModelId;
  if (model && current !== model) {
    try {
      const result = config
        ? await rpc("session/set_config_option", { configId: config.id, value: model })
        : await rpc("session/set_model", { modelId: model });
      Object.assign(session, result);
    } catch (e) {
      if ((e instanceof AcpError && e.code === -32602) || /unknown model/i.test(rpcMessage(e)))
        throw new ModelRefused(
          `Model unavailable. Models offered by this account: ${ids.slice(0, 50).join(", ") || "none reported"}.`,
        );
      throw e;
    }
  }
}
export async function configureEffort(session: RecordOf, rpc: Rpc, effort?: string) {
  const option = records(session.configOptions).find((c) =>
    /effort|thought_level|thinking|reasoning/.test(`${c.id} ${c.category}`),
  );
  if (!effort || !option) return;
  const choices = values(option.options);
  const value = effort === "xhigh" && choices.length && !choices.includes("xhigh") ? "high" : effort;
  if (value !== option.currentValue) await rpc("session/set_config_option", { configId: option.id, value });
}

type Live = {
  key: string;
  accountId: string;
  kind: Kind;
  agentId: string;
  signature: string;
  child: ChildProcess;
  conn: AcpConnection;
  id: string;
  token: string;
  timer?: ReturnType<typeof setTimeout>;
  retiring: boolean;
  busy: boolean;
  idleSince?: number;
  initialized?: RecordOf;
  authenticated?: boolean;
  session?: RecordOf;
  nativeSession?: string;
  stderr: string;
  notify?: (method: string, params: RecordOf) => void;
  permission?: (method: string, params: RecordOf) => unknown;
};
type Steering = (agentId: string, req: BrainSteerRequest) => BrainSteerReply;
const numberSetting = (value: string | undefined, fallback: number, max: number) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 1 && n <= max ? n : fallback;
};
const cancelled = { type: "error", code: "canceled", message: "The turn was canceled." } as const;
const rejected = { outcome: { outcome: "cancelled" } };

async function step(conn: AcpConnection, method: string, params: RecordOf, ms = 60_000) {
  const timer = setTimeout(() => conn.close(new Error(`ACP timeout during ${method}`)), ms);
  try {
    return record(await conn.request(method, params));
  } finally {
    clearTimeout(timer);
  }
}

const PRESSURE_GRACE_MS = 5 * 60_000;
function waitForExit(child: ChildProcess, ms: number) {
  if (!child.pid || child.exitCode != null || child.signalCode) return;
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      (child as unknown as EventEmitter).off("exit", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    (child as unknown as EventEmitter).once("exit", done);
  });
}

/** Exclusive lease from initialize through session cleanup. One process can never relay two runs' tools. */
export class AcpPool {
  private readonly live = new Map<string, Live>();
  /** One reservation per session, including during startup, recovery and sign-in cleanup. */
  private readonly active = new Map<string, Set<string>>();
  private readonly queues = new Map<string, Set<{ key: string; finish: (acquired: boolean) => void }>>();
  private readonly steering = new Map<string, Steering>();
  private closed = false;
  constructor(
    private readonly runs: Map<string, McpTaskInfo>,
    private readonly idleMs = numberSetting(process.env.AGENTES_ACP_IDLE_MS, 600_000, 86_400_000),
    private readonly max = numberSetting(process.env.AGENTES_ACP_MAX_PER_AGENT, 2, 16),
    private readonly now: () => number = Date.now,
  ) {}

  // A turn can have reserved a key without reaching acquire yet. Grok can share a process
  // across conversations, so spare the whole waiting agent and any agent with a queue.
  private reclaimable(spare?: string) {
    const cutoff = this.now() - PRESSURE_GRACE_MS;
    for (const live of this.live.values()) {
      if (live.busy || live.idleSince === undefined || live.idleSince > cutoff) continue;
      if (spare?.startsWith(`${live.agentId}:`) || this.queues.has(live.agentId)) continue;
      if (!this.active.get(live.agentId)?.has(live.key)) return { live, since: live.idleSince };
    }
    return null;
  }

  idleCandidate(spare?: string): IdleCli | null {
    const idle = this.reclaimable(spare);
    return idle && { since: idle.since, spare: false, acp: true };
  }

  async reclaimIdle(spare?: string) {
    // Recheck synchronously, even after a supervisor peek.
    const idle = this.reclaimable(spare);
    if (!idle) return false;
    this.drop(idle.live);
    await waitForExit(idle.live.child, 2000);
    return true;
  }

  steer(agentId: string, req: BrainSteerRequest) {
    return this.steering.get(req.runId)?.(agentId, req);
  }
  retire(kind: Kind) {
    for (const live of this.live.values())
      if (live.kind === kind) {
        if (live.busy) live.retiring = true;
        else this.drop(live);
      }
  }
  close() {
    this.closed = true;
    for (const waiting of this.queues.values()) for (const entry of waiting) entry.finish(false);
    this.queues.clear();
    for (const live of this.live.values()) this.drop(live);
  }
  // Admission is synchronous, before the first await or spawn. An earlier waiter on a busy
  // conversation cannot block a different conversation. A session itself remains strictly FIFO.
  private enter(agentId: string, key: string, signal: AbortSignal) {
    if (signal.aborted || this.closed) return false;
    const active = this.active.get(agentId) ?? new Set<string>();
    if (active.size < this.max && !active.has(key)) {
      active.add(key);
      this.active.set(agentId, active);
      return true;
    }
    const waiting = this.queues.get(agentId) ?? new Set<{ key: string; finish: (acquired: boolean) => void }>();
    this.queues.set(agentId, waiting);
    return new Promise<boolean>((resolve) => {
      const entry = {
        key,
        finish: (acquired: boolean) => {
          waiting.delete(entry);
          if (!waiting.size) this.queues.delete(agentId);
          signal.removeEventListener("abort", abort);
          resolve(acquired);
        },
      };
      const abort = () => entry.finish(false);
      waiting.add(entry);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  private leave(agentId: string, key: string) {
    const active = this.active.get(agentId);
    if (!active?.delete(key)) return;
    for (const entry of this.queues.get(agentId) ?? []) {
      if (active.size >= this.max) break;
      if (active.has(entry.key)) continue;
      active.add(entry.key);
      entry.finish(true);
    }
    if (active.size === 0) this.active.delete(agentId);
  }
  private drop(live: Live) {
    if (this.live.get(live.key) !== live) return;
    this.live.delete(live.key);
    this.runs.delete(live.id);
    clearTimeout(live.timer);
    live.conn.close();
    endTree(live.child, 2000);
  }

  private acquire(
    key: string,
    agentId: string,
    driver: AcpDriver,
    input: Input,
    opts: Options,
    base: NodeJS.ProcessEnv,
  ) {
    const platform = opts.platform ?? process.platform;
    const run = cliSpawn([opts.bin ?? driver.bin], driver.args, base.PATH, platform);
    const signature = createHash("sha256")
      .update(
        JSON.stringify([
          run,
          input.cwd,
          input.profile,
          input.keepAlive === false,
          input.account.home,
          opts.env,
          opts.mcpCommand,
          opts.socketPath,
          driver.identity,
        ]),
      )
      .digest("hex");
    // A change to the account, profile, environment or executable retires stale sibling
    // sessions too. A busy sibling finishes normally, then disposes of its own MCP bridge.
    if (driver.kind === "antigravity") {
      for (const other of this.live.values()) {
        if (
          other.agentId !== agentId ||
          other.accountId !== input.account.id ||
          other.kind !== driver.kind ||
          other.key === key ||
          other.signature === signature
        )
          continue;
        if (other.busy) other.retiring = true;
        else this.drop(other);
      }
    }
    const was = this.live.get(key);
    if (was && !was.conn.closed && !was.retiring && was.signature === signature) {
      clearTimeout(was.timer);
      was.busy = true;
      was.stderr = "";
      return was;
    }
    if (was) this.drop(was);
    const agents = [...this.live.values()].filter((p) => p.agentId === agentId);
    if (agents.length >= this.max) {
      const idle = agents.find((p) => !p.busy);
      if (!idle) throw new Error("All ACP processes for this agent are busy. Try again shortly.");
      this.drop(idle);
    }
    const id = randomUUID(),
      token = newMcpToken();
    const child = (opts.spawn ?? spawn)(run.file, run.args, {
      cwd: input.cwd,
      env: { ...base, ...run.env, ...CLI_NO_SELF_UPDATE, AGENTES_MCP_RUN: id, [CODEX_MCP_ENV[0]]: token },
      stdio: "pipe",
      detached: platform !== "win32",
      windowsHide: true,
      ...(run.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    if (!child.stdin || !child.stdout) {
      endTree(child, 2000);
      throw new Error("ACP requires pipes");
    }
    const live: Live = {
      key,
      accountId: input.account.id,
      agentId,
      kind: driver.kind,
      signature,
      id,
      token,
      child,
      busy: true,
      retiring: false,
      stderr: "",
      conn: new AcpConnection(child.stdin, child.stdout, {
        onNotification: (method, p) => live.notify?.(method, record(p)),
        onRequest: (method, p) => live.permission?.(method, record(p)) ?? rejected,
      }),
    };
    this.live.set(key, live);
    child.stderr?.setEncoding("utf8").on("data", (s: string) => {
      live.stderr = (live.stderr + s).slice(-8192);
    });
    (child as unknown as EventEmitter).once("error", () => this.drop(live));
    (child as unknown as EventEmitter).once("exit", () => this.drop(live));
    child.stdout.once("end", () => this.drop(live));
    return live;
  }

  async run(agentId: string, driver: AcpDriver, input: Input, opts: Options, env: NodeJS.ProcessEnv) {
    // The restricted chat must see the full headless tool list at init (ADRs 0142 and 0143).
    if (input.chat)
      return opts.emit({
        type: "error",
        code: "tools_not_locked",
        message: "A restricted turn requires a verified tool list.",
      });
    // Each Gemini conversation has its own native session and process. Grok still owns
    // one shared config and one close/load cycle per account, so serialize it as before.
    const key = JSON.stringify([
      driver.kind,
      input.account.id,
      agentId,
      driver.kind === "antigravity" ? input.sessionId : null,
    ]);
    this.steering.set(input.runId, () => ({ status: "no_turn" }));
    const acquired = await this.enter(agentId, key, opts.signal);
    try {
      if (!acquired) return opts.emit(cancelled);
      await this.turn(key, agentId, driver, input, opts, env);
    } finally {
      this.steering.delete(input.runId);
      if (acquired) this.leave(agentId, key);
    }
  }

  private async turn(key: string, agentId: string, d: AcpDriver, input: Input, opts: Options, env: NodeJS.ProcessEnv) {
    const { emit, signal, chats } = opts;
    const agy = d.kind === "antigravity";
    const chatKey = codexThreadKey(input.sessionId, input.account.id);
    const clean = opts.redact ?? ((s: string) => s);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal.aborted || this.closed) return emit(cancelled);
      let live: Live;
      try {
        live = this.acquire(key, agentId, d, input, opts, env);
      } catch (e) {
        return emit({ type: "error", code: `${d.kind}_failed`, message: clean(rpcMessage(e)), retryable: true });
      }
      const { conn, id, token } = live;
      const reader = new OpencodeTurnReader({
        redact: clean,
        ...(d.formatToolResult ? { formatToolResult: d.formatToolResult } : {}),
      });
      let sid = "",
        prompting = false,
        loading = false,
        breached = false,
        resumed = false,
        tail = "";
      const bridge: McpTaskInfo = {
        token,
        missionId: "",
        running: true,
        runId: input.runId,
        serverToken: input.mcp.token,
        cwd: input.cwd,
        folder: input.cwd,
        redact: clean,
        listingOnly: true,
        ...(agy ? { compactDescriptions: true } : {}),
      };
      this.runs.set(id, bridge);
      const stop = () => {
        this.runs.delete(id);
        if (prompting)
          conn.notify("session/cancel", { sessionId: sid, ...(!agy ? { _meta: { cancelTrigger: "ctrl_c" } } : {}) });
        this.drop(live);
      };
      const breach = () => {
        breached = true;
        stop();
      };
      signal.addEventListener("abort", stop, { once: true });
      const tools = new Map<string, RecordOf>();
      const flush = (s: string, final = false) => {
        const text = clean(tail + s);
        const at = final ? text.length : Math.max(0, text.length - (opts.redactHold ?? 0));
        tail = text.slice(at);
        if (at) emit({ type: "text_delta", text: text.slice(0, at) });
      };
      const modeSafe = (v: unknown) =>
        !(
          /yolo|dangerous|full.?access|skip.?perm/i.test(string(v)) ||
          ((agy || input.profile === "plan") && /bypass/i.test(string(v))) ||
          (input.profile === "plan" && /accept.?edits|auto.?edit/i.test(string(v)))
        );
      live.notify = (method, p) => {
        if (method !== "session/update") return;
        const u = record(p.update),
          kind = string(u.sessionUpdate);
        if (kind === "current_mode_update" && !modeSafe(u.currentModeId)) return breach();
        // session/load replays earlier messages, including calls already recorded.
        if (loading || !prompting || p.sessionId !== sid) return;
        if (kind === "tool_call" || kind === "tool_call_update") {
          const toolId = string(u.toolCallId);
          tools.set(toolId, { ...tools.get(toolId), ...u });
        }
        for (const event of reader.update(u)) {
          if (event.type === "text_delta") flush(event.text);
          else if (event.type !== "tool_call" || !d.ownTool(tools.get(event.id) ?? {})) emit(event);
        }
      };
      live.permission = (method, p) => {
        if (
          method !== "session/request_permission" ||
          p.sessionId !== sid ||
          !prompting ||
          !d.ownTool(record(p.toolCall))
        ) {
          return rejected;
        }
        const once = records(p.options).find((o) => o.kind === "allow_once");
        return once ? { outcome: { outcome: "selected", optionId: once.optionId } } : rejected;
      };
      try {
        live.initialized ??= await step(conn, "initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {},
          clientInfo: { name: "agentes-chat", version: "1.0.0" },
          ...(!agy ? { _meta: { clientType: "extension" } } : {}),
        });
        const init = live.initialized;
        if (init.protocolVersion !== ACP_PROTOCOL_VERSION) throw new Error("Unsupported ACP protocol");
        // Native agy already uses its sandboxed sign-in. Never trigger a new Google browser login here.
        if (!agy && !live.authenticated) {
          const methods = records(init.authMethods);
          const methodId = ["cached_token", "grok.com"].find((id) => methods.some((m) => m.id === id));
          if (methodId) await step(conn, "authenticate", { methodId });
          live.authenticated = true;
        }
        // Never resume a sibling's native session, even with a stale mapping on disk.
        // Reserve before awaiting the RPC so simultaneous resumes cannot both win.
        const claimed = (native: string) =>
          agy &&
          Array.from(this.live.values()).some(
            (other) =>
              other !== live &&
              other.kind === d.kind &&
              other.accountId === live.accountId &&
              other.nativeSession === native,
          );
        let saved = chats.get(chatKey);
        if (saved && claimed(saved)) {
          chats.delete(chatKey);
          saved = undefined;
        }
        const setup = {
          cwd: input.cwd,
          mcpServers: agy
            ? [
                opencodeBridge({
                  runId: id,
                  token,
                  runnerHome: opts.runnerHome ?? input.account.home,
                  ...(opts.mcpCommand ? { command: opts.mcpCommand } : {}),
                  ...(opts.socketPath ? { socketPath: opts.socketPath } : {}),
                }),
              ]
            : [],
        };
        if (live.session && live.session.sessionId !== saved) {
          try {
            await step(conn, "session/close", { sessionId: live.session.sessionId }, 5000);
          } catch (e) {
            // Older agents may not implement close. Switch processes before submitting anything.
            if (attempt || breached || this.closed || signal.aborted) throw e;
            this.drop(live);
            continue;
          }
          delete live.session;
        }
        if (!live.session) {
          if (agy) live.nativeSession = saved;
          loading = !!saved;
          const result = await step(conn, saved ? (agy ? "session/resume" : "session/load") : "session/new", {
            ...setup,
            ...(saved ? { sessionId: saved } : {}),
          });
          live.session = { ...result, sessionId: result.sessionId ?? saved };
        }
        sid = string(live.session.sessionId);
        if (!sid || (saved && sid !== saved)) throw new Error("Invalid session");
        loading = false;
        if (claimed(sid)) throw new Error("The CLI assigned a session that is already in use.");
        if (agy) live.nativeSession = sid;
        if (!modeSafe(record(live.session.modes).currentModeId)) {
          breach();
          throw new Error("Unsafe mode");
        }
        await d.configure?.(live.session, (method, params) => step(conn, method, { sessionId: sid, ...params }));
        if (conn.closed) throw conn.closed;
        chats.set(chatKey, sid);
        bridge.listingOnly = false;
        prompting = true;
        const version = string(record(init._meta).agentVersion) || string(record(init.agentInfo).version);
        conn.lastHeard = Date.now();
        // A steer can complete the preceding request while the new one still streams.
        // Keep the listener until every prompt has settled, in either order.
        const pending = new Set<Promise<void>>();
        const sent = new Set<string>();
        let failure: unknown;
        const send = (text: string, uuids?: string[]) => {
          const promptId = randomUUID();
          const prompt = agy
            ? [
                { type: "text", text: "Message:\n" },
                { type: "text", text },
              ]
            : [{ type: "text", text }];
          const task = conn
            .request<RecordOf>("session/prompt", {
              sessionId: sid,
              prompt,
              ...(!agy ? { _meta: { promptId, requestId: promptId } } : {}),
            })
            .then((r) => {
              if (!prompting || signal.aborted) return;
              const folded = !agy && uuids && record(r._meta).completionKind === "removedFromQueue";
              if (r.stopReason === "rate_limit") throw new AcpError(-32003, "Rate limit");
              if (!folded && r.stopReason !== "end_turn" && r.stopReason !== "max_tokens")
                throw new Error(string(r.error) || `ACP stopped: ${r.stopReason}`);
              if (uuids) emit({ type: "steer_read", uuids });
              for (const event of reader.usage(r.usage, input.model)) emit(event);
            })
            .catch((e) => {
              failure ??= e;
              conn.close();
            })
            .finally(() => {
              pending.delete(task);
            });
          pending.add(task);
        };
        resumed = !!saved;
        const full = saved ? undefined : input.promptFresh;
        if (full) emit({ type: "session_fresh" });
        send(opencodePrompt(input.system, full ?? input.prompt, !saved));
        this.steering.set(input.runId, (agent, req) => {
          if (agent !== agentId || req.session !== input.sessionId || !pending.size || conn.closed)
            return { status: "no_turn" };
          if (cliVersionAtLeast(version, agy ? "1.5.0" : "1.0.89") !== true || req.messages.some((m) => m.urgent))
            return { status: "unsupported" };
          const accepted = req.messages.map((m) => m.uuid);
          const fresh = req.messages.filter((m) => !sent.has(m.uuid));
          if (fresh.length)
            send(
              fresh.map((m) => m.text).join("\n\n"),
              fresh.map((m) => m.uuid),
            );
          for (const uuid of accepted) sent.add(uuid);
          return { status: "accepted", accepted };
        });
        const watchdog = setInterval(() => {
          if (Date.now() - conn.lastHeard > 20 * 60_000) conn.close(new Error("ACP stopped responding"));
        }, 30_000);
        try {
          while (pending.size) await Promise.race(pending);
        } finally {
          clearInterval(watchdog);
        }
        if (failure) throw failure;
        if (signal.aborted || breached || this.closed) throw new Error("Stopped");
        prompting = false;
        this.runs.delete(id);
        flush("", true);
        if (!agy) {
          await step(conn, "session/close", { sessionId: sid }, 5000).catch(() => this.drop(live));
          delete live.session;
        }
        if (signal.aborted) return emit(cancelled);
        emit({ type: "done", text: clean(reader.answer), session: { id: input.sessionId } });
        return;
      } catch (e) {
        this.drop(live);
        if (signal.aborted || this.closed) {
          if (agy && prompting) chats.delete(chatKey);
          return emit(cancelled);
        }
        if (breached)
          return emit({ type: "error", code: "tools_not_locked", message: "The CLI left the allowed tool scope." });
        if (loading && attempt === 0 && (d.recover(e) || (agy && /401|UNAUTHENTICATED/i.test(live.stderr)))) {
          chats.delete(chatKey);
          continue;
        }
        if (prompting && agy && /INVALID_ARGUMENT|invalid argument/i.test(rpcMessage(e) + live.stderr))
          chats.delete(chatKey);
        const worked =
          prompting && (!!reader.streamed || tools.size > 0 || !!bridge.relayed || !(e instanceof AcpError));
        const problems = d.problem(e, live.stderr, worked);
        if (prompting && agy && problems.some((p) => p.type === "limit")) {
          // Its conversation keeps the quota refusal and repeats it after the reset (`runAntigravityTurn`): forgotten.
          // A resumed one may only repeat an old refusal, so a turn that did nothing yet asks again in a new one.
          chats.delete(chatKey);
          if (resumed && attempt === 0 && !worked) continue;
        }
        for (const event of problems) {
          if (event.type === "error")
            emit({ ...event, message: clean(event.message), ...(worked ? { worked: true, retryable: false } : {}) });
          else emit(event);
        }
        return;
      } finally {
        this.steering.delete(input.runId);
        signal.removeEventListener("abort", stop);
        this.runs.delete(id);
        delete live.notify;
        delete live.permission;
        if (conn.closed || live.retiring || d.borrowed || input.keepAlive === false) {
          this.drop(live);
          // Do not release a borrowed Google sign-in while the CLI can still write a refresh.
          if (d.borrowed) await waitForExit(live.child, 2500);
        } else {
          live.busy = false;
          live.idleSince = this.now();
          this.live.delete(key);
          this.live.set(key, live);
          live.timer = setTimeout(() => this.drop(live), this.idleMs);
          live.timer.unref?.();
        }
      }
    }
  }
}
