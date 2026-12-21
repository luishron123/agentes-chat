/** Tested only against the local synthetic workspace passed by review-harness.ts. */
import assert from "node:assert/strict";

// Screenshots are also reviewed by people. Do not capture the middle of a fade or drawer transition.
async function captureAfterMotion(page, frame, shot, name) {
  await frame(page);
  await page.evaluate(async () => {
    const effects = document.getAnimations().filter((a) => {
      const duration = a.effect?.getComputedTiming().endTime;
      return a.playState === "running" && a.playbackRate > 0 && typeof duration === "number" && duration < 1000;
    });
    await Promise.race([
      Promise.allSettled(effects.map((a) => a.finished)),
      new Promise((resolve) => setTimeout(resolve, 600)),
    ]);
  });
  await frame(page);
  await shot(page, name);
}

export async function namedChats({ page, ids, here, shot, report, touch, frame, engine }) {
  const { a, b } = ids.chats;
  const chat = (room) => `${here}/c/${room.channelId}`;
  const message = (id) => page.locator(`.ac-msg[data-message-id="${id}"]:visible`).first();
  const body = page.locator(".ac-composer textarea:not(.thread-panel *):visible").first();
  const current = page.locator(".chat-switch__current:visible");
  const dialog = page.locator(".ac-dialog:visible").last();
  const roomRow = (room) => dialog.locator(`[data-conversation-id="${room.channelId}"]`);
  const branch = page.locator(`[data-agent-conversations="${ids.ninaId}"]:visible`).first();
  const sidebar = (room) => branch.locator(`.chat-branch__items a[href$="/c/${room.channelId}"]`);
  const enter = async (room) => {
    await current.click();
    await roomRow(room).locator("a").click();
    await message(room.marker).waitFor();
    await body.waitFor();
  };
  // A freshly mounted thread has a layout box even while the panel is sliding in or its rows are transparent.
  // Check the actual words at a point in the viewport, including after restoring a deep link.
  const visibleDelivery = async () => {
    const target = page.locator(`.thread-panel:visible .ac-msg[data-message-id="${b.delivery}"]`);
    await target
      .getByText(/A sala comporta seis/)
      .first()
      .waitFor();
    await page.waitForFunction(
      (id) => {
        for (const row of document.querySelectorAll(`.thread-panel .ac-msg[data-message-id="${id}"]`)) {
          if (!row.getClientRects().length) continue;
          const words = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          for (let text = words.nextNode(); text; text = words.nextNode()) {
            if (!text.data.includes("A sala comporta seis")) continue;
            let opacity = 1;
            for (let el = text.parentElement; el; el = el.parentElement) {
              const style = getComputedStyle(el);
              opacity *= Number(style.opacity);
              if (style.visibility === "hidden") opacity = 0;
            }
            if (opacity < 0.9) continue;
            const range = document.createRange();
            range.selectNodeContents(text);
            for (const box of range.getClientRects()) {
              if (!box.width || !box.height) continue;
              const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
              if (top && row.contains(top)) return true;
            }
          }
        }
        return false;
      },
      b.delivery,
      { timeout: 15_000 },
    );
    await frame(page);
  };
  const draftA = `Revisar o texto ${engine}`;
  const draftB = `Separar as fotos ${engine}`;
  // A two-line release notice used to cover the thread target and composer on a phone. Stub only
  // the public release lookup. Playwright routing would also intercept unrelated WebKit requests.
  const release = "9.9.9";
  if (touch) {
    await page.context().addInitScript((version) => {
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.origin === "https://api.github.com" && url.pathname === "/repos/agentes-chat/agentes-chat/releases") {
          window.releaseCheck = version;
          return Promise.resolve(Response.json([{ tag_name: `v${version}`, draft: false, prerelease: false }]));
        }
        return original(input, init);
      };
    }, release);
  }
  await page.goto(chat(a), { waitUntil: "domcontentloaded", timeout: 20_000 });
  await current.waitFor();
  await body.waitFor();
  await message(a.delivery).waitFor();
  assert.match(await current.innerText(), /Roteiro/);
  assert.equal(await message(b.delivery).count(), 0);
  await body.fill(draftA);
  if (!touch) {
    await branch.locator(".chat-branch__toggle").click();
    await sidebar(b).waitFor();
    await frame(page);
    const geometry = await branch.evaluate((branch) => {
      const box = (s) => branch.querySelector(s).getBoundingClientRect();
      const head = box(".chat-branch__head");
      const agent = box(".sidebar__item");
      const toggle = box(".chat-branch__toggle");
      const main = box(".chat-branch__items > a");
      const room = box(".chat-branch__room");
      const all = box(".chat-branch__all");
      const link = box(".chat-branch__room a");
      const menu = box(".chat-branch__room .chat-actions");
      const center = (r) => (r.top + r.bottom) / 2;
      return {
        edges: Math.max(Math.abs(head.right - agent.right), Math.abs(head.left - agent.left)),
        inside: toggle.right <= agent.right + 1 && Math.abs(center(agent) - center(toggle)) < 2,
        aligned: [room, all].every((b) => Math.abs(main.left - b.left) < 2 && Math.abs(main.right - b.right) < 2),
        menuClear:
          Math.abs(menu.width - menu.height) <= 0.5 &&
          link.right <= menu.left + 1 &&
          menu.right <= room.right + 1 &&
          Math.abs(center(link) - center(menu)) < 2,
      };
    });
    report(`${engine}-sidebar`, geometry);
    assert.ok(geometry.edges <= 1 && geometry.inside && geometry.aligned && geometry.menuClear, "Uneven chat row");
    const url = page.url();
    await branch
      .locator(".chat-branch__room")
      .filter({ has: page.locator(`a[href$="/c/${b.channelId}"]`) })
      .locator(".chat-actions")
      .click();
    await page.getByRole("menuitem", { name: "Renomear", exact: true }).click();
    assert.equal(await dialog.getByRole("textbox").inputValue(), "Fotos");
    await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(page.url(), url);
    assert.equal(await body.inputValue(), draftA);
  }
  const measure = async (name) => {
    await frame(page);
    const box = await page
      .locator(".channel__header--chats:visible")
      .first()
      .evaluate((head) => {
        const rect = (el) => el.getBoundingClientRect();
        const item = (s) => head.querySelector(s);
        const h = rect(head);
        const title = item(".channel__name");
        const active = item(".chat-switch__current");
        const add = item(".chat-switch__add");
        const more = item(".chat-switch__selected .chat-actions");
        const buttons = [
          ...head.querySelectorAll(".chat-switch > *, .chat-tools__trigger, .channel__acts > button"),
        ].filter((e) => e.getClientRects().length);
        const y = buttons.map((el) => (rect(el).top + rect(el).bottom) / 2);
        return {
          height: Math.round(h.height),
          centerRange: Math.round(Math.max(...y) - Math.min(...y)),
          name: Math.round(rect(title).width),
          current: Math.round(rect(active).width),
          menuSize: [rect(more).width, rect(more).height],
          menuInside: rect(more).right <= rect(more.parentElement).right + 1,
          overlap:
            rect(title).right > rect(active).left + 1 ||
            rect(active).right > rect(more).left + 1 ||
            rect(more).right > rect(add).left + 1 ||
            rect(more).width < 24,
          outside: buttons.some((e) => rect(e).right > h.right + 1 || rect(e).left < h.left - 1),
          scroll: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
    report(name, box);
    await shot(page, name);
    assert.ok(box.height <= 75 && box.centerRange <= 6, "Header wrapped or controls moved off the line");
    assert.ok(!box.overlap && !box.outside && box.scroll <= 1 && box.name >= 18 && box.current >= 50, "Clipped header");
    const [width, height] = box.menuSize;
    assert.ok(box.menuInside && Math.abs(width - height) <= 0.5 && width >= (touch ? 40 : 32), "Uneven actions button");
  };
  await measure(`${engine}-named-header`);
  await enter(b);
  assert.equal(await body.inputValue(), "");
  await body.fill(draftB);
  assert.equal(await message(a.delivery).count(), 0);
  const replies = message(b.threadId).locator(".thread-line").first();
  if (touch) {
    await page.waitForFunction((version) => window.releaseCheck === version, release);
    assert.equal(await page.getByRole("button", { name: "Como atualizar" }).count(), 0);
    await replies.tap();
  } else await replies.click();
  await visibleDelivery();
  assert.equal(new URL(page.url()).searchParams.get("thread"), b.threadId);
  await shot(page, `${engine}-named-thread`);
  await page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
  await visibleDelivery();
  report(`${engine}-reloaded`, { thread: true, deliveryVisible: true });
  assert.equal(await message(a.delivery).count(), 0);
  // Close the restored panel in the app, preserving its history, pending requests and warmed DM.
  const panel = page.locator(".thread-panel:visible").filter({ has: message(b.delivery) });
  await panel.getByRole("button", { name: "Fechar painel", exact: true }).click();
  await panel.waitFor({ state: "hidden" });
  await message(b.marker).waitFor();
  await current.waitFor();
  assert.match(await current.innerText(), /Fotos/);
  assert.equal(await body.inputValue(), draftB);
  if (touch) {
    await page.setViewportSize({ width: 320, height: 740 });
    await measure(`${engine}-narrow`);
    await page.locator(".chat-switch__selected .chat-actions:visible").tap();
    await page.getByRole("menuitem", { name: "Arquivar", exact: true }).waitFor();
    await captureAfterMotion(page, frame, shot, `${engine}-menu`);
    await page.keyboard.press("Escape");
    await page.getByRole("menuitem", { name: "Arquivar", exact: true }).waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".chat-tools__trigger:visible").first().click();
    await page.locator(".chat-tools.channel__acts:visible").first().waitFor();
    await shot(page, `${engine}-tools`);
    await page.keyboard.press("Escape");
    await enter(a);
    assert.equal(await body.inputValue(), draftA);
    report("touchConversations", { threadReload: true, draft: true });
    // The notice must still be available in the same browser, even if the chat stays open.
    assert.notEqual(await page.evaluate(() => localStorage.getItem("agentes.serverUpdate.seen")), release);
    const about = await page.context().newPage();
    try {
      about.setDefaultTimeout(9000);
      await about.goto(`${here}/settings/about`, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await Promise.all([
        about.getByRole("heading", { name: `Atualize para a ${release}` }).waitFor(),
        about.getByRole("button", { name: "Como atualizar", exact: true }).waitFor(),
      ]);
      assert.equal(await about.evaluate(() => localStorage.getItem("agentes.serverUpdate.seen")), release);
      report("updateOutsideChat", true);
    } catch (error) {
      await shot(about, `${engine}-about-failure`).catch(() => {});
      throw error;
    } finally {
      await about.close();
    }
    return;
  }

  await enter(a);
  assert.equal(await body.inputValue(), draftA);
  const toggle = branch.locator(".chat-branch__toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await branch.locator(`.chat-branch__items a[href$="/dm/agent/${ids.ninaId}"]`).click();
  await message(ids.delegation.threadId).waitFor();
  assert.equal(await body.inputValue(), "");
  await sidebar(b).click();
  await message(b.marker).waitFor();
  assert.equal(await body.inputValue(), draftB);
  await sidebar(a).click();
  await message(a.marker).waitFor();
  await frame(page);
  // With all three conversations visited, deliberately make new network reads slower than a local switch.
  let extraReads = 0;
  let pageReads = 0;
  let recentReads = 0;
  const histories = [a, b].map((room) => `/channels/${room.channelId}/messages`);
  const count = (request) => {
    if (request.method() !== "GET") return;
    const { pathname, searchParams } = new URL(request.url());
    if (/\/agent-conversations$|\/dms$/.test(pathname)) extraReads++;
    if (!histories.some((path) => pathname.endsWith(path))) return;
    if (searchParams.get("limit") === "20" || searchParams.has("after")) recentReads++;
    else pageReads++;
  };
  const dev = engine === "chrome" ? await page.context().newCDPSession(page) : null;
  if (dev) {
    await dev.send("Network.enable");
    await dev.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 900,
      downloadThroughput: 2500000,
      uploadThroughput: 2500000,
    });
  }
  page.on("request", count);
  const measured = [];
  try {
    for (const room of [b, a, b, a, b, a]) {
      const duration = await sidebar(room).evaluate(
        (anchor, marker) =>
          new Promise((resolve, reject) => {
            const start = performance.now();
            anchor.click();
            const check = () => {
              const seen = [...document.querySelectorAll(`.ac-msg[data-message-id="${marker}"]`)].some((node) => {
                const box = node.getBoundingClientRect();
                if (!box.width || !box.height || box.bottom <= 0 || box.top >= innerHeight) return false;
                for (let el = node; el; el = el.parentElement) {
                  const style = getComputedStyle(el);
                  if (style.visibility === "hidden" || Number(style.opacity) < 0.9) return false;
                }
                return true;
              });
              if (seen) requestAnimationFrame(() => resolve(Math.round(performance.now() - start)));
              else if (performance.now() - start > 4000) reject(new Error("The requested message never appeared"));
              else requestAnimationFrame(check);
            };
            requestAnimationFrame(check);
          }),
        room.marker,
      );
      measured.push(duration);
      assert.equal(await body.inputValue(), room === a ? draftA : draftB);
      assert.equal(await message(room === a ? b.marker : a.marker).count(), 0);
    }
  } finally {
    page.off("request", count);
    if (dev)
      await dev.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
  }
  const sorted = [...measured].sort((left, right) => left - right);
  report(`${engine}WarmChats`, { measured, extraReads, pageReads, recentReads, networkDelayMs: dev ? 900 : 0 });
  assert.ok(sorted[3] < 450 && sorted.at(-1) < 900, "A warm switch waited on the network");
  assert.ok(extraReads < 3, "Switches are reopening DMs");
  // Normal channel subscriptions revalidate once on return. No second full page per visit.
  assert.ok(pageReads <= measured.length, "More than one full page read per switch");
  if (engine !== "chrome") return;
  // A direct link to a nested delivery must stay in its named conversation across reloads.
  const text = message(a.delivery)
    .getByText(/A sala comporta seis/)
    .first();
  await page.goto(`${chat(a)}?m=${a.delivery}`);
  await text.waitFor();
  assert.equal(new URL(page.url()).pathname, new URL(chat(a)).pathname);
  await page.reload({ waitUntil: "domcontentloaded" });
  await text.waitFor();
  assert.equal(await message(b.delivery).count(), 0);
  report("namedDeliveryLink", { restored: true, exactMessage: true });
}

export async function manageChats({ page, ids, here, shot, report, frame }) {
  const main = `${here}/dm/agent/${ids.ninaId}`;
  const capture = (name) => captureAfterMotion(page, frame, shot, name);
  const dialog = page.locator(".ac-dialog:visible").last();
  const current = page.locator(".chat-switch__current:visible");
  const submit = (name) => dialog.getByRole("button", { name, exact: true }).click();
  await page.goto(main);
  const add = page.locator(".chat-switch__add:visible");
  await add.click();
  await dialog.getByRole("textbox").fill("Cores da capa");
  await capture("named-create");
  await submit("Criar conversa");
  await page.waitForURL(`${here}/c/*`);
  const target = page.url();
  const id = new URL(target).pathname.split("/").at(-1);
  const row = dialog.locator(`[data-conversation-id="${id}"]`);
  const branch = page.locator(`[data-agent-conversations="${ids.ninaId}"]:visible`).first();
  const toggle = branch.locator(".chat-branch__toggle");
  const expand = async () => {
    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  };
  const edit = async (name, where = "top") => {
    if (where === "side") {
      await expand();
      await branch
        .locator(".chat-branch__room")
        .filter({ has: page.locator(`a[href$="/c/${id}"]`) })
        .locator(".chat-actions")
        .click();
    } else if (where === "all") {
      await current.click();
      await row.getByRole("button", { name: /Opções de/ }).click();
    } else {
      await page.locator(".chat-switch__selected .chat-actions:visible").click();
    }
    const item = page.getByRole("menuitem", { name, exact: true });
    await item.waitFor();
    if (where === "side") await capture("named-side-menu");
    if (where === "top" && name === "Renomear") await capture("named-top-menu");
    await item.click();
  };
  const fold = (section) => dialog.locator(`[data-section="${section}"] .chat-picker__fold`);
  const openPicker = async () => {
    await current.click();
    await fold("archived").waitFor();
    for (const kind of ["archived", "trash"]) assert.equal(await fold(kind).getAttribute("aria-expanded"), "false");
    assert.equal(await dialog.locator(".chat-picker__row:not([data-state]) .chat-actions").count(), 0);
  };
  // The URL commits before React has swapped the visible pane. Never read the preceding label.
  await page.locator(`.channel__header[data-conversation="${id}"]:visible .chat-switch__current`).waitFor();
  assert.match(await current.innerText(), /Cores da capa/);
  await edit("Renomear");
  assert.equal(await dialog.getByRole("textbox").inputValue(), "Cores da capa");
  const renamed = "Revisão final de fotos do segundo dia da feira de livros e materiais";
  await dialog.getByRole("textbox").fill(renamed);
  await submit("Salvar");
  await page.locator(".chat-switch__current:visible", { hasText: renamed }).waitFor();
  assert.equal(page.url(), target);
  await page.emulateMedia({ colorScheme: "dark" });
  await expand();
  await frame(page);
  await capture("named-long");
  await current.click();
  await dialog.getByRole("searchbox").fill("segundo");
  await row.waitFor();
  assert.equal(await dialog.locator("[data-conversation-id]").count(), 1);
  await capture("named-find");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await edit("Arquivar", "side");
  await submit("Arquivar");
  await page.waitForURL(main);
  await page.locator(".chat-switch__current:visible", { hasText: "Principal" }).waitFor();
  await openPicker();
  assert.equal(await row.count(), 0);
  await fold("archived").click();
  await row.waitFor();
  await capture("named-archived");
  await page.goto(target, { waitUntil: "domcontentloaded" });
  await page.locator(".chat-archive").waitFor();
  assert.equal(await page.locator(".ac-composer textarea:visible").count(), 0);
  await page.locator(".chat-archive__head").getByRole("button", { name: "Restaurar" }).click();
  await submit("Restaurar");
  await current.waitFor();
  await edit("Mover para a lixeira", "all");
  await dialog.getByText(renamed, { exact: true }).waitFor();
  await submit("Mover para a lixeira");
  await page.waitForURL(main);
  await page.locator(".chat-switch__current:visible", { hasText: "Principal" }).waitFor();
  await openPicker();
  assert.equal(await row.count(), 0);
  await capture("named-folded");
  await dialog.getByRole("searchbox").fill("segundo");
  await row.waitFor();
  assert.equal(await dialog.locator(".chat-picker__empty").count(), 0);
  await dialog.getByRole("searchbox").clear();
  await fold("trash").click();
  await row.getByRole("button", { name: "Restaurar" }).click();
  await submit("Restaurar");
  await page.waitForURL(target);
  await page.locator(`.channel__header[data-conversation="${id}"]:visible .chat-switch__current`).waitFor();
  assert.equal((await current.innerText()).trim(), renamed);
  // Empty only disposable synthetic chats. Keep both pre-existing rooms available to subsequent browsers.
  await edit("Mover para a lixeira");
  await submit("Mover para a lixeira");
  await page.waitForURL(main);
  await page.locator(".chat-switch__current:visible", { hasText: "Principal" }).waitFor();
  await add.click();
  await dialog.getByRole("textbox").fill("Rascunho");
  await submit("Criar conversa");
  await page.waitForURL(`${here}/c/*`);
  const other = new URL(page.url()).pathname.split("/").at(-1);
  await page.locator(".chat-switch__current:visible", { hasText: "Rascunho" }).waitFor();
  await edit("Mover para a lixeira");
  await submit("Mover para a lixeira");
  await page.waitForURL(main);
  await page.locator(".chat-switch__current:visible", { hasText: "Principal" }).waitFor();
  await openPicker();
  await fold("trash").click();
  const trashed = dialog.locator('[data-state="trash"]');
  assert.deepEqual(
    new Set(await trashed.evaluateAll((rows) => rows.map((r) => r.dataset.conversationId))),
    new Set([id, other]),
  );
  await capture("named-trash");
  await page.setViewportSize({ width: 320, height: 740 });
  await frame(page);
  assert.ok(
    await dialog.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= window.innerWidth + 1,
    ),
  );
  await capture("named-trash-narrow");
  await page.setViewportSize({ width: 1440, height: 900 });
  await submit("Esvaziar lixeira");
  assert.equal(await dialog.locator(".chat-picker__confirmed li").count(), 2);
  assert.ok(
    await dialog.getByRole("button", { name: "Cancelar", exact: true }).evaluate((el) => el === document.activeElement),
  );
  await submit("Cancelar");
  await trashed.first().waitFor();
  assert.equal(await trashed.count(), 2);
  await submit("Esvaziar lixeira");
  await capture("named-confirm");
  await submit("Excluir definitivamente");
  await dialog.waitFor({ state: "hidden" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await openPicker();
  await fold("trash").click();
  assert.equal(await trashed.count(), 0);
  for (const room of [ids.chats.a, ids.chats.b]) {
    await dialog.locator(`[data-conversation-id="${room.channelId}"]`).waitFor();
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  report("manageChats", {
    shortcuts: true,
    folds: true,
    cancelEmpty: true,
    emptyAndReload: true,
    create: true,
    rename: true,
    filter: true,
    readOnly: true,
    archive: true,
    trash: true,
    restore: true,
  });
}
