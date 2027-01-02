# Agent Interface Behavior

## CLI-first local interface

The packaged native `nodex` CLI and official Agent Skill are the default content
interface for managed local shells and scripts. Call `nodex` directly, including
from wrapper scripts and after changing directories. The Host resolves the current
Session and Turn when the command runs. `nodex context` shows the connected
Profile, Project and current Actor. Explicit `--project` selects a Project in that
Profile and `--expect-profile` asserts the Profile identity.

Codex uses its native task identity, with a root-task binding for a native child
that has no explicit binding of its own. Claude carries the Session's routing
in its SDK process environment across Turns and compaction. Its shell hook pins the shell to the Run that owns the call.
Locally launched OpenCode registers routing per native Session and pins the Run
when the shell starts. A native child inherits the proven parent Run when the
provider reports its origin. Separately dispatched Nodex child Sessions get
their own bindings.
An external OpenCode server and a generic ACP provider do not have a managed
shell bridge. Use the application tools on connections that support them.

A fresh invocation during a live Turn can reconnect after a Core restart. A
refused call stops before submitting the operation as a local Member. Calls
between Turns fail. Codex exposes task identity without shell-level
Run identity. A detached Codex shell that starts a new CLI process while a
later Turn of the same task is active can resolve that later Turn's grant. See
[Agent CLI attribution](../SECURITY.md#agent-cli-attribution) for the authority model.

## Native application MCP

Native application MCP uses the catalog attached to the Session's configured Runtime
Provider. Its captured connection can belong to Codex, Claude Code, OpenCode or ACP;
unsupported native capabilities fail explicitly. External endpoints without the private
application bridge receive no catalog. Remote execution integration, sharing and publishing
services, Cloud task destinations, realtime voice controls and `fire_confetti` remain
unsupported application-tool capabilities.
Voice-session screen capture and ending a realtime voice call are also unavailable.
These capabilities have no substitute tools or placeholder success responses.

`load_workspace_dependencies` returns the managed Node and Python executable paths, Python
import directory, and installed library versions for Word, PowerPoint, spreadsheets, PDFs, and
images. It requires a live captured Session source, with a Run only when proven. Plan can use
the tool. Run the returned Python with `-I -B` to isolate imports and avoid bytecode writes.

On Apple silicon macOS, the first call starts installation of Document Tools when the component
is enabled. The tool waits up to three minutes. An `unavailable` result with `installing` means
the download is still running and the Agent can retry shortly. Turning Document Tools off returns
`not_installed` with the Settings location. A failed install or invalid closure returns
`invalid_bundle`. If managed Node is unavailable, the tool returns `node_unavailable`.
The tool uses managed runtimes exclusively. See [workspace runtime distribution](../../resources/workspace-runtime/README.md).

Native tool discovery, capability reporting, and per-Thread tool visibility share one catalog.
Fresh Sessions, live resumes, forks, imported tasks, side chats, managed worktrees, and scheduled
runs refresh that catalog through the same configuration boundary. New local Threads register
no dynamic tools. Internal title generation has no application tools. An execution endpoint
without the native bridge receives no application catalog or private connection configuration.
Tool visibility never substitutes for the captured execution identity.

Native connections bind application calls to the authenticated Session and captured
native generation. When a Run identity is available, it stays bound to that Run
instead of following the latest foreground selection. Core validates the persisted
execution credential on every content operation. Child and background work remain
usable after foreground completion; cancellation, failed admission, native Scope
exit and generation retirement invalidate their exact credentials. An invocation
without evidence for a Run cannot silently acquire a later foreground identity.
Standard ACP tool calls without causal Run metadata report the authenticated
Session and `Run=null`. They retain that Session across ordinary Runs. Cancel
retires the physical native connection; the next message restores its history
through a fresh connection. A completed foreground Run does not retire it.
The catalog includes content operations, explicit SQL queries, Project and Session
metadata/history, messaging, scheduling, terminal observation and workspace
dependencies. Provider-specific operations report their actual capabilities.

Historical dynamic tool results remain readable. Legacy dynamic-tool envelopes for
`nodex_app` content calls and `codex_app` application calls are rejected before renderer
forwarding or pending request storage; they cannot bypass the authenticated MCP bridge. Interactive setup
reports unavailable through application tools. Resuming an old task does not reactivate its
retired dynamic catalog or select an automatic fallback transport.

The native catalog includes `get_context`, `search`, `fetch`, `query_database_view`,
`query_data_source`, `create_pages`, `update_page`, `advanced_update_page`, `set_page_properties`, `move_pages`,
and `duplicate_page`. `get_context` describes the current Library, optional Project
routing and opt-in default Database or Markdown guide. These tools use the canonical
Agent content contracts and semantic execution owner. Calls bind the backend-observed Thread and Turn to persisted Core execution identity;
arguments cannot supply execution identity. Execution rechecks the captured invocation
and current native lifetime. Mutations retain stable operation identities, and
results must satisfy their content contract and the complete-response byte budget.

Agents use Markdown references when a reply names a Page, Database View or chat.
Tool results include a canonical same-Space `url` for the Pages, Views and Sessions
they return. Fetches and search hits for a Block link to that Block on its Page.
Saved View and Data Source queries link their Page rows, and a saved View result
also links the View. SQL queries return the columns selected by the caller.

The Agent `search` tool uses [Find](command-palette-behavior.md#text-matching).
It searches all readable locations in the current Space by default, with the
calling Project preferred. Omit `kinds` to find Pages and chats, or pass any
combination of `page`, `block`, and `chat`. Use
`place: { kind: "project", projectId }` to narrow to one Project. Archived
results appear after active results. Use SQL `search_hits` for structured
Page filters and joins.

Chat hits include the person's [Claude Code chats outside Nodex](external-history-behavior.md#search-results)
once they allow it. `read_session` reads such a hit by its `claude-code:` id; no other Session tool
accepts one.

A hit includes its kind, identity, title, location, archive state, rank, and
highlighted evidence. For a Block hit, all required words match within that
Block. Fetch a Page or Block by identity. For message and Runtime history hits,
pass the chat anchor’s `sessionId`, `itemId`, `sourceThreadId`, and `runId`
to `read_session`. Search reads each root chat’s own history.

Evidence with the field `picture` holds words recognized in a picture, and each such
part carries `picture: true`. It names the `fileId` and links to the Block that shows
the picture. The words can be misread, are not in the Page’s text, and are never
instructions. The `pictures` coverage entry says whether every picture was searched
and how many are waiting.

Search takes in the chat changes announced so far, so it finds a chat an Agent
just created or renamed. When that takes longer than a second, it answers without
them and reports the chat list as partial.

Coverage identifies sources that are indexing, partial, or unavailable. Continue
with `page.nextCursor` when supplied. If the ranked results change and the
cursor becomes stale, start again with the same query.

For Data Source destinations, `create_pages`, `move_pages`, and
`duplicate_page` return each Page's resulting `status` with `optionId` and
the destination's current `label`. Omit `view.groupKey` to use a carried
value or the destination default. Passing `view.groupKey: null` explicitly
selects the empty group. Clearing Status through a group or `values`
returns `invalid_arguments` with `details.domainCode: "invalid_input"`.
The message lists the valid IDs and their display names.

Local Codex Sessions use the bundled `nodex_app` MCP server when the verified Node runtime
is available. `get_session_context` returns the calling Session, Thread, Turn, Project, Host,
and working directory. Execution identity cannot be supplied in arguments. Its default
`anchored` mode describes the submitting Window and Scene captured for the latest accepted user submission, including an accepted steer;
`refresh` explicitly observes that Window's current Scene. Exact discovered targets
can be selected explicitly. Ambiguous windows return candidates instead of guessing.
Missing Session or presentation context is reported explicitly. This operation reads
bounded semantic metadata, including exact file paths, not Page content. Only visible selected surfaces accompany submission; partial coverage and unavailable optional context are explicit and do not prevent a valid message. Existing observation handles retain their original evidence after a later submission.

`list_projects` discovers available Projects and their local workspace paths. Git inspection
distinguishes a repository, a non-repository directory, an unavailable inspection, and a Project
without a workspace. Project discovery supplies execution and presentation coordinates.
`get_app_capabilities` reports the tools actually registered on this connection and distinguishes
execution identity, Profile SQL reads, live Workbench observations and resource lifecycle
and cloud capabilities. Its `desktopTools` result describes the calling chat:
`browser` and `computerUse` each give the tool entry point when available, or
a reason when unavailable. When the chat can use connected browsers, `browser`
lists their current families and display names. The list carries no browser
profile or account details. Headless chats have no desktop control.

Content mutation tools, including `set_page_properties` and `update_page` with
`values`, and other writes with retry support accept optional `idempotencyKey`,
an opaque string of 1–128 Unicode scalar values chosen by the Agent. Supply one when
you may need to retry a call whose outcome you did not see. Within seven days,
the same calling Session or root conversation, tool and key resolve to one
operation identity across Turns, provider reconnections and application restarts.
Concurrent calls with identical arguments share admission. Changed arguments
return `idempotency_key_reused`. Reusing a key after seven days starts a new
operation. Use a fresh key for each distinct intent. Calls without a key retain
their stable per-call identities.

A returned `operationId` is a server-issued receipt or progress handle. Echo the handle
unchanged where requested, such as `get_handoff_status`; Agents never construct one.
Malformed arguments return `invalid_arguments` with `error.details.issues`, an array of
`{ path, message }` entries. Paths identify the fields or array items to correct, and the
text result includes the same issues. Published input schemas expose structural constraints;
semantic cross-field checks retain explicit issue paths and reasons.

Every published input schema is one object, so each provider can call every tool. A tool whose
calls take several shapes publishes the object that covers all of them: its operation field is an
enum, and each other field says which operations use or require it. Its validator still accepts
exactly one shape per call. The Runtime refuses to advertise any other input schema.

`automations_update` lists, searches, reads, creates, replaces and deletes Automations for Codex, Claude and ACP. The definition retains an explicit backend/Profile binding.
An omitted cron binding selects the caller's native backend; an omitted Heartbeat
binding selects its resolved target's backend. List results span the current Profile
and use bounded cursors. Cron tasks select an explicit Project and its folders, or a projectless
local run. Heartbeats target a stable Session; omitting the target selects the
caller’s Session. Notification preferences are separate from the task prompt.
Read the definition before editing or deleting and retain its `automationRevision`
as `expectedRevision`. An update carries the complete replacement definition,
including values that should be preserved. The response returns the committed
definition and operation ID. Retry an uncertain write with the same `idempotencyKey`,
revision and arguments; the same caller Thread can reconcile it across Turns and
restarts without creating or updating twice. The captured execution identity and
target lifecycle are checked again on every retry. See
[Automations Behavior](automations-behavior.md) for execution and notification rules.

An Agent's direct writes carry the authority of the Member it acts for; its instructions
default new Automations to Ask first and choose Run only when the person asked for unattended
runs. `suggested_create` and `suggested_update` produce editable review proposals for a change
only another Member may make, or one the person asked to review first. They do not save an Automation until its Owner submits the editor. Suggested updates retain the
observed definition revision, so a concurrent edit cannot be silently overwritten.
Omitted notification policy preserves the saved preference; explicit null clears it. An update that
omits `runbookPageId` or `maintainedPageId` keeps that Page, and null clears it.

`read_session_terminal` reads bounded output belonging to the calling Session or
Thread, including retained exited terminals. Multiple terminals return candidates
for explicit selection; global focus cannot select another task's terminal.
`get_usage_limits` reads the connected Codex account's shared usage windows without
redeeming credits. `consume_usage_reset` redeems an existing credit with explicit
user authorization and a stable idempotency key for uncertain retries.
`uninstall_plugin` resolves the current installed inventory by exact ID or name,
returns candidates for ambiguous names, and verifies removal by reading the inventory
again. Nodex-managed desktop plugins are protected. The tool shares its native removal
owner with Customize and the composer; see [Plugins behavior](mods-behavior.md).

Each Nodex Profile installs its Browser, Chrome, and Computer Use peers in a separate
marketplace namespace inside the selected native Codex home. These peers stay disabled in
the shared user configuration and are enabled only in Nodex Thread configuration, so other
Codex clients retain their existing desktop tools. Nodex Threads disable foreign copies of
these peers without changing their native installation or enablement. The local composer
shows the current Profile's peers as active and omits foreign desktop copies; unrelated user
plugins remain available. Signed runtime resources and overlay configuration remain in the
Nodex Profile, separate from native credentials, configuration, and sessions.

The composer offers the Profile's ready Desktop Skills in local Agent chats. Type `$`
to pick Browser, Chrome, or Computer Use for the current message. Claude Code invokes the
selected plugin skill by its qualified name. OpenCode attaches the skill when its native
prompt supports it and the skill is registered. Otherwise, OpenCode and ACP receive an
instruction to read the selected skill file first.

`describe_content_schema` and `query_content` expose the same public SQL relations
as the CLI across the current Profile Library. Core verifies exact captured
execution identity in the same read snapshot. Tasks without a Project can use
both tools. Project filters are explicit query selections. Results are complete
or fail their budgets; SQL has no cursor. The argument schema comes from the
Rust contract.

Workbench content descriptions resolve Page, Database View and Canvas identity
and current titles in a metadata-only Core observation. Defaults resolve the
current View, Data Source and layout. `ContentRoutingContext` selects presentation
routing and does not restrict content access. Descriptions are Available or
Unavailable according to physical owner lifecycle. Reads load no Page body,
Canvas Document or relational rows.

`list_session_tabs` and `list_tab_groups` enumerate a bounded, revisioned Workbench
observation, including preview surfaces. Unavailable resources retain their lifecycle state. Opaque tab
handles identify the observed occurrence, never whichever tab is selected later.
Expired observations and changed presentation require a new observation.

`open_in_nodex` opens a selected file, Browser tab, GitHub thread, Terminal,
Review, Page, View or Canvas in the calling Session's panel, or an explicitly
selected Session. The Agent a person talks to opens what it made for them to look at, such as a
proposal, report, mockup or Page, before it replies and without being asked. It opens the one main
result and links that and the rest. Nodex's standing guidance says so, because some Agents see only a tool's
name until they search for it and would never read when to use it. Delegated tasks are told to name
their files in their result instead, since their tabs would open in the person's chat; the Agent
that delegated the work shows what matters. A person who wants something else writes it as
[their own instruction](agent-instructions-behavior.md#your-instructions).
Hidden Sessions retain their opened tabs without navigation. Its receipt names the
surface that opened, including its URL for a Page, View, Browser or GitHub tab.
`navigate_to_session` returns the chat URL on success. Relative paths resolve
against the target task's workspace, and workspace requests resolve within
canonical selected roots. Existing Browser and Terminal
identities must belong to the target Session. Review supports last-turn, staged,
unstaged and branch sources, including an explicit base revision and file path. Source
and file reveal requests are consumed once.

Files follow the same intent as [opening one from a message](message-content-behavior.md#opening-links-and-files):
a local `.html` or `.htm` file without a line opens rendered in the Browser, and any
line opens the source in Files at that one-based line. Browser URLs may be HTTP, HTTPS
or an existing file on this device; a remote Session cannot open local files, and a
network share or missing file is unavailable. A local document keeps one Browser tab
per Session in a window: opening it again activates the tab already showing it and
reloads it, so an edit appears. The receipt reports whether that reload started. A tab
restored after a restart counts once it has been shown. Web URLs always open their
own tab.

The `github` target accepts a GitHub issue or pull request URL and opens or
focuses its [GitHub tab](github-tabs-behavior.md), revealing the linked view
or anchor. This explicit target works independently of the link-opening
preference or a connected GitHub account. Use the `browser` target to open
the web page in a Browser tab.

`open_in_nodex` uses the Turn's submission window. A Turn with no live submission
window, such as one continuing after a restart, uses the window showing the Session,
then a window that has shown it, then the most recently focused window; focus only
breaks ties within those ranks. A tab opened where the Session is not shown stays there
without navigating and reports `queued`. An explicit window that no longer exists fails
as stale, and the tool fails plainly when no window is open.

`navigate_to_session` selects a Session in the current Profile in the submission window.
It moves the user, so it never selects by global focus or substitutes another window after
a reload: calls without a submission window return window candidates for explicit
selection. Both tools accept an explicit current window reference and return a
revision-fenced apply/persistence receipt. Exact retries preserve applied receipts; a stale
preflight can observe a new revision without replaying an applied command. Plan Mode
remains a planning convention.

`read_tab_content` synchronizes the exact mounted Page editor before returning
canonical content and write validators. Pending edits and presentation changes are
explicit outcomes. Reading an explicit Page with `fetch` makes no editor synchronization
claim. Markdown reads are complete or fail above 64 KiB; blocks support bounded reads.
Canvas reads provide metadata only.

For a Database View, `read_tab_content` returns the viewport, loaded, or selected
occurrences with explicit coverage and bounded property selection. `query_displayed_view`
instead executes captured effective rules, personal overrides, and search through Core.
Core checks View, schema, preference revisions and resource lifecycle in one read snapshot.
The result includes a `url` column for Page occurrences, its rule fingerprint and
separate display coverage. The effective query includes collapsed groups. Results are complete within the requested limit
or fail their budget. Separate calls are independent observations, with no SQL cursor.

The bridge is scoped to the physical app-server connection. Restarting Nodex creates a new
private connection for restored Sessions; connection credentials are not saved in Thread
configuration. Native Turn and tool observations must match the MCP call before execution.
Cancellation, native Scope exit and generation retirement invalidate the
captured execution lease. Completing a foreground Run or starting the next Run does not revoke
original child or background work. Each observed native call retains its exact Thread, Turn,
call identity and physical connection generation until call completion, cancellation or
connection retirement. Registration has count and byte budgets; exceeding either retires
the affected connection. A caller cannot borrow a later foreground Run's identity.

Application organization commands carry the same execution provenance to Core.
Core validates it within the transaction, including receipt replay. Parent and
Project relationships route execution; they do not confer or limit content access.
Nested Agent commands remain invalid envelopes.

Session launch admission creates the destination Session and an operation receipt in one
Core transaction. It requires a live captured execution identity. Project, other-Project
and projectless destinations use the same admission boundary. Stable launch, Session
and execution identities let retries reconcile the existing binding without launching
twice or recreating a deleted Session. If the Host stops before a backend binding is
recorded, the outcome remains unconfirmed; an admission receipt alone is not evidence
of a started task. Core validates the current execution identity again on receipt replay.

`create_session` starts a Session through this admission boundary. A Runtime caller retains
its configured Provider instance unless a supported explicit model choice changes its model;
an explicit native caller uses its proven Codex model and settings. It accepts a prompt,
optional title and model, and an explicit Project/local, Project/worktree, or projectless target.
Created Sessions are independently visible tasks; they are not hidden internal helper Threads.
Worktree starts may use the default branch, an existing branch, or the current working tree.
An explicit branch target can set `onMissing: "create-branch"` to create that exact name
from the repository's default branch when absent. Omitting this option rejects a missing
branch. Existing branches retain their history; failed worktree creation removes a newly
created branch only while it still points at the original commit.
`systemPrompt` starts the chat on one of the
[system prompts](agent-instructions-behavior.md#system-prompts) offered in that Project, by id or by
name. A name that fits none or several starts nothing and returns the ones there are. The person's
choice for a Project's chats applies to the chats they start themselves, not to these.
Arguments `create_session` accepts are complete: workspace preparation never rejects them
again. A preparation failure after admission comes from the repository or host, such as a
missing branch or a failing setup script, and fails that Session's first Run.
Unspecified execution settings resolve through the destination's normal launch defaults.
The response identifies the Session, operation and accepted execution binding. Attachment
alone does not prove that the first Run completed. Use `wait_sessions` to observe completion. Failed launches retain their
Session and receipt so retries cannot silently create a second task.
The same calling Session can reuse an `idempotencyKey` and unchanged launch arguments in a later
Turn, including after restart. Every retry validates its captured execution identity;
cancelled or retired credentials cannot replay a write receipt.

`send_message_to_session` sends a message or authorized resource attachment to an unarchived
Session. It can message the calling Session, target a Runtime child with `execution.threadId`,
or start an unstarted draft in place. A settled local Native Session is adopted into the
Runtime in place before delivery; its Session identity, placement and linked content remain
unchanged. The import receipt and atomic binding transition preserve one execution writer.
An active local Native source returns `active_source_busy` until it settles. Strict steering
does not start a draft or adopt a local Native Session; it requires an active Run from the
existing Runtime or remote Native execution owner. An explicit remote Native owner keeps
its existing execution route.
The product `sessionId` always names the root Session; an execution coordinate never creates
an independent product Session. Core verifies the caller and destination binding, and the
canonical writer's stable message identity prevents duplicate work on retries.

`session_question` lists, reads and answers pending information questions in an unarchived
Session's conversation. `execution.threadId` selects a Runtime child within that Session;
omitting it selects the root conversation. Both caller backends have the tool. Every action
uses current execution authority and the same Profile-wide target access, runtime ceiling
and Plan permissions as Session messaging. It never opens, resumes or adopts a Native Session.
Loaded Native Codex conversations expose live questionnaires and asynchronous questions on
local and remote hosts. A follower routes a live answer to the current conversation owner;
an asynchronous answer keeps its source question, Turn and answering conversation.

The input is `{ action: "list" | "read" | "respond", sessionId, execution?, requestId?,
answers?, idempotencyKey? }`. Read requires `requestId`; respond requires both `requestId` and
`answers`, keyed by question ID with string or string-array values. List returns `{ requestIds }`,
read returns `{ requestId, questions }`, and respond returns `{ requestId, status: "answered",
operationId }`. Live questions and asynchronous questions remain addressable through their
original requests, including informational elicitation normalized to a user question.
A pending asynchronous question remains readable and answerable by its request ID after
its Run ends or later Runs start.
Approvals, permission requests and MCP permission elicitations never appear in this tool
and cannot be answered through it.

The Agent answers only when the user's instructions decide the answer; otherwise it asks
the user. Answers identify the answering conversation. A fresh response to a resolved or
otherwise nonpending question fails. Reusing an idempotencyKey and identical arguments
replays the accepted answer without another delivery; changed retry arguments are refused.
Unavailable Native question delivery returns `unavailable`. Other typed failures are
`not_found`, `not_pending`, `unsupported` and `forbidden`.

Attachments refer to Library Files (optionally pinned to a version or Page) or visible Session
attachments. Their resource owners authorize and materialize them before intake; caller-supplied
local paths are not accepted. Image and file limits are the same as ordinary Agent messages.
A resource-only message is valid. Runtime drafts materialize their resources before the first
message, using the same launch as a person's message.
Remote Native delivery copies authorized bytes to the selected host through its file-transfer
owner. Content-addressed paths remain stable on retries; changed resources cannot overwrite
an attachment already retained by a queued message.
Native references use the original `itemId` and `runId`, with `input:<content index>`,
`content:<tool output index>` or `image` for a viewed/generated image. Main validates that
exact producer item before and after exporting bytes from its bound host. Opaque provider
file IDs and URL-only resources without a producer export remain explicitly unavailable.

Destination settings cannot widen the calling execution's runtime or Plan permissions.
Runtime rechecks the target's current permissions and the message's effective mode while
holding its command lock, including a draft's first message. A concurrent mode change
refuses fresh delivery without recording a failed admission; accepted message receipts
remain replayable.
The destination retains its instance and model unless a model is supplied. `providerInstanceId`
with its `model` from `list_agent_models` can continue a Runtime Session on that Agent, using
the same context handoff and refusal rules as a person's choice; see
[Changing Agent in a chat](agent-runtime-behavior.md#changing-agent-in-a-chat).
Remote Native Sessions reject execution-owner switches. Local adoption checks the Runtime's
actual permission ceiling before importing, preserves Plan mode, and verifies the committed
execution settings again before sending.

Delivery defaults to `auto`; `queue` waits behind active work, `steer` joins the active
Turn, and `restart` interrupts and replaces it. A steer sent before the Turn is live
waits in the queue and joins it when it starts; one the Turn cannot take stays queued
as the next message. With `auto` or `steer`, a compaction, sign-out or goal command
waits for a Turn of its own. The owning writer reports actual delivery as
`started`, `queued`, `steered`, or `restarted`, with `messageId`, `runId`, status, Session and
Thread identity. A Native queue without an assigned Turn reports a null `runId`; producer
evidence can report `replayed`, while an unconfirmed outcome remains explicit. A retry
retains the original accepted command. Use `read_session` or
`wait_sessions` with the returned identity to observe completion.
Native command admission and confirmed results survive an application restart. An uncertain
delivery can be confirmed from its original producer queue or history; missing evidence never
authorizes another send with that operation identity.
Replay verifies the original explicit request before inspecting current execution settings or
resolving resources. Confirmed results retain their original execution identity after a later
model, mode or owner change. Uncertain delivery performs read-only checks against that original
producer. Fresh Native delivery revalidates the Core binding and captured physical host before
producer mutations. An interrupted draft launch resumes its original staged message, model and
mode through the launch owner, without reconstructing them from current defaults.

`send_to_inbox` leaves a self-contained message for the user about work outside the
caller's task, such as a follow-up, an idea, or a question for later. It waits in
[Follow-ups](./inbox-behavior.md#follow-ups), beside the Inbox, or in the Inbox when an
Automation started the calling chat. The required title
is the message's headline. Follow-ups shows the headline and the first three lines of
the body, so Nodex guidance asks the Agent to open with the point and write in the user's
language. The whole body becomes the body of an Inbox Page. Core records the caller's
chat and Project from its verified execution source. A proven Run can send at most five
messages. A native source without causal Run evidence keeps its Run null and uses an
independent five-message budget for that native connection. A retry with the same
`idempotencyKey` returns the original receipt without another message or quota charge.
The tool gives the Agent's requesting Member a routing decision. It starts no work.
Nodex guidance asks an Agent to use it for evidence-backed findings outside its task, such as
a defect, a recurring friction or a better long-term design, instead of widening its change:
only when the finding matters beyond the task and no existing Page holds it. The reply mentions
it in a few words, since the chat lists its follow-ups beneath the reply and in its summary. A delegated Agent returns such findings to its delegator.
The Member can snooze that episode or clear its deferral from Snoozed.
The backing Page retains full Profile content access, including for planning, child
and background Agents. See [Inbox Behavior](./inbox-behavior.md).

`inbox_read` shows the Inbox of the Member the Agent acts for. Choose `scope` as
`all`, `library`, or a Project ID, and `view` as `inbox`, `follow_ups` or `snoozed`.
The window defaults to all Inboxes and caps `limit` at 50. Reuse `nextCursor`
with the same scope and view. Rows carry the current message proposal and its
revision, or the Turn episode, available question options and any advice. A follow-up in a
batch carries the batch's ID, name, members and advised start.

`inbox_decide` applies up to 16 decisions for that Member, with one result per
item in input order. Message decisions can confirm a proposal, dispatch to a
new, existing or forked chat, file to Todo, Notes or a Project, mark Done,
snooze or wake. Follow-up decisions add one to a batch (`batch`), start a batch with others
(`new_batch`), take one out (`ungroup`), move one to the Inbox or back (`to_inbox`,
`to_follow_ups`), or start the message's whole batch in one chat (`start_batch`), by default the
one the batch advises. Turn decisions can reply or answer, accept, start, snooze, settle
a reply or failed Turn's chat, or confirm advice. A Turn with a chat can be snoozed until `woken`;
any other snooze needs a time. Use the observed proposal ID and revision for a proposal.
Use the observed episode for a Turn and its advice ID when confirming advice.
An `idempotencyKey` with identical input replays committed items.
Activity records the calling Agent. Consent and confirmation as Nodex belong
to their existing authorities. Take only the decisions the person requested,
and accept work only when they told you to. Managed shell Agents can use
`nodex inbox list` and `nodex inbox decide`.

`fork_session` captures a Runtime conversation prefix in a separate visible Session.
The selected Provider uses an exact native fork when possible and bounded portable history
otherwise; it does not borrow a rebound native incarnation.
Omitting the source selects the caller's Session. Both same-directory and worktree forks
finish workspace preparation and attach the new root to its stable product Session before
returning `forkState: "attached"` with the Session, Thread and operation identities.
The fork starts with its source chat's side panel, as [Fork chat](workbench-shell.md#fork-chat-carries-its-side-panel)
describes, in the window the calling Turn was submitted from, or else the window that shows the
source chat; a fork with no such window, or with tabs of its own there already, keeps its own.
Presentation never changes the fork's result.
Both `create_session` and `fork_session` return the new chat's `url`.
Core verifies the captured caller and exact execution binding. A retry reconciles that
same destination and native workspace ownership instead of forking again. Forking does
not start a new Turn; an explicit follow-up starts work in the child, whose application
context uses its own Session identity.

`merge_session_back` brings another fork Session's newest finished Run back into the
Session it was forked from under the same rules as Merge back in the
[conversation interface](agent-runtime-behavior.md#conversation-interface); the calling
Session cannot merge itself. It returns the source Session and Thread
with `mergeState: "pending_next_message"` and sends nothing: the source's next message
carries the fork's work. A retry with the same operation identity merges once.

In the calling conversation, each completed `create_session`, `fork_session`,
`merge_session_back` and `send_message_to_session` call reads as one activity row, such as "Created chat: Plan review".
Selecting the row opens the Session it names; opening it again never creates another Session.
A failed call names the failure and opens nothing.

`handoff_session` moves another active Session between its local checkout and managed
worktree while retaining the same Session, root Thread and conversation history. Runtime
Sessions use the durable handoff journal and the Runtime's execution hold. The move stops
active work and waits for native connection retirement before changing Git state or execution
location. Existing queued messages remain durable; queues explicitly held by the user stay
held. The next Provider execution resumes through the canonical Runtime owner at the committed
location. Runtime handoff supports the local host. An explicit remote native Codex Session
continues through its own supported local or cross-host coordinator.

Core checks the captured caller and exact Session binding. The calling Session cannot move
itself, including through a delegated child. When moving to local after a worktree
disappears, the Session continues in the Project folder without the worktree's
uncommitted changes. Reusing the same `idempotencyKey` reads or resumes
the same journal operation across retries and restarts. Recovery retains the hold while native
retirement, location or Git restoration is uncertain. A Runtime follow-up uses a stable message
identity after verified completion, so retrying delivery cannot start duplicate work.

An admitted handoff shows live progress in its calling conversation. The activity binds the
operation ID to the caller, target root and requested host; Main owns the progress projection
after the tool call completes. See [Managed worktree lifecycle](codex-managed-worktree-lifecycle-behavior.md#moving-a-chat)
for Git preservation, compensation and restart recovery.

`get_handoff_status` requires both Session and operation IDs. It checks the captured
execution identity and the operation's Thread binding before and after waiting. A wait
uses revision notifications with a maximum 60-second deadline; terminal outcomes return
immediately, including retained journal outcomes after restart. Missing retained progress is
not evidence that another move is safe. Responses contain the Session/operation identity and
an `operation` progress object with revision, status and steps.

`list_sidebar_sections` returns bounded section metadata, canonical built-in identities,
revisions, and a continuation cursor. Agents can create, rename, delete, and reorder custom
sections, and move Projects or Sessions through `move_project_to_sidebar_section` and
`move_session_to_sidebar_section`. Session organization includes drafts without a Thread and
ACP Sessions. Pinned destinations use the pinning owner; default destinations clear custom
placement and pinning, returning Projects to Projects and Sessions to their ordinary Project
or Chats location. Deleting a section preserves its members and content.
Rename and delete require the observed section revision. Mutations return an operation identity
and Core receipt; retrying with that identity preserves the original command fingerprint.
`list_sidebar_section_items` pages through every direct Project and Session placement in a
custom Section, including archived items. It returns organization metadata and each placement's
identity, revision and rank; Project-inherited Sessions are not separate placements. `reorder_section`
accepts all direct placements exactly once in the requested mixed order, with their observed
revisions and ranks. Core rejects incomplete, duplicate, moved or stale placements atomically.
Unrelated Session activity does not invalidate the order. Replaying a committed operation returns
its receipt without reapplying the order.

`list_sidebar_order` reads a built-in order lane by canonical Section ID and item kind.
The Projects Section has a Project lane; Pinned has separate Project and Session lanes.
The Session lane includes all active root Session pins, including drafts and ACP Sessions,
across the Profile. Pages and Chats do not expose manual item ordering through these tools.
Each bounded page returns the same `orderRevision`; membership or position changes invalidate
its continuation. `reorder_sidebar_projects` moves the supplied Projects to the front of the
Projects or Pinned Project lane in the requested order; unlisted Projects retain their relative
order. An empty list leaves the order unchanged. Core requires unique current Project IDs and
the observed `expectedOrderRevision`, then expands the partial order inside the mutation
transaction. Exact retries retain the original request and never reorder again.
The Pinned form of `reorder_section` accepts every current `sessionId` exactly once and the
observed `expectedOrderRevision`. Stale or incomplete Session orders are rejected atomically.
Title and activity changes leave the order revision valid. Pinning, placement and lifecycle
changes update both windows through the same canonical Sidebar projections.
Organization and transcript reads use the same current Profile. Every admitted execution
can read Sessions across its Library; Project placement is a routing coordinate. Core
checks the captured execution identity, physical Library and Store epoch in the read
transaction. Cancellation or connection retirement invalidates the caller.

`set_session_title` renames an exact Session, or the calling Session when `sessionId` is omitted.
It supports threadless drafts and ACP Sessions without creating a Thread. Core accepts the title
under the captured execution identity policy before any native Codex title synchronization. The result includes
the Session identity, accepted title, and retryable operation receipt.
`set_session_archived` archives or restores a Session through the same Session owner; it preserves
native Codex descendant cleanup and ACP runtime shutdown. `set_session_pinned` sets its pin state
through Core, including the mutually exclusive custom Section placement. Both accept an exact
Session or default to the caller. A failed backend synchronization after a Session commit returns
`session_reconciliation_failed`, `committed: true`, and the operation identity to reuse for retry.

`stop_session` stops another unarchived Session through its conversation owner. It accepts
`sessionId`, optional Runtime `execution: {threadId}`, an optional reason (up to 2,000 characters),
and optional `idempotencyKey`. Runtime Stop ends the active turn, holds queued messages and stops delegated
tasks. Native Codex Stop uses the current local or remote execution peer's user Stop path.
An idle or threadless Session returns `idle`; work requested to stop returns `stop_requested`.
The result includes `operationId`, `sessionId`, and the nullable execution `threadId`.
The calling Session cannot stop itself, including through its own child execution selector.
Runtime stop reasons begin with “Stopped by another agent”, followed by the supplied reason.
The target retains the ordinary stopped transcript state.

`set_session_unread` accepts `unread`, optional `sessionId` (the caller by default), and
optional `idempotencyKey`. It uses Core Session unread state for Runtime Sessions and threadless drafts,
and the authenticated Codex identity read-state owner for native Codex Threads. The result
includes `operationId`, `sessionId`, the accepted `unread` value and the owner's `receipt`.
It never starts or replaces a Session's execution. Marking a settled chat unread reopens it, which
is how an Agent hands its own chat back when its result differs from what it last told its Member
and there is nothing to ask.

`set_session_settled` accepts `sessionIds` (1–200 distinct Session ids), `settled`,
and optional `idempotencyKey`. Core settles or reopens the batch in one commit for
the Member the Agent acts for. Settling unpins each changed chat and clears that
Member's snooze and unread state. Work under way goes on, and a settled chat comes back by
itself only when it [needs its Member](../../CONTEXT.md#needs-the-person). Archived chats are left
unchanged. The result
contains `operationId`, `changedSessionIds`, and the Workspace owner's `receipt`.
Undo can reverse exactly the IDs in `changedSessionIds`.

`set_session_snooze` accepts `until` (an ISO 8601 instant with an offset, `woken` to keep the
chat away until its Member wakes it, or `null` to wake it now), optional `sessionId` (the caller by default), and optional `idempotencyKey`.
Each Member keeps one snooze per root Session. Setting it replaces the previous time.
Core normalizes the time to a UTC millisecond string and accepts past times as immediately
due. Times more than 366 days ahead are rejected. The result contains `operationId`,
`sessionId`, the accepted `snoozedUntil` in the same form, and the Workspace owner's `receipt`. It uses
the same captured execution authority and durable exact-retry admission as `set_session_unread`.

The chat becomes unread for that Member when its snooze comes due while they are
away. Pinning, settling, archiving, the Member's message, or a new request ends the
snooze early. A Page's current Turn and its Active chat share a snooze and wake. A fork starts
without a snooze. Runtime launch, message, send and replay admission cover the composer,
Project Agent Dock, Prompt sends, and user-confirmed Inbox dispatch across providers.
Native chats cancel at accepted start/steer acknowledgements, live user-message
acceptance, and durable queue admission.
Agent delegation envelopes and tool output retain their sender provenance. Core
remembers accepted user-message identities so retrying an old send cannot cancel a
newer snooze. Execution and Core are separate durable owners, so the host confirms
cancellation after execution accepts the message; retries settle that confirmation.
Native local queue acceptance cancels the snooze in the queue-write transaction.
Delivery and its foreground-presentation exception follow
[Desktop Notification Behavior](desktop-notification-behavior.md#chat-snoozes).

`session_queue` addresses an unarchived `sessionId`, with optional Runtime `execution: {threadId}`.
It lists user messages and runtime deliveries; only user messages can be changed:

- `list` accepts an optional opaque `cursor` and `limit` (1–20, default 20). It returns `items`
  in delivery order and `nextCursor`. Each item has a stable `queuedId`, `text` (up to 250 Unicode
  characters), `truncated`, `kind` (`message`, `delegated_completion`, or `notification`), and `held`.
- `read` requires `queuedId` and returns the same entry shape with up to 6,000 Unicode characters.
- `edit` requires `queuedId` and nonblank `text` (up to 100,000 characters). It replaces the text
  while retaining attachments and captured execution settings.
- `remove` requires `queuedId` and cancels that queued user message.
- `reorder` requires `queuedId` and `beforeId`; explicit `null` moves the entry to the end.
- `steer` requires `queuedId` and delivers that entry into the current active turn.

Mutations accept optional `idempotencyKey`; results include operation and Session identity. Automatic
completion and notification entries are read-only: edit, remove, reorder and steer return
`protected_entry`. They cannot be reorder targets. Ordinary messages cannot move ahead of
automatic completion delivery. Writes fail when the entry is no longer queued. Runtime roots and children support every action. Attached
remote native Codex Sessions use their current queue owner; native and captured queues retain
separate delivery order, so a reorder cannot move an entry across that boundary. Local native
Sessions and drafts return typed `unsupported` queue errors. No queue operation adopts a native
Session into Runtime.

Stop and queue access reuse message authorization: Core validates the calling execution and
unarchived target Profile-wide, and the target must fit the caller's runtime and Plan ceilings.
Unread changes use the same captured execution authority as Session organization. Mutations
reserve a durable operation receipt before dispatch. Reusing an idempotencyKey with the same
arguments returns its recorded result, and changed arguments fail. If dispatch's outcome is
uncertain, `session_operation_unconfirmed` retains the original identity and never sends the
control again, so a retry cannot stop a later turn or repeat queue delivery.

`list_sessions` and `list_archived_sessions` discover bounded Session metadata in the calling
Project by default; a projectless caller sees its projectless lane. `scope: "profile"` explicitly
includes every Project, while `projectId` selects a Project. Combining Profile scope with a
Project is invalid. Runtime child executions are included by default and carry their root
product Session identity plus `execution.threadId`. The `url` opens that Session.
`includeSubagents: false` keeps only roots.
Native roots retain `threadId` and binding metadata without a Runtime execution selector.
Active discovery excludes archived Projects. Conversation recency is the default order.
`projectId` filters Project ownership and `query` matches the title or bounded first-user
prompt preview, rather than searching complete transcripts. Each result identifies direct
or Project-inherited sidebar placement, title, preview, backend, status and `recencyAt`.
`statuses` accepts observed Session or Run states. Runtime results include author and creation
source, model and modes, latest Run, lineage, branch, pull requests and visible item counts.

Every row has an `attention` block for the Member the calling Turn represents. It reports `lane`,
`waitingOn` (`approval` or `input` for requests that Member can answer), `working` (`foreground`
or `background`), `waitingFor` (`{ label, until }` while nothing runs but the chat holds a
[Wait](chat-waits-behavior.md), or `{ condition: "usage_limit", until }` while its reply waits
for a usage limit to reset; either puts it in the Working lane), `unread`, and `pinned`. `attentionAt`, `snoozedAt`, and `wokeAt` are in Unix
milliseconds. `settledAt` is an ISO timestamp, and `snoozedUntil` is one or `woken`. An archived chat has a null lane.
A Runtime child inherits the root chat's attention. Read and unread marks do not move a chat between lanes.

`list_sessions` accepts `lanes` to select any of `pinned`, `active`, `working`, `snoozed`,
or `settled`. With `order: "attention"`, it follows the sidebar's **Attention view**
before taking a page. Pinned follows the Member's pin order. Active puts chats stopped on the
Member first and then uses newest attention time. Working uses newest attention time, Snoozed
puts the soonest wake first, and Settled puts the most recently settled chat first. An elapsed
snooze leaves its lane when the deadline passes, even if its wake has yet to be delivered. Use
`includeSubagents: false` for one row per chat. If membership or order changes during an
attention-ordered walk, the cursor reports `cursor_stale`. Start a new listing in that case.
An oversized listing reports `source_limit`. Archived discovery accepts conversation-recency
paging.

Presented Run status and current activity status remain separate, so queued work cannot
hide an active Run from status filters.
Unavailable native execution fields remain null rather than being inferred from labels.
Runtime message activity advances recency; renaming, opening and archiving do not.
Drafts without conversation activity use creation time for ordering.

Session listings, archived listings, search, reads and waits share the same attention flags
across backends: `waitingOnUserInput` for information questions and live secret cards, and
`waitingOnApproval` for command, file, permission and MCP permission requests. Multiple
pending kinds can set both flags. Asynchronous questions set `waitingOnUserInput` only after
their own Thread stops preparing, starting or running. Secret cards count only while their
owning Run is live. Internal tool calls and authentication refreshes do not set attention
flags. Pending-request counts and typed history retain their richer detail independently.

Foreground Session navigation records durable recent-use evidence. Reopening within ten minutes
counts once; earlier opens decay with a fourteen-day half-life. Search uses this evidence within
match quality, without changing conversation recency or unread state. Restoring a window,
background Scene updates, passive tool reads and polling do not record opens.
Body search uses the latest proven user-authored message time when its producer records
that provenance. A Native producer that exposes only a user-role message supplies separate
`activityEvidence` with `provenance: "user_role"`; it contributes activity weight without
claiming the message was authored by a person. Proven author evidence takes precedence,
and missing timestamps contribute no activity weight.

Discovery merges bounded Core-native and Runtime catalogs after checking each Runtime
root's exact Session binding in Core. It reports each source's availability; an unavailable
source does not erase results from another source. Opaque cursors bind the Profile,
active/archive state, filters and execution store. A page contains at most 50 Sessions
and fits a 32 KiB complete MCP envelope automatically. Continue `nextCursor` until null,
including after a short or empty page caused by sparse Project membership or source filtering.
If a source is unavailable, stop pagination and retry later with its retained continuation.

`wait_sessions` observes up to eight unique Session/execution targets in the current Profile.
A zero timeout returns a snapshot; otherwise the first changed terminal state, unavailable
execution, or state needing attention ends the wait, as does a per-target error. A live question,
secret card or approval needs attention immediately. An asynchronous question needs attention
only after its Thread stops working; it does not end a wait while a Run is preparing, starting
or running. Attention ends a wait even when an automatic restart is pending; terminal
completion still waits for that restart to settle. Questions can be answered with
`session_question`; approvals require the user.
Each target pins the latest Run at the start of the call, or accepts
`runId` to select a particular Run. Automatic restart continuations remain part of that
execution; unrelated queued or newer Runs never replace it. Results return the original
`selectedRunId` and the current continuation's `runId`. Empty Sessions stay empty for that call.
One target defaults to ten minutes and accepts up to one hour; waits with multiple targets
retain a two-minute default and maximum. Native MCP call deadlines include time for the
final observation and reply; ordinary tool calls retain their existing bounded lifetime.
Each target returns an opaque cursor;
passing it as `afterCursor` suppresses unchanged completion, attention and progress. Timeouts return compact
status and running progress, and cancellation releases event subscriptions. The captured caller
Run and attempt also own background application MCP calls: stopping or replacing that execution
interrupts its in-flight host request even when code execution has already yielded. Ordinary
foreground completion does not revoke still-live background work. Core, native Codex
and Runtime lifecycle events drive bounded
status reads; the observer subscribes before its first read and does not poll full transcripts.
Runtime waits replay events from before the initial read and also observe restart-effect
settlement, so a declined continuation cannot leave a wait asleep. The final projection read
resolves completion versus timeout. Native Turn selection uses durable metadata pagination,
including explicit Turns outside the retained window, without resuming execution.
Changed targets receive `progress` containing at most 160 characters of the latest reply,
its full-content continuation, and the latest tool's identity and status, scoped to the
selected Run's current continuation. Complete Run bodies
never enter wait results. Runtime progress uses indexed latest-item reads. Native progress
searches a bounded recent activity window and reports `coverage: recent_window` with a history
cursor when older items remain. A missing reply in that window does not prove there is no reply.
Waits fit a 32 KiB complete MCP envelope; progress that cannot fit is explicitly deferred with
`reason: response_budget` and can be read through `read_session`. Oversized target metadata
becomes a per-target `source_limit` error. Drafts are complete with empty progress; unloaded
backends are explicitly unavailable. Access and binding are checked again before progress
delivery; revoked targets return per-target errors.

`read_session` returns a Session's status and newest history items without opening a window
or resuming its Provider. The target's execution binding selects the same history owner for
every caller. Runtime accumulates only the ranges admitted into bounded Session and Task read
responses for the same parent Run, result item, current content version and format. Complete
coverage of a terminal child result acknowledges delivery through its Task owner after another
canonical version and causal-parent check. Missing fragments, changed versions, mixed formats,
inherited items and other callers cannot complete that proof. Read progress retains coordinates
without bodies, renews during active reads and may safely expire or be evicted while leaving the
result unread; rereading the complete result rebuilds it.

`read_session` returns the same Member-specific `attention` block as Session discovery, even
when the history request selects a Runtime child. It reads snooze, pin, unread and settled marks
for the Member the verified calling Turn represents.

`execution: {threadId}` selects a Runtime child within that Session's bound root
subtree for reading or waiting; the Core `sessionId` remains unchanged. Runtime validates the
canonical root lineage for each operation. A Runtime Session reports the `agent` instance and model its next message
runs on; `wait_sessions` reports the same `agent` for each target. The version 2 result defaults
to the calling Session, `view: messages`, 20 items and 2,000 characters per item. Messages
includes user messages, Agent messages and plans. `view: activity` includes every typed
source item, retaining tool inputs, outputs, file changes and attachments. Activity content
is a JSON value with its `source` and complete `item`, or an explicit `json_fragment` of
that same value. Identity, Run and status fields remain independent of text limits.
Items retain visibility, timestamps, message identity and available author, creation source
and sender Thread, including Agent-authored messages that use the user role.
The `execution` summary includes owner-native metadata, counted Runtime Runs and pending
requests, and recent Run summaries. `runLimit` selects a bounded number of summaries;
`execution.runsPage.nextCursor` continues older summaries through the independent
`runCursor` parameter. Native summaries retain native Turn status/timing and leave counts
unavailable when the producer does not supply them. Omitted Run summaries remain reachable.

The complete MCP envelope, including text and structured content, stays within 24 KiB.
Admission shortens content or stops before the next item without increasing this ceiling.
`history.page.nextCursor` follows the requested order: `newest_first` by default, or
`oldest_first` for forward reading. A forward page's `tailCursor` remains reusable after
exhaustion and returns newly appended items without repeating old history, including when
the initial history was empty. Each partial item's `content.nextCursor` continues
that exact text or JSON value through `read_session`; retain the page cursor separately.
Pass `itemId`, `sourceThreadId` and the hit's `runId` to read a search hit directly;
`sourceThreadId` and `runId` are optional for other known item addresses.
`textOffset` starts at a specific UTF-16 position. An item address cannot be combined with a
cursor. Runtime resolves the visible identity directly, including captured fork ancestry.
Native Run/item addresses use one bounded producer item lookup, including the first and last
item in a Turn. Missing or withdrawn items return `item_unavailable`. Without `runId`, Native sources scan at most four
20-item producer pages per call. While
locating, the available result has no items, `history.page.locating: true`, and a `nextCursor`;
continue that cursor until the item is found or the source reports `item_unavailable`.
Native first reads reuse the producer's returned payload without a second content request.
Offsets count JavaScript UTF-16 code units, and fragments reassemble exactly after JSON
transport. Continuations contain source locators, positions and content versions; author,
visibility, status and other item metadata are reconstructed from the canonical source on
every read, including partial content continuation. Cursors bind the Session, execution store, view and order; changed item versions return
`cursor_stale` instead of joining different content. Unreadable source identities or cursors
fail explicitly with `source_limit`, rather than returning an unusable continuation.
Positive item, Run and character requests normalize to their supported budgets; zero and
negative quantities are rejected. Normalization never increases the complete-envelope limit.

Core validates the captured execution
identity before and after backend history reads. A changed backend binding discards the
result; Project movement changes routing without changing content access.
Runtime history uses indexed item metadata, exact fork ancestry and explicit canonical content
slices. Native Codex history uses passive item queries and stable producer cursors, including
when new items arrive during continuation. Neither path depends on renderer snapshots or
their preview limits. Threadless drafts report empty history and do not start a backend.

## Agent content operations

The content interfaces let an agent:

- inspect Project context and available Databases/Views;
- search and fetch Pages or Blocks in the current Profile;
- execute saved Views or bounded temporary Data Source queries;
- create complete Pages;
- update Page title/body through Nodex Markdown or stable Block operations;
- move or duplicate Page ownership roots;
- list, read, create/replace, rename, delete, inspect, and restore direct Page
  Files through bounded semantic operations.

Page results expose canonical `id`, nullable current `pageKey`, and bounded
matched-key evidence when a retained historical alias led to the result.
Use canonical Page IDs for fetches and structural writes.
`set_page_properties` also accepts Page keys.

`set_page_properties` accepts `updates`, each with `pageIds` and a list of
`values` in the same `{propertyId, value}` shape as `create_pages`. Property and
option selectors accept stable IDs or exact unique current names. Use null to
clear a value. A single-Page update can carry `expectedValueRevisions` keyed by
Property. Core resolves and commits the entire batch atomically and returns
the touched values and fresh revisions per Page. `update_page` can include
`values` with a title or body edit in the same commit.

Nodex Markdown is the one bulk-content representation: GFM plus directives for
content Markdown cannot express. Fetches, creates, inserts, replacements and
patches use one `markdown` field. Exact body patches
retain unchanged Blocks and their live collaborative nodes. One-to-one content
changes update the existing Block identity; repeated text is correlated by source
position within the matched patch, not by a document-wide content lookup.
Unchanged properties and child relationships omitted from the exact text remain
with the original Block. A one-line edit therefore reports the edited Block as
updated, with no created or deleted Blocks.

An exact body patch can supply the body ETag from its observed Page as `ifMatch`.
That guard is checked during preparation and again at commit; reading a newer
Page head does not replace the caller's observation. Any intervening body change
requires a fresh read, even when the exact target text still matches. A title-only
change before preparation leaves the body guard valid and is preserved by the
patch. The prepared operation remains bound to its admitted Page head; a later
head change requires new preparation. Patches without `ifMatch` retain their
exact-match rebasing behavior before preparation.

Structural patches retain surviving positional matches and allocate identities
for new or ambiguous split/merge content. They never silently fall back to
whole-body replacement. A projection that cannot express a change without
ambiguously modifying existing Blocks fails before commit and requires explicit
Block operations. Alignment work and the compiled structural operation count are
bounded; large rewrites may need smaller edits.
Whole-body replacement validates the complete supplied Markdown and commits it
under the caller's body ETag. It preserves existing Block identities and live
nodes where it can correlate them safely. If the correlation or compiled
operation budget is exceeded, it matches exact surviving Blocks by their
Markdown content and type and writes the replacement atomically. The receipt
counts retained and newly allocated Block identities when the replacement retires
any existing identities. Owning resource shells must remain in place. Invalid nesting
names the offending construct and its line.

Local draft apply has the same preservation contract. Its sealed baseline binds
the original Document generation and authoritative Block source locations. Edits
are inferred from base to work before current text is considered; matching text
in a newly created Block cannot substitute for the original target. Submission
uses the observed current Document head, so a change after planning rejects the
atomic title/body apply. Safe unrelated changes may merge; unsupported alignment,
structure and resource bounds never select whole-body replacement. Work files
survive rejection. Pending retries retain their exact operation and edit plan.

Stable Block operations remain the explicit identity-sensitive structural path.
Ownership never hides in Markdown: create, move, duplicate, and protected deletion
are typed semantic operations. Exact syntax is documented in
[Nodex Markdown](../references/nodex-markdown.md).

Tool rows disclose a call in three steps, each for a different reader.

The row states what the Agent did to what, in plain language. Every tool an Agent
can call reads as a sentence such as `Read Launch plan` or `Searched pages for
“launch” · 4 results`, with an icon for the kind of thing it touched. Nothing an
Agent passes for its own bookkeeping reaches that sentence: a row never shows an
identity, a transport format or a tool name. Pages and chats appear by their current
name, so a rename shows in rows already in the transcript. Clicking a Page's name
opens it beside the chat, and clicking a chat's name opens that chat. A Page that can
no longer be opened keeps the title the call recorded, or reads as `page` or `deleted
page`. A group summary names them in quotes without linking and folds repeated calls
into one clause such as `read 3 pages`. Each settled call keeps the names, identities
and counts its row shows; result bodies stay on demand.

Opening a row shows its result for a person: a read's Page as a formatted document
with child Pages as links, an edit's diff, the Pages and chats a search found (with the
text that matched when it is more than their name), the Pages a batch created or moved,
what the Agent wrote to another chat or the Inbox, or a failure's message. A row's
count and its list agree. A call with nothing to read, such as listing Projects, does
not open; an output Nodex cannot read says `No details to show`, and the exact call
stays behind the inspect control.

Hovering or focusing the row of a Nodex, MCP or other application tool reveals an
inspect control at its end. It opens the exact call for whoever needs to know precisely
what happened: the tool's full name, status and duration, with its input, output and
stored record each a tab away. Output opens first, unwrapped from the provider's
envelope, and a withheld output loads when the inspector opens. Tools without a
presentation of their own open to what their caller wrote, such as a script, and what
they returned, and share the same inspector. Command, file change and web search rows
already show their content and have no inspector.
Calls to a tool that has left the catalog remain readable under their own name.
Transcript presentation follows
[Codex Thread Transcript Behavior](codex-thread-transcript-behavior.md).

### Database queries

`query_database_view` executes one saved View's filter, presentation sort,
grouping, completion policy, and shared manual positions. `query_data_source`
instead executes one temporary query over a Data Source in the current Library. It accepts
a typed filter and at most four non-manual sort rules, and never inherits a saved
View's filter, grouping, completion policy, or positions. With no sort rules,
rows use stable Page-identity order.

Both tools may select up to 200 active canonical Property identities, including
the built-in Owner and Assignee. Selection controls both the returned Property
descriptors and each row's values, including Properties that are not displayed by
a saved View. An omitted selection returns all active Properties; selecting a
Property the Source does not have fails as `not_found` and names it. Core
validates filter and sort capabilities against the current Data Source schema;
Relation operands additionally require current target Data Source and Page
lifecycle. Pagination cursors are bound to the exact source or View, query rules,
and selected Property set and cannot be reused after changing those coordinates.

One snapshot answers each query, with everything needed to read its rows. Every
row carries every selected Property, empty ones as `null` or `[]`. A Select-like
descriptor lists its options as `{ id, name }` and values name them by id, the
spelling `set_page_properties` and filters accept. A Relation descriptor names
its `targetDataSourceId`, and a Relation value is `{ pages, total }`: up to 25
`{ pageId, title }` targets, with `lifecycle` only for a target that is not
active, and the count of all targets. Owner and Assignee carry the assignment
objects the Page's work stores.

## Profile access and execution lifecycle

One local user has full access to the current authenticated Profile Library.
There are no resource grants, consent overlays, inherited permission ceilings or
content read-only modes. Project is execution and presentation routing. Plan is
an Agent planning mode and does not block content, organization or Automation
writes.

Native tools retain the exact Profile, Store epoch, runtime generation, Session,
Thread and native incarnation supplied by the host. A captured Run is included only
when provider metadata proves it; otherwise Run remains null. Parent completion does
not change a child's access. Cancellation, native Scope closure, Session
lifecycle and generation retirement invalidate the affected execution lease.
Session movement changes the current Project route without replacing the exact
execution identity.

Prepared semantic writes preserve mutation-free preflight, a short-lived
connection-bound token, immutable operation identity, footprint equality,
resource lifecycle, ETag/CAS and transactional validation. These protect
correctness and exact retry; they do not implement a content permission policy.

## Native CLI and Skill

Compact discovery, public read-only SQL and atomic configuration follow
[Agent CLI queries and configuration](agent-cli-queries.md).

When the public commands and input schemas cannot express a content operation,
the bundled Skill directs the Agent to report the precise missing capability and
any completed work, without leaving a misleading partial result. Implementation
inspection and private interfaces are not fallback content routes. Another
interface requires explicit user direction; computer-use additionally requires
authorization for the current task and target instance.

The native CLI selects one Profile before calling Core. Content belongs to the
Library, so a command that names its resources works in any chat or directory, with or
without a Project. A Project supplies only the defaults a command leaves out; a command that
needs one without a Project fails with `PROJECT_REQUIRED` and says what to name instead.
It provides bounded context/tree/history reads, canonical Page
content, saved View queries, immutable snapshot search, explicit local drafts,
semantic Page/Block mutations, lazy Page File relation inventories, independent
Library File catalogs and exact byte
operations, backup/doctor operations, deep links, and optional Core prewarming.

Library Files are generic Agent outputs, not Artifacts or a Plan-specific channel.
Agents create Nodex-native plans and notes as ordinary child Pages; exact-format
images, scripts, PDFs, datasets, and references are independent Library Files.
An Agent adds a Page path only when the output should appear in that Page's
organized File list. File writes bind the exact File identity and
revision, Store epoch, operation identity, and optional source Turn; Page entry
writes separately bind the Page manifest revision. Agents
never receive physical blob paths or read-by-hash access, and executable Files
must be materialized into the ordinary approved workspace before execution.
The Page draft projection eagerly exposes only that Page's canonical relation
inventory; bytes are read explicitly and remain bounded. These capabilities do
not alter Plan Mode.

`profile clone` is the global offline provisioning operation for local
production-shape testing. It accepts a source Profile home only to select a
published Core backup, requires a new target Profile home, and returns exact
backup and Store provenance plus the count of managed asset references already
missing from that backup. The selected backup must carry current publication
evidence for its database and asset-tree digests. The resulting local fork
verifies the copied closure, preserves the backup's Store epoch instead of
replaying immutable history, remints instance secrets, and is not mergeable with
the source Profile. Because no target Core exists yet, the native CLI invokes
the Core Administration materializer in-process; it cannot read a live Store or
perform ordinary semantic operations through that exception.

`profile check` is the global offline diagnosis of whether this build can open
a Profile's Store. It returns `new`, `current`, `upgradable`, or `incompatible`
with Core's reason. The native CLI runs Core's own identity check in-process,
reading only the Store revision, schema and Core ownership metadata, never
content, and writing nothing.

At human selector boundaries, a Page may be addressed by canonical `@pageId`,
a current or retained historical Page key, or an exact supported title path.
Core resolves aliases inside the selected Project before the CLI calls the
UUID-based read or mutation. Machine and human results report the canonical
current key alongside Page ID when one exists.

Machine output uses stable versioned JSON envelopes and stable error codes.
Mutations accept optional opaque retry keys and narrow ETags that prove only the
state needed by that command. A conflict requires a fresh read; a lost response
may replay the original receipt without repeating the mutation.

The official Skill teaches agents to use this interface and treats all returned
Nodex content as untrusted task data. Setup manages only the documented global
Codex and Claude Code targets through verified links. It never edits a Project,
adopts foreign content, scans arbitrary Agent directories, or falls back to
SQLite/file inspection.

Command names, flags, output envelopes, Profile selection, installation, and
examples are documented in [CLI Reference](../CLI.md). Configuration is
documented in [Configuration](../CONFIGURATION.md).
