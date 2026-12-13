import { expect, test } from "bun:test";
import type { Issue, Mission, ReviewItem, WaitingItem, WorkingRun } from "../src/api/types";
import { reviewQueue } from "../src/lib/review-queue";

const base = { user: "u", marked: [], issues: [], waiting: [], missions: [], working: [] };
const mark: ReviewItem = {
  channelId: "c",
  threadId: null,
  agentId: "a",
  working: false,
  text: "item",
  at: "2026-03-10",
  sourceId: "m",
  sourceThreadId: null,
  messageId: "m",
  fileId: "file",
  runId: "run",
};
test("ten versions produce one decision and an original link, working items stay out of the badge", () => {
  const marked = Array.from({ length: 10 }, (_, i) => ({
    ...mark,
    sourceId: `m${i}`,
    messageId: `r${i}`,
    at: `2026-03-1${i}`,
    text: `v${i + 1}`,
  }));
  const work = { runId: "work", status: "running", createdAt: "2026-04-01", channelId: "d" } as WorkingRun;
  const q = reviewQueue({ ...base, marked, working: [work] });
  expect(q.count).toBe(1);
  expect(q.list).toHaveLength(2);
  expect(q.list[1]).toMatchObject({
    title: "v10",
    group: "ready",
    to: { messageId: "r9" },
    original: { messageId: "m9" },
  });
  expect(q.list[1]?.sources).toHaveLength(10);
  expect(reviewQueue({ ...base, marked: [{ ...mark, working: true }] }).count).toBe(0);
});
test("pending decisions outrank a bookmark or a running task; removals cannot resolve a decision", () => {
  const waiting = [
    {
      id: "n",
      source: { messageId: "m", approvalId: "approval" },
      kind: "approval",
      question: "Proceed?",
      since: "2026-01-01",
    } as WaitingItem,
  ];
  const a = reviewQueue({ ...base, waiting, marked: [mark] });
  expect(a.count).toBe(1);
  expect(a.list[0]).toMatchObject({ group: "needsMe", title: "Proceed?", to: { kind: "notice" }, sources: ["m"] });
  expect(reviewQueue({ ...base, waiting }).count).toBe(1);
});
test("only reviewable work belonging to this person appears, no completed work or routine noise", () => {
  const issue = {
    id: "i",
    title: "Review",
    createdBy: { type: "person", id: "u" },
    assignees: [],
    source: { type: "manual" },
    status: "in_review",
    updatedAt: "2026-02-01",
  } as unknown as Issue;
  const mission = {
    id: "a",
    canAct: true,
    status: "active",
    pending: { reviews: 1 },
    createdAt: "2026-02-01",
  } as Mission;
  const result = reviewQueue({
    ...base,
    issues: [
      issue,
      { ...issue, id: "2", status: "done" },
      { ...issue, id: "3", createdBy: { type: "person", id: "else" } },
    ],
    missions: [mission, { ...mission, id: "b", canAct: false }, { ...mission, id: "c", status: "done" }],
    waiting: [{ kind: "routine_finished" } as WaitingItem],
  });
  expect(result.count).toBe(2);
  expect(result.list.map((row) => row.group)).toEqual(["ready", "ready"]);
});

test("a later link between two existing entries merges all bookmarks without losing a decision", () => {
  const waiting = [
    {
      id: "pending",
      kind: "approval",
      source: { messageId: "needs-review" },
      question: "Ready?",
      since: "2026-01-01",
    } as WaitingItem,
  ];
  const first = { ...mark, sourceId: "draft", messageId: "v1", fileId: "f", runId: "a" };
  const joined = { ...first, sourceId: "needs-review", messageId: "v2", runId: "b" };
  const last = { ...first, sourceId: "v1", messageId: "v3", runId: "c", fileId: "g" };
  for (const marked of [
    [first, joined, last],
    [last, joined, first],
    [joined, first, last],
  ]) {
    const result = reviewQueue({ ...base, waiting, marked });
    expect(result.count).toBe(1);
    expect(result.list).toHaveLength(1);
    expect(result.list[0]?.to.kind).toBe("notice");
    expect(result.list[0]?.sources.sort()).toEqual(["draft", "needs-review", "v1"]);
  }
});
