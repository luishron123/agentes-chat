/** Runs against the synthetic workspace, without sending a message or contacting any agent. */
import assert from "node:assert/strict";

export async function extensions({ page, ids, here, shot, report, frame, key, touch }) {
  const name = `Pacote ${key}`;
  const action = `Resumir ${key}`;
  const content = "Resuma os pontos principais.";
  const button = (name) => page.getByRole("button", { name, exact: true });
  const panel = page.locator(".extensions-page:visible");
  const dialog = page.locator(".ac-dialog:visible").last();
  const measures = {};
  async function capture(tag, target = panel) {
    await target.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await frame(page);
    await page.evaluate(async () => {
      const animations = document
        .getAnimations()
        .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().endTime < 1000);
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((resolve) => setTimeout(resolve, 600)),
      ]);
    });
    await frame(page);
    const size = await target.evaluate((root) => {
      const { width, x } = root.getBoundingClientRect();
      return {
        viewport: window.innerWidth,
        width: Math.round(width),
        x: Math.round(x),
        overflow: root.scrollWidth - root.clientWidth,
      };
    });
    measures[tag] = size;
    await shot(page, `extensions-${key}-${tag}`);
    assert.ok(
      size.x >= -1 && size.width > 0 && size.x + size.width <= size.viewport + 2 && size.overflow <= 1,
      JSON.stringify(size),
    );
  }
  // Assert the rendered controls after a real navigation. Unrelated images and media may finish later on WebKit.
  const navigation = { waitUntil: "domcontentloaded", timeout: 25_000 };
  const route = `${here}/extensions`;
  const toggle = page.getByRole("switch", { name: "Atalhos de resposta", exact: true });
  await page.goto(route, navigation);
  await toggle.waitFor();
  await capture("plugins");
  // Placement and installation are independent, including on touch. Exercise real writes and a cold reload.
  const pin = panel.getByRole("button", { name: "Fixar na barra lateral", exact: true });
  const unpin = panel.getByRole("button", { name: "Mover para Mais", exact: true });
  const replySwitch = (checked) => panel.getByRole("switch", { name: "Atalhos de resposta", exact: true, checked });
  await pin.click();
  await unpin.waitFor();
  await replySwitch(true).click();
  await replySwitch(false).waitFor();
  await frame(page);
  await page.reload(navigation);
  await replySwitch(false).waitFor();
  await unpin.click();
  await pin.waitFor();
  await panel.getByRole("button", { name: "Opções de Atalhos de resposta", exact: true }).click();
  await page.getByRole("menuitem", { name: "Remover", exact: true }).click();
  await dialog.getByRole("button", { name: "Remover", exact: true }).click();
  const reinstall = panel.getByRole("button", { name: "Reinstalar", exact: true });
  await reinstall.waitFor();
  assert.equal(await toggle.count(), 0);
  await reinstall.click();
  await replySwitch(true).waitFor();
  await panel.getByRole("switch", { name: "Conversas extras", exact: true, checked: true }).waitFor();
  await page.getByRole("tab", { name: "Módulos" }).click();
  await button("Atualizar estado").waitFor();
  assert.equal(await panel.getByRole("switch").count(), 0);
  await capture("modules");
  await page.emulateMedia({ colorScheme: "dark" });
  if (touch) await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(route, navigation);
  await page.locator('html[data-theme="dark"]').waitFor();
  await toggle.waitFor();
  await capture("dark");
  await button("Adicionar atalhos").click();
  await dialog.getByLabel("Nome do pacote").fill(name);
  await dialog.getByLabel("Nome do atalho").fill(action);
  await dialog.getByLabel("Texto para inserir").fill(content);
  await capture("editor", dialog);
  await button("Conferir atalhos").click();
  await button("Instalar").waitFor();
  await capture("preview", dialog);
  await button("Instalar").click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("switch", { name, exact: true, checked: true }).waitFor();
  // Discard the SPA entirely. Reload was exercised above. This also verifies a cold visit to the installed pack.
  await page.goto("about:blank", navigation);
  await page.goto(route, navigation);
  await page.getByRole("switch", { name, exact: true, checked: true }).waitFor();
  if (touch) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${here}/c/${ids.channelId}`, navigation);
  const editor = page.locator(".ac-composer textarea:not(.thread-panel *):visible").first();
  await editor.fill("Rascunho");
  await page.locator("button.ac-composer__plus:visible").first().click();
  await page.getByRole("menuitem", { name: "Atalhos de texto" }).click();
  await button(`Inserir ${action}`).waitFor();
  await capture("picker", dialog);
  await button(`Inserir ${action}`).click();
  await dialog.waitFor({ state: "hidden" });
  await frame(page);
  assert.equal(await editor.inputValue(), `Rascunho\n${content}`);
  report(`extensions-${key}`, {
    ...measures,
    pinnedAndRestored: true,
    bundledReinstalled: true,
    draftPreserved: true,
    installPersisted: true,
  });
}
