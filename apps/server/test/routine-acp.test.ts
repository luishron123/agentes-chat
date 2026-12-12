import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MACHINE_PROTOCOL_VERSION, type ServerFrame } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { fireDueRoutines } from "@agenteschat/engine";
import { AcpPool } from "../runner/acp-pool";
import { type AntigravityBrainTurnRequest, handleAntigravityBrainTurn } from "../runner/brain-antigravity";
import type { CodexBrainEvent } from "../runner/brain-codex";
import { type GrokBrainTurnRequest, handleGrokBrainTurn } from "../runner/brain-grok";
import type { Spawn } from "../runner/scope-gate";
import { browser, createTestServer, pairComputer, seedOrg, signUp } from "./harness";
import { removeDirs, tempDir } from "./runner/helpers";

type Turn = Extract<ServerFrame, { type: "request"; op: "brain.turn" }>;
for (const kind of ["antigravity", "grok"] as const) {
  test(`a scheduled ${kind} routine runs once via ACP and records its answer privately`, async () => {
    const t = await createTestServer();
    const root = tempDir("scheduled-acp-");
    const pool = new AcpPool(new Map());
    try {
      const owner = browser(t);
      await signUp(owner, "owner@example.com");
      const { orgId, agentId, channelId } = await seedOrg(owner);
      const api = (path: string, init?: Parameters<typeof owner>[1]) =>
        owner(`/api/app/organizations/${orgId}${path}`, init);
      const runner = {
        hostname: "runner",
        os: "linux",
        arch: "x64",
        version: "0.9.0",
        protocol: MACHINE_PROTOCOL_VERSION,
        workspace: root,
        exec: true,
      };
      const { machineId, token } = await pairComputer(t, api, runner);
      await api(`/agents/${agentId}/computer/target`, { method: "PUT", json: { machineId } });
      const [user] = await t.db.select({ id: schema.users.id }).from(schema.users);
      const account = crypto.randomUUID();
      await t.db.insert(schema.machineAccounts).values({
        id: account,
        orgId,
        machineId,
        kind,
        label: "Test",
        status: "active",
        createdBy: user?.id,
        shared: true,
      });
      const turns: Turn[] = [];
      const hub = t.engine.machineHub;
      const home = join(root, "account"),
        log = join(root, "frames");
      mkdirSync(home);
      const start: Spawn = (_, args, opts) =>
        spawn(
          process.execPath,
          [join(import.meta.dir, "runner", kind === "grok" ? "fake-grok.mjs" : "fake-agy.mjs"), ...args],
          { ...opts, env: { ...opts.env, FAKE_ACP_LOG: log } },
        );
      const ctx = {
        exec: true,
        acp: pool,
        runnerHome: root,
        folder: root,
        accounts: { accountDir: (_kind: string, id: string) => (id === account ? home : null) },
        spawn: start,
      };
      const reply = (frame: unknown) => hub.message(conn, JSON.stringify(frame));
      const conn = hub.open({
        send(text: string) {
          const frame = JSON.parse(text) as ServerFrame;
          if (frame.type !== "request") return;
          setTimeout(async () => {
            const ok = (data: unknown) => reply({ type: "result", id: frame.id, ok: true, data });
            if (frame.op !== "brain.turn") return ok({ size: 0 });
            turns.push(frame);
            let final: CodexBrainEvent | undefined;
            const scope = {
              signal: new AbortController().signal,
              emit: (event: CodexBrainEvent) => {
                final = event;
              },
            };
            if (kind === "grok") await handleGrokBrainTurn(ctx, frame as GrokBrainTurnRequest, scope);
            else await handleAntigravityBrainTurn(ctx, frame as AntigravityBrainTurnRequest, scope);
            await reply({ type: "brain.done", runId: frame.runId });
            await ok({ runId: frame.runId, final });
          }, 1);
        },
        close() {},
      });
      await reply({
        type: "hello",
        token,
        ...runner,
        executors: { [kind]: { version: kind === "grok" ? "1.0.106" : "1.5.30" } },
      });
      const picked = await api(`/agents/${agentId}/brain`, { method: "PUT", json: { brain: kind, account } });
      expect(picked.status).toBe(200);
      const created = await api("/routines", {
        json: {
          agentId,
          prompt: "Write the daily report",
          target: { type: "channel", channelId },
          trigger: { type: "schedule", phrase: "dias úteis às 9h" },
        },
      });
      expect(created.status).toBe(201);
      await t.db.update(schema.routines).set({ nextRunAt: new Date(Date.now() - 120000) });
      const tick = () => fireDueRoutines({ db: t.db, pubsub: t.adapters.pubsub });
      const fired = await Promise.all([tick(), tick()]);
      expect(fired[0] + fired[1]).toBe(1);
      await t.drain();
      expect(turns).toHaveLength(1);
      expect(turns[0]).toMatchObject({ kind, account, keepAlive: false });
      expect(readFileSync(log, "utf8").match(/"session\/prompt"/g)).toHaveLength(1);
      expect(
        await t.db
          .select({ status: schema.routineRuns.status, summary: schema.routineRuns.summary })
          .from(schema.routineRuns),
      ).toEqual([{ status: "silent", summary: "ok" }]);
      expect(
        (await t.db.select().from(schema.messages)).filter(
          (m) => m.authorAgentId === agentId && m.channelId === channelId,
        ),
      ).toHaveLength(0);
    } finally {
      pool.close();
      await t.close();
      removeDirs([root]);
    }
  }, 20000);
}
