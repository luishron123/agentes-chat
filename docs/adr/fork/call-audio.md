# Call audio settings and private notes

Accepted for the fork. Extends ADRs 0100, 0297 and 0298 on self-hosted servers. The settings are a built-in module because the call lifecycle, credential vault and stream cancellation are privileged operations. Declarative extensions remain unable to access microphones or credentials.

## Choices

An administrator opens **Settings → Voice**. The normal voice message panel continues to govern transcription of chat attachments. When the operator advertises audio profiles, Calls configures the workspace and By agent overrides a single agent the administrator manages. Returning to the default clears the overrides. A person's chat model, instructions and task tools stay with that agent.

| Selection | Answer | Audio and pictures |
| --- | --- | --- |
| Standard voice | Existing call reply model | The operator transcribes speech and reads the reply. The reply model receives text and any requested still. |
| Gemini Live 1 or GPT-Realtime 2.1 | A dedicated audio model for that turn | The selected provider receives the speaker's audio, instructions, limited context and any authorized still. It returns speech and usually a transcript. |
| ElevenLabs v4 Turbo | Existing call reply model | ElevenLabs receives only the agent's answer text for synthesis. Choose a voice ID manually or request the first 100 voices on the account. |

The presence of a key alone enables no paid requests. The administrator must choose the model and apply it. Loading voice names is an explicit metadata request. Saving a key checks its shape locally. Actual access to models and voices depends on the provider account. Audio requests use the workspace's own key and fixed provider endpoints. Usage estimates use reported modalities and list prices, or character counts for speech synthesis. An interrupted turn can end before a usage report arrives. The provider invoice is authoritative.

The gateway seals settings per workspace and revision under its existing key wrapper. Reads return names, selections and configuration flags. A compare-and-swap prevents stale tabs from overwriting changes. An active call blocks routing changes. Removing a key invalidates that provider and aborts its outstanding audio streams on the serving process. Replacing a key also requires selecting the provider again. Keep the active wrapping key and migration journal when restoring a server.

Only people can authorize these changes, request a voice library or save personal notes. None is a tool for an agent. A workspace reset preserves the sealed credentials and the workspace default along with the other AI accounts. It erases the calls, their saved files and receipts. Deleted agents disappear from voice settings, and the next edit drops their preferences.

## Local playback and microphone

Only the standard voice offers sample playback. It uses the existing local clip. The app does not ask a paid provider for a sample.
When opening older settings, a retired continuous session uses the standard voice. Other models, keys, speeds and supported voice choices are preserved. Extra caption checks and continuous session options are ignored. Reading a setting does not rewrite the stored data.

Desktop and web calls request voice isolation, single-channel capture with echo cancellation and noise suppression. The input device may decline these preferences. Automatic gain is disabled to avoid raising background noise during pauses. The operator decides when an utterance ends and can wait longer for incomplete sentences. A noise spike alone should never stop the speaking agent. A correction can interrupt a reply. Keep only a short approximate excerpt of the audible portion in the current room's working context, excluding queued speech. Never file a completed transcript for an interrupted answer. Recreate recent dialogue as bounded text history per turn. Live 1 uses quoted setup context, Realtime uses separate conversation items. A second person's aside should not cut off an answer or authorize sending that person's audio to every agent.

## Room compatibility

Upstream 0.1.32 uses the forwarding unit exclusively. A self-hosted speaker service can still issue room joins. Keep the two media clients behind the same interface and use the transport selected by the service for that call. Both honor the same device and microphone preferences. The voice panel controls this device. Agent playback speed still belongs to a particular participant and connection. Closing a call preserves the device preferences and clears the room controls. No new public endpoint or default recording is needed.

## Operator contract

The voice service can opt in through `GET /v1/config` with `audioProfiles` equal to 1 and optional display names `transcriptionModel` and `speechModel`. Hosts without support continue on the original path. The public app never serves the operator's authenticated audio endpoint. See the voice bridge OpenAPI contract for request shapes. The call context includes an optional provider and revision per agent. A bridge cannot choose its own voice, endpoint or credential.

For a known speaker and agent the operator may call the optional private `/audio/prepare` before the end of speech. This opens the provider connection only. A pending connection is claimed once by the same organization, room, agent, microphone owner, provider and revision, or expires after 7.5 seconds. The regular request rechecks permissions and works without preparation.

The operator sends a single utterance, mono signed PCM16LE at 16 kHz for a live model or the reply text for synthesis. The gateway checks the live call and the participant, speaker, microphone and screen permissions as applicable. It opens an isolated stream for each turn. The operator consumes newline-delimited JSON containing base64 `pcm` blocks of 24 kHz PCM16LE, optional `caption` deltas and a final `done` or `error`. Discard partial turns and close the connection on interruption. Never replay a failed turn with a different provider. A selected model is a speaker. Only an explicit user request on the ordinary handoff path can start a task.

A human may request one still from a shared screen. On compatible room connections the optional follow control sets the participant's `callScreen` attribute to the current screen track ID. Honor it only on that speaker's current publication, once per spoken turn, and recheck consent before forwarding. A replacement track starts without consent. Each agent advertises the active provider through `callAudio` for the in-call notice. Neither this control nor the notes action starts a recording.

## Spoken room controls

Only a direct request from an active human microphone can change room controls. Before changing an agent's mute, exit or presentation flags, the operator calls `/control` with `check_agent` or, to start presenting the computer, `check_screen`. Both only authorize that request. A refusal, timeout, missing capability, changed speaker or disconnected agent cancels the operation. The app independently checks access for every viewer. Voice invitations use `invite` under the requesting speaker's own permissions. A room with recording disabled must never start it in response to speech.

## Ending and saving

Leaving returns directly to the exact conversation, including a secondary conversation. The conversation's existing notice offers redial and a shortcut to save available notes, including for short calls without a recap card. A participant with upload permission may save a personal Drive text file once the room ends. The same action is available from the transcript of an existing recap. A per-person receipt and an outbox job handle retries. The worker checks access again, waits for normal recap generation, and commits the file and receipt together. Short calls or failed recaps produce a clearly labeled transcript without a generated summary. Empty calls produce no file. The private file grants agents no access. Workspace administrators retain their normal access.

The settings, follow control and save action are web and desktop features, including narrow web layouts. Older native clients continue to use the existing join and leave contract. The additive migration leaves previous data intact. To return to the original behavior select Standard voice, restore agent defaults and remove unused keys. To roll back the application, drain pending saves and use the previous binary with the complete migration journal.

## Spoken requests in the conversation

The voice model talks. The call's current chat agent handles work using its usual tools, limits and approvals. Never require a caller to repeat an example sentence spoken by the model. Spoken instructions to check something, consult a teammate or send a message can reach `/handoff` from the private operator. Only a complete, direct microphone request from the person is eligible. Never promote a caption correction, echo, screen text or a model delegation event to a command. A group request must identify one unambiguous performing agent. A requested recipient can be someone else.

The app checks current microphone, presence, access to that agent and any attached screen grant before accepting the request. A successful return with a message ID acknowledges the request. It does not prove the message was sent, the recipient replied or the work finished. The ordinary agent reports the tool result in the originating conversation. An uncertain delivery is not retried automatically.

## Delivery on older voice services

A voice service can accept an answer into a queue and drop it when the agent is muted, interrupted or leaves. The default path stores the work result in the original conversation and sends its spoken part to the room. This covers work requested during a call. Ordinary live dialogue stays in the call.

A service may advertise `unsaidToChat: 1` in its authenticated configuration when it guarantees that an answer marked `unposted` reaches the call chat if playback falls short. Only then may a complete short answer use voice alone. Answers with files, approvals, links or changes still follow the chat rules. The service must list the workspace. Query its configuration outside the transaction that stores the result.

The separate `agentScreen: 1` flag enables the service's agent desktop tiles and screen controls. It does not grant any screen permissions. People sharing their own screen with an agent use the existing capture and consent flow.

## Agent speech speed

A compatible voice service may advertise `speechSpeed: 1` alongside `audioProfiles: 1`. With this capability, the call settings include a workspace default and an optional agent override. Speed is independent of the model and voice. The allowed factors are 0.9, 1, 1.1, 1.2, 1.3 and 1.5. Omission preserves an existing preference and null clears an agent override. Old installations start at 1. The same access, concurrency and idle-call rules protect edits to saved settings. The editor auditions an existing sample locally with pitch preservation. Changing speed alone never asks a provider for a new sample.

The voice context supplies the initial factor for each agent. An agent capable of a live change advertises `speechSpeed`, `savedSpeed` and a fresh `speedRevision` UUID in its room attributes. Only a person in the call may request a change. The bridge derives the person's identity and forwards the selected factor and observed revision to the operator. The operator checks the current room, speaker and revision again, changes just that speaker, and publishes a new revision. Clients display the confirmed attributes. There is no automatic retry. A new agent connection starts from the saved preference.

The service adjusts synthesized audio before publication so all listeners hear the same speed, including clients without controls. Human microphones, recording clocks, endpoint detection, chat models and the agent's style are unaffected. A missing capability or incomplete room attributes hide the corresponding controls.
