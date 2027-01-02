# Agent Backend Behavior

## Execution ownership

New local Sessions execute through Agent Runtime with an explicit configured Provider.
New chats prefer Codex when it is available. They can start with another available Agent
when Codex is missing or fails verification. Enabled Profile-local Claude Code, OpenCode, Antigravity and ACP instances
retain their own account, native history, models and configuration. A Session never
silently falls back to another Provider when its selected instance is unavailable. A
person can explicitly continue a started Session on another enabled Provider; its next
message hands over the conversation, as described in
[Changing Agent in a chat](agent-runtime-behavior.md#changing-agent-in-a-chat).
Core binds the product Session to its runtime root before execution starts. Native
history imports keep their durable native descriptor and do not open another execution
owner. Real native Codex and remote-host history remain available through their own
Gateway. See [Agent Runtime behavior](agent-runtime-behavior.md).

Observing Sessions does not start the separate native Codex account/catalog endpoint.
When Codex is unavailable, its account, models and native conversation features report that state.
Other Agents can run without the plugins from the Codex home. Customize shows that those plugins
require Codex. After verification succeeds, Codex becomes usable in the same app process.
Account actions, native catalogs, history searches and explicit remote operations acquire
it on demand. The local Codex account endpoint and Codex execution share the host login-shell
environment, including proxy and certificate settings. Explicit Profile and Provider configuration
keeps precedence. If shell recovery fails, Nodex starts Codex with the inherited desktop environment.
The isolated workspace routing companion uses the host's allowed network settings and its own
temporary credential store. Native account state follows the ready connection, and a failed account read
is retried every minute until the account is known, so the usage meter returns once the
account service is reachable again. A known account's usage is read every minute; a failed read
keeps the previous reading and marks it as not refreshed, and partial usage updates change only
the windows they name. Ordinary Session
creation and messaging always use the Session's Runtime binding.

The shared conversation surface provides rich prompts, streamed text and tool activity,
model selection, planning, Tasks, queues, cancellation and genuine information questions.
Selecting a model retains its exact Provider instance identity, even when instances
advertise the same model ID. Unsupported capabilities fail explicitly. Plan conveys
planning intent while retaining Profile content access. Each Provider instance declares the
permission modes it enforces; native permission requests follow
[Agent Permissions and Approvals](agent-permissions-behavior.md).

## Configuration and discovery

An Agent binding is the Agent Runtime's instance reference, with an open `driver` and
an exact `instanceId`. The default Codex instance uses `codex` for both fields.
Core stores the same reference for Threads and Automations. Agent settings and provider
snapshots supply the instance's display name and, for an ACP instance, its Registry
entry. An Agent whose driver is unavailable remains identifiable in history.

Instances are configured per Profile. Executables, native profile directories and
external endpoint credentials remain explicit inputs. Sensitive environment rows use
system secure storage and do not appear as plaintext in ordinary settings reads.
Changing configuration affects new connections; a live native connection retains its
captured identity and environment. An instance can be disabled without redirecting
its Sessions to another Provider.

Nodex loads and updates Provider instances independently. A configuration or preparation
failure leaves that instance unavailable with a reason and blocks new execution for it.
Other Providers remain usable. Correcting the configuration restores the instance under
its existing identity.

A Project supplies a default execution folder. Projectless Sessions retain their
captured folder. Managed worktrees and their setup environments remain physical
execution locations; they do not limit content access. Explicit Provider account
variables take precedence over workspace environment changes.

Discovery reads configured model metadata in the selected folder without creating a
chat or submitting a prompt. Attached native descriptors supply their saved instance
and execution directory. Renderer inputs cannot substitute either coordinate. Closing
the consumer cancels its query. Configuration, Project lifecycle or execution-location
changes discard stale discovery results. Cached inventories are bounded and Refresh
bypasses the cache.

Claude discovery uses an SDK metadata query with persistence, hooks, MCP and IDE
integration disabled, and releases its process after initialization. At most two
such queries run concurrently. Its cache includes account configuration and execution
folder and retains at most 64 entries. Native commands and filesystem skills remain
separate catalogs.

Claude's models follow the lineup the selected Claude Code reports for its account when it
initializes, so a model newer than the Nodex release is listed as soon as Claude Code offers
it. Nodex's bundled model descriptions supply names and choices; a model they do not describe
takes the choices of the newest described model in its family. Every model in the lineup offers
exactly the effort levels and Fast that Claude Code reports for it, because both depend on the
Claude Code version, account and platform. A family name such as `fable`, and the default when it
belongs to that family, resolve to the family's model in the lineup, so chats, subagents,
titles and model restrictions name the model Claude Code runs. Models outside the lineup stay
listed. A described model the installed Claude Code is too old for is withheld and named with
the version it needs. Until Claude Code first reports a lineup, the bundled descriptions alone
apply; the last lineup stays in effect until a later report replaces it. Nodex does not add Codex instruction files to Claude configuration.
The selected executable and any explicit PATH remain authoritative. For automatic discovery,
Nodex checks the Desktop PATH, recovered login-shell PATH and common installation directories.
Claude keeps the account and credential settings of the selected instance. Nodex's Agent SDK
and the selected Claude Code executable are updated independently. Claude Code receives Nodex's
tools when it starts, which needs Claude Code 2.1.326 or newer; an older selected executable shows
that it needs an update before a chat can start.

A newer release of the person's own Claude Code is offered where they meet its models: at the end
of the model menu, on the chat whose model needs it, and in the Agent's card in Settings → Agents.
The offer needs no knowledge of what a release contains, so it appears as soon as the release is
published; it names the described models the installed version is too old for. Nothing pops up, and
an installation that is current shows nothing. The latest release is the one on the channel that
installation follows, so one on the stable channel is never offered a release its updater would not
install.

**Update** runs the tool that installed Claude Code, in place, and every surface shows it running.
Agents on the same installation share one offer and one update. It has succeeded once Claude Code
reports a newer version; otherwise the updater's own reason is shown. When Nodex cannot tell what
installed Claude Code, it names the release and leaves updating to the person. A chat that is
running keeps its process and moves to the updated Claude Code at its next message, once its
background work is done. The Claude Code that Nodex installs is never offered an update: Nodex pins
its version and updates it with the app. Spaces do not offer updates for the Agents on their host.

OpenCode discovery selects the native HTTP metadata protocol for OpenCode 1.x or 2.x. It offers
models from connected providers and preserves exact provider/model identifiers,
including model IDs containing slashes. Native model variants and primary agents
supply the available controls. Discovery retains at most 32 shared connections with
bounded idle retention and sends no prompt. Local profiles isolate configuration,
authentication, history and cache. An external server uses only explicitly configured
server credentials and retains its own process lifecycle.

The default OpenCode instance is enabled for an unconfigured Profile. An explicitly
disabled instance stays disabled. OpenCode models start off, as
[Model policy](model-policy-behavior.md) describes; turn them on in setup or in the Agent's card in Settings → Agents,
or find one by searching the model menu. Availability and pricing
remain with the native provider.

OpenCode uses the same host search for its default executable, including the official
installation directory under the user's home. Setup reuses an existing host installation.
Installation starts only from an explicit user action and uses OpenCode's official installer in the operating-system
user environment. The model menu and Settings open a command preview; only Install
or Retry in that dialog starts the command. The executable remains available outside
Nodex; native account, configuration and history isolation still follow each instance's Profile.
Nodex owns installation progress and verifies the resulting executable before making
it available to discovery without a restart. Closing the installation dialog leaves
installation running; Cancel stops it. Download progress comes from the installer,
and failed commands retain their output for retry. Installation never replaces an
existing executable or changes a saved chat's runtime binding. An incompatible
installation offers the native upgrade command instead of reinstalling.
The model menu offers host setup only for enabled local profiles using the default
executable without an explicit `PATH`; custom executables and external servers keep
their configured launch rules.

ACP instances select an explicit Registry installation or local executable and arguments.
Configuration, authentication, model selection, native history and installation follow
[ACP Agent behavior](acp-agent-behavior.md), including Agents found already installed on the
computer. Credential profile, encrypted environment and proxy inheritance are explicit instance
choices. Passive catalog reads do not install or launch a probe;
connection discovery and execution use the same configured instance.

## Codex

On Apple silicon, the [Codex Component](components-behavior.md) provides the executable for
ChatGPT sign-in, OpenAI API-key sign-in and Codex models accessed with Nodex credits. An existing
sign-in or Codex Session requests the Component during startup. Other Profiles request it when
they choose Codex or gain access to Codex models with Nodex credits. The model picker and
**Settings → Agents → Codex** follow the installation and show where to turn Codex back on.

**Codex executable** accepts a command from the login shell's PATH or a full path.
Leave it empty to use Nodex's own Codex. Settings shows the detected version, warns
when it differs from the release tested with Nodex, and requires 0.141.0 or newer.
Changes apply after restarting Nodex. The chosen executable runs ordinary Codex chats
with the same home and account settings. Desktop Tools stay off in those chats.
Codex models accessed with Nodex credits continue to use Nodex's managed executable.

## Agent readiness

An enabled Agent whose first readiness check is still running carries `checkPending: true`.
Its placeholder has warning status and does not assert an installation. A catalog read can
return that row immediately with `waitForChecks: false` or after the standard read's 20-second
wait. The marker is absent once the check settles. Cached model choices can populate a pending
row. A previously served catalog can still supply settled rows while the Agent Runtime is
stopped. Active catalog observers receive updates as checks settle, retry or discover more
information.

Every provider snapshot reports whether its executable is installed. An installation source can
name a Component by ID, a driver-managed runtime by ID, or an executable supplied by the person.
When the declaration is absent, the Agent resolves its executable from the person's environment.
The install owner adds current facts such as download progress, retry status or a required version.

[Agent readiness](agent-runtime-behavior.md#agent-readiness-and-failures-around-the-composer)
uses the definition, the provider snapshot and the install owner's facts to describe one current
problem and one next step. The installer for each source retains its own lifecycle.

Codex checks its executable, local sign-in and account in that order within a shared 30-second
budget. A completed check preserves the version and sign-in state it established. A missing
executable and a confirmed sign-out have their own outcomes. An installed Agent can report an
`issue` with error status:

- `unresponsive` means the readiness check ran out of time waiting for an answer.
- `account-unavailable` means Codex found local credentials but its account request failed.
- `failed` means the readiness check otherwise failed, such as when Codex exited before answering.

Transient errors retry with backoff while the Agent Runtime runs. Saved catalogs may carry model
choices across a restart without reporting a transient error as current.

While the Agent Runtime runs, each enabled Agent is checked again five minutes after its last
check, as long as someone is at a Nodex window: one of its windows has the keyboard and the screen
is unlocked. With nobody there the check waits, and runs at once when they return. Any other check
starts the five minutes over. A scheduled check publishes once, with its models, skills and usage
already read, so rows never pass through a loading state nobody asked for. When it gets no answer
the Agent keeps its ready state and is asked again within 30 seconds, and only a second miss is
reported. Scheduled checks never start a stopped Agent Runtime or keep one running; its Agents are
checked when it next starts.

An account's plan decides which models Codex offers, and the plan can change in a browser. The
usage service names the plan the account has now; the local sign-in repeats the plan it was issued
under, which can be days old. Codex's account and its catalog row take the plan from the usage
service, and keep the last one it named for the same account until it answers again. Coming back
to a Nodex window reads Codex usage again unless that happened within the last ten seconds. When
the plan it names differs from the one the saved catalog was read under, Nodex reads Codex's
models again without being asked, starting the Agent Runtime when it is stopped. That includes a
plan bought while Nodex was closed. If Codex cannot be reached, or still answers for the old plan,
Nodex asks again after 30 seconds and up to four more times, waiting twice as long each time.
Hiding the Codex usage meter pauses these usage reads, so the next check of Codex finds the new
models instead.

Codex can publish account readiness before its model, skills and usage reads finish. The initial
catalog uses known model choices where available. `modelsProvisional: true` identifies the
fallback inventory until Codex returns a usable model catalog. With no model choices yet, the
account result is published as a warning while models load. Observers see that row at once. A
standard catalog read with no known choices waits for the current model reads, including after
sign-in. A first message or conversation import can then use the Agent's model choices. An
unavailable model list keeps known choices, a failed skills read leaves skills empty, and a
usage failure preserves the account result. Catalog and usage updates leave the Agent's checked
identity intact. Checking an Agent again, on request or on schedule, keeps its confirmed row up
until the whole answer is in, as long as its account, version and settings are the same.

## API keys

A person can connect a model provider with their own API key: DeepSeek, Kimi, GLM and MiniMax, or
any other endpoint, such as a team gateway. Providers with a China and an international service
offer both; the form starts on the one matching the app's language. Each connection is a
Profile-local Agent instance that Nodex declares itself, with its own configuration, account and
history. Its models are listed under the connection's name and default on like any provider's.

A preset connection carries its provider's logo. A custom endpoint has none, so each gets one of 16
icons that no other connection has, in a color none has while there is one; a Profile keeps at most
16 connections, so Nodex never repeats an icon. The person can choose another beside the
connection's name in Settings, including one already in use, which the choices dim and name. The
icon stands for the connection wherever Nodex shows its Agent: Settings, chats, subagents, the
Inbox and the model menu. It stays through renaming, a new key and turning the connection off, and
changing it leaves running work and checked models alone. The key icon stands for API keys
themselves, and for a chat whose connection is not on this computer, such as a removed one.

Nodex shows the name a provider gives a model. For a model listed by ID alone it reads the ID: the
maker, when the ID names one Nodex knows, and a name without the gateway's route, prefixes and
snapshot dates, so `us.anthropic.claude-opus-5-6-v1:0` reads `Opus 5.6`. An ID that names no known
maker stays exactly as it is. The provider always receives the original ID. Names are read when
they are shown, and usage statistics and share cards name models the same way.

One custom endpoint can serve models from many makers, so in the model menu and the slash menu its
rows begin with the maker's logo and end with the connection's icon and name. A model whose maker
is unknown begins with the connection's icon and ends with its name alone. When two of a
connection's models read the same, each also shows its ID, and the narrow model menu keeps only the
connection's icon there to make room for it. The ID is always in the row's tooltip, and searching
by it finds the model. The maker's logo appears only in these two menus; everywhere else the
connection's icon says what runs the chat.

A connection runs on Nodex's built-in Codex or Claude Code, chosen under **Runs on** when it is
connected; Codex is the default. The choice fixes the API the provider is spoken to in: Codex uses
the provider's OpenAI Responses API and Claude Code its Anthropic Messages API, so a custom endpoint
must serve the one its Agent speaks. The choice never changes afterwards, because each Agent keeps
its own native history; running a key on the other Agent is a second connection. Connections saved
before the choice existed run on Claude Code.

A Codex connection runs the Codex that Nodex manages, isolated in the connection's own home and
pointed at the provider. Nodex describes each of the connection's models to Codex: its context
window, its reasoning effort names, the provider's default effort and whether it reads images, as
the provider lists them or as Nodex knows them, so Codex never runs a provider model on another
model's settings. Services name these fields differently in their model lists, and Nodex reads the
names the common ones use; a model whose list says nothing runs on Codex's fallback window and reads
text only. The connection's models get every tool Codex offers, Nodex's included, even from a
service that knows only plain function tools: Codex groups many of its tools, such services drop the
groups without an error, and Nodex declares each tool to the provider as a function of its own.
Services refuse a request with more than 128 functions, so Nodex's and Codex's own tools come first,
and the MCP servers and plugins that no longer fit keep Codex's grouped form, which only some
services read. Codex's own quick work runs on the connection's lightest model, and features that
need OpenAI's service are off. On Apple silicon, enabling a Codex connection requests the Codex
Component; a Claude Code connection, or access to Claude models with Nodex credits, requests the
Claude Code Component in the background. A connection becomes ready when its Agent finishes
installing. If the Component is off, the connection points to **Settings → General → Components**. A
Claude Code connection points Claude Code's own model names, which it uses for subagents and quick
work, at the connection's first model, and at its lightest one for quick work. Regular Claude
connections use the person's own executable. API-key connections use their own provider credentials
and configuration for conversations, checks and quick work. They inherit operating-system and
toolchain environment variables from the execution host.

Connecting sends one model-list request with the key in the Agent's API: the provider's
OpenAI-compatible list for Codex, falling back to the provider's documented list; the
Anthropic-compatible list for Claude Code, falling back to the provider's own. A refused key, an
unreachable endpoint and an endpoint that lists no models fail with their own message, and nothing
is saved. The listed chat models become the connection's models, the provider's known ones first; a
provider that lists nothing usable offers its known models, and a custom endpoint that lists none
takes the model IDs the person types. `Check again` reads the list again with the saved key.
Editing a custom endpoint's models keeps what Nodex knows of each one that stays. An ID new to the
connection is looked up in the provider's list, including models the connection leaves out, and is
saved as typed when the provider doesn't list it or can't be reached.

A Codex connection's models can search the web where the provider itself runs the Responses API's
web search. Nodex finds out by having a model search once, because a service can accept the request
and drop the tool without an error; only a completed search turns it on. The answer belongs to that
model alone: a gateway can route its models to different services, and one that does not know the
tool can refuse the whole request. The provider may bill a search, so Nodex asks in the background
and only about models the person uses: the one new chats start on, when the connection is added or
turned on and when Nodex starts, and any other when a chat first runs on it. Search then works from
the chat's next turn. A model that did not search, refused the tool or gave no clear answer runs
without web search, and searches another model made earlier in the chat are left out of what it
receives. Nodex keeps a clear answer, and without one asks a model at most three times while it
runs. `Check again` asks again about the models that have an answer, which stands until a new one
replaces it; a new key starts over, since it can reach another service. Background work such as
naming a chat searches only when its task calls for it.

Where the provider reports it, Nodex reads what is left on the account behind the key with the
saved key: the prepaid balance for DeepSeek and Kimi, and the five-hour and weekly windows of a
MiniMax plan key. GLM and custom endpoints report nothing. A connection that reports usage shows it
beside its name in Settings, on its own rail meter and in the Inbox's plan, as
[Workbench Shell](workbench-shell.md) describes. Nodex reads it when Nodex starts and when the
connection changes, after work on the connection, when its meter's card opens, no more than once a
minute, and every 15 minutes otherwise. A failed read keeps the previous reading and marks it as not
refreshed.

The key is stored only encrypted, with a key the system keychain protects, and is never returned to
a window; Settings shows its last four characters. Replacing a key checks the new one first, and a
refused key leaves the old one in place. Turning a connection off removes its instance from new work
without forgetting it; removing it also removes its key. A custom endpoint must use `https://`, or
`http://` to this computer, and cannot carry credentials in its URL. Claude Code adds `/v1` to every
request, so a Claude Code connection reads a custom endpoint ending in `/v1` as the URL before it.
Requests already sent to a
provider are billed by that provider.

## Existing connected native history

Existing native connections bind their exact native Session and history Profile to a Nodex
Session. New Codex and Claude imports create independent executable Runtime copies, as specified in
[Native Conversation Import Behavior](native-conversation-connection-behavior.md). Reading an
existing connected Claude or OpenCode conversation is a
passive, paged observation. It does not acquire a product execution owner, submit a
prompt, create a native conversation, or subscribe to an obsolete execution stack.

Native pages use their real cursor. Claude pages may extend to the owning user prompt
so that continuations remain attached to that prompt. OpenCode pages resolve missing
assistant parents through the exact native Session, with bounded concurrency. Foreign
Session records, changed native descriptors and stale Profile or execution-folder
results are rejected. Native parent identity determines reply placement; timestamps
and proximity cannot reassign a response.

Native history queries request at most 50 messages. Claude reads physical records incrementally in 64 KiB chunks and stops at the requested
prompt boundary, with at most 32 MiB of raw records and 2,048 entries per page, then lets the native SDK project those original
records. Its cursor binds the physical file and exact byte boundary. Replacing or
truncating that file invalidates the cursor; appending preserves earlier windows.
History replies stay within 1 MiB and text previews within 8 KiB. Images remain descriptors and are materialized on
explicit reads from the exact Session and message. Larger tool output is read on
request with its own byte budget and a truncation marker. A page that cannot fit the
record or reply budget fails explicitly. Closing the last history reader releases
resident bodies; native transcripts remain owned by the Provider. Inspection reports
the saved Provider binding, native Session, native home and execution folder without
inventing live process diagnostics.

An existing connected native Session without a Runtime execution reference opens the shared
transcript as a passive history scene. It has no Composer or execution controls.
Readers of the same Session share one cold page; older pages preserve resident Turn
identities and the visible reading position. Approaching the unloaded boundary loads
another bounded page automatically. Browsing can continue through the full native
history without a cumulative resident-content cutoff. A failed page offers a retry at
its gap and leaves the loaded transcript readable. Closing the last reader clears
resident bodies and invalidates outstanding reads, including if another reader opens
the same Session before the old read settles. Starting another conversation uses an explicit new Session
and person activation without an automatic-work capacity wait.

## Native intake

Raw native message intake retains at most 512 messages with an 8 MiB byte budget for
ordinary ACP/native events, or 32 MiB for Codex, SDK and SSE envelopes that can echo a multi-image
prompt.
Canonical event subscribers allow 1,024 events within the same byte budget because
one native frame can produce several canonical updates. Outbound prompt intake and
SDK user/replay envelopes allow 32 MiB to preserve the supported 20 MiB image attachment
budget after base64 encoding.
Owned NDJSON transports bound unfinished frames before JSON decoding; deferred wake
and replay buffers use their corresponding message limits. Producers never accumulate
waiting offers behind a slow consumer. A Codex reply over its frame limit fails only the request it
answers, so a paged read can ask for less, and its connection stays usable. Any other overflow
fails outstanding work, discards the incomplete buffered stream and retires that native connection. Stop and connection teardown use independent control
paths; a later prompt resumes through a fresh native incarnation. A normal connection
end preserves its already admitted event prefix. Persisted conversation history is
unaffected by these in-memory limits.

## Application tools and lifecycle

Application tools operate across Projects, Sessions, Pages and Library resources in
the authenticated Profile. Parent, child and background Agents use the same access
model. Every call verifies its captured Session, native incarnation, Profile, Store
and live connection. Codex, Claude and OpenCode calls retain the original Run when
native transport proves it. Standard ACP calls carry their real Session with an
unknown Run left null. Model-authored metadata and later foreground work cannot
supply a missing source identity.

Agents receive compact tool declarations: schemas leave out null alternatives, nested
unions, text fallbacks and validation-only bounds that guide no model, while each call
is still validated against the full contract. A tool is listed only to callers that can
use it, and the size of the listing is a committed budget.

Ordinary Turn settlement preserves live background tools. Cancellation, native
connection retirement, replacement and Session deletion invalidate old callbacks.
Source-less native execution retires its connection and credential before the next
prompt. Stable command identities and durable receipts prevent normal retries from
creating another Session or starting the same task twice. Actual information questions
remain interactive and retain their exact response capability.

## Model preferences and task details

Claude Effort, Off, Speed and Context retain the user's requested preferences across
model changes in drafts and live conversations. The selected model receives supported
native values; an unavailable preference uses the nearest supported effort, thinking
left on, Standard speed or default Context while keeping the original request. Only
an explicit user choice changes that request. Native defaults and policy determine
the effective values. Off appears only when the model can disable thinking; selecting
a regular effort reenables thinking. Context is shown only for distinct supported
choices. Requested values do not pretend to be applied native state.

Read-only task details retain the opening view and parent Thread context when their
trigger unmounts or the selected task changes. They remain observations and do not
acquire a product Session attachment or execution controls.

## Thinking

Claude Code returns summarized thinking. Each thinking block is one Thought that streams
in place and keeps the position it started at among the Run's work; ACP thought segments
and OpenCode reasoning parts are Thoughts the same way. Claude 5.1 and later may write
the note that precedes a tool call as a second thinking block: only the second of two
consecutive thinking blocks directly before a tool call becomes that note, while a lone
thinking block before a tool call stays a Thought. Every Agent's Thoughts share the
presentation in [Thoughts](codex-thread-transcript-behavior.md#thoughts).

## Work and reply

A settled Turn's reply is its trailing Agent messages: every message after the Turn's
last tool call, Thought, compaction or user message. Plans and notices between them
do not end the reply, and a compaction summary is shown as the compaction, never as a
message. Every earlier Agent message is commentary on the work. While a
Turn runs, all of its Agent messages are commentary, because no Agent marks which text
ends the Turn before it settles. A settled Turn lasts from its prompt to its
settlement. With this, a finished Turn of any Agent shows its prompt, its work folded
under `Worked for <duration>` and its reply, as described in
[Collapse and Search](codex-thread-transcript-behavior.md#collapse-and-search).

Reply phases update together with the Turn's completion state and remain consistent
when history or individual messages load. Claude text, Thoughts and tools retain their
content-block order in both streamed snapshots and complete assistant messages.

## Scheduled work

Scheduled work starts automatic work-tree episodes through Agent Runtime admission, due leases, durable
inboxes and controls. Workspaces are bound before launch. Failed preparation cleans up
unowned allocations; committed execution locations remain attached through uncertain
readback. No automation or imported-history path can create a second local execution
owner. See [Automations behavior](automations-behavior.md),
[Configuration](../CONFIGURATION.md) and [Security](../SECURITY.md).

## Adding a built-in Agent

Register the driver with Agent Runtime and publish what it actually knows in provider
snapshots: its execution capabilities, where its executable comes from, readiness, account,
model inventory and usage. Add an Agent definition in `src/shared/agents` and place it in
registry order with its label, mark, Settings anchor and product capabilities. Declare its
sign-in style, any model discovery or choice requirement, and its first-run placement if
setup should offer it. An absent product capability stays off.

For a built-in Agent configured by profiles, give the definition its ordered fields, message
descriptors, defaults, executable and environment policies, and summary and search copy.
The shared profile store, settings IPC and form use the same definition. Register a Main
provider builder to translate the profile and its resolved settings into the driver's
Runtime configuration. Use the renderer's named slots when the Agent needs an account
row, executable status, shared runtime controls or a bespoke editor. Add any custom field
validation alongside its descriptor.

The composer, model picker and first-run presentation consume the same readiness problem and
next step. Add an adapter at the installation owner if the Agent introduces a new installer.
Keep native protocol, launch and account commands with their owners. If the Agent reports
subscription usage, its snapshot supplies the account and windows; the definition can supply
a usage-meter preference and account presentation details.

The same Core binding and Store schema admit the new driver and its instances.
