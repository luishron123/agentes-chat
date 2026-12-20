# Named conversations with one agent

Accepted for the web app and its desktop shell. A person's first conversation with an agent keeps its existing address and identity. A thread remains part of a conversation. Starting a conversation is a deliberate action by a person.

## Identity and delivery

Use a private DM channel for each extra conversation. The channel id is stable through renaming, archival and restoration. The existing person and agent key still opens the primary DM. The new key includes a per-create request id for idempotence. A per-pair lock serializes numbering. Never reinterpret a primary DM or infer a destination from the last screen used. Old clients continue to see one agent and its primary DM.

The new channel points to itself via `conversation_id`. The private rooms between agents working on its requests point to it too. Only the engine can select that scope. It resolves it from the asking run at each hop, including nested delegation. Completion, pending questions and follow-ups use the original run and thread. A helper's ordinary DM never receives a transcript of this work. Background work, follow-up lists, stop and steer operations check the originating room even if another turn presents an exact id. The person's general approvals page spans conversations. Automatic reminders and decision cards stay within the intended conversation. The agent’s pending approval list applies the same boundary before counting, sorting or showing cards. Ordinary conversations retain the upstream audience checks.

A board task made by a helper in an agents-only room defaults to the original private audience. Its own private task discussion has a separate scope, including for nested help, since a board item has its own readers and can outlive the DM. Its hand-off still reports to the asking run. The human board retains its normal access rules. The agent's general open-tasks prompt excludes private chat tasks.

Agents resolve attachments and original voice recordings within the same conversation boundary. Knowing the clip id or sharing a requester is insufficient to copy audio between two private chats. Public files and explicitly shared resources still require their existing access checks. Confidential threads keep their additional recording restrictions.

Protocol 114 is also in use by runners without named chats. A runner advertises `namedConversationFolders: true` in its hello. The hub holding the socket checks the current connection before sending any scoped operation, including one relayed from another replica. A reconnect must advertise support again. The primary conversation remains available on older computers.

A named DM requires the agent's current audience and permission to talk to agents, just like an explicit request in the primary DM. The run checks the plan separately. It can use the requester's eligible account or wait for a decision. Approving once does not grant access to the requester's messages or cover another conversation.

Only channels and primary DMs in the reader's ordinary directory show approval cards from one another (ADR 0172). A named conversation shows its own cards, including requests from its threads. The reader's inbox still lists every request they are allowed to see.

Each provider uses the existing channel and thread session keys. The machine also receives the scope for the agent's working directory. A runner that cannot honor it refuses the work. The root and helpers keep distinct folders. This separates task history and default working files. Agent configuration, accounts, general instructions, explicitly shared resources and permissions remain those of the same agent. This is not an OS sandbox. A user who grants broad access to a device also grants the agent access to the files on it.

## Reading and closing

Only the owner who can still reach the agent may list or read a named conversation. Ordinary DM listings exclude it. The list contains names, timestamps and counts. History is loaded for the chosen channel. The web route uses the existing private channel address, so copied links, notification destinations, the six most recent mounted conversations and drafts use the channel id directly.

For a quick return to an agent with multiple conversations the web client can hold its existing socket subscription for up to 15 seconds, for at most two inactive chats. This requires an acknowledged subscription and a successful page read. A change, disconnect, visibility change or expiry releases it and marks the lists stale. It never marks hidden content read. Other conversations retain the normal close and revalidation behavior.

Archived chats allow history reads. Trash requires a restore first. Neither accepts messages. Both state changes lock related rooms and refuse active jobs, calls, unresolved decisions and pending returns. The revision prevents a stale client from closing a restored conversation. Moving a conversation to trash is reversible. There is no time limit or scheduled purge. The web and desktop picker collapses the archive and trash by default. Searching shows matches in either section and hides the bulk deletion action. A separate menu beside each active conversation uses the same actions and revision checks as the picker.

## Emptying trash

Only an explicit, second confirmation empties a particular agent’s trash for the signed-in person. The request names the rooms and revisions shown in the dialog. The server locks and validates the entire selection before marking any room as deleted. Restoring even one of them, changing agents or losing access invalidates the selection. Later arrivals in the bin survive. The primary DM has no conversation id and cannot be included.

A scoped background job purges the transcript, thread data, transient attachments, voice and private helper rooms. A distinct job kind keeps older workers from running normal channel deletion on the board or Drive. Leave the membership and scope of a deleted chat intact for the access rules of stored Drive files and tasks that outlive it. Never detach them into workspace scope. The tombstone retains its id and creation key for audit, usage accounting and idempotence. It cannot be read, restored or used as an upload destination. Existing backups follow the installation’s retention policy.


## Operation

The migration is additive. Setting `AGENTES_CONVERSATIONS=0` stops new conversations and retains access to existing ones. After the first creation, keep a compatible reader on rollback. A pre-feature binary cannot reliably distinguish these rooms. Never drop the new fields or merge the extra messages into the primary DM.
