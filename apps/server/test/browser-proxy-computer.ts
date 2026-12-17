import { MACHINE_PROTOCOL_VERSION, type ServerFrame } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { type Browser, pairComputer, type TestServer } from "./harness";

/** Pair an idle browser in a synthetic organization. Only an idle probe for this agent can succeed. */
export async function attachProxyComputer(t: TestServer, owner: Browser, orgId: string, agentId: string) {
  const api = (path: string, init?: Parameters<Browser>[1]) => owner(`/api/app/organizations/${orgId}${path}`, init);
  const machine = {
    hostname: "browser",
    os: "linux",
    arch: "x64",
    version: "0.9.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/srv/agentes",
  };
  const { machineId, token } = await pairComputer(t, api, machine, { name: "Computador de teste" });
  await t.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, agentId));
  const hub = t.engine.machineHub;
  const reply = (frame: unknown) => hub.message(conn, JSON.stringify(frame));
  const probes: string[] = [];
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type === "ping") queueMicrotask(() => void reply({ type: "pong", at: frame.at }));
      if (frame.type !== "request" || frame.op !== "browser.proxy.idle") return;
      probes.push(frame.key);
      queueMicrotask(
        () => void reply({ type: "result", id: frame.id, ok: true, data: { idle: frame.key === agentId } }),
      );
    },
    close() {},
  });
  await reply({ type: "hello", token, ...machine, exec: true, browser: { available: true, proxyRoutes: true } });
  return { machineId, probes };
}
