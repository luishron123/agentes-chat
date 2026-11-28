import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_LIVE_REF_COMMENT, MAX_LIVE_REFS } from "@agenteschat/client";
import {
  addTalkComment,
  clearTalkComments,
  dropMatchingTalkComments,
  removeTalkComment,
  restoreTalkComments,
  talkCommentsOf,
  updateTalkComment,
} from "../../src/features/live-files/talk/store";
import { chatScreenSource } from "./chat-screen-source";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

afterEach(() => {
  clearTalkComments("doc-1");
  clearTalkComments("doc-2");
});

describe("mobile live document batch comments store", () => {
  test("adds, updates, removes, and clears pending comments per file", () => {
    expect(
      addTalkComment("doc-1", {
        kind: "document",
        title: "Plano Q4",
        selection: { label: "Trecho", text: "30 dias", block: "b1" },
        comment: "  Mudar para 15 dias  ",
      }),
    ).toBe(true);
    expect(
      addTalkComment("doc-1", {
        kind: "document",
        title: "Plano Q4",
        selection: { label: "Trecho", text: "12 mil", block: "b2" },
        comment: "Confirmar impostos",
      }),
    ).toBe(true);

    const list = talkCommentsOf("doc-1");
    expect(list).toHaveLength(2);
    expect(list[0]?.comment).toBe("Mudar para 15 dias");
    expect(list[1]?.selection.block).toBe("b2");

    const firstId = list[0]?.id;
    if (!firstId) throw new Error("expected id");
    expect(updateTalkComment("doc-1", firstId, "Reduzir para 10 dias")).toBe(true);
    expect(talkCommentsOf("doc-1")[0]?.comment).toBe("Reduzir para 10 dias");

    removeTalkComment("doc-1", firstId);
    expect(talkCommentsOf("doc-1")).toHaveLength(1);
    clearTalkComments("doc-1");
    expect(talkCommentsOf("doc-1")).toHaveLength(0);
  });

  test("enforces MAX_LIVE_REFS (20) and MAX_LIVE_REF_COMMENT (2,000)", () => {
    expect(
      addTalkComment("doc-2", {
        kind: "document",
        title: "Plano",
        selection: { label: "Trecho", text: "ok" },
        comment: "a".repeat(MAX_LIVE_REF_COMMENT + 1),
      }),
    ).toBe(false);
    expect(
      addTalkComment("doc-2", {
        kind: "document",
        title: "Plano",
        selection: { label: "Trecho", text: "ok" },
        comment: "   ",
      }),
    ).toBe(false);
    for (let i = 0; i < MAX_LIVE_REFS; i++) {
      expect(
        addTalkComment("doc-2", {
          kind: "document",
          title: "Plano",
          selection: { label: `T${i}`, text: `Trecho ${i}` },
          comment: `Comentário ${i}`,
        }),
      ).toBe(true);
    }
    expect(
      addTalkComment("doc-2", {
        kind: "document",
        title: "Plano",
        selection: { label: "Extra", text: "Extra" },
        comment: "Não cabe",
      }),
    ).toBe(false);
    expect(talkCommentsOf("doc-2")).toHaveLength(MAX_LIVE_REFS);
  });
});

describe("mobile live document batch comments UI wiring", () => {
  test("DocumentScreen offers Comment in long-press menu and format bar, and renders CommentBar", () => {
    const doc = src("features/live-files/document/DocumentScreen.tsx");
    expect(doc).toContain('t("live.doc.comments.action")');
    expect(doc).toContain("<CommentBar");
    expect(doc).toContain("addTalkComment(fileId,");
  });

  test("AboutLine, chat composer, and MessageRow wire LiveCommentsBar, liveRefs send, and MessageLiveRefs", () => {
    const about = src("features/live-files/talk/AboutLine.tsx");
    expect(about).toContain("export function LiveCommentsBar(");
    expect(about).toContain("export function MessageLiveRefs(");

    const chat = chatScreenSource();
    expect(chat).toContain('useTalkComments(isThread && fileId ? fileId : "")');
    expect(chat).toContain("<LiveCommentsBar fileId={fileId} comments={pendingComments} />");
    expect(chat).toContain("sendEmpty={pending.length > 0 || pendingComments.length > 0}");

    const row = src("features/chat/MessageRow.tsx");
    expect(row).toContain("messageLiveRefs(m)");
    expect(row).toContain("<MessageLiveRefs liveRefs={liveRefs}");
    expect(row).toContain("const liveAbove = liveRef !== null || liveRefs.length > 0;");
    expect(row).toContain("gap={quoteGap}");
    expect(row).toContain("liveAbove && styles.replied");
  });

  test("restores pending comments without duplicates and drops matching items on retry", () => {
    const sel1 = { label: "Trecho", text: "30 dias", block: "b1" };
    const sel2 = { label: "Trecho", text: "12 mil", block: "b2" };
    const sel3 = { label: "Trecho", text: "Plano Q4", block: "h1" };

    expect(
      addTalkComment("doc-1", {
        kind: "document",
        title: "Plano Q4",
        selection: sel1,
        comment: "Primeiro",
      }),
    ).toBe(true);

    restoreTalkComments("doc-1", [
      { kind: "document", title: "Plano Q4", selection: sel1, comment: "Primeiro" },
      { kind: "document", title: "Plano Q4", selection: sel2, comment: "  Segundo  " },
      { kind: "document", title: "Plano Q4", selection: sel3, comment: "   " },
    ]);

    expect(talkCommentsOf("doc-1").map((c) => c.comment)).toEqual(["Primeiro", "Segundo"]);

    addTalkComment("doc-1", {
      kind: "document",
      title: "Plano Q4",
      selection: sel3,
      comment: "Novo após falha",
    });
    dropMatchingTalkComments("doc-1", [
      { selection: sel1, comment: "Primeiro" },
      { selection: sel2, comment: "Segundo" },
    ]);
    expect(talkCommentsOf("doc-1").map((c) => c.comment)).toEqual(["Novo após falha"]);
  });

  test("useChatSend preserves pending comments across failed post, upload failure, and sendNeedsEdit recovery", () => {
    const chat = chatScreenSource();
    expect(chat).toContain("restoreBatchForMessage(local, fileIdRef.current)");
    expect(chat).toContain("dropBatchForMessage(local, fileIdRef.current)");
    expect(chat).toContain("if (!alreadyRestored) restoreBatchForMessage(m, fileIdRef.current);");
    expect(chat).toContain("dropBatchForMessage(m, fileIdRef.current);");
  });
});
