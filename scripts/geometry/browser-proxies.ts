/** Exercise Chrome's real flags against two local fake CONNECT proxies. No traffic leaves the job. */
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { startBrowserProxy } from "../../apps/server/runner/egress-relay";

export async function checkBrowserRoutes(directory: string) {
  const sockets = new Set<Socket>();
  const fake = createServer((c) => {
    sockets.add(c);
    c.on("close", () => sockets.delete(c));
    c.on("error", () => {});
    c.once("data", (buf) => {
      const text = buf.toString("latin1");
      const route = ["one", "two"].find((x) =>
        text.includes(`Proxy-Authorization: Basic ${Buffer.from(`test:${x}`).toString("base64")}`),
      );
      if (!route || !text.startsWith("CONNECT browser.example:80 ")) {
        c.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      c.write("HTTP/1.1 200 OK\r\n\r\n");
      c.once("data", () =>
        c.end(
          `HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: ${route.length}\r\n\r\n${route}`,
        ),
      );
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  const port = (fake.address() as { port: number }).port;
  const routes: Awaited<ReturnType<typeof startBrowserProxy>>[] = [];
  try {
    for (const name of ["one", "two", "refused"])
      routes.push(
        await startBrowserProxy(
          { mode: "proxy", url: `http://test:${name}@proxy.example:3128`, address: "203.0.113.20" },
          () => connect(port, "127.0.0.1"),
        ),
      );
    const child = Bun.spawn(["node", join(import.meta.dir, "check-proxy-chrome.mjs"), directory], {
      stdin: new Blob([JSON.stringify(routes.map((r) => r.args))]),
      stdout: "inherit",
      stderr: "inherit",
    });
    if (await child.exited) throw new Error("Browser proxy checks failed");
  } finally {
    for (const r of routes) r.close();
    for (const c of sockets) c.destroy();
    fake.close();
  }
}
