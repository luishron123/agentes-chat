/**
 * Browser regression checks with the actual production build and the app's existing isolated test server.
 * The browser receives only the temporary fixture's session over stdin, never a real workspace.
 */
import { join } from "node:path";
import { createTestServer } from "../../apps/server/test/harness";
import { seed } from "../../apps/server/test/shifts-seed";
import { checkBrowserRoutes } from "./browser-proxies";

const [directory, web, version] = process.argv.slice(2);
if (!directory || !web || !version) throw new Error("expected fixtures directory, web dist and label");
const origin = "http://127.0.0.1:3998";
const t = await createTestServer({ webDir: web, signedBlobs: false, env: { PUBLIC_URL: origin } });
const server = Bun.serve({
  port: 3998,
  // Keep the fixture alive across deliberately delayed media reads on shared CI hosts.
  idleTimeout: 60,
  hostname: "127.0.0.1",
  fetch: (req, srv) => t.realtime.fetch(req, srv, (r) => t.app.fetch(r)),
  websocket: t.realtime.websocket,
});
try {
  const ids = await seed(t, origin, {
    browserRoutes: version === "candidate",
    fast: await Bun.file(join(directory, "fast.mp4")).bytes(),
    tail: await Bun.file(join(directory, "tail.mp4")).bytes(),
  });
  const child = Bun.spawn(["node", join(import.meta.dir, "review-browser.mjs"), directory, version], {
    stdin: new Blob([JSON.stringify({ origin, ids })]),
    stdout: "inherit",
    stderr: "inherit",
  });
  const uiExit = await child.exited;
  if (version === "candidate") await checkBrowserRoutes(directory);
  process.exitCode = uiExit;
} finally {
  server.stop(true);
  await t.close();
}
