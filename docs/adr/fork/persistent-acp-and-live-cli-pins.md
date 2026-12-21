# Persistent ACP sessions and live CLI pins

This amends ADRs 0142, 0143 and 0228 §6. The account, rotation, sandbox and chat restrictions of ADRs 0053, 0137,
0142 and 0143 still apply. Existing runners need one upgrade to gain ACP and process retirement.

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

Each socket-serving server checks stable releases after boot and every CLI_LIVE_INTERVAL_MS (21600000 by default).
CLI_LIVE_DIR must be private, writable and persistent. Its default is ~/.agentes-chat. The server writes
cli-pins-live.json by rename. Give each replica its own cache. No new infrastructure is required. The server
pushes updates to connected protocol 86+ runners and includes current pins at welcome. Earlier runners retain
their own behavior. The fetchers are shared with scripts/cli-pins.ts. GitHub digests and vendor manifests are
trusted over HTTPS. Grok publishes no independent digest. The server hashes the official HTTPS response once per
active platform and version. This detects a different runner download but cannot detect a compromised vendor.
The runner verifies downloads in a staging folder. An old executable used during this runner lifetime remains
available until a later runner start, including while a turn or its children still need the old files.

CLI_LIVE_UPDATE=0 restores static pins. With updates enabled, CLI_VERSION_LOCKS accepts comma-separated pairs such
as grok=base,codex=0.177.3. A lock selects a verified cached version (five retained per CLI) or the bundled version
if unavailable. Exact selection requires an updated runner. Change the environment and restart the relevant
process to apply these switches. A normal vendor release requires neither a server rebuild nor a restart.

## When a command leaves no answer

The ACP permission handler only accepts our bridge. Antigravity must not be told it can open a native command
prompt. A failed native command and an empty answer from Antigravity or Grok use the existing answer turns
(ADR 0097). The first can point to a permitted workspace read only if the turn offered the tool. The last
asks for the verified result with its limits. There is no automatic command replay, permission change, new
model call budget or raw diagnostic sent to the person.

The progress line in ADR 0207 is a promise, and a colleague returning a consultation can also leave the
person waiting. On an exhausted empty answer, the worker that transitions the foreground run to failed can
leave one localized interruption note in its conversation or thread. The note has no reply ID, files, direct
mentions, approval or separate notification. The usual audience checks still apply. Stopping a run, a routine,
a private exchange between agents and a sealed thread do not post this note. The run remains failed for the
history and its normal notification. A closed destination must not cause the job to replay.

Regression checks cover the runner's permission response, an empty result, the same session's next turn,
normal and named chats, a thread, a successful command, a similarly named external tool and a missing tool.
