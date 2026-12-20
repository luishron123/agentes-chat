import { expect, test } from "bun:test";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CodingSession } from "../src/coding/provider";
import { t3Provider } from "../src/coding/t3";
import { type McpCallResult, mcpSessionOver } from "../src/connectors/mcp";

const threadId = "mcp:launch:abc";
const url = `t3-thread://v2/env/${threadId}`;
const session: CodingSession = { id: threadId, url, state: "working", cursor: "first" };
const prUrl = "https://example.com/demo/web/pull/5";
const input = { projectId: "web", title: "Fix checkout", prompt: "Check the coupon", requestId: "req1" };
const turn = { threadId, projectId: "web", link: `[Fix checkout](${url})`, runId: "first", status: "starting" };
const ok = (structuredContent: unknown): McpCallResult => ({ structuredContent, isError: false, content: "summary" });
const read = (status: string, extra = {}, items: unknown[] = []) =>
  ok({ thread: { threadId, status, latestRunId: "first", ...extra }, items });
const refused = { isError: true, content: "sensitive server details" };

function fixture(...replies: McpCallResult[]) {
  const calls: [string, Record<string, unknown>][] = [];
  const provider = t3Provider(async (name, args) => {
    calls.push([name, args]);
    const result = replies.shift();
    if (!result) throw new Error(`Unexpected call to ${name}`);
    return result;
  });
  return { provider, calls };
}

test("the SDK transport preserves T3's structured result when its visible text only summarizes the call", async () => {
  const server = new McpServer({ name: "coding", version: "1" });
  server.registerTool("t3_project_list", { inputSchema: { cursor: z.number(), limit: z.number() } }, async () => ({
    content: [{ type: "text" as const, text: "One project" }],
    structuredContent: { projects: [{ id: "web", title: "Store" }], nextCursor: null },
  }));
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  const connection = await mcpSessionOver(client);
  try {
    expect(await t3Provider(connection.callTool).projects()).toEqual([{ id: "web", name: "Store" }]);
  } finally {
    await connection.close();
  }
});

test("T3 project discovery handles shifting pages, text-only MCP results and private project metadata", async () => {
  const web = { id: "web", title: "Web", workspaceRoot: "/private/folder", scripts: [{ command: "secret" }] };
  const { provider, calls } = fixture(
    { isError: false, content: JSON.stringify({ projects: [web], nextCursor: 1 }) },
    ok({
      projects: [
        web,
        { id: "one", title: "One", archivedAt: "2026-01-01" },
        { id: "two", title: "Two", deletedAt: "2026-01-01" },
        { id: "mobile", title: "Mobile" },
      ],
      nextCursor: 1,
    }),
  );
  expect(await provider.projects()).toEqual([
    { id: "web", name: "Web" },
    { id: "mobile", name: "Mobile" },
  ]);
  expect(calls).toEqual([
    ["t3_project_list", { cursor: 0, limit: 100 }],
    ["t3_project_list", { cursor: 1, limit: 100 }],
  ]);
});

test("launch a supervised worktree, retry with the same key, and steer the same thread", async () => {
  const { provider, calls } = fixture(ok(turn), ok(turn), ok({ threadId, runId: "second", delivery: "started" }));
  const opened = await provider.start(input);
  expect(opened).toEqual(session);
  expect(await provider.start(input)).toEqual(opened);
  expect(calls[0]).toEqual([
    "t3_thread_launch",
    {
      projectId: "web",
      title: input.title,
      message: input.prompt,
      clientRequestId: "req1",
      runtimeMode: "approval-required",
      workspaceStrategy: { type: "worktree", startFromOrigin: true },
    },
  ]);
  expect(calls[1]).toEqual(calls[0]);
  const next = await provider.send({ ...opened, state: "completed", text: "Done" }, "Check iOS too", "req2");
  expect(next).toMatchObject({ id: threadId, cursor: "second", state: "working", url });
  expect(next.text).toBeUndefined();
  expect(calls[2]).toEqual([
    "t3_thread_send",
    { threadId, message: "Check iOS too", mode: "auto", clientRequestId: "req2" },
  ]);
});

test("show only the latest assistant message of this turn and the linked pull request", async () => {
  const item = { type: "assistant_message", sourceThreadId: threadId, runId: "first", visibility: "local" };
  const { provider, calls } = fixture(
    read("running", { activeRunId: "second", latestRunId: "second" }, [{ ...item, position: 2, text: "stale" }]),
    read("completed", { linkedPullRequest: { url: prUrl } }, [
      { ...item, position: 1, text: "Working" },
      { ...item, position: 4, text: "Done" },
      { ...item, position: 5, text: "old", runId: "previous" },
      { ...item, position: 6, text: "copied", visibility: "inherited" },
      { ...item, position: 7, text: "other", sourceThreadId: "someone-else" },
      { ...item, position: 8, text: "child", subagentId: "helper" },
      { ...item, position: 9, text: "prompt", type: "user_message" },
    ]),
  );
  expect((await provider.read(session)).text).toBeUndefined();
  expect(await provider.read(session)).toEqual({ ...session, state: "completed", text: "Done", prUrl });
  expect(calls[0]?.[1]).toMatchObject({ threadId, view: "messages" });
});

test("an explicit answer addresses only the question shown, using the option's provider value", async () => {
  const question = ok({
    requestId: "pending",
    questions: [
      { id: "target", question: "Where?", options: [{ label: "Phone", value: "mobile" }], allowCustomAnswer: false },
    ],
  });
  const { provider, calls } = fixture(
    read("waiting", { pendingRequestCount: 1 }),
    ok({ requestIds: ["pending"] }),
    question,
    question,
    question,
    ok({ sequence: 4 }),
  );
  const asked = await provider.read(session);
  expect(asked).toMatchObject({ state: "waiting", text: "Where?\n• Phone" });
  await expect(provider.send(asked, "Unknown", "other")).rejects.toThrow("Choose one");
  const answer = await provider.send(asked, "Phone", "answer");
  expect(answer.state).toBe("working");
  expect(answer.text).toBeUndefined();
  expect(calls[1]).toEqual(["t3_pending_request", { action: "list", threadId }]);
  expect(calls.at(-1)).toEqual([
    "t3_pending_request",
    {
      action: "respond",
      threadId,
      requestId: "pending",
      answers: { target: "mobile" },
    },
  ]);
});

test("a stale reply can never answer a replacement question or become a fresh turn", async () => {
  const { provider, calls } = fixture(
    read("running", { pendingQuestionRequestIds: ["first-question"] }),
    ok({ requestId: "first-question", questions: [{ id: "name", question: "Name?" }] }),
    ok({ requestId: "other-question", questions: [{ id: "name", question: "Name?" }] }),
  );
  const asked = await provider.read(session);
  expect(asked).toMatchObject({ state: "waiting", text: "Name?" });
  await expect(provider.send(asked, "Demo", "reply")).rejects.toThrow("changed");
  expect(calls.slice(1).map(([, args]) => args.action)).toEqual(["read", "read"]);
});

test("a final assistant message can carry the PR when T3 has no linked pull request", async () => {
  const prUrl = "https://github.com/example/store/pull/42";
  const { provider } = fixture(
    read("completed", {}, [{ type: "assistant_message", runId: "first", position: 2, text: `[Ready](${prUrl})` }]),
  );
  expect((await provider.read(session)).prUrl).toBe(prUrl);
});

test("keep approvals and unavailable or multi-question forms in T3, and don't ask for background work", async () => {
  const { provider, calls } = fixture(
    read("waiting", { blockedOnThreadWait: true }),
    read("waiting", { pendingRequestCount: 1 }),
    ok({ requestIds: [] }),
    read("waiting", { pendingRequestCount: 1 }),
    refused,
    read("waiting", { pendingQuestionRequestIds: ["a", "b"] }),
    read("waiting", { pendingQuestionRequestIds: ["one"] }),
    ok({ requestId: "one", questions: [{ id: "q", question: "Where?", allowCustomAnswer: false }] }),
  );
  expect((await provider.read(session)).state).toBe("working");
  for (let i = 0; i < 4; i++) {
    const asked = await provider.read(session);
    expect(asked.state).toBe("waiting");
    expect(asked.text).toBeUndefined();
    await expect(provider.send(asked, "Yes", "reply")).rejects.toThrow("in T3 Code");
  }
  expect(calls.length).toBe(8);
});

test("stop requests an interrupt and confirms the outcome even if the final answer won the race", async () => {
  const { provider, calls } = fixture(
    ok({ threadId, status: "interrupt_requested" }),
    read("interrupted"),
    ok({ threadId, status: "no_active_run" }),
    read("completed", { pullRequests: [{ url: prUrl }] }),
  );
  expect((await provider.stop(session)).state).toBe("stopped");
  expect(calls[0]).toEqual(["t3_thread_interrupt", { threadId, stop: true }]);
  expect(await provider.stop(session)).toMatchObject({ state: "completed", prUrl });
});

test("reject malformed and cross-thread responses, hide refusal details and discard unsafe links", async () => {
  const { provider } = fixture(
    refused,
    { isError: false, content: "sensitive invalid output" },
    ok({ ...turn, projectId: "other" }),
    read("completed", { threadId: "other" }),
    read("failed", { link: "[bad](javascript:alert)", linkedPullRequest: { url: "https://key@example.com/" } }),
    ok({ ...turn, link: "https://example.com/threads/env/mcp%3Alaunch%3Aabc" }),
  );
  await expect(provider.start(input)).rejects.toThrow(/^T3 Code refused t3_thread_launch$/);
  await expect(provider.projects()).rejects.toThrow(/^Invalid T3 Code response to t3_project_list$/);
  await expect(provider.start(input)).rejects.toThrow("Unexpected T3 Code project");
  await expect(provider.read(session)).rejects.toThrow("Unexpected T3 Code thread");
  const failed = await provider.read({ ...session, url: undefined });
  expect(failed.state).toBe("failed");
  expect(failed.url).toBeUndefined();
  expect(failed.prUrl).toBeUndefined();
  expect((await provider.start(input)).url).toBe("https://example.com/threads/env/mcp%3Alaunch%3Aabc");
});

test("only a branch name from the T3 thread is retained, including when the worker asks for help", async () => {
  const { provider } = fixture(
    read("waiting", { branch: "fix/checkout", worktreePath: "/private/worktree", pendingQuestionRequestIds: [] }),
    read("running", { branch: "/private/worktree" }),
    read("running", { branch: "HEAD" }),
    read("running", { branch: "fix/checkout\nsecret" }),
  );
  const task = await provider.read(session);
  expect(task.branch).toBe("fix/checkout");
  expect(JSON.stringify(task)).not.toContain("/private");
  for (let i = 0; i < 3; i++) expect((await provider.read(session)).branch).toBeUndefined();
});
