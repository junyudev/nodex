# Agent Runtime

Agent Runtime owns execution Threads, Runs, provider sessions, queued work,
delegated tasks, transcripts, command receipts and execution recovery. It runs
outside Electron Main and writes a dedicated `agent-runtime.sqlite` database
beneath its absolute home. Content and desktop capabilities remain host-owned.

The process starts with `--home <absolute-directory> --cwd <execution-directory>`. Its first
stdin line is the bootstrap frame (`type: "bootstrap"`, see `src/nodex/Bootstrap.ts`); the
process refuses to start without it. Its `providers` map carries the provider instances; each
entry selects the `codex`, `claudeAgent`, `opencode`, `antigravity` or `acpRegistry` driver and its canonical settings.
Named instances retain independent executables, homes and environments.
ACP instances can set `config.inheritEnvironment: false`; their supplied environment is then the
complete native environment, including any explicitly selected authentication or proxy values.
`providers.configure` replaces the in-memory instance map. Idle changes apply immediately;
foreground and native background work retain their current instance until their work ends.
Configuration values do not enter command receipts or the execution database.

The process accepts one JSON request per stdin line and writes JSON responses and
notifications to stdout. Diagnostics use stderr. The public contract is
[`src/nodex/Interface.ts`](src/nodex/Interface.ts). A `ready` notification includes
its persisted identity, process generation, database path and credential-protected loopback MCP
endpoint. Recovery completes before readiness and command admission.

Windows of the Host's personal Space read chats over the reader route `/reader` on the same
loopback HTTP server; [`src/nodex/ReaderProtocol.ts`](src/nodex/ReaderProtocol.ts) is its
contract. The Host grants a window with `readers.grant`: a grant id, the SHA-256 of a 256-bit
token and the window's exact origin, answered with the reader's address. `readers.revoke` ends a
grant and closes its readers; grants live in memory and end with the process. A reader presents
its token in its first frame within five seconds, from the granted `Origin`, and is welcomed with
the Runtime identity. It may then request only the reads `READER_METHODS` lists. They default to
`interactive`, share each class's running slots with the Host's requests and wait in the
reader's own bounded queue, so readers never crowd the Host's commands out of theirs. Any other
frame closes the reader. Observations a reader opens deliver only to it and end when it closes.
`readers.activity` counts connected readers; the Host treats a connected reader as work and keeps
the process running.

`thread.snapshot` reads the bounded SQL history window and emits a compact wire
projection with cursor and omission markers. `thread.history` follows an opaque
cursor. `thread.item` hydrates one item's bounded detail, verifying captured ancestry for inherited
fork items. `thread.item.full` returns the explicitly requested canonical item for copy/export,
up to the single-response budget of 15 MiB. Event observations carry
wire-projected updates, so large tool output is fetched on demand. File changes keep each file's
path, operation and measured line counts on the wire and mark `outputOmitted` when they withhold
diffs; `thread.item` returns the diffs, withholding whole any diff past the per-item budget. There
is no public full-transcript snapshot operation.

Tool-result pictures and typed audio are read through `thread.attachment` at
`tool-result:<contentIndex>`. The timeline withholds the output body. Bounded detail
keeps the original audio position with empty `data` or `audioUrl` and includes
`attachmentAvailable: true` only when the attachment can be served. Supported
audio types are WAV, x-WAV, MPEG, MP4, AAC, x-M4A, Ogg, Opus, FLAC, and WebM.
An audio attachment carries at most 14 MiB of base64 (10.5 MiB decoded), leaving
space for its response envelope in the 16 MiB Runtime frame. Full-item reads
remain subject to their separate aggregate budget.

`thread.read` and `thread.authority` expose control metadata without hydrating history.
Authority includes the Thread's resolved execution directory, branch and workspace path.
`thread.usage` adds up what a chat and its subagents used and where its working time went, or one Run's
part of it. It reads the per-request records in `orchestration_v2_model_requests`, which adapters
report through `model_request.reported` and which never enter the event log.
`tasks.overview` pages active and completed task metadata independently, starting with four active
and ten completed tasks; prompts, progress and result bodies are never read for this overview.
`execution.activity` exposes the active Run's durable Readback: its first complete root-execution
opening statement, capped at 4,000 characters. Explicit commentary qualifies immediately; unknown
phase requires a later normalized action. Reasoning and proposed plan text alone do not qualify.
Structured questions, explicit final answers, children and superseded executions are excluded. The Run retains
its explicit person-admission fact across queues and restart continuations; steering never changes it.
The write-once projection survives Runtime restarts and activity reads never scan transcripts.
Each root's `updatedAt` is its live tree's latest progress, so a parent waiting on delegated work
stays current while that work moves.
`quietExpected` marks a live tree where a command or Monitor runs, or a reply waits out a usage limit, and no Run acts outside a tool call.
`execution.observe` emits Run status and Thread deletion metadata plus compact root-activity changes,
including the committed item that first records a Readback (coalesced within 50 ms); filtered observers use
type-specific SQL queries and live channels before retaining events. Every subscription returns
its explicit ownership token for scoped cancellation.

The process registers the five provider drivers and the task tools described below. OpenCode instances
select their native 1.x or 2.x adapter from their executable. ACP's stdio bridge commands use
a separate entry path without acquiring the engine or provider runtimes.
The engine is the single production composition `layerProduction` in
`src/orchestration-v2/runtimeLayer.ts`: execution services, the provider continuation worker and
hourly pruning of settled outbox receipts older than seven days (failed receipts and cancelled
provider retirements remain). `src/nodex/Runtime.ts` supplies only platform capabilities and
explicit policy overrides, and parked workers start after startup recovery completes. Desktop
launch, worktree setup, content operations, scheduled tasks and usage-limit auto-resume remain
host-owned. The public Runtime service composes ACP management and native session import around
the engine; the host links imported Threads to product Sessions.

A message that its Mods still have to rewrite waits outside the effect workers: its delivery is claimed,
held, and released once the rewritten words are stored. A held delivery keeps its place among the
deliveries of its Thread, and a rollback waits for it; every other effect passes it. Stop, or the end
of the process, cancels it like any other delivery.

## Provider setup

Antigravity instances use `driver: "antigravity"` and canonical `AntigravitySettings`:
`authMethod` (`oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`),
`apiKey`, `gcpProject`, `gcpLocation`, `binaryPath`, and an empty `customModels` array. No default
Antigravity instance is created. Supply enablement on the
instance envelope. Each instance owns an isolated profile beneath the Runtime home; the
managed executable is shared through immutable releases and process leases.

`providers.read` reports status, account, capabilities, models and subscription usage limits;
`refresh: true` rechecks named instances, and with `waitForChecks: true` it answers once their
model lists were read again too. `providers.models.refresh` discovers native models, then refreshes
status. `host-presence.report` tells the Runtime whether someone is at one of the Host's windows;
[scheduled checks](../../docs/product-specs/agent-backend-behavior.md#agent-readiness) wait for
them, and until the first report nobody is there. `providers.skills.read` returns native and Host-delivered skills.
`providers.usage.scan` reads billed requests for a configured scan-capable provider in the
half-open `[sinceMs, untilMs)` window, returning source coverage and records for Host Insights.

`providers.auth.read/start/respond/complete/cancel` use the existing provider auth contracts
plus `ownerId`, a stable opaque identifier for the Host's setup interaction. Responses use the
`AgentAcpAuthentication` envelope: `runtimeGeneration`, `configurationRevision`, monotonically
increasing `revision`, and `cancellable`. Start begins the flow; poll `read` until it returns the
URL or interaction the Host should present. Open browser URLs only in the Host; forward
callbacks with the matching `flowId` to `complete`. Cancellation and callbacks are owner-scoped.
`providers.logout` signs out through the provider controller and stops sessions sharing its credentials.

`providers.install.read` passively inspects the driver (`driver: "antigravity"`), reporting
managed, PATH and configured executable choices, compatibility, cached updates, platform support,
and leases/removal blockers. With `refresh: true`, it also reads external executable versions.
Only an install or update discovers a release.
`providers.install.start` installs or updates; `providers.install.remove` removes the shared managed
installation. Both accept a Host-chosen `operationId` and driver, including before accounts exist.
Their operation envelope contains `runtimeGeneration`, increasing `revision`, `cancellable`,
`phase`, bounded progress and a safe result/error. Poll `providers.install.operation.read` and
cancel with `providers.install.operation.cancel`, passing that operation ID.

`providers.read` compares an installed CLI with its latest release in `versionAdvisory`, whose
`canUpdate` says whether the Runtime knows the tool that installed it. `providers.update` runs that
tool for `instanceId` and answers the `version` the Agent then reports. One update runs at a time;
`updateState` marks every instance on that installation meanwhile, and all of them are checked
again afterwards. It fails with the updater's own reason when the version did not move. The Host
offers it for installations people own, never for a pinned executable.

Poll auth reads while setup is visible; setup operations add no notification stream. Deferred
configuration refuses new setup work; reads, callbacks and cancellation continue against the
retained controller. Active sign-in keeps its instance alive until it settles. Installations and
auth flows continue independently of request lifetime and close with their Runtime scope.

Antigravity receives Host instructions through its negotiated system-prompt append; older agents
receive the prompt wrapper. Instructions are delivered through one path per Turn. Native subagent
batches appear in the normal task projection; `native-child-work.read` loads their proven native
child transcripts on demand. These native children are read-only. Model admission uses the same
Host policy as other drivers; provider-internal child selection has no separate pre-launch hook.

Agent Platform uses the configured API key; host application-default credentials are not imported.

## Agent tools

Every provider attaches one MCP server named `nodex_app` (`NODEX_APP_MCP_SERVER` in
`src/mcp/NodexAppMcpServer.ts`). Claude reports its calls as `mcp__nodex_app__<tool>`, Codex as
server `nodex_app` with the bare tool name, OpenCode as `nodex_app_<tool>` or
`nodex_app-<thread>_<tool>`. The server carries two families. Host Session and content tools
address product Sessions by sessionId. The Runtime's task tools select delegated children by
taskId only; canonical history retains source Thread provenance without granting target selection
by those source identities.

| Tool                | Purpose                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| `list_agent_models` | Provider instances, models and options a task can run, and what it inherits                                 |
| `delegate_task`     | Start a child task (`async` by default; `wait` blocks up to `timeoutMs`)                                    |
| `task_status`       | Read status and result; reading a settled result acknowledges its wake                                      |
| `task_wait`         | Wait for a task to settle within a bounded budget                                                           |
| `task_send`         | Follow up in a delegated conversation; the turn's task is `taskId`, the conversation's `conversationTaskId` |
| `task_read`         | Page a task's conversation, or the caller's own when `taskId` is omitted                                    |
| `task_cancel`       | Stop a task like a user Stop, including the tasks it delegated                                              |
| `update_steps`      | Show the person the goal and steps of a chat's work, for its own Agent when its provider keeps no list      |
| `stop_workflow`     | Stop a Claude workflow the caller's own conversation started                                                |

Task tools resolve a taskId to its conversation through the indexed task owner, then reuse the
conversation read, send and acknowledgement logic. Mutations keep stable command identities
admitted from an optional opaque `idempotencyKey` (1–128 characters) or derived from the native call. Explicit keys retain one host-issued identity for seven days across Turns, provider reconnections and restarts; identical retries replay durable receipts, while changed arguments fail before execution.
Session and Task history share typed activity, stable page and content cursors, forward tails,
version checks and complete-response admission; Task result acknowledgement remains delegation-owned.
`src/nodex/Instructions.ts` is the guidance every provider receives for these tools.

## Host bridge

The bootstrap frame's `hostTools` supplies the host's MCP tool descriptors and
activates Turn admission; provider credentials never enter the process environment.
Before native execution, `host.request` with operation `turn.prepare` sends the exact project, Thread, Run, attempt, provider session and
native generation to the host. The host replies with `host.result` and optional
trusted instructions. The same callback channel proxies host tool calls and
preserves observed native Turn and MCP request metadata. Responses bypass the
bounded command queue so native execution can await host decisions without
blocking its replies.
`attachments.import` and `thread.message-stage` copy Host resources from absolute local paths.
An image attachment stores a copy up to 10 MiB and may record its dimensions. It can also
reference a person's original file in place or keep a chat-owned original, up to 64 MiB.
A separate original contributes its contents and, for a referenced file, its path to the
attachment identity. Attachment reads return the stored copy path and include the separate
original path while it resolves. Codex takes a local image path, Claude Code takes original
bytes, and other drivers use the stored copy for inline image input.
Deleting a Thread removes both files only after the last live Thread reference is gone.
An indexed reference table includes forks whose captured Run prefix contains the message.

Before opening SQLite, every runtime holds an exclusive SQLite lock on
`<home>/.writer.lock/lock`. The operating system releases it when the process exits, however
it exits, so a killed writer leaves nothing to recover, and the lock file is never deleted.
A private `owner.json` beside it names the holder's PID, start time and executable for
diagnostics only. Startup retries contention briefly to allow the previous writer to release
the lock. A runtime whose Host stops reading stdout stops as on stdin EOF.

All Agents can read and write the current Profile across Projects and Sessions. Native execution
follows each Thread's runtime mode (`approval-required`, `auto` or `full-access`); provider
adapters map it to native enforcement, and native permission requests become pending approvals
answered through `runtime-request.respond`. Plan selects planning intent independently.
Utilities run read-only without prompts; information questions still await a user answer.
Project coordinates determine placement, working directory, list selection and lifecycle.
Ordinary Session creation binds its product identity before the first Run begins.

Each Thread has a separate application MCP credential for each provider instance. A pooled
provider process uses a separate credential for each Thread it serves. MCP profiles remain bound
to the native incarnation that initialized them, and that live incarnation admits each call.
Native call metadata attributes a call to its original Run and attempt, including background work
after its parent Turn ends. A call whose metadata is missing or no longer registered is admitted
with its Session identity and no Run; only OpenCode, whose server connection serves several
Threads, requires metadata to name the Thread. Each call revalidates its incarnation and, when
attributed, its Run. Cancellation and incarnation retirement invalidate old calls. Independent native notifications and HTTP ingress use a bounded registration barrier,
so a request never borrows a newer foreground Run. Closing an incarnation removes its HTTP
profiles and call registrations. Admission retains at most 4096 profiles and 128 native calls.

Stable command identities and durable transactional receipts replay accepted results across
retries and reconnects. Accepted no-op commands also retain a receipt. Scratch launch retries
read the accepted creation workspace. Rollback selects its original accepted target and shares
the Thread's command lane across native work, preventing a delayed rollback from erasing a newer Run.
Attachment publication preserves existing copies; pending uploads use content-derived identities
and serialize admission through rollback. Context compaction creates one durable maintenance Run
per request and uses the normal native lifecycle and Host preparation boundary.
Claude custom model traits are compiled at the native boundary, including thinking-off effort
limits and permitted context-window suffixes.

Codex uses the repository release lock for managed installation and the shared
`@nodex/effect-codex-app-server` schema and RPC exports. The repository
`codex:schemas:generate` and `codex:schemas:verify` commands cover both Desktop and
Agent Runtime consumers; this package has no separate protocol pin or generator.

The package retains provider replay fixtures and lifecycle, transaction, recovery,
delegation and bounded-transport verification. Run focused tests with this package's
`vite.config.ts`. Its strict TypeScript configuration is independent of Electron
and renderer projects.

Tests ported from the upstream source keep its file names and layout and run in the
default tier on every change, as upstream runs them. Most are regression tests for
provider protocol behavior, and a one-to-one layout lets an upstream patch carry its
tests with it. Keep their time down with weighted CI shards rather than by merging,
splitting or deferring them.

Source provenance and license notices are recorded in `UPSTREAM.json` and
`LICENSE.t3code`. Bundled distribution must retain those notices.
Everything else carries Nodex's own name, including code adapted from that source: packages,
service tags, telemetry, and anything a person or an Agent reads. `vp run verify:product-identity`
enforces this; recorded provider transcripts under `testkit/fixtures` keep the words they captured.
