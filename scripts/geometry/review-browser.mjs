/** Runs on the manual CI runner. Never takes a production URL or a login from the environment. */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { manageChats, namedChats } from "./named-conversations.mjs";

const [dir, build] = process.argv.slice(2);
const { chromium, webkit } = createRequire(join(dir, "package.json"))("playwright");
const { origin, ids } = JSON.parse(readFileSync(0, "utf8"));
assert.equal(origin, "http://127.0.0.1:3998");
const here = `${origin}/org/${ids.orgId}`;
const dest = join("review-checks", build);
mkdirSync(dest, { recursive: true });
const old = build === "base";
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
    if (!old) failures.push(name);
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
  await context.addInitScript(() => localStorage.setItem("agentes.locale", "pt-BR"));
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
const _frame = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(0)))));
async function visit(page, item) {
  // The stopwatch starts on the click. No hover, keyboard focus or prefetch before it.
  return page.evaluate(
    ({ who, what, media, name, trace }) =>
      new Promise((resolve, reject) => {
        const start = performance.now();
        const entry = document.querySelector(who);
        if (!entry) {
          reject(Error("Agent not in the sidebar"));
          return;
        }
        if (trace) performance.clearResourceTimings();
        entry.click();
        const times = {};
        function paint() {
          const now = Math.round(performance.now() - start);
          // ConversationPool keeps the other chats mounted but hides them with React Activity.
          const visible = (selector) =>
            [...document.querySelectorAll(selector)].find((el) => el.getClientRects().length);
          const title = visible(".channel__header .channel__name");
          const input = visible(".ac-composer textarea");
          if (title?.textContent === name && title.getBoundingClientRect().height > 0) times.header ??= now;
          if (
            input?.placeholder.endsWith(name) &&
            !input.disabled &&
            !input.readOnly &&
            input.getBoundingClientRect().height > 0
          )
            times.composer ??= now;
          const article = visible(what);
          if (article && article.getBoundingClientRect().height > 0 && getComputedStyle(article).opacity !== "0") {
            times.text ??= now;
            const image = article.querySelector(".artifact-tile__picture img");
            const video = article.querySelector("video");
            if (image?.complete && image.naturalWidth > 0) times.image ??= now;
            if (video?.readyState >= 2 && video.videoWidth > 0) times.frame ??= now;
          }
          if (now > 8000 || (times.text && (!media || (times.frame && times.image)))) {
            if (trace) {
              times.trace = performance
                .getEntriesByType("resource")
                .filter((x) => x.startTime >= start && x.name.startsWith(`${location.origin}/`))
                .map((x) => [
                  new URL(x.name).pathname.replace(/[0-9a-f-]{32,}/gi, ":id"),
                  Math.round(x.startTime - start),
                  Math.round(x.responseStart - start),
                  Math.round(x.responseEnd - start),
                  x.transferSize,
                ]);
            }
            resolve(times);
          } else requestAnimationFrame(paint);
        }
        requestAnimationFrame(paint);
      }),
    item,
  );
}
async function speed(page) {
  const dev = await page.context().newCDPSession(page);
  await dev.send("Network.enable");
  // Throttle only the running app, after its install and login.
  await page.goto(chat(ids.channelId));
  await page.locator(row(ids.inbox[0].agentId)).waitFor();
  await page.waitForTimeout(1300);
  const rate = 20_000_000 / 8;
  await dev.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 200,
    downloadThroughput: rate,
    uploadThroughput: rate,
  });
  const mediaBytes = new Map();
  const bodies = new Map();
  const partial = [];
  dev.on("Network.responseReceived", (ev) => {
    if (ev.response.url.includes("/artifacts/") && ev.response.mimeType.startsWith("video/")) {
      bodies.set(ev.requestId, ev.response.url.split("/file?")[0]);
      partial.push(ev.response.status);
    }
  });
  dev.on("Network.dataReceived", (ev) => {
    const id = bodies.get(ev.requestId);
    if (id) mediaBytes.set(id, (mediaBytes.get(id) ?? 0) + ev.dataLength);
  });
  const read = (target, media = false) =>
    visit(page, {
      who: row(target.agentId),
      what: message(target.messageId),
      media,
      name: `Editor ${1 + ids.inbox.findIndex((x) => x.agentId === target.agentId)}`,
      trace: media && ids.inbox.indexOf(target) < 2,
    });
  const cold = [];
  for (const item of ids.inbox.slice(0, 10)) {
    cold.push(await read(item, true));
    await page.waitForTimeout(200);
  }
  report(
    "resourceMs",
    cold.slice(0, 2).map((x) => x.trace),
  );
  for (const x of cold) delete x.trace;
  report("first", cold);
  const warm = [];
  for (let n = 0; n < 20; n++) {
    warm.push((await read(ids.inbox[7 + (n % 3)])).text);
    await page.waitForTimeout(120);
  }
  report("return", warm);
  await page.waitForTimeout(500);
  const quick = (xs, limit) => ({
    within: xs.filter((x) => x <= limit).length,
    of: xs.length,
    worstMs: xs.every(Number.isFinite) ? Math.max(...xs) : null,
  });
  report("targets", {
    text: quick(
      cold.map((x) => x.text),
      1200,
    ),
    return: quick(warm, 300),
    preview: quick(
      cold.map((x) => x.image),
      1000,
    ),
    frame: quick(
      cold.map((x) => x.frame),
      2000,
    ),
  });
  assert.ok(
    cold.every((x) => x.text && x.image && x.frame) && warm.every(Number.isFinite),
    "A message or preview never arrived",
  );
  assert.ok(partial.includes(206), "Expected a partial video response");
  report("ranges", {
    partial: partial.filter((s) => s === 206).length,
    full: partial.filter((s) => s === 200).length,
    bytes: [...mediaBytes.values()],
  });
  const startedAt = Date.now();
  const tail = await read({ ...ids.inbox[11], messageId: ids.lateClip });
  await page.locator(`${message(ids.lateClip)} video`).evaluate(
    (v) =>
      new Promise((resolve, reject) => {
        if (v.readyState >= 2) return resolve(true);
        v.addEventListener("loadeddata", () => resolve(true), { once: true });
        setTimeout(() => reject(Error("Tail index video did not load")), 8000);
      }),
  );
  report("tailIndex", { ...tail, frame: Date.now() - startedAt });
  mediaBytes.clear();
  await read({ ...ids.inbox[12], messageId: ids.many });
  await page.waitForTimeout(1800);
  const probes = await page.locator(`${message(ids.many)} video`).count();
  report("tenVideos", { probes, requests: mediaBytes.size, bytes: [...mediaBytes.values()] });
  assert.ok(probes > 0 && probes < 10 && mediaBytes.size < 10);
  await shot(page, "ten-videos");
}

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
  if (!touch) await returnToDraft(page, list, name === "chromeOffsets" ? "resumeDraft" : "resumeWebKit");
}
async function folded(page) {
  await page.goto(chat(ids.inbox[10].channelId));
  const article = page.locator(message(ids.folded));
  const more = article.locator(".msg-clip__more");
  await more.waitFor();
  await more.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  const gap = await more.evaluate((el) => {
    const bottom = el.getBoundingClientRect().bottom;
    const row = el.closest(".ac-msg");
    return {
      look: row.dataset.look,
      gap: Math.round(el.closest(".ac-msg__text").getBoundingClientRect().bottom - bottom),
      row: Math.round(row.getBoundingClientRect().bottom - bottom),
    };
  });
  report("fold", gap);
  await shot(page, "folded");
  assert.equal(gap.look, "bubbles");
  assert.ok(gap.gap < 45 && gap.row < 60);
  await more.click();
  await more.waitFor({ state: "detached" });
  assert.ok((await article.textContent()).includes("Fim da revisão."));
}
async function quoteInThread(page, name) {
  const { threadId, first, next } = ids.quoteThread;
  await page.goto(`${chat(ids.channelId)}?thread=${threadId}`);
  const panel = page.locator(".thread-panel:visible");
  const paragraph = panel.locator(message(first)).locator(".ac-msg__text p").last();
  await paragraph.waitFor();
  await paragraph.scrollIntoViewIfNeeded();
  const following = panel.locator(message(next));
  await following.locator(".ac-msg__text p").waitFor();
  const select = await following.locator(".ac-msg__bubble-time").evaluate((clock) => {
    const style = getComputedStyle(clock);
    return style.getPropertyValue("user-select") || style.getPropertyValue("-webkit-user-select");
  });
  assert.equal(select, "none");
  const editor = panel.locator(".ac-composer textarea:visible");
  const main = page.locator(".ac-composer textarea:not(.thread-panel *):visible");
  const before = await main.inputValue();
  await paragraph.click({ clickCount: 3, position: { x: 12, y: 10 } });
  const button = page.locator(".quote-pick button");
  await button.click();
  await _frame(page);
  assert.equal((await editor.inputValue()).trim(), "> Montagem às oito.");
  assert.equal(await main.inputValue(), before);
  report(name, true);
}

async function menu(page) {
  await page.goto(chat(ids.inbox[0].channelId));
  const article = page.locator(message(ids.inbox[0].messageId));
  const words = article.locator(".ac-msg__text p").first();
  await words.waitFor();
  await words.hover();
  await shot(page, "toolbar");
  const thread = page.getByRole("menuitem", { name: "Responder em thread", exact: true });
  await words.click({ button: "right" });
  await thread.waitFor();
  await page.getByRole("menuitem", { name: "Responder", exact: true }).waitFor();
  await shot(page, "menu");
  await page.keyboard.press("Escape");
  await thread.waitFor({ state: "hidden" });
  await words.dispatchEvent("contextmenu", { button: 0, ctrlKey: true, clientX: 440, clientY: 380 });
  await thread.waitFor();
  await page.getByRole("menuitem", { name: "Marcar para revisar" }).click();
  await page.goto(`${here}/reviews`);
  await page.getByRole("radio", { name: /Pronto para revisar/ }).click();
  await page.locator(".reviews__row").first().waitFor();
  await shot(page, "queue");
  await page.locator(".reviews__row").first().getByRole("button", { name: "Abrir", exact: true }).click();
  await article.waitFor();
  report("menuAndReview", true);
}
async function delegation(page, touch) {
  const { channelId, threadId, first, second, delivery } = ids.delegation;
  const line = (id) => page.locator(`.talk-line[data-handoff="${id}"] .talk-line__open`);
  // Run this before the scrolling test installs a request interceptor (Playwright disables the
  // HTTP cache while routing). On desktop use the same throttled connection and switch agents
  // in the already open app. The phone has no persistent sidebar.
  const opened = Date.now();
  if (touch) await page.goto(chat(channelId));
  else await page.locator(row(ids.ninaId)).first().click();
  const root = page.locator(message(threadId));
  await root.waitFor();
  report(touch ? "phoneTeamOpenMs" : "teamSwitchMs", Date.now() - opened);
  assert.equal(await line(first).count(), 0);
  assert.equal(await line(second).count(), 0);
  await root.locator(".thread-line").first().click();
  await line(first).waitFor();
  await line(second).waitFor();
  assert.equal(await line(first).count(), 1);
  assert.equal(await line(second).count(), 1);
  assert.match(await line(first).innerText(), /Nina[\s\S]*Otto/);
  assert.match(await line(second).innerText(), /Otto[\s\S]*Clara/);
  const text = page
    .locator(message(delivery))
    .getByText(/A sala comporta seis/)
    .first();
  await text.waitFor();
  const label = page.locator(message(delivery)).locator(".msg-talker");
  await label.getByRole("button", { name: "Ver conversa" }).waitFor();
  assert.match(await label.innerText(), /Otto/);
  await _frame(page);
  await page.screenshot({
    path: join(dest, touch ? "team-phone.png" : "team.png"),
    animations: "disabled",
    timeout: 6000,
  });
  await line(second).click();
  const dialog = page.locator(".ac-dialog.consult-dialog");
  await dialog
    .getByText(/Confira a capacidade da sala/)
    .first()
    .waitFor();
  await dialog
    .getByText(/A sala comporta seis/)
    .first()
    .waitFor();
  assert.equal(await dialog.getByText(/A sala comporta seis/).count(), 1);
  await dialog.evaluate((node) =>
    Promise.allSettled(
      node
        .getAnimations({ subtree: true })
        .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime))
        .map((animation) => animation.finished),
    ),
  );
  await _frame(page);
  await shot(page, touch ? "helper-phone" : "helper");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await text.waitFor();
  if (!touch) {
    await text.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Marcar para revisar" }).click();
    await page.goto(`${here}/reviews`);
    await page.getByRole("radio", { name: /Pronto para revisar/ }).click();
    const item = page.locator(".reviews__row").filter({ hasText: "A sala comporta seis" });
    await item.getByRole("button", { name: "Abrir", exact: true }).click();
    await text.waitFor();
    await line(second).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("thread"), threadId);
    // A cold navigation and an in-app switch are separate checks. Retain the link and the two
    // exchanges after reloading with the network delay still in effect.
    const reloaded = Date.now();
    await page.reload({ waitUntil: "domcontentloaded" });
    await text.waitFor();
    await line(first).waitFor();
    await line(second).waitFor();
    report("teamReloadMs", Date.now() - reloaded);
  }
  report(touch ? "threadOnPhone" : "threadAndReview", { levels: 2, exchange: true, delivery: true });
}

async function compare(page) {
  await page.goto(chat(ids.inbox[10].channelId));
  const gallery = page.locator(message(ids.gallery));
  const actions = gallery.getByRole("button", { name: /Mais ações.*revisao/ });
  await gallery.waitFor();
  await gallery.scrollIntoViewIfNeeded();
  await actions.hover();
  await actions.click();
  const choose = page.getByRole("menuitem", { name: "Comparar arquivos" });
  await choose.waitFor();
  // Resize after the menu opens. A list still following the end would move the active album off screen.
  const size = page.viewportSize();
  try {
    await page.setViewportSize({ ...size, height: size.height - 32 });
    await _frame(page);
    const inView = await choose.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth;
    });
    assert.ok(inView, "The comparison action left the viewport");
    await choose.click();
    report("albumMenuAfterResize", true);
  } finally {
    await page.setViewportSize(size);
  }
  const modal = page.getByRole("dialog", { name: "Comparar entregas" });
  await modal
    .getByRole("button", { name: /capa-10\.png.*v1/ })
    .first()
    .click();
  await modal.locator(".compare-picture img").first().waitFor();
  await page.waitForTimeout(250);
  await shot(page, "compare");
  await modal
    .locator(".compare-picture")
    .first()
    .click({ position: { x: 45, y: 35 } });
  await modal.getByRole("button", { name: "Manter A", exact: true }).click();
  await modal.getByRole("button", { name: "Montar pedido" }).click();
  const note = modal.getByRole("textbox", { name: "Rascunho do pedido" });
  await note.waitFor();
  assert.match(await note.inputValue(), /Manter A · x/);
  await shot(page, "draft");
  await modal.getByRole("button", { name: "Levar ao chat" }).click();
  await modal.waitFor({ state: "hidden" });
  assert.match(await page.locator(".ac-composer textarea:visible").first().inputValue(), /Use B como base/);
  report("requestDraft", true);
}

// Slow remote work: look away from a deep history with a draft, then come back without touching the scrollbar.
async function returnToDraft(page, list, key) {
  const input = page.locator(".ac-composer textarea:visible").first();
  const draft = "Anotações antes de alternar";
  await input.fill(draft);
  await page.waitForTimeout(320);
  const anchor = await list.evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const row = [...el.querySelectorAll(".ac-msg[data-message-id]")].find(
      (m) => m.getBoundingClientRect().bottom > top + 25,
    );
    return { id: row?.dataset.messageId, offset: row?.getBoundingClientRect().top - top };
  });
  assert.ok(anchor.id);
  await shot(page, `${key}-before`);
  await page.locator(row(ids.inbox[1].agentId)).evaluate((entry) => entry.click());
  await page.locator(message(ids.inbox[1].messageId)).waitFor();
  assert.notEqual(await input.inputValue(), draft, "A draft followed the user into the wrong chat");
  await page.waitForTimeout(350);
  await page.keyboard.press("Alt+Shift+j");
  const same = page.locator(message(anchor.id)).filter({ visible: true }).first();
  await same.waitFor({ state: "attached" });
  await page.waitForTimeout(650);
  assert.equal(await input.inputValue(), draft);
  const dy = await same.evaluate(
    (el) => el.getBoundingClientRect().top - el.closest(".channel__messages").getBoundingClientRect().top,
  );
  const held = await list.locator("[data-reading-anchor]").count();
  report(key, { offset: Math.round((dy - anchor.offset) * 10) / 10, draft: true, held });
  await shot(page, `${key}-after`);
  assert.ok(Math.abs(dy - anchor.offset) <= 3, "The shortcut restored a different reading point");
  // Once the reader moves, a resize below this row must not take them back to the old position.
  await list.evaluate((el) => {
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: 160, bubbles: true }));
    el.scrollTop += 160;
    el.style.paddingBottom = "100px";
  });
  await page.waitForTimeout(300);
  const moved = await same.evaluate(
    (el) => el.getBoundingClientRect().top - el.closest(".channel__messages").getBoundingClientRect().top,
  );
  assert.equal(await list.locator("[data-reading-anchor]").count(), 0);
  assert.ok(Math.abs(dy - moved - 160) <= 3, "The reader's next gesture was undone");
}

// Play two actual MP4s, including one with its index at the end. We never submit the result.
async function compareClips(page) {
  await page.goto(chat(ids.inbox[11].channelId));
  const article = page.locator(message(ids.lateClip));
  await article.waitFor();
  await article.scrollIntoViewIfNeeded();
  await article.hover();
  await article
    .getByRole("button", { name: /Mais ações.*outro/ })
    .first()
    .click({ force: true });
  await page.getByRole("menuitem", { name: "Comparar arquivos" }).click();
  const modal = page.getByRole("dialog", { name: "Comparar entregas" });
  await modal
    .getByRole("button", { name: /edicao-11\.mp4.*v1/ })
    .first()
    .click();
  const play = modal.getByRole("button", { name: "Tocar", exact: true });
  await play.click();
  await page.waitForFunction(() => {
    const vs = [...document.querySelectorAll(".compare-screen video")];
    return vs.length === 2 && vs.every((v) => !v.paused && v.currentTime > 0.4);
  });
  await page.waitForTimeout(300);
  await modal.getByRole("button", { name: "Pausar", exact: true }).click();
  const state = await modal
    .locator(".compare-screen video")
    .evaluateAll((vs) => vs.map((v) => ({ ms: Math.round(v.currentTime * 1000), muted: v.muted, stopped: v.paused })));
  report("clipPlayback", state);
  assert.equal(state.length, 2);
  assert.equal(state.filter((v) => !v.muted).length, 1);
  assert.ok(state.every((v) => v.stopped));
  assert.ok(Math.abs(state[0].ms - state[1].ms) < 250);
  await shot(page, "videos");
  await modal.getByRole("button", { name: "Alinhar início", exact: true }).click();
  await modal.getByRole("button", { name: "Marcar início", exact: true }).click();
  // A real keyboard seek on the shared timeline changes both clips and no unrelated video.
  await modal.locator('input[type="range"]').press("End");
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".compare-screen video")].every((v) => v.currentTime > 11),
  );
  await modal.getByRole("button", { name: "Manter B", exact: true }).click();
  await modal.getByRole("button", { name: "Montar pedido", exact: true }).click();
  const draft = await modal.getByRole("textbox", { name: "Rascunho do pedido" }).inputValue();
  assert.match(draft, /Manter B · 00:00 – 00:12/);
  report("clipDraft", true);
}

// A video is a snapshot (ADR 0019). Two separate uploads must have their own silent,
// paused frames, duration and byte ranges, even when both fit in one narrow row.
async function driveCovers(page) {
  const path = `/api/app/organizations/${ids.orgId}/artifacts`;
  const send = async (clip, name) => {
    const response = await page.context().request.post(`${origin}${path}/files`, {
      headers: { origin },
      multipart: { file: { name, mimeType: "video/mp4", buffer: readFileSync(join(dir, clip)) } },
    });
    assert.equal(response.status(), 201);
    const { id, version, versioned } = await response.json();
    assert.equal(versioned, false);
    return {
      card: page.locator(".drive-card").filter({ hasText: name }),
      file: `${path}/${id}/file?version=${version}`,
    };
  };
  const wide = await send("fast.mp4", "Horizontal.mp4");
  const tall = await send("portrait.mp4", "Vertical.mp4");
  assert.notEqual(wide.file, tall.file);
  const parts = new Set();
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (response.status() === 206) parts.add(url.pathname + url.search);
  });
  const read = async ({ card, file }, duration, width, moment) => {
    await card.scrollIntoViewIfNeeded();
    const cover = card.locator("video.drive-pv__video[data-drawn]");
    await cover.waitFor({ timeout: 15000 });
    await page.waitForFunction((v) => getComputedStyle(v).opacity === "1", await cover.elementHandle());
    const actual = await cover.evaluate((v) => ({
      width: v.videoWidth,
      moment: v.currentTime,
      still: v.readyState >= 2 && !v.seeking && v.paused && v.muted && !v.autoplay,
    }));
    const tag = card.locator(".drive-pv__tag");
    await tag.waitFor();
    actual.duration = await tag.innerText();
    assert.ok(
      await tag.evaluate((label) => {
        const frame = label.parentElement.getBoundingClientRect();
        const badge = label.getBoundingClientRect();
        return (
          badge.left >= frame.left &&
          badge.right <= frame.right &&
          badge.top >= frame.top &&
          badge.bottom <= frame.bottom
        );
      }),
      "Video time is clipped",
    );
    assert.equal(actual.duration, duration);
    assert.equal(actual.width, width);
    assert.ok(actual.still && Math.abs(actual.moment - moment) < 0.1);
    assert.ok(parts.has(file));
    return actual;
  };
  const checkGrid = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${here}/drive`);
    const horizontal = await read(wide, "0:12", 960, 2);
    const vertical = await read(tall, "0:05", 270, 1);
    await shot(page, `drive-${width}`);
    return { horizontal, vertical };
  };
  const desktop = await checkGrid(1280, 900);
  const small = await checkGrid(390, 844);
  await tall.card.locator(".drive-card__title").click();
  await page.locator(".ac-video video").waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await checkGrid(320, 720);
  await page.locator('html[data-theme="dark"]').waitFor();
  // Simulate an unsupported recording. Its type and button stay usable, as does the other card.
  let refused = false;
  await page.route(
    (url) => url.pathname + url.search === wide.file,
    (route) => {
      refused = true;
      return route.fulfill({ status: 200, contentType: "video/mp4", body: "unreadable" });
    },
  );
  await page.goto(`${here}/drive`);
  await wide.card.locator(".drive-pv__glyph").waitFor();
  await wide.card.locator("video").waitFor({ state: "detached" });
  assert.ok(refused);
  assert.equal(await wide.card.locator(".drive-pv__ext").innerText(), "MP4");
  assert.equal(await wide.card.locator(".drive-pv__tag").count(), 0);
  assert.ok(await wide.card.locator(".drive-card__title").isEnabled());
  await read(tall, "0:05", 270, 1);
  await shot(page, "drive-unavailable");
  report("driveCovers", { desktop, small, playerOpened: true, fallback: true });
}

const desktop = await tab(chromium);
try {
  await check(desktop.page, "speed", () => speed(desktop.page));
  await check(desktop.page, "folded", () => folded(desktop.page));
  if (!old) {
    await check(desktop.page, "menu", () => menu(desktop.page));
    await check(desktop.page, "delegation", () => delegation(desktop.page, false));
    await check(desktop.page, "compare", () => compare(desktop.page));
    await check(desktop.page, "clips", () => compareClips(desktop.page));
    await check(desktop.page, "chrome", () => reading(desktop.page, false, "chromeOffsets"));
  }
} finally {
  await desktop.browser.close();
}
const drive = await tab(chromium);
try {
  await check(drive.page, "driveCovers", () => driveCovers(drive.page));
} finally {
  await drive.browser.close();
}
if (!old) {
  for (const [browserType, engine, touch] of [
    [chromium, "chrome", false],
    [webkit, "webkit-desktop", false],
    [webkit, "webkit-phone", true],
  ]) {
    const { page, browser } = await tab(browserType, touch);
    try {
      await check(page, `${engine}-session`, () =>
        namedChats({ page, ids, here, shot, report, touch, frame: _frame, engine }),
      );
      if (engine === "chrome")
        await check(page, "manage-session", () => manageChats({ page, ids, here, shot, report, frame: _frame }));
    } finally {
      await browser.close();
    }
  }
  // The history check intercepts requests (disabling the HTTP cache) and the speed check throttles the tab.
  // A clean context keeps both out of the independent paragraph selection and composer checks.
  for (const [engine, name] of [
    [chromium, "quoteChrome"],
    [webkit, "quoteWebKit"],
  ]) {
    const { page, browser } = await tab(engine);
    try {
      await check(page, name, () => quoteInThread(page, name));
    } finally {
      await browser.close();
    }
  }
  // A separate mobile context keeps the open thread's navigation, cache and socket out of
  // the history test. Both scenarios exercise a fresh WebKit page.
  const phone = await tab(webkit, true);
  try {
    await check(phone.page, "delegationTouch", () => delegation(phone.page, true));
  } finally {
    await phone.browser.close();
  }
  for (const touch of [false, true]) {
    const { page, browser } = await tab(webkit, touch);
    const key = touch ? "touch" : "webkit";
    try {
      await check(page, key, () => reading(page, touch, `${key}Offsets`));
    } finally {
      await browser.close();
    }
  }
}
if (failures.length) throw Error(`Browser scenarios failed: ${failures.join(", ")}`);
