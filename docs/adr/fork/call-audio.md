# Call audio settings and private notes

Accepted for the fork. Extends ADRs 0100, 0297 and 0298 on self-hosted servers. The settings are a built-in module because the call lifecycle, credential vault and stream cancellation are privileged operations. Declarative extensions remain unable to access microphones or credentials.

## Choices

An administrator opens **Settings → Voice**. The normal voice message panel continues to govern transcription of chat attachments. When the operator advertises audio profiles, Calls configures the workspace and By agent overrides a single agent the administrator manages. Returning to the default clears the overrides. A person's chat model, instructions and task tools stay with that agent.

| Selection | Answer | Audio and pictures |
| --- | --- | --- |
| Standard voice | Existing call reply model | The operator transcribes speech and reads the reply. The reply model receives text and any requested still. |
| Gemini Live 1 or GPT-Realtime 2.1 | A dedicated audio model for that turn | The selected provider receives the speaker's audio, instructions, limited context and any authorized still. It returns speech and usually a transcript. |
| GPT-Live 1.2 | OpenAI Live with client delegation | An authorized private, one-person DM can use duplex speech. In a group, the selected agent receives the assigned text. Live video needs a separate grant for the current camera or screen. |
| ElevenLabs v4 Turbo | Existing call reply model | ElevenLabs receives only the agent's answer text for synthesis. Choose a voice ID manually or request the first 100 voices on the account. |

The presence of a key alone enables no paid requests. The administrator must choose the model and apply it. Loading voice names is an explicit metadata request. Saving a key checks its shape locally. Actual access to models and voices depends on the provider account. Audio requests use the workspace's own key and fixed provider endpoints. Usage estimates use reported modalities and list prices, or character counts for speech synthesis. An interrupted turn can end before a usage report arrives. The provider invoice is authoritative.

The gateway seals settings per workspace and revision under its existing key wrapper. Reads return names, selections and configuration flags. A compare-and-swap prevents stale tabs from overwriting changes. An active call blocks routing changes. Removing a key invalidates that provider and aborts its outstanding audio streams on the serving process. Replacing a key also requires selecting the provider again. Keep the active wrapping key and migration journal when restoring a server.

Only people can authorize these changes, request a voice library or save personal notes. None is a tool for an agent. A workspace reset preserves the sealed credentials and the workspace default along with the other AI accounts. It erases the calls, their saved files and receipts. Deleted agents disappear from voice settings, and the next edit drops their preferences.

## Hearing and trying voices

In the call settings or an agent override, an administrator can play a short, fixed example in a configured voice before saving. The first request uses the selected provider's credit, even if playback stops early. The app marks replays served from memory. Changing the voice stops playback and closing the editor or changing the settings revision discards the samples. There is no microphone, conversation or custom text in a preview. The API requires an explicit request, limits frequency, checks the saved credential revision and does not store the result.

Desktop and web calls request voice isolation, single-channel capture with echo cancellation and noise suppression. The input device may decline these preferences. Automatic gain is disabled to avoid raising background noise during pauses. The operator decides when an utterance ends and can wait longer for incomplete sentences. A noise spike alone should never stop the speaking agent. A correction can interrupt a reply. Keep only a short approximate excerpt of the audible portion in the current room's working context, excluding queued speech. Never file a completed transcript for an interrupted answer. Recreate recent dialogue as bounded text history per turn. Live 1 uses quoted setup context, Realtime uses separate conversation items. A second person's aside should not cut off an answer or authorize sending that person's audio to every agent.

## Room compatibility

Upstream 0.1.32 uses the forwarding unit exclusively. A self-hosted speaker service can still issue room joins. Keep the two media clients behind the same interface and use the transport selected by the service for that call. Both honor the same device and microphone preferences. The voice panel controls this device. Agent playback speed still belongs to a particular participant and connection. Closing a call preserves the device preferences and clears the room controls. No new public endpoint or default recording is needed.

## Operator contract

The voice service can opt in through `GET /v1/config` with `audioProfiles` equal to 1 and optional display names `transcriptionModel` and `speechModel`. Hosts without support continue on the original path. The public app never serves the operator's authenticated audio endpoint. See the voice bridge OpenAPI contract for request shapes. The call context includes an optional provider and revision per agent. A bridge cannot choose its own voice, endpoint or credential.

For a known speaker and agent the operator may call the optional private `/audio/prepare` before the end of speech. This opens the provider connection only. A pending connection is claimed once by the same organization, room, agent, microphone owner, provider and revision, or expires after 7.5 seconds. The regular request rechecks permissions and works without preparation.

The operator sends a single utterance, mono signed PCM16LE at 16 kHz for a live model or the reply text for synthesis. The gateway checks the live call and the participant, speaker, microphone and screen permissions as applicable. It opens an isolated stream for each turn. The operator consumes newline-delimited JSON containing base64 `pcm` blocks of 24 kHz PCM16LE, optional `caption` deltas and a final `done` or `error`. Discard partial turns and close the connection on interruption. Never replay a failed turn with a different provider. A selected model is a speaker. Only an explicit user request on the ordinary handoff path can start a task.

A human may request one still from a shared screen. On compatible room connections the optional follow control sets the participant's `callScreen` attribute to the current screen track ID. Honor it only on that speaker's current publication, once per spoken turn, and recheck consent before forwarding. A replacement track starts without consent. Each agent advertises the active provider through `callAudio` for the in-call notice. Neither this control nor the notes action starts a recording.

## Optional Live sessions

A compatible operator advertises `liveSessions: 1` and `audioProfiles: 1`. The workspace administrator must select **GPT-Live 1.2** under Calls or By agent. It shares the OpenAI key with GPT-Realtime. Removing that key disables both and revokes both kinds of stream. Existing installations keep their voice choices. The stored default is patient timing and 15 minutes per agent per call. The voice menu offers Bossa, Tempo and Marin. Response timing controls the model's willingness to speak through pauses. The speaking speed is a separate request to this model and is approximate.

The authenticated operator posts a WebRTC offer to `/audio/live` only after a speaker is detected. The gateway removes host addresses, checks the active call and opens a non-stored OpenAI session using the selected credentials. It retains the provider session ID and closes it on disconnect. Only the private operator receives the answer. An open response carries fresh screen and camera flags at three-second intervals. Stop media immediately on loss of consent, membership, microphone, lease or the session limit. Only a two-member DM may use the open microphone path. A further participant ends that path.

Users may allow a single published track via their own `callLiveVideo` attribute. Use the exact current publication ID, never just the track type. A screen share, a camera toggle and `callScreen` grant no such permission. Neither system audio nor another participant's camera should ever enter this track. Do not log the offer, answer, microphone, keys or model instructions. The user-facing transcript and notes retain the ordinary meeting access rules.

A room has one agent speaking at a time, including older voice modes. A general greeting or a close second score can select at most one speaker. An explicit pair, relay or round can select several in order. The operator queues a second person's request, waits for speech to finish and cancels stale work when the originating microphone goes away. For Live in a group, transcribe locally, choose the addressee, then use the assigned text with silent audio. Model delegation events convey no authority. A task must go through the existing speaker-verified handoff with an explicit spoken request.

Each Live connection has a 15-second initialization minimum credited against active use. The operator sums connections for each agent within the room, including reconnects. It sends an idempotent speech usage event after close. A connection lost before confirmation can only be estimated. Previews use a short, fixed phrase over WebSocket with their own usage report. See the [provider's timing and cost guide](https://developers.openai.com/api/docs/guides/voice-latency-cost?api=live). Chat and delegated task model charges are independent.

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

## Optional Portuguese caption verification

A compatible private operator advertises `captionCheck: 1`. With a GPT-Realtime 2.1 voice the administrator can opt in for the workspace or override it for one agent. Omitting the option preserves existing clients. Switching away or replacing the OpenAI key clears the corresponding opt-in. Live 1.2 uses its own input events. Standard, Gemini and ElevenLabs do not gain an OpenAI microphone path.

Only the first selected, opted-in Realtime voice may check a short uncertain microphone turn, in the same authenticated audio request. The gateway resolves the saved choice and key again, limits the check to five seconds of mono PCM, and sends a WAV and a fixed Portuguese language hint to [GPT-Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe). It never sends screen images, chat, a person's name as metadata, or instructions from the caller to transcription. The optional check runs alongside the reply with no retry. A completed check is counted separately from voice usage at the listed per-minute price.

A `heard` event belongs only to that human utterance. It cannot choose an agent, authorize an action, start a task, change sharing, or be played as the assistant's reply. Unavailable, late, malformed and conflicting suggestions leave the local caption in place. The journal gets one final line even after an interruption. No audio is retained by the adapter.
