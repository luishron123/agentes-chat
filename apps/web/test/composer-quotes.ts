import { quoteLines } from "@agenteschat/client/lib/quotes";

/** The passages waiting in `box`'s composer ("Citar"), each whole, in order. */
export const waitingIn = (box: HTMLTextAreaElement) =>
  Array.from((box.closest(".ac-composer") ?? document).querySelectorAll(".quote-box__text")).map(
    (el) => el.textContent ?? "",
  );

/** The draft in `box` as it goes: each passage waiting as its quote lines, then the words typed. */
export const drafted = (box: HTMLTextAreaElement) =>
  [...waitingIn(box).map(quoteLines), box.value.trim()].filter(Boolean).join("\n\n");
