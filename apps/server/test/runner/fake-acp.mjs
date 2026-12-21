import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

export async function serve(kind) {
  const agy = kind === "antigravity";
  const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
  let waiting,
    permission,
    steers = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    const frame = JSON.parse(line);
    if (permission && !frame.method && frame.id === "permission-1") {
      const check = permission;
      permission = undefined;
      check(frame.result?.outcome?.outcome);
      continue;
    }
    const { id, method, params: p } = frame;
    const text = p.prompt?.map((c) => c.text).join("") ?? "";
    const result = (result = {}) => send({ id, result });
    const reject = (message, code = -32000) => send({ id, error: { code, message } });
    const update = (update) => send({ method: "session/update", params: { sessionId: p.sessionId, update } });
    const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    const end = (id) => send({ id, result: { stopReason: "end_turn" } });
    appendFileSync(
      process.env.FAKE_ACP_LOG,
      `${JSON.stringify({
        pid: process.pid,
        sessionId: p.sessionId,
        folder: process.cwd().split(/[/]/).at(-1),
        method,
        bytes: Buffer.byteLength(text),
        context: text.includes("context"),
        mode: p.configId,
        value: p.value,
      })}\n`,
    );
    switch (method) {
      case "initialize":
        result({
          protocolVersion: 1,
          agentInfo: { version: agy ? "1.5.30" : "1.0.106" },
          authMethods: [{ id: agy ? "oauth-personal" : "cached_token" }],
        });
        break;
      case "authenticate":
        if (agy || p.methodId !== "cached_token") reject("unexpected sign-in");
        else result();
        break;
      case "session/new":
      case "session/load":
      case "session/resume":
        if (p.sessionId === "expired") {
          reject("401 UNAUTHENTICATED");
          break;
        }
        if (p.sessionId) say("replay");
        result({
          sessionId: p.sessionId ?? `saved-${process.pid}-${id}`,
          configOptions: [
            { id: "model", options: [{ value: "sample" }] },
            { id: "effort", category: "thought_level" },
          ],
        });
        break;
      case "session/set_config_option":
        if (agy && p.configId === "effort" && p.value === "low") reject("Effort isn't adjustable for this model");
        else if (p.value === "missing") reject("unknown model", -32602);
        else result();
        break;
      case "session/prompt":
        if (text.includes("MOCKSILENTREPORT")) {
          say("NO_REPLY");
          end(id);
          break;
        }
        if (text.includes("DENIED_NATIVE")) {
          const toolCall = {
            toolCallId: "native-1",
            name: agy ? "run_command" : "run_terminal_command",
            rawInput: { command: "example" },
          };
          update({ sessionUpdate: "tool_call", ...toolCall, status: "pending" });
          permission = (choice) => {
            if (choice !== "cancelled") return reject("Native command was not denied");
            update({ sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: "failed" });
            end(id);
          };
          send({
            id: "permission-1",
            method: "session/request_permission",
            params: {
              sessionId: p.sessionId,
              toolCall,
              options: [{ kind: "allow_once", optionId: "permission" }],
            },
          });
          break;
        }
        if (text.includes("CRASH")) {
          say("partial");
          process.exit(1);
        }
        if (text.includes("INVALID")) {
          reject("INVALID_ARGUMENT");
          break;
        }
        if (text.includes("TEMP")) {
          reject("401 Authentication is temporarily unavailable. You are still signed in.");
          break;
        }
        if (text.includes("LIMIT")) {
          result({ stopReason: "rate_limit" });
          break;
        }
        if (text.includes("WAIT")) {
          waiting = id;
          steers = 0;
          say("waiting");
          break;
        }
        if (waiting) {
          say("steered");
          if (agy) {
            end(waiting);
            waiting = id;
          } else result({ stopReason: "cancelled", _meta: { completionKind: "removedFromQueue" } });
          if (++steers === 2) {
            say("done");
            end(waiting);
            waiting = null;
          }
          break;
        }
        say("ok");
        end(id);
        break;
      case "session/cancel":
        if (waiting) send({ id: waiting, result: { stopReason: "cancelled" } });
        break;
      case "session/close":
        result();
        break;
      default:
        reject("unsupported", -32601);
    }
  }
}
