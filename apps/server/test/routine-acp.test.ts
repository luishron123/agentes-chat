import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MACHINE_PROTOCOL_VERSION, type ServerFrame } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { drainOutbox, fireDueRoutines, insertMessage, JOIN_LINE_DELAY_MS } from "@agenteschat/engine";
import { AcpPool } from "../runner/acp-pool";
import { AGY_SIGN_IN_FILE } from "../runner/agy-home";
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
      // The delayed join notice is authored by this agent. Settle it before measuring either slot.
      await drainOutbox(t.db, t.engine.handlers, { now: new Date(Date.now() + JOIN_LINE_DELAY_MS) });
      const inChannel = () => t.db.select().from(schema.messages).where(eq(schema.messages.channelId, channelId));
      const initial = await inChannel();
      expect(initial).toHaveLength(1);
      const [joinLine] = initial;
      expect(joinLine).toMatchObject({
        authorAgentId: agentId,
        agentRunId: null,
        meta: { notice: { kind: "joined" } },
      });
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
      // Restricted chat uses the locked headless CLI and its isolated test account, not ACP.
      const authFile = join(home, kind === "grok" ? "auth.json" : AGY_SIGN_IN_FILE);
      mkdirSync(dirname(authFile), { recursive: true });
      writeFileSync(authFile, "{}", { mode: 0o600 });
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
        namedConversationFolders: true,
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
      // Opening and using an extra chat before the tick must not redirect an existing schedule or seed its prompt.
      const named = await api("/agent-conversations", {
        json: { agentId, title: "Drafts", requestId: crypto.randomUUID() },
      });
      expect(named.status).toBe(200);
      const { channelId: extra } = (await named.json()) as { channelId: string };
      if (!user) throw new Error("Missing owner");
      const note = await insertMessage(t.db, {
        orgId,
        channelId: extra,
        author: { type: "person", userId: user.id },
        body: "privateroutinemarker",
      });
      await t.db.update(schema.routines).set({ nextRunAt: new Date(Date.now() - 360000) });
      const tick = () => fireDueRoutines({ db: t.db, pubsub: t.adapters.pubsub });
      const fired = await Promise.all([tick(), tick()]);
      expect(fired[0] + fired[1]).toBe(1);
      await t.drain();
      // One ordinary request and exactly one routine, even though the scheduler ticked twice.
      expect(turns).toHaveLength(2);
      const scheduled = turns.find((frame) => !frame.agent?.conversationId);
      const namedTurn = turns.find((frame) => frame.agent?.conversationId === extra);
      if (!scheduled || !namedTurn) throw new Error("Expected one named turn and one routine");
      expect(scheduled).toMatchObject({ kind, account, keepAlive: false });
      expect(namedTurn).toMatchObject({ kind, account });
      expect(namedTurn.session.id).not.toBe(scheduled.session.id);
      expect(JSON.stringify(scheduled)).not.toContain("privateroutinemarker");
      expect(JSON.stringify(scheduled)).toContain("Write the daily report");
      expect(JSON.stringify(namedTurn)).toContain("privateroutinemarker");
      expect(JSON.stringify(namedTurn)).not.toContain("Write the daily report");
      const extraMessages = (await t.db.select().from(schema.messages)).filter((m) => m.channelId === extra);
      expect(extraMessages.map((m) => m.id)).toContain(note.id);
      expect(extraMessages.filter((m) => m.authorAgentId === agentId).map((m) => m.agentRunId)).toEqual([
        namedTurn.runId,
      ]);
      expect(readFileSync(log, "utf8").match(/"session\/prompt"/g)).toHaveLength(2);
      expect(
        await t.db
          .select({ status: schema.routineRuns.status, summary: schema.routineRuns.summary })
          .from(schema.routineRuns),
      ).toEqual([{ status: "silent", summary: "ok" }]);
      expect(await inChannel()).toEqual(initial);

      // Next slot, same schedule: a required report ends in silence. Only a chat-locked report turn
      // may follow, in this run, without reopening the other conversation or running the task again.
      await t.db.update(schema.routines).set({
        prompt: "Write the daily report MOCKSILENTREPORT",
        report: "always",
        nextRunAt: new Date(Date.now() - 180000),
      });
      expect(await tick()).toBe(1);
      await t.drain();
      const slots = await t.db.select().from(schema.routineRuns);
      expect(slots).toHaveLength(2);
      const recovered = slots.find((slot) => slot.status === "reported");
      expect(recovered).toMatchObject({ code: "auto_report", summary: "Sem alteração confirmada." });
      const recovery = turns.filter((frame) => frame.runId === recovered?.agentRunId);
      expect(recovery).toHaveLength(2);
      expect(recovery[0]?.permissions?.mode).not.toBe("chat");
      expect(recovery[1]?.permissions).toEqual({ mode: "chat" });
      expect(recovery[1]?.prompt).toContain("Only write the report now");
      expect(JSON.stringify(recovery)).not.toContain("privateroutinemarker");
      const messages = (await inChannel()).filter((m) => m.id !== joinLine?.id);
      expect(messages).toHaveLength(2);
      const notices = messages.filter((m) => m.meta.notice);
      expect(notices).toHaveLength(1);
      const [notice] = notices;
      expect(notice?.meta.notice).toMatchObject({
        kind: "routine_handoff",
        text: "Sem alteração confirmada.",
        refs: { routineRunId: recovered?.id },
      });
      const delivered = messages.filter((m) => !m.meta.notice && m.authorAgentId === agentId);
      expect(delivered).toHaveLength(1);
      expect(recovered?.messageId).toBe(delivered[0]?.id);
      expect(delivered[0]?.meta.routine).toMatchObject({ runId: recovered?.id, noticeId: notice?.id });
      expect(turns.filter((frame) => frame.agent?.conversationId === extra)).toHaveLength(1);
    } finally {
      pool.close();
      await t.close();
      removeDirs([root]);
    }
  }, 20000);
}
