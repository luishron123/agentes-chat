/**
 * Browser regression checks with the actual production build and the app's existing isolated test server.
 * The browser receives only the temporary fixture's session over stdin, never a real workspace.
 */
import { join } from "node:path";
import { createTestServer } from "../../apps/server/test/harness";
import { seed } from "../../apps/server/test/shifts-seed";

const [directory, web] = process.argv.slice(2);
if (!directory || !web) throw new Error("expected the browsers' directory and the web dist");
const origin = "http://127.0.0.1:3998";
const t = await createTestServer({ webDir: web, signedBlobs: false, env: { PUBLIC_URL: origin } });
const server = Bun.serve({
  port: 3998,
  // Keep the fixture alive across deliberately delayed reads on shared CI hosts.
  idleTimeout: 60,
  hostname: "127.0.0.1",
  fetch: (req, srv) => t.realtime.fetch(req, srv, (r) => t.app.fetch(r)),
  websocket: t.realtime.websocket,
});
try {
  const ids = await seed(t, origin, { extra: true });
  const child = Bun.spawn(["node", join(import.meta.dir, "review-browser.mjs"), directory], {
    stdin: new Blob([JSON.stringify({ origin, ids })]),
    stdout: "inherit",
    stderr: "inherit",
  });
  process.exitCode = await child.exited;
} finally {
  server.stop(true);
  await t.close();
}
