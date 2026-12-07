import { describe, expect, test } from "bun:test";
import { editMatters, glob, matches, parseIntent } from "./intent";

describe("intent", () => {
  test.each([
    ["no line", "Fixes the menu.", null],
    ["empty body", null, null],
    ["none", "Fixes it.\n\nPictures: none\n", []],
    ["None, any case", "pictures: None", []],
    ["one pattern", "Pictures: Kit/Actions/Button/*", ["Kit/Actions/Button/*"]],
    [
      "several, spaced",
      "Pictures:  Kit/Actions/*, web-chat-thread--empty ,\r\n",
      ["Kit/Actions/*", "web-chat-thread--empty"],
    ],
    ["the first line wins", "Pictures: a\nPictures: b", ["a"]],
    ["a template's example in a comment", "<!-- Pictures: Kit/Actions/Button/* -->\nFixes it.", null],
    ["a line after a comment", "<!-- example -->\nPictures: a", ["a"]],
    ["inside an unclosed comment", "Fixes it.\n<!--\nPictures: a", null],
    ["not at a line's start", "See the Pictures: section", null],
  ])("%s", (_, body, want) => {
    expect(parseIntent(body)).toEqual(want);
  });

  const button = { id: "kit-actions-button--long-label", title: "Kit/Actions/Button", name: "Long label" };
  test.each([
    [["Kit/Actions/Button/*"], true],
    [["Kit/Actions/Button"], true],
    [["Kit/Actions/Button/Long label"], true],
    [["Kit/**"], true],
    [["kit-actions-button--*"], true],
    [["Kit/Actions/*"], true],
    [["Kit/*"], true],
    [["*Button*"], true],
    [["Kit/Actions/ButtonGroup"], false],
    [["Kit/Overlays/Menu/*", "Web/**"], false],
    [[], false],
  ])("%p matches the button's long label: %p", (patterns, want) => {
    expect(matches(patterns, button)).toBe(want);
  });

  test.each([
    ["a*a", "aa", true],
    ["a*a", "a", false],
    ["*b", "ab", true],
    ["a*b*c", "axbxc", true],
    ["a*b*c", "axcxb", false],
    ["ab*ba", "aba", false],
    ["a*", "a", true],
    ["x", "x", true],
    ["x", "xy", false],
  ])("glob %p over %p: %p", (pattern, text, want) => {
    expect(glob(pattern, text)).toBe(want);
  });

  test("a pattern of many stars against a long title answers at once", () => {
    const started = performance.now();
    const story = { id: "x", title: "a".repeat(5000), name: "c" };
    expect(matches([`${"*a".repeat(30)}*b`], story)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("a star stands for anything, slashes included", () => {
    expect(matches(["Kit/*"], { id: "kit-overlays-dialog--open", title: "Kit/Overlays/Dialog", name: "Open" })).toBe(
      true,
    );
    const member = { id: "web-settings-members--member", title: "Web/Settings/Members", name: "Member" };
    expect(matches(["Web/Settings/*"], member)).toBe(true);
    expect(matches(["Web/Settings/*"], { ...member, title: "Web/Settings", name: "Members" })).toBe(true);
    expect(matches(["Kit/Actions/Button"], member)).toBe(false);
    expect(matches(parseIntent("Pictures: none") ?? [], member)).toBe(false);
  });

  test.each([
    [
      "a ticked checkbox",
      {
        changes: { body: { from: "- [ ] Tests\nPictures: Kit/*" } },
        pull_request: { body: "- [x] Tests\nPictures: Kit/*" },
      },
      false,
    ],
    ["a new title", { changes: { title: { from: "Old" } }, pull_request: { body: "Pictures: Kit/*" } }, false],
    [
      "a Pictures line added",
      { changes: { body: { from: "Fixes it." } }, pull_request: { body: "Fixes it.\nPictures: Kit/*" } },
      true,
    ],
    [
      "a Pictures line changed",
      { changes: { body: { from: "Pictures: Kit/*" } }, pull_request: { body: "Pictures: none" } },
      true,
    ],
    ["another base branch", { changes: { base: { ref: { from: "next" } } }, pull_request: { body: "" } }, true],
  ])("an edit, %s, matters: %p", (_, event, want) => {
    expect(editMatters(event)).toBe(want);
  });
});
