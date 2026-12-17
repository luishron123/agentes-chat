import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(join(process.argv[2], "package.json"))("playwright");
const routes = JSON.parse(readFileSync(0, "utf8"));
const browsers = [];
async function pageFor(args) {
  assert.ok(args.some((a) => /^--proxy-server=socks5:\/\/127\.0\.0\.1:\d+$/.test(a)));
  assert.ok(!args.join(" ").includes("proxy.example"));
  const browser = await chromium.launch({ channel: "chrome", args });
  browsers.push(browser);
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  return page;
}
try {
  const one = await pageFor(routes[0]);
  const two = await pageFor(routes[1]);
  async function read(page, marker) {
    const response = await page.goto(`http://browser.example/${marker}`);
    assert.equal(response?.status(), 200);
    return page.locator("body").innerText();
  }
  assert.deepEqual(await Promise.all([read(one, "a"), read(two, "b")]), ["one", "two"]);
  // Even the loopback app is not a fallback. There is a real server on this port in the job.
  await assert.rejects(() => one.goto("http://127.0.0.1:3998/"), /net::ERR_/);
  const denied = await pageFor(routes[2]);
  await assert.rejects(() => read(denied, "denied"), /net::ERR_/);
  assert.equal(await read(two, "after"), "two");
  console.log("Browser proxies: two isolated live Chrome sessions, a rejected upstream and no loopback bypass");
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
