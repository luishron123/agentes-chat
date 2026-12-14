import {
  type BrowserAction,
  type BrowserCommand,
  type BrowserOffer,
  type BrowserRisk,
  browserCommand,
  browserSite,
  type PairedBrowser,
} from "@agenteschat/adapters/browser-device";

export type Profile = PairedBrowser & { paused: boolean };
export interface Credential {
  server: string;
  token: string;
}
export interface SharedTab {
  tabId: number;
  handle: string;
  agentId: string;
  origin: string;
  title: string;
}

export interface Prompt {
  id: string;
  tabId?: number;
  agentId: string;
  expiresAt: number;
  action: BrowserAction;
  origin: string;
  destination?: string;
  requestHost?: boolean;
  link?: string;
  target?: string;
  value?: string;
  reason: BrowserRisk | "site";
}

export interface Activity {
  action: BrowserAction;
  agentId: string;
  at: number;
  state: "working" | "done" | "denied" | "stopped" | "failed";
}

export interface View {
  profile?: Profile;
  server?: string;
  online: boolean;
  tabs: SharedTab[];
  prompt?: Prompt;
  workingTab?: string;
  recent: Activity[];
  notice?: Issue;
}

export type Issue =
  | "code"
  | "invalid"
  | "access"
  | "offline"
  | "revoked"
  | "tab"
  | "unavailable"
  | "expired"
  | "refused"
  | "capture"
  | "disconnected"
  | "slow";
export class Problem extends Error {
  constructor(readonly issue: Issue) {
    super(issue);
  }
}

export type Message =
  | { type: "view" | "refresh" | "disconnect" }
  | { type: "pair"; pairing: string; name: string }
  | { type: "share"; agentId: string; tabId: number; origin: string }
  | { type: "unshare"; handle: string }
  | { type: "reveal"; id: string }
  | { type: "watch"; handle: string }
  | { type: "decide"; id: string; allow: boolean }
  | { type: "pause"; paused: boolean };

export async function ask(message: Message): Promise<View> {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Problem(result?.issue ?? "offline");
  return result.value;
}

export function parsePairing(input: string) {
  const [server, code, ...extra] = input.trim().split(/\s+/);
  if (!server || !code || extra.length || !/^acbp_[A-Za-z0-9_-]{32}$/.test(code)) return null;
  const url = browserSite(server);
  if (!url || server.replace(/\/$/, "") !== url.origin) return null;
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) return null;
  return { server: url.origin, code };
}

/** Only a user invocation on the web app's Devices page can suggest a one-time code.
 * The actual origin is always shown before the person grants access. */
export function pairingPage(value: string | undefined) {
  const url = value && browserSite(value);
  return url && /^\/org\/[^/]+\/settings\/devices\/?$/.test(url.pathname) ? url : null;
}

export function suggestedPairing(pageUrl: string | undefined, text: string) {
  const page = pairingPage(pageUrl);
  const pair = parsePairing(text);
  return page && pair && page.origin === pair.server ? pair : null;
}

/** Chromium site grants cover every port. Our document checks still compare the complete origin. */
export function permissionPattern(url: string) {
  const parsed = browserSite(url);
  if (!parsed) throw new Problem("access");
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

export function allowedSite(value: string | undefined, server: string, domains: readonly string[] | null = null) {
  const url = value && browserSite(value, domains);
  if (
    !url ||
    url.origin === server ||
    ["chromewebstore.google.com", "chrome.google.com", "microsoftedge.microsoft.com"].includes(url.hostname)
  )
    return null;
  return url;
}

/** Treat the endpoint as input too. Never pass unvalidated objects through to a browser API. */
export function validOffer(offer: BrowserOffer, profile: Profile): BrowserCommand | null {
  if (
    profile.paused ||
    typeof offer.id !== "string" ||
    typeof offer.agentName !== "string" ||
    !profile.agents.some((a) => a.id === offer.agentId) ||
    !Number.isSafeInteger(offer.expiresAt) ||
    offer.expiresAt <= Date.now() ||
    (offer.domains !== null && (!Array.isArray(offer.domains) || !offer.domains.every((d) => typeof d === "string")))
  )
    return null;
  return browserCommand(offer.command);
}

/** The native host grant can cover more tabs, agents and ports than the owner actually shared. */
export function siteAccess(
  command: Extract<BrowserCommand, { url: string }>,
  agentId: string,
  shared: SharedTab[],
  hostPermission: boolean,
) {
  const origin = new URL(command.url).origin;
  const mine = shared.filter((tab) => tab.origin === origin && tab.agentId === agentId);
  // A toolbar grant follows the same tab within its origin. It does not extend to a newly created tab.
  if (command.action === "navigate" && mine.some((tab) => tab.handle === command.tab)) return "tab";
  return hostPermission && mine.length ? "site" : "ask";
}

export function reviewReason(
  command: BrowserCommand,
  control?: BrowserRisk,
  access?: ReturnType<typeof siteAccess>,
  externalLink?: string,
): Prompt["reason"] | undefined {
  if (control || command.risk) return control ?? command.risk;
  if (externalLink) return "disclosure";
  if ("url" in command && (!access || access === "ask")) return "site";
}

/** The detached panel is a popup. It must never turn into the person's target window. */
export async function currentTab() {
  const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
  if (win.id === undefined || win.incognito) return undefined;
  const [tab] = await chrome.tabs.query({ windowId: win.id, active: true });
  return tab;
}
