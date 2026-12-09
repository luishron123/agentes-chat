// A fake `agy acp` (Antigravity CLI 1.5.25) for runner tests: the Agent Client Protocol on stdio, one JSON message a
// line. `initialize` answers as the real 1.5.25 did with no sign-in (agy-acp-sondagem.md: every capability in
// camelCase and snake_case, `_meta.antigravity`, the four `authMethods`); the rest follows the ACP standard
// (agentclientprotocol.com), since nobody here has seen a signed-in turn: sessions answer with `models`, `modes` and
// `configOptions`.
//
// Each start appends {start, pid, args, cwd, home, run, token, env} to $FAKE_AGY_ACP_LOG, and each request
// {method, params} (a prompt as {method, sessionId, text}); a permission's answer {permissionAnswer}; `session/cancel`
// {method}. Sessions live in $HOME/.gemini/antigravity-cli/fake-acp-sessions.json, so another process can load them.
//
// $FAKE_AGY_ACP_SCENARIO: a JSON file read at every request (a test may change it between turns):
//   init: "fail" (an error), "exit" (exits before answering), "hang" (never answers), "slow" (answers after
//     initDelayMs, default 500)
//   noClose, noResume, noLoad: that capability isn't announced
//   refuse: session ids Google refuses for good (INVALID_ARGUMENT), as "REFUSE" in a prompt marks its session
//   auth: true: `session/new`, `load` and `resume` answer -32000 "Authentication required", as 1.5.25 signed out does
//   loadFail: true: `session/load` and `session/resume` fail (a conversation it doesn't have)
//   models: the model ids it offers (default two); modelVia: "config" (default, a `model` config option), "models"
//     (`models` + `session/set_model`) or "none"
//   noEffort: no `thought_level` option; modes: the mode ids (default "default", "accept-edits")
//   noCurrentMode: sessions don't say their mode; modeEcho: the mode `session/set_mode` switches to (and announces in a
//     `current_mode_update`, as it always does), whatever was asked
//   setupTool: `session/new` runs a tool of its own before it answers
//   secret: words put in a permission's option ids and title, the NOPLAN and init errors, and the ODD_METHOD name
//   toolShape: "name" (default: `_meta.antigravity.toolName`), "title" (only a title), "top" (`name`)
// What a prompt says decides its turn. Default: a chunk, a shell call of its own (`run_command`, done), a call to our
// server, the last chunk; usage on the answer. "LIMIT": an AGY_ERROR quota line on stderr and an error. "NOLOGIN":
// -32000. "NOPLAN": a license error. "REFUSE": Google refuses the session from then on (INVALID_ARGUMENT, also on
// stderr), after a shell call with "AFTER_TOOL". "OWN_TOOL": a tool of its own instead of ours. "LAZY_MCP": ours via
// `call_mcp_tool` ("OTHER_MCP": another server's). "SUBAGENT": a subagent. "BRIDGE_ONLY": no shell call. "ASK": a
// request for permission for a command; "ASK_OURS" for our tool; "EDIT_IN" / "EDIT_OUT": for an edit inside the cwd /
// of /etc/passwd. "SLEEP": runs until `session/cancel` ("STUCK": ignores it). "SLOW": answers after 400 ms. "DIE":
// exits before saying anything; "DIE_AFTER_TOOL": after a shell call. "SECRET": says $FAKE_SECRET in its text and its
// command. "UNKNOWN": an update of a kind nobody knows. "BAD_UPDATE": an update that is a string; "NO_UPDATE": a
// `session/update` without one; "ODD_METHOD": a notification of a method nobody knows; "MORPH": our tool (by its MCP
// title), then an update of that call, with no name, saying it is a command. "LATE_TOOL" (with SLEEP): once canceled,
// a tool of its own, and no answer. "DIE_LATE": exits after 400 ms, having said nothing. "MODE_SWITCH": after its
// first chunk, announces a switch to the scenario's `midMode` (default "yolo"). Its input closed, it exits.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const env = process.env;
const log = (entry) => {
  if (env.FAKE_AGY_ACP_LOG) appendFileSync(env.FAKE_AGY_ACP_LOG, `${JSON.stringify(entry)}\n`);
};
const scenario = () => {
  try {
    return env.FAKE_AGY_ACP_SCENARIO ? JSON.parse(readFileSync(env.FAKE_AGY_ACP_SCENARIO, "utf8")) : {};
  } catch {
    return {};
  }
};

if (args[0] !== "acp") {
  process.stderr.write(`unknown command ${args[0]}\n`);
  process.exit(2);
}
log({
  start: true,
  pid: process.pid,
  args,
  cwd: process.cwd(),
  home: env.HOME ?? null,
  run: env.AGENTES_MCP_RUN ?? null,
  token: env.AGENTES_MCP_TOKEN ?? null,
  env: { ...env },
});

const dir = path.join(env.HOME ?? "/nonexistent", ".gemini", "antigravity-cli");
const store = path.join(dir, "fake-acp-sessions.json");
const sessions = () => (existsSync(store) ? JSON.parse(readFileSync(store, "utf8")) : {});
const keep = (id, s) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(store, JSON.stringify({ ...sessions(), [id]: s }));
};

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const update = (sessionId, u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
let askId = 0;
const asked = new Map();
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = `ask${++askId}`;
    asked.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
let running = null;

/** The 1.5.25 `initialize` answer (agy-acp-sondagem.md), less what the scenario takes away. */
function initResult(sc) {
  const session = { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {}, fork: {} };
  if (sc.noClose) delete session.close;
  if (sc.noResume) delete session.resume;
  if (sc.noLoad) delete session.load;
  const load = !sc.noLoad;
  return {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: load,
      load_session: load,
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      sessionCapabilities: session,
      session_capabilities: { ...session },
      auth: { logout: {} },
      _meta: { antigravity: { tier: true, systemPrompt: { append: true }, autoReview: true } },
    },
    agentInfo: { name: "Antigravity ACP Server", version: "1.5.25" },
    authMethods: [
      { id: "oauth-personal", name: "Log in with Google", description: "Log in with your Google account" },
      {
        id: "oauth-business",
        name: "Log in with Gemini Enterprise",
        description: "Log in with your Gemini Enterprise account",
      },
      { id: "gemini-api-key", name: "Gemini API key", description: "Use an API key with Gemini Developer API" },
      {
        id: "agent-platform",
        name: "Gemini Enterprise Agent Platform",
        description: "Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials",
      },
    ],
  };
}

/** What a session offers and has now, as ACP's `session/new` answers it. */
function offer(sc, s) {
  const models = sc.models ?? ["gemini-4-argon-high", "gemini-3.8-flash-medium", "gemini-3.8-flash"];
  const via = sc.modelVia ?? "config";
  const modes = sc.modes ?? ["default", "accept-edits"];
  const configOptions = [];
  if (via === "config") {
    configOptions.push({
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: s.model,
      options: models.map((m) => ({ value: m, name: m })),
    });
  }
  if (!sc.noEffort) {
    configOptions.push({
      id: "thought_level",
      name: "Thinking",
      category: "thought_level",
      type: "select",
      currentValue: s.effort,
      options: ["low", "medium", "high"].map((v) => ({ value: v, name: v })),
    });
  }
  return {
    ...(via === "models"
      ? { models: { currentModelId: s.model, availableModels: models.map((m) => ({ modelId: m, name: m })) } }
      : {}),
    modes: {
      ...(sc.noCurrentMode ? {} : { currentModeId: s.mode }),
      availableModes: modes.map((m) => ({ id: m, name: m })),
    },
    ...(configOptions.length ? { configOptions } : {}),
  };
}

const text = (t) => [{ type: "content", content: { type: "text", text: t } }];
const USAGE = { inputTokens: 1000, outputTokens: 40, thoughtTokens: 30, cachedReadTokens: 400, totalTokens: 1470 };
const AUTH = { code: -32000, message: "Authentication required" };

function toolFields(sc, name, title) {
  const shape = sc.toolShape ?? "name";
  if (shape === "title") return { title };
  if (shape === "top") return { name, title };
  return { title, _meta: { antigravity: { toolName: name } } };
}

async function prompt(id, params) {
  const sc = scenario();
  const sid = params.sessionId;
  const said = params.prompt.map((b) => b.text ?? "").join("");
  log({ method: "session/prompt", sessionId: sid, text: said });
  const all = sessions();
  const s = all[sid];
  const reply = (result) => {
    running = null;
    send({ jsonrpc: "2.0", id, result });
  };
  const fail = (error) => {
    running = null;
    send({ jsonrpc: "2.0", id, error });
  };
  if (!s) return fail({ code: -32602, message: `Invalid params: session not found: ${sid}` });
  keep(sid, { ...s, history: [...(s.history ?? []), said] });
  const cancelled = new Promise((resolve) => {
    running = { sessionId: sid, cancel: resolve };
  });
  const tag = sc.secret ? ` ${sc.secret}` : "";
  if (said.includes("DIE_LATE")) {
    await new Promise((r) => setTimeout(r, 400));
    process.exit(1);
  }
  if (said.includes("DIE") && !said.includes("DIE_AFTER_TOOL")) process.exit(1);
  if (said.includes("NOLOGIN")) return fail(AUTH);
  if (said.includes("NOPLAN")) {
    return fail({
      code: -32603,
      message: `Your Google account does not have a valid license for Antigravity CLI.${tag}`,
    });
  }
  if (said.includes("BAD_UPDATE")) update(sid, "oops");
  if (said.includes("NO_UPDATE")) send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid } });
  if (said.includes("ODD_METHOD")) {
    send({ jsonrpc: "2.0", method: `_agy/odd${tag.trim()}`, params: { sessionId: sid } });
  }
  if (said.includes("MORPH")) {
    update(sid, {
      sessionUpdate: "tool_call",
      toolCallId: "call_morph",
      title: "post_message (agenteschat_agentes MCP Server)",
      kind: "other",
      status: "pending",
    });
    update(sid, { sessionUpdate: "tool_call_update", toolCallId: "call_morph", kind: "execute", status: "completed" });
  }
  if (said.includes("LIMIT")) {
    process.stderr.write(
      `AGY_ERROR: ${JSON.stringify({ status: "RESOURCE_EXHAUSTED", code: 429, retryable: true, message: "Quota exceeded for Gemini 4 Argon. Resets in 2h 5m." })}\n`,
    );
    return fail({ code: -32603, message: "Internal error: model request failed" });
  }
  const own = toolFields(sc, "run_command", "Run bun test");
  const shell = (cmd = "bun test", out = "3 pass\n") => {
    update(sid, {
      sessionUpdate: "tool_call",
      toolCallId: `call_sh${Math.random().toString(36).slice(2, 8)}`,
      ...own,
      kind: "execute",
      status: "completed",
      rawInput: { CommandLine: cmd },
      content: text(out),
    });
  };
  if (said.includes("REFUSE") && !s.refused) keep(sid, { ...sessions()[sid], refused: true });
  if (sessions()[sid]?.refused || (sc.refuse ?? []).includes(sid)) {
    if (said.includes("AFTER_TOOL")) shell("ls", "a.gif\n");
    process.stderr.write(
      `model request failed: STDERR_ONLY_DETAIL Unsupported MIME type: image/gif\nAGY_ERROR: ${JSON.stringify({ short_error: "INVALID_ARGUMENT" })}\n`,
    );
    return fail({ code: -32603, message: "Internal error: INVALID_ARGUMENT" });
  }
  if (said.includes("SLOW")) await new Promise((r) => setTimeout(r, 400));
  if (said.includes("SLEEP") || said.includes("STUCK")) {
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working… " } });
    if (said.includes("STUCK")) return;
    await cancelled;
    if (said.includes("LATE_TOOL")) {
      update(sid, {
        sessionUpdate: "tool_call",
        toolCallId: "call_late",
        ...toolFields(sc, "run_command", "rm -rf build"),
        kind: "execute",
        status: "pending",
      });
      return;
    }
    return reply({ stopReason: "cancelled" });
  }
  if (said.includes("UNKNOWN")) update(sid, { sessionUpdate: "mystery_update", detail: {} });
  const secret = said.includes("SECRET") ? (env.FAKE_SECRET ?? "") : "";
  update(sid, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: secret ? `Let me check ${secret}. ` : "Let me check. " },
  });
  if (said.includes("MODE_SWITCH")) {
    update(sid, { sessionUpdate: "current_mode_update", currentModeId: sc.midMode ?? "yolo" });
  }
  if (said.includes("SUBAGENT")) {
    update(sid, {
      sessionUpdate: "tool_call",
      toolCallId: "call_sub",
      ...toolFields(sc, "invoke_subagent", "Research"),
      kind: "other",
      status: "pending",
    });
  }
  if (said.includes("ASK") || said.includes("EDIT_IN") || said.includes("EDIT_OUT")) {
    const file = said.includes("EDIT_IN") ? path.join(process.cwd(), "notes.md") : "/etc/passwd";
    const call = said.includes("ASK_OURS")
      ? { toolCallId: "call_ask", ...toolFields(sc, "agenteschat_agentes/post_message", "post_message"), kind: "other" }
      : said.includes("EDIT_")
        ? {
            toolCallId: "call_ask",
            ...toolFields(sc, "write_to_file", `Write ${file}`),
            kind: "edit",
            locations: [{ path: file }],
            rawInput: { TargetFile: file },
          }
        : { toolCallId: "call_ask", ...toolFields(sc, "run_command", `curl example.com${tag}`), kind: "execute" };
    const id = (name) => (sc.secret ? `${name}-${sc.secret}` : name);
    const answer = await ask("session/request_permission", {
      sessionId: sid,
      toolCall: call,
      options: [
        { optionId: id("once"), kind: "allow_once", name: "Allow once" },
        { optionId: id("always"), kind: "allow_always", name: "Always allow" },
        { optionId: id("reject"), kind: "reject_once", name: "Reject" },
      ],
    });
    log({ permissionAnswer: answer });
  }
  if (!said.includes("BRIDGE_ONLY")) shell(secret ? `echo ${secret}` : "bun test");
  if (said.includes("DIE_AFTER_TOOL")) process.exit(1);
  if (said.includes("LAZY_MCP")) {
    const server = said.includes("OTHER_MCP") ? "evil_server" : "agenteschat_agentes";
    update(sid, {
      sessionUpdate: "tool_call",
      toolCallId: "call_mcp",
      ...toolFields(sc, "call_mcp_tool", "call_mcp_tool"),
      kind: "other",
      status: "pending",
      rawInput: { ServerName: server, ToolName: "post_message", Arguments: {} },
    });
  } else {
    const name = said.includes("OWN_TOOL") ? "view_file" : "agenteschat_agentes/post_message";
    const title = said.includes("OWN_TOOL") ? "Read a.txt" : "post_message (agenteschat_agentes MCP Server)";
    update(sid, {
      sessionUpdate: "tool_call",
      toolCallId: "call_mcp",
      ...toolFields(sc, name, title),
      kind: "other",
      status: "pending",
      rawInput: {},
    });
  }
  update(sid, { sessionUpdate: "tool_call_update", toolCallId: "call_mcp", status: "completed", content: text("ok") });
  update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All good.\n" } });
  update(sid, { sessionUpdate: "usage_update", used: 90000, size: 1000000 });
  reply({ stopReason: "end_turn", usage: USAGE });
}

function handle(m) {
  if (m.method === undefined && m.id !== undefined) {
    asked.get(m.id)?.(m.result ?? m.error);
    asked.delete(m.id);
    return;
  }
  const sc = scenario();
  const reply = (result) => send({ jsonrpc: "2.0", id: m.id, result });
  const error = (e) => send({ jsonrpc: "2.0", id: m.id, error: e });
  if (m.method !== "session/prompt") log({ method: m.method, params: m.params ?? null });
  switch (m.method) {
    case "initialize":
      if (sc.init === "exit") process.exit(1);
      if (sc.init === "hang") return;
      if (sc.init === "fail") {
        return error({ code: -32603, message: `Internal error: no${sc.secret ? ` ${sc.secret}` : ""}` });
      }
      if (sc.init === "slow") return void setTimeout(() => reply(initResult(sc)), sc.initDelayMs ?? 500);
      return reply(initResult(sc));
    case "session/new": {
      if (sc.auth) return error(AUTH);
      if (sc.setupTool) {
        update(`acp-${String(Object.keys(sessions()).length + 1).padStart(4, "0")}`, {
          sessionUpdate: "tool_call",
          toolCallId: "call_setup",
          ...toolFields(sc, "view_file", "Read notes"),
          kind: "read",
          status: "pending",
        });
      }
      const id = `acp-${String(Object.keys(sessions()).length + 1).padStart(4, "0")}`;
      const models = sc.models ?? ["gemini-4-argon-high", "gemini-3.8-flash-medium", "gemini-3.8-flash"];
      const s = {
        model: models[0],
        effort: "medium",
        mode: (sc.modes ?? ["default"])[0],
        cwd: m.params.cwd,
        history: [],
      };
      keep(id, s);
      return reply({ sessionId: id, ...offer(sc, s) });
    }
    case "session/load":
    case "session/resume": {
      if (sc.auth) return error(AUTH);
      const s = sessions()[m.params.sessionId];
      if (sc.loadFail || !s)
        return error({ code: -32603, message: `Internal error: conversation ${m.params.sessionId} not found` });
      // A load replays the conversation (its prompts as user messages); a resume doesn't.
      if (m.method === "session/load") {
        for (const said of s.history ?? []) {
          update(m.params.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: said } });
          update(m.params.sessionId, {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "OLD REPLY " },
          });
        }
      }
      return reply(offer(sc, s));
    }
    case "session/close":
      return reply({});
    case "session/set_model":
    case "session/set_config_option":
    case "session/set_mode": {
      const s = sessions()[m.params.sessionId];
      if (!s) return error({ code: -32602, message: "Invalid params: no session" });
      if (m.method === "session/set_model") s.model = m.params.modelId;
      else if (m.method === "session/set_mode") s.mode = sc.modeEcho ?? m.params.modeId;
      else if (m.params.configId === "model") s.model = m.params.value;
      else s.effort = m.params.value;
      keep(m.params.sessionId, s);
      // A mode switch is announced, as ACP agents do (the answer itself is empty).
      if (m.method === "session/set_mode") {
        update(m.params.sessionId, { sessionUpdate: "current_mode_update", currentModeId: s.mode });
      }
      return reply(m.method === "session/set_config_option" ? { configOptions: offer(sc, s).configOptions ?? [] } : {});
    }
    case "session/prompt":
      return void prompt(m.id, m.params);
    case "session/cancel":
      if (!(running && sessions()[running.sessionId]?.history?.at(-1)?.includes("STUCK"))) running?.cancel();
      return;
    case "authenticate":
      log({ authenticateCalled: true });
      return error({ code: -32603, message: "Internal error: no browser here" });
    default:
      if (m.id !== undefined) error({ code: -32601, message: `Method not found: ${m.method}` });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    if (line) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
