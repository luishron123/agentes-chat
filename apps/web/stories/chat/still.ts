const frame = () => new Promise((ok) => requestAnimationFrame(ok));

/**
 * Waits until the conversation's list stops moving: rows off screen are laid out at an estimated height until drawn
 * (`content-visibility: auto`), so a long list keeps adjusting its scroll for a few frames after the data settled.
 */
export async function listStill() {
  const list = document.querySelector<HTMLElement>(".channel__messages");
  if (!list) return;
  const where = () => `${list.scrollTop}:${list.scrollHeight}`;
  let last = where();
  let still = 0;
  for (let i = 0; i < 300 && still < 30; i++) {
    await frame();
    const now = where();
    still = now === last ? still + 1 : 0;
    last = now;
  }
}
