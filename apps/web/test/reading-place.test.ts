import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { restorePoints, visiblePoints } from "../src/chat/ReadingPlace";

test("ten pages, alternating full, partial and missing browser anchoring, and a replaced row", () => {
  const list = document.createElement("section");
  Object.defineProperty(list, "clientHeight", { value: 500 });
  list.getBoundingClientRect = () => ({ top: 60, bottom: 560 }) as DOMRect;
  let extra = 0;
  const make = (i: number) => {
    const row = document.createElement("article");
    row.className = "ac-msg";
    row.dataset.messageId = String(i);
    row.getBoundingClientRect = () => {
      const top = 60 + (i + extra) * 40 - list.scrollTop;
      return { top, bottom: top + 40, height: 40 } as DOMRect;
    };
    return row;
  };
  for (let i = 0; i < 100; i++) list.append(make(i));
  for (let n = 0; n < 10; n++) {
    list.scrollTop = 173 + n;
    const points = visiblePoints(list);
    const next = points[1];
    expect(points[0]?.offset).toBe(-13 - n);
    for (let i = 0; i < 50; i++) list.prepend(make(-++extra));
    list.scrollTop += (n % 3) * 1000;
    if (n === 3) list.querySelector(`[data-message-id="${points[0]?.id}"]`)?.remove();
    if (n === 7 && points[0])
      list.querySelector(`[data-message-id="${points[0].id}"]`)?.replaceWith(make(Number(points[0].id)));
    expect(restorePoints(list, points)).toBe(true);
    expect(list.scrollTop).toBe(2173 + n);
    expect(list.querySelector(`[data-message-id="${next?.id}"]`)?.getBoundingClientRect().top).toBe(87 - n);
    restorePoints(list, points);
    expect(list.scrollTop).toBe(2173 + n);
  }
});
