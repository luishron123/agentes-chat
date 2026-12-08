import { expect, userEvent, waitFor, within } from "storybook/test";

/** Clicks the first button (or link) named `name` on the page, portals included. */
export async function press(name: string | RegExp, role: "button" | "link" | "menuitem" | "tab" = "button") {
  const [target] = await within(document.body).findAllByRole(role, { name }, { timeout: 5000 });
  await userEvent.click(target as HTMLElement);
}

/** Opens a menu from its trigger: Radix opens it from the keyboard, which a story's click reaches too. */
export async function openMenu(name: string | RegExp) {
  await press(name);
  return within.call(null, await within(document.body).findByRole("menu", {}, { timeout: 5000 }));
}

/** Waits for a dialog (named `name` when given) and checks it shows. */
export async function dialogOpen(name?: string | RegExp) {
  const dialog = await within(document.body).findByRole("dialog", name ? { name } : {}, { timeout: 5000 });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** A right click in the middle of `element`, as the page's own menu (`DesktopMenus.tsx`) listens for it. */
export async function rightClick(element: Element) {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: box.left + box.width / 2,
      clientY: box.top + box.height / 2,
    }),
  );
}

/** `openMenu` for a trigger a phone's window may not reach: brought to the window's middle first, so the menu shows. */
export async function openMenuInView(name: string | RegExp) {
  const [trigger] = await within(document.body).findAllByRole("button", { name }, { timeout: 5000 });
  (trigger as HTMLElement).scrollIntoView({ block: "center" });
  return openMenu(name);
}

/** Clicks the button named `name` in the row titled `title`: the nearest such button up from the title. */
export async function pressInRow(title: string, name: string | RegExp) {
  const [heading] = await within(document.body).findAllByText(title, { selector: "b" }, { timeout: 5000 });
  for (let box = heading?.parentElement; box; box = box.parentElement) {
    const [button] = within(box).queryAllByRole("button", { name });
    if (!button) continue;
    await waitFor(() => expect(button).toBeEnabled(), { timeout: 5000 });
    await userEvent.click(button);
    return;
  }
  throw new Error(`No button ${name} in the row ${title}`);
}
