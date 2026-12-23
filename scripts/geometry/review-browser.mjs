/** Runs on the manual CI runner. Never takes a production URL or a login from the environment. */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { manageChats, namedChats } from "./named-conversations.mjs";

const [dir] = process.argv.slice(2);
const { chromium, webkit } = createRequire(join(dir, "package.json"))("playwright");
const { origin, ids } = JSON.parse(readFileSync(0, "utf8"));
assert.equal(origin, "http://127.0.0.1:3998");
const here = `${origin}/org/${ids.orgId}`;
const dest = "review-checks";
mkdirSync(dest, { recursive: true });
const findings = {};
const failures = [];
function report(name, value) {
  findings[name] = value;
  console.log(name, JSON.stringify(value));
  writeFileSync(join(dest, "measurements.json"), JSON.stringify(findings, null, 2));
}
const shot = (page, name) => page.screenshot({ path: join(dest, `${name}.png`), timeout: 6000 });
async function check(page, name, fn) {
  try {
    await fn();
  } catch (error) {
    console.error(name, String(error).slice(0, 900));
    failures.push(name);
    await shot(page, `${name}-failure`).catch(() => {});
  }
}
async function tab(engine, touch = false) {
  const browser = await engine.launch(engine === chromium ? { channel: "chrome" } : {});
  const context = await browser.newContext({
    locale: "pt-BR",
    viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    hasTouch: touch,
    isMobile: touch,
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  await context.addInitScript((expected) => {
    if (location.origin === expected) localStorage.setItem("agentes.locale", "pt-BR");
  }, origin);
  await context.addCookies(
    ids.cookie
      .split("; ")
      .filter(Boolean)
      .map((pair) => {
        const i = pair.indexOf("=");
        return { name: pair.slice(0, i), value: pair.slice(i + 1), url: origin };
      }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) => console.log("in page", e.name, e.message.slice(0, 150)));
  return { page, browser };
}
const chat = (id) => `${here}/c/${id}`;
const message = (id) => `.ac-msg[data-message-id="${id}"]`;
const row = (id) => `[data-agent-row="${id}"] a`;
const frame = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(0)))));
async function reading(page, touch, name) {
  await page.goto(chat(ids.longChannelId), { waitUntil: "domcontentloaded" });
  const list = page.locator(".channel__messages:visible").first();
  await list.locator(".ac-msg").first().waitFor({ state: "attached" });
  // Only older history should be delayed. Installing routing before navigation turns off
  // the browser cache and intercepts startup resources as well.
  const cursors = [];
  let hold;
  await page.route(/\/messages\?.*before=/, async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith(`/channels/${ids.longChannelId}/messages`)) return route.continue();
    cursors.push(url.searchParams.get("before"));
    await Promise.all([new Promise((resolve) => setTimeout(resolve, 320)), hold?.promise]);
    await route.continue().catch(() => {});
  });
  await page.waitForTimeout(1300);
  const rows = list.locator(".ac-msg");
  async function landed(anchor, offsets, key) {
    assert.ok(anchor.id, "Expected a row at eye level");
    try {
      await rows.nth(anchor.n).waitFor({ state: "attached", timeout: 3500 });
    } catch (error) {
      report(`${key}Stalled`, { before: anchor.n, after: await rows.count(), requests: cursors.length });
      throw error;
    }
    await page.waitForTimeout(340);
    const pos = await list.locator(message(anchor.id)).evaluate((el) => el.getBoundingClientRect().top);
    const dy = Math.round((pos - anchor.y) * 10) / 10;
    offsets.push(dy);
    report(key, offsets);
    assert.ok(Math.abs(dy) <= 3, `History moved the row by ${dy}px`);
  }

  // The latest 100 messages in this fixture already arrived. WebKit can reveal the next slice
  // before the second gesture. Sample the leading row in the same task as the first gesture.
  const slices = [];
  while ((await rows.count()) < 100) {
    const anchor = await list.evaluate((el, touchMode) => {
      const n = el.querySelectorAll(".ac-msg").length;
      if (touchMode) el.dispatchEvent(new Event("touchmove", { bubbles: true }));
      else el.dispatchEvent(new WheelEvent("wheel", { deltaY: -230, bubbles: true }));
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
      const row = el.querySelector(".ac-msg[data-message-id]");
      return { n, id: row?.dataset.messageId, y: row?.getBoundingClientRect().top };
    }, touch);
    await landed(anchor, slices, `${name}Local`);
  }

  // Then exercise ten distinct requests. Hold even a fast reply until the reader has scrolled
  // again so the measurement cannot accidentally start after the rows it is waiting for.
  const offsets = [];
  for (let i = 0; i < 10; i++) {
    hold = Promise.withResolvers();
    let anchor;
    try {
      anchor = await list.evaluate(
        async (el, { touchMode, delta }) => {
          const n = el.querySelectorAll(".ac-msg").length;
          const gesture = (distance) =>
            el.dispatchEvent(
              touchMode
                ? new Event("touchmove", { bubbles: true })
                : new WheelEvent("wheel", { deltaY: -distance, bubbles: true }),
            );
          gesture(230);
          el.scrollTop = 145;
          el.dispatchEvent(new Event("scroll"));
          await new Promise((resolve) => setTimeout(resolve, 80));
          gesture(delta);
          el.scrollTop -= delta;
          const top = el.getBoundingClientRect().top;
          const row = [...el.querySelectorAll(".ac-msg[data-message-id]")].find(
            (a) => a.getBoundingClientRect().bottom > top + 95,
          );
          return { n, id: row?.dataset.messageId, y: row?.getBoundingClientRect().top };
        },
        { touchMode: touch, delta: i % 2 ? 48 : 145 },
      );
    } finally {
      hold.resolve();
    }
    await landed(anchor, offsets, name);
  }
  report(`${name}History`, { requests: cursors.length, rows: await rows.count() });
  assert.equal(cursors.length, 10);
  assert.equal(new Set(cursors).size, 10, "Repeated a history page");
  assert.equal(await rows.count(), 600, "Expected the latest 100 messages and ten pages of 50");
  if (!touch) await checkDraft(page, name);
}
async function checkDraft(page, key) {
  const input = page.locator(".ac-composer textarea:visible").first();
  const draft = "Anotações antes de alternar";
  await input.fill(draft);
  await page.waitForTimeout(320);
  await page.locator(row(ids.ninaId)).evaluate((entry) => entry.click());
  await page.locator(message(ids.dmLast)).waitFor();
  assert.notEqual(await input.inputValue(), draft, "A draft followed the user into the wrong chat");
  const destination = page.url();
  await page.keyboard.press("Alt+Shift+j");
  await frame(page);
  assert.equal(page.url(), destination);
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.waitForURL(chat(ids.longChannelId));
  await page.waitForFunction(
    (value) => [...document.querySelectorAll(".ac-composer textarea")].some((t) => t.offsetWidth && t.value === value),
    draft,
  );
  assert.equal(await input.inputValue(), draft);
  report(`${key}Draft`, { isolated: true, preserved: true });
}

for (const [browserType, engine, touch] of [
  [chromium, "chrome", false],
  [webkit, "webkit-desktop", false],
  [webkit, "webkit-phone", true],
]) {
  const { page, browser } = await tab(browserType, touch);
  try {
    await check(page, `${engine}-session`, () => namedChats({ page, ids, here, shot, report, touch, frame, engine }));
    if (engine === "chrome")
      await check(page, "manage-session", () => manageChats({ page, ids, here, shot, report, frame }));
  } finally {
    await browser.close();
  }
}
// The history check intercepts requests, which turns off the HTTP cache: each run gets a clean context.
for (const [browserType, key, touch] of [
  [chromium, "chrome", false],
  [webkit, "webkit", false],
  [webkit, "touch", true],
]) {
  const { page, browser } = await tab(browserType, touch);
  try {
    await check(page, `${key}-history`, () => reading(page, touch, `${key}Offsets`));
  } finally {
    await browser.close();
  }
}
if (failures.length) throw Error(`Browser scenarios failed: ${failures.join(", ")}`);
