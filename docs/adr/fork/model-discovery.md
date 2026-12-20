# Model discovery and reasoning choices

An agent's saved choice, the models visible to its credential, and the options of the program running that agent are separate inputs. Changing the list must leave saved choices and automatic routing intact.

## Discovery

- The server checks for due provider lists every five minutes. The first pass starts 30 seconds after worker startup. Each OpenAI, Google, Anthropic, Moonshot or DeepSeek credential is normally eligible after 15 minutes. The sweep handles up to 48 due keys sequentially. Opening the picker can refresh a due key before that pass. A manual refresh is scoped to the selected key and limited to one request per 30 seconds.
- Google and Anthropic continuations stay on the original endpoint. A repeated or invalid continuation invalidates the refresh. Codex follows up to eight pages within one timeout and omits hidden models.
- Refreshes share in-flight work. They remember the last successful list on a failure or an empty reply. Revoking or replacing a key makes an old response ineligible to write. Regular catalog reads never send a generation request.
- OpenRouter provides a separate public price and model list. The selector can search beyond recommended picks when a key exists. Custom endpoints keep their guarded network path and their own refresh interval.
- The runner reads model capabilities from Codex `model/list` and Claude Code `initialize`. An older runner that reports no Codex levels keeps the conservative choices. A service update needs both the app and the runner for the new CLI capabilities. The existing optional model metadata carries these values.
- Visible clients refresh model data every five minutes and when returning to a stale page. This is eventual discovery. Provider rollout, permissions, the installed CLI version and outages can all delay a new entry.

## Reasoning and cost

Use the current key's advertised levels, including an explicit empty list. With no such data the server can supplement a listed model using the [Google thinking table](https://ai.google.dev/gemini-api/docs/thinking) or [public OpenAI model pages](https://developers.openai.com/api/docs/models/all). Only fixed HTTPS origins and model ids in the public index qualify. Requests omit credentials and refuse redirects. These pages supply recognized level names only. If the format changes, retain prior data and use the built-in catalog where possible.

Codex treats Ultra and Persistent as separate explicit options. Changing models or connections clears these modes unless the person explicitly selects one again. The direct [OpenAI Responses API](https://developers.openai.com/api/docs/guides/persistent-reasoning) uses a clock and a 24-hour deadline for GPT-6.3 Astra Persistent. It omits fixed effort in this mode. Normal budget, cancellation, timeout and permission checks still apply. An unknown setting or a new API protocol needs review before it can be enabled.

Models missing from the price catalog retain the existing conservative estimates, key restrictions and exclusion from Automatic. An administrator can select them directly. The selector never enables a new inference service, rotates a key or upgrades existing agents to a newly released model.
