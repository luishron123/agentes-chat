# Named connections for agent browsers

Accepted for the fork. This workspace plugin adds a browser-specific choice on top of ADR 0262. People who can configure the workspace and manage connections can open **More → Extensions → Plugins → Browser proxies**. They can also reach the dialog through the computer, the agent's browser settings or a shared profile's menu. Existing permissions still govern which agents they can manage. The assistant's per-person seats are outside the assignment list.

## What changes

Save a short name and an HTTP, HTTPS or SOCKS5 proxy URL. Saving encrypts the URL. It does not change traffic. Testing a saved entry makes an explicit request through the proxy from the server to the existing IP echo service. A provider can give the server and a remote computer different results. Connections that rotate addresses can change between requests.

Choose an individual browser or a shared profile and apply a connection while idle. The selection stays with that browser across conversations and restarts. A shared profile owns one browser and one connection regardless of which agent drives it. Choosing the default for a profile restores its usual computer or workspace route even when the agent has a different choice for its individual browser.

| Browser state | Behavior |
| --- | --- |
| No binding | Use the existing computer and workspace policy, including its usual lending rules. |
| Bound on a compatible computer | Start Chrome with a separate local proxy that uses only the selected upstream. |
| Proxy unavailable, access denied, missing key or lookup failure | Reject the launch or network request. Never try the default or another saved proxy. |
| Computer changed or downgraded | Block use of the binding on the other computer. Ask an administrator to review the connection. Keep stop and cleanup available. |

A shared choice has no personal off switch. Restore **Use default** for each browser to disable the override. Remove unused entries with confirmation. To rotate credentials, add a new named entry, test it, move its browsers while idle and remove the old entry. The existing global proxy control stays separate. Chats, CLIs, AI provider traffic and other tools keep their existing network policy.

## Trust and lifecycle

- The encrypted URL is bound to the organization and proxy id with authenticated encryption. Responses expose a name, protocol, authentication flag and usage count. Applications and agents receive no API for reading stored URLs. Only the human administrator can change or test them. A text shortcut has no networking privileges.
- Each binding references one agent or one profile in its own organization. The revision and selected computer must match what the user saw. An assignment locks that target and checks for running work, handoffs or a held profile and asks the owning runner about the actual browser. A last-viewed computer from a historical mission confers no authority. An active browser is never closed by this setting.
- Runner and server explicitly negotiate the capability. Only a single-user runner without operator proxy or network isolation overrides can offer it. An authorized browser launch and an administrative change serialize on the same database lock. The runner registers a launch before asking. A private socket response carries only the route for the requesting computer and browser. Requests in the durable queue contain no proxy URL.
- The server checks the upstream address on each launch and pins the public IP for the connection. TLS still uses the proxy host name. A dedicated loopback listener lives with the Chrome process. Credentials stay out of process arguments. Chrome resolves destinations through SOCKS and uses no local bypass or unproxied WebRTC UDP. A failure never selects a direct route. The shared local OS user remains a trusted boundary. This feature does not provide separate OS identities or protect against a compromised runner.
- Keep bindings intact across updates. The two new tables start empty. A workspace reset removes bindings along with browsers but keeps saved connections under the same reset policy as the global proxy. When reverting to software that predates this feature, clear active choices explicitly first or keep their browsers offline until routing support is restored. Preserve the migration history and current data.

## Verification

The engine tests cover tenant isolation, encrypted storage, conflicting edits, browser handoffs, busy targets, stale computers, reconnects and DNS changes. Runner tests cover connection loss and separate listener lifetimes. The manual full CI job uses local synthetic CONNECT endpoints with Chrome and the isolated test workspace with Chromium and WebKit. It never needs a live provider account.
