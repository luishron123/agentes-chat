# Persistent ACP sessions

This amends ADRs 0142 and 0143. The account, rotation, sandbox and chat restrictions of ADRs 0053, 0137,
0142 and 0143 still apply. Existing runners need one upgrade to gain ACP.

The runner and each agent worker own an ACP pool. A lease belongs to one CLI, account and agent. Session lookup
still uses the account and engine conversation. A different profile, working directory, environment, authentication
file or selected executable retires the process. The MCP relay knows the server token only during a lease. It can
list tools during setup and call them only during a prompt. Borrowed Google credentials require eviction at release.
An idle process expires after AGENTES_ACP_IDLE_MS (600000 by default). AGENTES_ACP_MAX_PER_AGENT defaults to 2.
Under memory pressure only, the runner can also close an ACP after five idle minutes, after other idle Claude
and Codex processes. Active, reserved and queued work and the waiting agent are protected. The next turn on
an evicted process pays startup time once and reuses the saved session. The normal idle timeout is unchanged.
A new key displaces the least recently used idle process. The runner reserves capacity before spawning any process.
When all slots are busy, further requests wait and remain cancelable. Antigravity scopes the lease to one engine
session within the account and agent. A second conversation can answer while a background task runs. Two turns
for the same session always wait in order. Grok retains a single lease per account and agent. A limit of 1
serializes all ACP work for that agent. A resumed turn uses only its own native session and tool credentials.

Antigravity resumes saved sessions. Stop discards the loaded conversation. A stale sign-in during resume gets one
fresh process and a new session with the engine context. No submitted prompt is replayed after a crash. Grok closes
each session before reuse and loads the saved id on the next turn. Both drivers use ACP for work and plan, including
scheduled routines. A background turn releases the process when it ends. The restricted chat role retains the
headless guard on both CLIs because ACP cannot attest the initial tool list. Per-run Grok HTTP bearers also stay
single-use. These headless paths have no mid-turn steering and retain their platform prompt size limits.
Set AGENTES_AGY_ACP=0 or AGENTES_GROK_ACP=0 in the runner environment to select the corresponding command path.
Restart the affected runner after changing its environment.

A CLI update from the server (ADR 0228) retires each idle process once its executable changes. A turn in progress
keeps the one it started with.
