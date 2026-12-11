# ACP Agent behavior

ACP instances connect user-selected Agents to Nodex conversations. Each named instance owns a
stable configuration identity and a particular native environment. The same Agent can have several
instances. Nodex generates routing IDs that start with an ASCII letter and contain up to 64 ASCII
letters, digits, hyphens or underscores. Registry, login and installation state do not replace an
instance's identity or the product Session.

## Configuration and installation

An instance selects either a Registry Agent or a local executable with individual arguments.
ACP connects only Agents Nodex does not build in. The Registry also lists Codex, Claude Code,
Antigravity and OpenCode; their entries read **Built in** and open that Agent's own settings, and
an instance cannot take a built-in Agent's identity. An instance saved with one before is replaced
by the built-in Agent: one that ran agy with this computer's sign-in becomes the Antigravity
profile that uses agy on this computer, unless a profile already does. Its chats keep their
history and continue on the built-in Agent once its model is chosen.
The logical Agent and known native storage/authentication roots are fixed once saved; use a new
instance for another native profile. Names, installation versions, executable location, models and
authentication tokens remain editable without changing identity.
Arguments are passed as values without shell interpolation. Registry selection supports the
available binary, npm and uv distributions; a concrete receipt pins an installed version and target.
An executable override does not implicitly add startup arguments. Local sources support Agent-specific
startup options such as an externally selected model.

The Profile stores configuration and encrypted environment references in Main. Secret reads are
masked, edits preserve unchanged secrets, and removal releases owned secret references. Runtime
holds launch configuration in memory. Explicit environment, credential-home and proxy choices
determine inheritance; native software may additionally choose its own configuration roots.

Searching and reading installation state are passive. Installing, updating, connecting, logging in
and uninstalling require their corresponding explicit actions. Installation has bounded diagnostics,
progress, cancellation and retry; duplicate operation IDs do not repeat the work. Private staging is
published atomically only when ready. Failed or interrupted staging cannot become an installed receipt.
Available installations continue working when the catalog is offline. Uninstall never removes local
executables or an installation used by admitted work.
An active installation, a saved configuration reference or a preparation reservation blocks uninstall
with a busy result. Preparation reserves the completed installation briefly until configuration takes
ownership; an unclaimed reservation expires so it does not prevent later cleanup.

Updates select a new installation without changing an instance's identity. Active and queued work
retain captured launch configuration; a queue its person has paused holds none and runs with the
configuration current when it resumes. Disabling or removing an instance immediately blocks new
work across direct submission, queue append, delegation and Automation. Existing admitted work
continues with its captured configuration unless cancelled. Pending ordinary edits apply after the
instance is idle; an unavailable instance never silently falls back to another Agent.
Current configuration status can be queried without starting an idle Runtime or probing an Agent.
Pending state ends when the saved configuration is applied; a failed refresh is not reported as applied.

## Authentication and connection

Supported flows include Agent-managed login, interactive terminal login, URL information requests,
explicit environment credentials and rechecking after login with an external CLI. A successful
terminal exit triggers a new authentication check; it does not itself establish authentication.
The Agent owns its native credential files. Environment secrets submitted to Nodex use the Profile's
encrypted secret store and are never copied into Runtime settings or installation receipts.
The configured Agent environment applies to conversations, connection checks, sign-in and session
management. When host environment inheritance is disabled, all of these launches use the instance
and distribution settings without inheriting environment variables from the Runtime process.

Account requests share Nodex’s Agent authentication path. Main resolves the saved instance and
assigns the initiating window as its owner. Operations bind their instance, owner, configuration
and Runtime lifetime. Closing an authentication
flow cancels its interaction and owned terminal. Closing an installation observer allows installation
to continue. Main observes completion independently of the originating window and refreshes connected
catalog consumers after successful installation, connection or authentication. Expired, cancelled and
superseded answers cannot complete another flow. Credential coordination is separate from native
history identity. Each instance claims its canonical home and supported potential credential roots;
intersecting claims within the same source coordinate login, logout and model-service writes with
active work. Logical labels and unrelated toolchain or cache directories cannot remove those claims.
Independent isolated homes with no shared credential roots can authenticate concurrently.

Installation, connection and authentication status include the owning Runtime generation, the captured applied
provider-policy revision (null for directory-level installation), a monotonically increasing operation
revision, and whether cancellation is available. Progress and terminal transitions advance the
operation revision; reading or retrying the same operation does not. Configuration revisions are
local to a Runtime generation, and later configuration changes never rewrite an existing operation.

Explicit connection can create a temporary native session to discover the Agent's capabilities,
commands, models and configuration. It creates no Nodex Session or Run and sends no prompt. Search,
passive inspection, cached catalog reads and stored-history browsing do not perform this probe.
Installation readiness and sign-in are separate from discovery. The instance reports discovery as
unknown, ready or failed; unknown discovery offers no inferred models. Verified models, commands,
native capabilities and failed authentication survive an idle Runtime restart. Effective executable,
launch arguments, native profile or environment changes invalidate that state without starting an
Agent. An Agent without a model API offers its startup Default only after a real session confirms
that capability. Saved metadata excludes login URLs and masks echoed environment secrets.

## WorkBuddy

The built-in WorkBuddy Agent supports one China connection and one international connection in Settings → Agents →
WorkBuddy. Both can be active. Each has an isolated CodeBuddy CLI sign-in, model catalog and spending choices. Chats retain their instance
and exact native model ID across restarts. Account, model picker and usage meter share the
WorkBuddy mark. The account and meter show the credits remaining across the account’s credit
packages. A reported zero is a balance. A failed refresh retains the last reading when the
account matches. **View usage** opens the connected site’s usage page. When the site withholds its balance, Settings shows it as unavailable and still offers models with a verified quote.
During the December 1–14, 2026 DeepSeek V4.1 Flash offer, choosing the international site shows the announcement. Its visibility follows the device’s local date, including while setup stays open. Model availability and spending still follow the account’s current quote.
See [Model policy](model-policy-behavior.md) for model rates and spending choices.

## Models and execution

The client negotiates stable ACP v1 and the pinned v2 schema. Wire shape participates in generation
selection because numeric version alone can be misleading, and session setup responses are read in
the negotiated generation's shape. Methods are gated by actual capabilities. File and terminal
callbacks use v1's transport and are never advertised over v2. Nodex's tools reach every Agent as
stdio MCP servers, also when an Agent offers ACP's own MCP transport: that transport carries only
stateless MCP requests, which Nodex's tool endpoint does not serve. An Agent that fixes its tools
for a whole turn and cannot run tools it has not loaded receives Nodex's core tools with
`tool_search` and `tool_call`; other Agents receive the complete list. Any Nodex tool stays callable
by name either way.

The model menu preserves exact native IDs. Model config options take priority; legacy session models
use the native model method when config options are absent. Literal auto/default IDs are ordinary
advertised models. Explicit custom IDs are submitted for Agent validation. A rejected or unavailable
selection cannot become an apparently successful switch or send the task with a different model.
Agents without a model API use their configured startup model and cannot promise a live switch.
Their catalog exposes only the startup selection; an explicit unsupported model fails before a prompt.

Boolean, select and grouped configuration choices, modes and live command updates use the existing
Composer. Commands a v2 session lists in its setup response appear at once, and each later update
replaces them; skill entries are not offered as commands. Empty protocol values remain selectable
through reversible presentation keys. Model changes and partial configuration failures preserve the
actual applied state. Run admission captures its own model selection, so editing the current
Composer cannot rewrite queued work.

Conversation events retain text, thought, tools, plans, files, usage, supported images and native
extensions through the existing normalized Runtime history. ACP v2 Agents can update context
occupancy, window size, and cost independently. An omitted field keeps its previous value, and an
explicit null clears it. Completed image reads keep an owned copy or name the unavailable source.
Identified MCP calls keep typed results and any supported, bounded result images on the original
tool step. ACP Agents offer Ask for approval and Full access. Native permission requests and client
terminals follow the chat's mode. Questions that need user information remain interactive. Dedicated
compatibility adapters require evidence of their native capability and never infer it solely from
an executable basename.

Claude ACP follows native working and idle state only after actual v2 wire negotiation. A finished
foreground Run can retain live native child work, including nested children, and later status or
output keeps its original lineage. Reusing a native child session keeps that child Thread and
creates the appropriate subsequent Run. Pending information questions block false idle completion.
Ordinary ACP Agents without those native events do not acquire invented child relationships.

Cancellation retires the affected native source and its interactions, including owned background
work. Late output cannot revive a cancelled source. Protocol corruption, process loss and bounded
intake failures have explicit failure and cleanup behavior. Reconnection never resubmits an old
prompt to manufacture successful recovery. An ACP Agent without utility generation receives no separate title request.
Automatic titles can use another available [writing model](agent-runtime-behavior.md#session-execution-references).

## Native history and model services

Native history lists use the Agent's pagination and workspace context. Native session identifiers retain
their exact values through import, restoration and deletion within the shared 1024-character limit. Opaque cursor bytes remain
unchanged; oversized pages and cursors fail explicitly. Each bounded traversal belongs to the selected
instance, execution directory and configuration, and rejects unknown cursors and pagination cycles.
Import first admits and binds
a Core product Session, then materializes a Runtime Thread with an idempotent native mapping and
without a prompt. The mapping includes a non-secret source fingerprint, so the same native ID in
another storage or account scope cannot reconnect to the old chat. Renaming or upgrading an instance
does not invalidate an unchanged native source. The imported provider Thread remains `not_loaded`
until the Agent restores it. Its native import metadata retains the verified load and resume
capabilities, so an empty transcript can explain whether earlier messages load when continuing or
whether only the Agent's context can resume. Reading or reopening the chat does not load it.
The first successful restoration saves replayed messages as ancestry, atomically with leaving
`not_loaded`. These messages retain stable identities across retries and restarts, do not create Runs,
and are not sent back as prompts.

Restoration uses advertised v1 load, v1 resume or v2 resume/replay. A resume-only Agent can continue
its context without supplying earlier transcript replay; Nodex saves its subsequent history from
that point. Stored Nodex history remains passive and paged. Missing native sessions fail restoration
and retain the captured native identity and saved Nodex history. The current Run fails without a
replacement native session or portable prompt replay; starting a separate conversation is an explicit
user action. This applies both when opening a saved session and when continuing after cancellation.
Unavailable restoration capabilities and recognized missing-history errors stop after one restoration
attempt with `native_session_unrecoverable` and `retryable: false`, so recovery can offer a new chat.
The public failure message does not expose internal session identifiers. Unknown startup failures
retain bounded retries and their normal recovery semantics.
Fork, close and delete are offered
only when supported. Product chat deletion does not implicitly delete native history, and mapped
native history is protected from direct deletion.

Agents advertising model-service management expose supported API types, required providers and
current endpoint configuration. Credentials are accepted as secret input and never returned. Required
providers cannot be disabled, including by direct management calls. Endpoint writes, disable and logout
refuse busy credential scopes before issuing a native write. Successful changes refresh provider and
model state.

## Settings and Composer

The model picker and first-run use [Agent readiness](agent-runtime-behavior.md#agent-readiness-and-failures-around-the-composer)
to distinguish installing, connecting and signing in. The Registry owns the setup dialog and keeps
connection discovery independent of installation.

Settings > Agents > Other agents lists ACP Agents one row per instance: name, its command or
Registry source, one status with the next step (Install, Connect, Sign in or Cancel), and an on/off
switch that saves immediately. Statuses follow the instance's discovery state: Ready with the model
count (or Startup model for an Agent without a model API) once discovery is ready, Not connected
while it is unknown, and Couldn't connect when it failed. Sign-in required, Installing with real
download progress (the bar belongs to Installing alone, not to a cancelled or failed install),
Connecting, Not installed, Needs a runner (Command not found when a local command's executable is
missing), Unavailable, Not in Registry, Off, or a failure with its recovery take precedence.
Installation and sign-in alone never show Ready. Saved changes that wait for current work show
Changes pending until Main reports them applied; a reconcile failure stays visible with Try again.
Pending and failed states are re-read only while unsettled and while an ACP Settings surface
observes them. The next step keeps keyboard focus as it changes: Install becomes Cancel in place,
Cancel stays focused while Cancelling and becomes the next step once it settles, and a step that
ends with its work (Ready, or Sign in opening the row) hands focus to the row.

A row expands in place to Account, Installation, launch configuration, environment variables,
account storage, proxy and, when advertised, the Agent's model services. Arguments are separate
verbatim values: an empty field is an empty argument, Enter adds the next one and pasted lines become
one argument each. An argument a command can't receive, over 32,768 characters or with a null
character, blocks saving and is marked itself rather than the whole list. Account storage and the
logical Agent are fixed after saving. Remove asks first, with focus on Keep; Keep returns to Remove,
and a removed row hands focus to Add agent. Removing the last instance of a Registry Agent offers
Also uninstall. Updates install the cached catalog version the row showed; a moved catalog asks for
another look.

An Agent [found on this computer](#configuration-and-installation) that the
Profile doesn't run yet appears above Add agent with its command and version and `Connect`. Connecting
saves a local instance of the found command with the host profile's credentials, opens its row and
connects it; while no instance exists, the collapsed card names the found Agent.

Add Agent offers ACP Registry and Local command. Registry results include unavailable Agents with the
reason, and choosing one shows the exact package or archive, integrity, runner and private install
directory before Install and connect. Local command takes a name, executable, arguments, account
storage and an optional Registry ID for compatibility features. Each step starts at its first field:
the search, the review's Name, the local Executable. Back and the source tabs keep the search. A
submit that can't save names the problem under its field and moves focus there. Saving creates the
instance; its installation and connection continue in Settings after the dialog closes.

Account lists the methods the Agent advertises: Sign in with an Agent method, Open for a terminal
method, Set for environment variables (adding secret rows to the editor) and Open sign-in page for a
browser request. Without methods it asks for the Agent's own command line, then Check again. Check
again is always available and reconnects explicitly. Starting, cancelling or ending a sign-in keeps
focus in Account: on Cancel while it runs, then on the first available step. A terminal sign-in runs
in place and the account is verified after the command exits; Escape belongs to the terminal.
Closing the last surface showing a sign-in cancels it, including one still starting; reopening reads
the current state. A verified sign-in answers the Connect that asked for it and connects again when
the Agent's models are not yet known. Sign out appears only when the Agent supports it; a busy
refusal names how many chats must stop first.

The model menu lists every connected instance's models with its name, and one setup entry per
enabled instance that is not usable yet (Sign in, Install, Connect or Unavailable). Each opens the
same account surface in place, whose next step keeps focus the same way; Settings opens the
instance. Manage providers opens the selected Agent's settings. A chat whose ACP Agent needs sign-in
shows Sign in beside the Composer. Automations offer enabled ACP instances beside Codex and
Claude Code profiles. A Cron task lists the instance's advertised models once it is connected
(otherwise it asks to connect the Agent in Settings) and sends only the options that model
advertises.

Settings > Import lists conversations an Agent saved for the chosen Project's folder when the
Agent can list them, and offers Connect for Agents whose capabilities are not yet known. Load more
follows the Agent's pages, including past an empty page that reports more; a failed read keeps what
already loaded and offers Try again for the same page. Import sends nothing to the Agent. When the Agent can only resume, Nodex says earlier messages will not be shown
before importing. Imported conversations reopen as Open. Delete from the Agent is offered only when
supported and only for conversations not imported, after confirmation. Until the Agent restores an
imported conversation, its empty transcript is titled Imported from the Agent and says to send a
message to continue, adding that the Agent will try to restore earlier messages, or that it keeps
their context without showing them. Continuing depends on the Agent restoring the conversation; when
it cannot, that request fails instead of starting over and the chat says it couldn't reopen the
conversation, without offering Continue. Restored messages appear above the message that continued
the conversation, live and after reopening.

## Verification

Scripted peers prove both protocol generations, minimal capabilities, installation and auth lifetimes,
model methods, import identity, cancellation and failures without paid services. Real Agent evidence
records the exact executable and schema versions and actual model IDs. macOS arm64 requires real
packaged Node PTY and installation execution. Other host/architecture combinations require equivalent
execution evidence before being declared verified. Account promotions and model prices are not protocol
capabilities or permanent product promises.
