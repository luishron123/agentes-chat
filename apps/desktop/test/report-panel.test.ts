import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { desktopEn } from "../src/i18n/keys.en";
import { mountReportPanel } from "../src/report/panel";

const buttons = (kitButtons: boolean) => {
  const host = document.body.appendChild(document.createElement("div"));
  const unmount = mountReportPanel(host, {
    words: desktopEn.report,
    lead: "",
    report: null,
    kitButtons,
    onClose: () => {},
  });
  const found = [...host.querySelectorAll("button")].map((b) => [b.textContent, b.className]);
  unmount();
  host.remove();
  return found;
};

test("in Settings the report's buttons are the app's own, Send its primary one", () => {
  expect(buttons(true)).toEqual([
    [desktopEn.report.cancel, "ac-btn"],
    [desktopEn.report.copy, "ac-btn"],
    [desktopEn.report.send, "ac-btn ac-btn--primary"],
  ]);
});

test("on the cover, where the app's styles are not loaded, they keep the cover's own", () => {
  expect(buttons(false).map(([, className]) => className)).toEqual(["", "", "is-primary"]);
});
