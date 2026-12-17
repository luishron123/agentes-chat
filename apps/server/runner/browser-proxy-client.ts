import {
  type BrowserProxyRoute,
  isBrowserProxyKey,
  type RunnerFrame,
  type ServerFrame,
} from "@agenteschat/adapters/machine-protocol";

type Sender = (frame: RunnerFrame) => void;
const blocked = { mode: "blocked" } as const;

/** Only one authenticated connection at a time. No URL cache, disk state or unbounded wait. */
export class BrowserProxyClient {
  private send?: Sender;
  private legacy = false;
  private readonly pending = new Map<string, (route: BrowserProxyRoute) => void>();

  constructor(private readonly timeout = 8_000) {}

  attach(send: Sender, enabled: boolean) {
    this.detach();
    this.send = send;
    this.legacy = !enabled;
  }
  detach() {
    this.send = undefined;
    this.legacy = false;
    for (const finish of this.pending.values()) finish(blocked);
  }
  result(frame: Extract<ServerFrame, { type: "browser.proxy.result" }>) {
    this.pending.get(frame.id)?.(frame.route);
  }
  async lookup(key: string): Promise<BrowserProxyRoute> {
    const send = this.send;
    if (!send) return blocked;
    if (this.legacy) return { mode: "default" };
    if (!isBrowserProxyKey(key) || this.pending.size >= 32) return blocked;
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const finish = (route: BrowserProxyRoute) => {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(route);
      };
      const timer = setTimeout(() => finish(blocked), this.timeout);
      this.pending.set(id, finish);
      try {
        send({ type: "browser.proxy.lookup", id, key });
      } catch {
        finish(blocked);
      }
    });
  }
}
