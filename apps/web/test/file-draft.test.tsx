import { afterEach, expect, test } from "bun:test";
import { boxes, forgetComposerFiles, hasConversationUpload, type PendingFile } from "@/lib/composer-files";

afterEach(forgetComposerFiles);

const waiting: PendingFile = { key: "k1", name: "image.png", icon: "image", size: 3, status: "uploading" };

test("a file still going up holds its own conversation, from its box or a thread's, and no other", () => {
  boxes.set("u-ana:thread:t1", () => [{ ...waiting, channelId: "one" }]);
  expect(hasConversationUpload("u-ana", "one")).toBeTrue();
  expect(hasConversationUpload("u-ana", "two")).toBeFalse();
  expect(hasConversationUpload("u-bea", "one")).toBeFalse();
  boxes.set("u-ana:thread:t1", (now) => now.map((f) => ({ ...f, status: "done" as const })));
  expect(hasConversationUpload("u-ana", "one")).toBeFalse();
  boxes.set("u-ana:channel:two", () => [{ ...waiting, channelId: "two" }]);
  expect(hasConversationUpload("u-ana", "two")).toBeTrue();
});
