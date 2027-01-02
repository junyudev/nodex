# Reliability

## Purpose

Nodex is reliable when committed local work survives process and window
lifecycle, every current presentation converges on the same semantic state,
and recovery never introduces a second authority or replays stale work into a
new one.

This document is the reliability map and cross-system contract. Detailed
mechanisms live in the focused documents under `docs/reliability/`, product
behavior in `docs/product-specs/`, and executable version/schema/limit values in
code and tests.

## Reliability model

Nodex uses four distinct recovery layers:

1. **Semantic transaction:** Core validates one intent and atomically commits
   canonical state, receipt, history, projection effects, and visibility.
2. **Committed delivery:** the initiating caller admits its committed
   effect immediately; other consumers receive the same fact through durable or
   exact-resource delivery.
3. **Canonical repair:** a gap, stale projection, compacted update, or reconnect
   reloads a bounded current snapshot from the owning Module.
4. **Authority replacement:** whole-Store restore or authority drift rotates the
   Store epoch and relaunches every Adapter; stale transports and local recovery
   state fail closed.

These layers must not substitute for one another. A renderer reread cannot make
an uncommitted command real. An event cursor cannot stand in for a Projection
revision. A projection invalidation cannot validate a stale Profile or Store. A Core generation
reconnect cannot hot-adopt another Store epoch.

## Completion and acknowledgement

A durable mutation is complete when Core commits its transaction and returns or
can replay its immutable receipt. When an authorized apply delivery exists,
Main admits it to the initiating renderer before resolving the feature command.
The later event stream is fanout and recovery, not a second success condition.

Two contracts connect that transport fact to visible completion without
collapsing their owners:

- The exhaustive IPC endpoint contract classifies every channel as query,
  command, or control. A command declares `core_local_commit`, `main_revision`,
  or `plain_result` acknowledgement. LocalCommit and revision commands cannot
  compile unless their result carries the declared evidence; a plain result
  makes no persistence claim.
- The renderer semantic command contract names the owning Module and selects
  receipt-fenced projection, local Document replica, local Canvas outbox,
  revision-fenced local state, returned value, or pending operation. That owner
  alone defines immediate presentation, conflict, retry, materialization,
  rendered handoff, and failure.

For receipt-fenced projections, acknowledgement, exact bounded-projection
materialization, and a matching React render handoff are all required before
local presentation settles. Acknowledgement and materialization may arrive in
either order. An older operation's response or observation cannot settle a
newer conflicting intent. Operations without proof of a predictable post-state
remain pending or expose their typed terminal result; transport success is not
presented as invented domain success.

Response loss is handled by retrying the same idempotent intent. The original
receipt is returned without applying the mutation again. Reusing an operation
identity for different intent is a typed collision.

Exact retry history is finite. New operation identities carry a bounded issue
and expiry window; a retry whose receipt has already crossed the durable receipt
floor fails with a typed expiry instead of running again. A rolling cutover
keeps existing legacy receipts replayable for one complete window before a
missing legacy identity becomes an explicit error. Background owners send a refused mutation
again only when Core marks the refusal retryable; an expired or legacy identity is permanent, so
the owner settles its work and surfaces the failure instead of presenting the same identity on
every poll.

A child operation with a durable parent episode derives its bounded identity
from that parent's Core-owned issue coordinate and its own semantic key. In
particular, an Agent tool retry after a Main restart retains the same identity
for its captured execution source and call rather than silently executing again.

A state-idempotent request with no durable retry owner instead receives a fresh
bounded identity at admission and keeps it only for that request's retry
episode. It never uses the target entity's age as the issue time. App-server request and notification admissions mint a fresh occurrence identity for each event, including in a long-running host; derived Core mutations retain that occurrence as their final issue coordinate, after any Thread or other target identity. After a crash,
the owner reads authoritative state first and starts a new episode only when the
earlier mutation is known not to have committed.

Optimistic presentation may continue after acknowledgement until a bounded
projection materializes the committed result. The optimistic owner must remain
semantic and identity-keyed; it cannot infer canonical success from elapsed
time, a broad cursor, or the disappearance of a component.

Sending is the earlier form of the same rule. Before any asynchronous Session
retarget, workspace preparation, Thread creation, model-choice write or IPC wait,
the renderer owns one immutable outgoing-message projection keyed by `launchId` and
`clientUserMessageId`, for a new chat's first message, a message to an existing chat
and a queued or steering follow-up alike. Draft cleanup follows that synchronous
publication. The identity crosses Main, the Agent Runtime and any pending-worktree
request as the message's own identity. A matching client identity deduplicates the
renderer-optimistic row, but only the chat's own evidence retires the fallback: a
Turn with a server identity holding the message, or the message's queued Run once
the queue has read it. A chat's deliveries, follow-ups and stops run in the order
made, so nothing overtakes a message still on its way. Route changes, component
remounts, delayed progress from a prior attempt, and backend latency therefore
cannot create an empty or duplicate transcript interval. Neither can the chat's own history:
while it loads, or after it fails to, its loading or failure notice stands above the message
and never in place of the transcript.

Development builds may retain a fixed-capacity causal trace containing only
semantic keys, hashed operation identities, owner/protocol/scope labels, reason
codes, and render tokens. It is diagnostic evidence, not settlement authority;
payloads and unbounded histories are never recorded. Transport never invents a
random identity for diagnostics: the command envelope carries the owner-issued
identity, or the owner supplies the matching trace context explicitly.

Read [LocalCommit and Projection Delivery](reliability/local-commit-and-projections.md)
for Manifest, wake/replay, audience, projection-freshness, visibility, and
Document-effect rules.

## Core and Store lifecycle

One detached Rust Core is the only SQLite and durable Document authority for a
Profile. Electron selects an authenticated compatible generation before
initializing Adapters and never opens the Store itself.

A definitive transport loss may reconnect to a different Core process only
when Profile, Library, and Store epoch remain identical. Stable facades,
schedulers, cursors, and logical subscriptions survive the physical generation.
Repeated failures produce one app-wide unavailable state and a bounded circuit,
not many feature-local retry loops.

Slow is not dead, and only lost truth is fatal. A Core request that times out means Core answered
late, not that it is gone: it is classified `unresponsive` and retryable, and it never replaces or
abandons the running Core. Only positive evidence that canonical truth can no longer be trusted may
end the application: a non-retryable canonical delivery failure, an incompatible protocol, or
authority drift. That evidence is a distinct `CoreTruthLoss` type, the only input
`CoreAuthority.failApplication` accepts, so a timeout, a busy Core or an unexplained failure cannot
be routed to a fatal stop.

The reliable Core event tail advances its cursor only after canonical delivery and checkpoint
success. Every other failure, including a rejected request, closes that physical stream and reopens
from the last durable cursor with growing backoff. Each consecutive late answer while opening
doubles the next attempt's opening deadline, up to one minute, so the tail reconnects on a heavily
loaded machine instead of abandoning every attempt at the same deadline. Lost truth atomically marks
Core authority unavailable, fences every later Core operation with the same typed failure, and
requests `RuntimeFatal`; `connection = failed` is therefore never a mutation-capable half-state.
Member access through the Core relay is a capability of a live Core, not a condition for running: a
relay that cannot register yet keeps retrying in its generation's Scope.

Core, rather than Electron, owns request admission and completion. Interactive
work retains reserved execution capacity while background and maintenance work
use bounded subordinate lanes, and each class has its own admission budget for
queued plus running requests, so a backlog in one class is refused on that
budget and never takes the admission another class needs. A request's class
follows where its work originates: host work is `background` unless it runs
under an entry point where a person is waiting (a renderer invocation, a Member
or phone request, a requested deep link), which grants `interactive` to that
work and the fibers it forks. A mislabel therefore costs latency instead of
competing with the person; an explicit per-call class is reserved for work that
differs from its origin, such as Store maintenance. Requests to the Agent
execution process carry the same class, which gives them their own capacity and
storage lane there ([Execution process supervision](product-specs/agent-runtime-behavior.md#execution-process-supervision)). The desktop host also
bounds its own in-flight requests per class below Core's budgets and queues the
excess locally, so a burst waits within each request's deadline instead of
filling Core's queue. An admission refusal means the request never started:
Core answers it at the transport level with a retry hint, and the host replays
it with backoff inside the same deadline, for reads and mutations alike. Core
logs each refusal episode with the per-class occupancy and the operations
holding admission. One absolute request deadline and cancellation
token reach queued readers, the writer, and SQLite progress handlers. Everything a
request reads, including who is asking, runs inside that admission and its one deadline.
No step may add a shorter limit of its own: on a stalled computer such a limit fails work that
would have finished. Core keeps one read connection for each request it runs, so an
admitted request never queues a second time, and live delivery reads through
connections of its own. Reads that wait take the next connection in the order they arrived. Deadline,
explicit cancellation, overload, and transport loss remain distinct failures;
Electron waits a short liveness grace beyond the semantic deadline before it
may report a transport timeout. Stale interactive searches actively cancel
their Core request as non-error control flow, and Store maintenance is
single-flight across all lanes. A cancelled writer waiter promptly releases its
execution capacity and cannot execute later; class-aware writer scheduling
prioritizes interaction with bounded aging, while maintenance yields between
short slices. SQLite planner statistics are maintained when
the Store opens and after writer use; FTS-backed searches keep the virtual
table as their driving loop even before an existing Store has statistics.
Health evidence includes active and queued requests, per-class queued,
running, and refused counts, admission and execution duration, how long reads
waited for a connection and kept one, and deadline/cancellation/overload counts.
Core logs a read that waited or held its connection for over a second with the
operation that did, at most once every ten seconds.

A person's message is the one intent the desktop host keeps durably before Core or the Agent Runtime
admits it, because nobody can be asked to send it again after a stall, a restart or a crash. The
host's outbox stores one private file per message and tries again while the disk refuses it. It
delivers each chat's messages in the order it accepted them, also after a restart, repeats only
failures marked retryable, and asks whether the chat already has the message before any repeat.
Core and the Runtime recognize the message identity, so a lost answer cannot send it twice. The
outbox holds no chat history: a message leaves it once its chat takes it, the person takes it back,
or a refusal has been shown.

A window the person [saves to the Inbox](product-specs/inbox-behavior.md#saving-a-window) cannot be
captured again once it has changed, so Main keeps it the same way: one private folder with the
picture and the message's identities, written before Core hears of it and removed once Core confirms
the message. The message's words are settled and kept before the first send, so a repeat is the same
message in any display language or time zone. Delivery repeats after 15 seconds, one minute, five minutes and then every 30, and at
launch. When the disk refuses the copy, the save still tries the Inbox at once.

Store migrations accept only exact catalog identities. Core validates the
source, creates a content-addressed SQLite Online Backup, applies the selected
forward step in one atomic live-Store transaction, and validates exact current
physical and semantic authority before readiness. The migration history and
backup retain recovery evidence; current reopen is idempotent. Accepted
source/current identities are executable data owned by the Store catalog,
migration code, snapshot, and tests rather than prose.

A migration that changes physical asset names publishes verified
content-addressed copies and keeps the source names referenced by its SQLite
backup. Migration history records the retained-source count. Those source files
form part of the rollback pair and remain outside ordinary managed-Blob garbage
collection; they may be removed only together with the corresponding migration
backup under an explicit backup-retention operation.

Read [Core Lifecycle and Store Reliability](reliability/core-lifecycle-and-store.md).

## Remote Core reconnect and resume

Remote Core uses HTTPS alongside the private local listener. A listener is
explicitly enabled and keeps Core alive until shutdown. The remote adapter pins
the enrolled certificate on every physical connection and renews hour-long
sessions on demand, with one renewal in flight. Cancelling one request cancels only
its wait for renewal; other requests keep their shared renewal. Ordinary HTTP
deadlines cover waiting for a pooled socket and the complete response, including
slow links that keep sending bytes. TLS and SSE opening also have absolute
deadlines; an open SSE stream instead uses its heartbeat idle bound. A remote
transport admits at most 64 requests waiting for a pooled socket; further calls
receive a typed capacity refusal until the queue drains. Device revocation or Member
removal refuses requests and closes all of that principal's live responses
within seconds. Expiry also closes streams so a new session can be presented.

SSE emits a heartbeat every 15 seconds. The TypeScript remote transport treats
45 seconds without bytes as peer loss. Scoped reconnect uses exponential delay
with jitter, capped at 5 seconds, and resumes at the last successfully delivered
checkpoint's existing `after` cursor. Retention gaps retain the existing resync
contract; certificate, membership and compatibility failures are terminal.
Document/projection streams retain their existing barrier and repair protocols.
A disconnected remote client never stops or replaces the server process.

Semantic content adapters preserve physical transport failures for the Space
authority to recover; projecting them into ordinary command results would hide
the receipt retry boundary.

Network ambiguity does not change mutation identity. Retry the exact operation
and intent; receipts bind the Member rather than a connection or session, so a
session renewal does not duplicate a committed operation. A lost enrollment
response is different: its code has already been consumed, and the Owner must
issue a new invite. No client silently re-enrolls or trusts a new certificate.

## Documents and collaborative state

Exact Page/Block and Canvas subscriptions establish a current-resource live barrier
before canonical engine synchronization. Earlier state comes from state-vector
or full-scene sync; later effects arrive through the addressed lane. Missing or
out-of-order heads, receiver lag, generation changes, and compacted update bytes
produce typed canonical resync rather than guessed content.

A mounted writer acknowledges only durable updates. Each surface keeps its own
selection, undo origins, camera/tools, and ephemeral presence. Structural
operations flush mounted Documents and recheck exact causal heads in the same
transaction that changes ownership or placement.

Semantic history and operational update logs have different retention. Restore
creates a new forward mutation. Deleted-content collection proves complete
unreachability and permanently retires stable identities.

Structural clipboard bundles, editor history recipes, and Block-transfer Undo
recipes are explicit retention roots. An available cut claim keeps its original
identity closure through its clipboard bundle, also once the recipe that could
undo the Cut has been released. Consumed, superseded, or surface-released recipes
drop their normalized retention members.
Their persisted bytes and hashes remain immutable across Document schema
upgrades. Core authenticates the original capability first, then adapts its
materialized Block forest and every dependent root coordinate in memory before
Paste, Undo, or Redo.
Undo and Redo run new forward Core transactions and return fresh single-use
inverse tokens. Releasing history is durable internal housekeeping and does not
publish a content-change event.

Read [Document Sync, History, and Retention](reliability/document-sync-history-and-retention.md).

## Page-key allocation

Page-key allocation is part of the same Core transaction that commits Page
creation or Database placement. Exact receipt replay returns the original
assignment without consuming another number. Failed transactions consume
nothing; committed archive, deletion, or relocation never releases a number.
Cross-Database moves preserve the source assignment and allocate or reuse the
target assignment atomically with membership and projection effects.

Prefix changes are revision-fenced and retain the exact previously allocated
range for historical resolution. Projection repair may temporarily hide a key,
but it cannot synthesize, reserve, renumber, or reclaim one. Whole-Store backup,
restore, validation, and retention cover namespace, prefix, and assignment
authority together. Detailed identity and allocation decisions are recorded in
[ADR 0043](adr/0043-database-scoped-page-keys.md).

## Backup, restore, and maintenance

A Profile backup covers the Store and its managed assets: the content Nodex alone writes.
It is captured online while Agents keep working and never waits for, pauses or coordinates
with any Agent. The execution store and every provider's native history are outside the
closure, and backup never reads a provider home. The initiating renderer allocates a bounded operation
identity before submission and retains the exact normalized command while its
transport outcome is unknown. Main reports `submitted` once it owns the
background operation; durable Core admission may follow asynchronously and is
never inferred from a deadline. If another snapshot already occupies the lane,
Core durably coalesces the requested identity to that job and Main returns the
typed `already_running` outcome. Exact retries, including after Main restart,
therefore reconnect to the original job or replay that coalescence instead of
creating another snapshot. The renderer Backup runtime owns the visible
`submitting -> submitted/progress -> completed | failed | cancelled` lifecycle;
submission is never presented as terminal backup success.

Online database capture copies one pinned WAL read snapshot, so concurrent commits neither
wait for nor restart it. Capture, complete validation, hashing, and asset copying run
outside the serialized Store writer, while short authority checks and final
receipt publication remain transactional. Managed asset files are immutable and become visible only
through same-filesystem atomic publication from a sibling staging directory
outside the backup closure; Core snapshots the database before
enumerating that asset closure, so concurrent materialization can add only an
unreferenced extra file, never omit a file referenced by the captured database.
Restore rewinds content, not conversations. It validates the complete candidate, stops
running replies and retires the execution generation, journals database/WAL/asset
replacement, publishes all-or-nothing, rotates the Store epoch, and relaunches
Electron. Old outboxes, checkpoints, Awareness, and cursors cannot replay across
that epoch. The Session set then follows the execution store's conversations through
Main's coordinate-gated reconciliation.

### Managed File blobs

Main stages captures in private temporary media and input caches. Those caches
are not durable retention roots and are excluded from the Core asset namespace.
Submitted input is retained in Core before transport; queue hydration reconstructs
missing cache entries through an authorized Thread read.

Core publishes bounded File streams through its shared immutable Blob storage.
A private sibling staging file is hashed and fsynced, published without
replacement under a content-addressed name, and verified before its prepared
receipt is registered. The receipt binds Store epoch, Project, operation, hash,
size, and expiry; only the matching domain mutation can consume it. Thread
attachment retention consumes the same receipts without creating Library Files.

Publication holds an owned namespace lease through durable receipt registration.
Snapshots use the same lease, and destructive collection yields while either is
active. Authorized reads open a regular, non-symlink file under that lease and
return the owned handle. A later purge can unlink the name without interrupting
the already authorized stream. An interrupted publication can leave unreferenced
bytes but cannot commit a version pointing to unpublished content.

Whole-Store backup copies the immutable asset tree under the existing snapshot
lease. Restore verifies every retained File version's managed blob size and
SHA-256 before installation. Blob garbage collection computes reachability from
live and retained File versions, queued payloads and their attachments, Thread
input roots, recovery and structural roots, and unexpired receipts. It takes the destructive
side of the snapshot lease, and rechecks the Store coordinate before unlinking;
backup and GC therefore cannot race a reachable blob out of the closure.

Maintenance has one canonical coordinator for integrity, compaction, retention,
collection, and vacuum. It never rewrites immutable receipts/history or removes
pinned revisions, except for content the user asked to erase. An erasure request
tombstones its root, drops every revision of the owned Documents and any open edit
burst in the same transaction, and is collected ahead of trash recency once
nothing outside the closure refers to it; a still-referenced erasure is
rechecked within seconds. Collection runs in the maintenance visibility mode:
it removes only rows no reader can see, so authority guards admit it without
recording a visibility delta. Block collection uses version-fenced current projections and
a commit-fenced WAL reader snapshot rather than reconstructing retained
Document checkpoints for every candidate. Retained tombstones carry bounded,
commit-fenced reevaluation times so candidate scans advance instead of spinning
on an uncollectible prefix. Evidence loading never owns the serialized writer,
and collection releases that writer between bounded candidate slices.

Operational delivery and idempotency evidence is not semantic history. Core
keeps it inside versioned time, row, byte, and global high/low watermarks,
advances durable replay and receipt floors, and prunes it in short self-silent
transactions. A cursor below the replay floor performs canonical resync;
semantic state, user-visible revision history, and pinned recovery roots are not
deleted with the delivery tail. Bounded identity sets and indexed foreign-key
and semantic-reference probes keep each logical deletion slice proportional to
the retained window rather than total historical ledger size. Logical pruning
finishes before time-budgeted incremental page reclamation; current Profiles
opt into incremental auto-vacuum at creation, while existing database header
modes are preserved without an implicit full rewrite.

The embedding application Scope owns the automatic backup and maintenance lanes
through the Space's host kernel. The personal Desktop acquires one kernel; team
Desktop connections acquire none. Kernel acquisition, producer fibers and
Runtime supervision share scoped rollback and shutdown with their embedding
process. Closing that Scope stops producers before their dependencies release.
Changing backup interval or retention replaces only the backup lane; it must not
stop maintenance. Maintenance lanes share a fair FIFO permit with at most one
queued pass per lane; only Core's due-work result may select an idle interval,
and an erasure request wakes the Block lane at once.
Core authority recovery wakes deferred lanes, and process scope close removes
their timers and power-resume listener together.

Read [Backup, Restore, and Maintenance](reliability/backup-restore-and-maintenance.md).

### Words in pictures

Core keeps one row per picture content, added by the transaction that adds the File
version. A background loop takes the newest waiting picture, asks
`nodex-picture-reader` for its words, and publishes them in one short maintenance
transaction that also updates the picture word index. Recognition itself holds no
transaction, and a backlog takes the writer once per picture for a few milliseconds.

The reader is a program of its own at background priority. It serves pictures one at a
time and ends when nothing waits, which returns its memory. It ends itself when
recognition makes no progress for a minute; Core starts another. macOS prepares each
model when the program first uses it, in seconds or, on a busy computer, in many
minutes, so that first use has half an hour. A picture that fails twice is
left for the next Core and counted as not searched. After three such pictures in a row
Core stops asking for ten minutes and search reports pictures as unavailable. A failure
is never stored as a picture without words. A file that is not a readable picture is an
answer and is not tried again.

Deleting the content removes its words by foreign key. A backup contains the words, so
a restored Library is not read again.

## Space host lifecycle

`nodex serve init` prepares the team identity and certificate without listening.
`serve start` admits private administration files and listener policy before it
acquires a native exclusive lifetime lease. It composes one headless kernel,
waits for Core event delivery, and only then opens the remote listener. Status
requires both the held lease and the exact live Core generation; stale status
files cannot make a stopped host appear ready. A replaced generation cannot
remove a newer host's status file.

The foreground host owns one scoped producer graph. Shutdown releases its
producers, Agent Runtime and Core before releasing the lifetime lease. Durable
Work and delivery identities remain the source of restart deduplication.
A replacement Host can reattach to Core's existing matching listener after a
process crash. Changing the listener address or certificate requires a Core
restart. Waiting Host calls use their own bounded queue (eight per Member,
32 per Space) and do not occupy content request slots. Their client timeout
covers Core's long-poll and execution-owner reply deadlines. Team Desktop Session
and Inbox invalidations coalesce into bounded repairs once per second; bursts of
host metadata commits cannot trigger one remote query burst per commit. A lost
handshake after a host restart triggers one shared device reauthentication. Only pinned device-credential renewal can prove withdrawn access: an unknown or
revoked Device or a removed Member. Its typed `remote_access_withdrawn` evidence
fences that Space. An operation refusal, conflict, stale fence or rate limit never
withdraws the connection. Expired sessions and lost handshakes instead carry
`renew_remote_session` evidence, including a session that expires while its mutation
waits for the writer. Structured Module errors preserve that evidence through
semantic adapters; recovery replays the original operation identity. Receipt-owner
refusals carry no renewal evidence. A successful request clears a failed reconnect
attempt even when the original session remains valid.

Remote HTTP 429 responses carry a typed budget dimension, retry delay and
`Retry-After`. Main shares the cooldown, coalesces simultaneous identical reads,
and retries the same mutation identity within a bounded 90-second lifetime.
Waiting requests are capped at 64. Hosted transcripts use targeted Session
invalidations with a 15-second repair for provider-only deltas. Background repairs
retain the loaded transcript, Composer and draft through transient failures.
Hosted answers require Core's current execution observation and the entitled
Member. A stale or unavailable observation refuses an answer until refreshed;
the Host never substitutes its local Owner. The Runtime-verified input message fixes the Run requester at credential
issuance, refining provisional observations. Credential issuance waits briefly
for Member acceptance evidence and refuses a missing proof instead of using a
different Member. Later messages cannot redirect that Run.
Service managers run `serve start --foreground`; installation, credentials and
deployment restrictions are described in [Hosting a team Space](team-space-hosting.md).

## Desktop process lifecycle

Electron performs only platform-required synchronous bootstrap before readiness: Profile paths,
diagnostics, privileged schemes, isolated-run ownership, the single-instance lock, and a lossless
early-event buffer. It does not acquire an application service. After readiness, `MainApp` opens one
Profile-scoped Main resource graph and builds the Core, Codex, Window, IPC, Browser, Terminal,
worker, scheduler, updater, and notification Layers inside it. A required acquisition failure
returns its Cause and rolls back every resource already acquired by that same Scope.
Bootstrap fixes the selected Profile's settings path once. Runtime settings reads and mutations use
that path through one serialized Profile-scoped owner; they never rediscover configuration from the
current directory or OS home. Isolated development and Electron scenarios therefore keep their own
Nodex and Agent homes while inheriting the launcher's normal HOME for Git, SSH, credential helpers,
shells, and user tooling.
The graph acquires canonical Window Session shells before Core opens the Store. Each shell is the
final BrowserWindow and WebContents with restored bounds, native material, final preload, and an
inline parser-time brand frame. Before authority acquisition, only bootstrap IPC exists and the
framework-free renderer waits without importing the Workbench. Post-Core activation attaches full
capabilities to the same WebContents and opens one renderer gate at a time, primary first. A shell
that encounters Core or renderer startup failure stays visible in its branded failure state and can
restart the app; only a renderer document that cannot load at all falls back to native error UI.
Window Session bootstrap, bounds, and layout persistence remain in that pre-Core shell lifetime.
Main reads the Window Session catalog from disk once and then holds it in memory; every change
applies there at once and reaches disk in the background, one write per 200 ms pause, so moving or
resizing a window never waits on the disk. Releasing the window runtime, as every quit does, waits
for the latest catalog to be durable; a crash can lose at most the last pause's layout and bounds.
After full application acquisition, its consumer Scope closes windows and waits for their bounded
renderer flush before releasing application IPC or Core-dependent capabilities. Accepted queue,
document and layout writes therefore keep their persistence services through graceful close.
Before acquisition completes, the pre-Core shell still owns its bootstrap and layout lifetime.
Layer acquisition itself is the application readiness boundary: the acquired `MainApplication`
contains only operations that are valid after startup, with no separate `start` method or
partially initialized controller that can escape the Scope.

`MainShutdown` is the first-wins quit or relaunch decision authority. Normal quit, process signals,
startup rollback, Store restore, and Core authority drift all close the same Profile Scope before
Electron or the development launcher terminates or relaunches the process. Shutdown has no
independent per-subsystem disposer list. Layer dependencies determine release order; keyed child
Scopes release their own resources, and Effect combines finalizer failures into the closing Cause
while continuing the remaining finalizers. Any physical release that can hang owns its bounded
deadline or escalation policy at the platform adapter rather than in a global shutdown coordinator.
Main's Node process capability uses the shared process-tree release boundary on Windows. Cancellation,
timeout, and explicit termination capture the live tree's native process handles, request termination,
and force remaining members after a bounded grace period. Release waits for every captured member to
exit before settling, so its executable and working directory can be removed immediately. A release
deadline failure remains observable; cleanup must not hide it with filesystem retries. POSIX process
group behavior remains owned by the native spawner.
The same first-wins decision races application acquisition and readiness, so a signal or first
`before-quit` during startup interrupts in-flight work and rolls back everything already acquired.
`before-quit` never consults a partially published runtime or performs window cleanup itself; it
only submits that decision. The acquired application's inner Scope first runs its semantic shutdown
preparation while its provided Layers remain alive. Window close and cleanup reporting share one
cached operation with the Window Layer finalizer, including later rollback or release.
Window release stops new admission, requests renderer-aware graceful close in parallel, and then
destroys only the still-live windows at the per-window deadline. Close and destroy outcomes are
reported without allowing one damaged window to block the rest of the resource graph.
An authority-process exit observed after `MainShutdown` has accepted a reason is an expected stop
and is logged as lifecycle information. The same event without an accepted shutdown request remains
an error even when its operating-system exit code is zero, because Core authority disappeared while
the application still expected it to be live.

The process boundary observes one `MainExit`. Normal shutdown retains its first-wins reason and
cleanup report; failure retains the full Effect Cause and its `pre-ready`, `startup`, `runtime`, or
`closing` phase. Fatal Core or Codex truth loss carries its subsystem and original cause into this
boundary, closes application admission first, and is presented as a runtime failure rather than a
misleading startup error. The root observability adapter preserves structured annotations, spans,
fiber identity, and the Cause tree; that root boundary reports fatal typed failures as well as
defects through the existing diagnostics consent policy.

A failed Main process result also attempts a private atomic incident record under
`diagnostics/fatal` in the Profile, independently of ordinary log settings and remote telemetry.
The record retains the phase, bounded nested error classifications, operation, Core generation,
code coordinates without source paths, and cleanup outcome. It omits raw error messages and
arbitrary error properties. Retention is eight records of at most 16 KiB each. Publication has a
two-second deadline; an unavailable filesystem cannot replace the original failure or prevent
its presentation. Remote fatal reporting and final-failure log breadcrumbs use
this same content-free evidence. Cause traversal has an independent visit budget, so deeply
nested containers cannot bypass the record bounds or prevent presentation.

A runtime failure restarts Nodex automatically instead of waiting behind a dialog, because running
chats resume after a restart (see [Agent Runtime behavior](product-specs/agent-runtime-behavior.md)).
The replacement process receives the incident identity, time and cause as one content-free
command-line switch, which also carries the restart budget: at most three automatic restarts within
ten minutes, after which the person decides. The budget therefore holds even when the Profile
cannot record diagnostics. The first window after an automatic restart says once that Nodex
restarted itself, when, and why. Startup failures, a spent budget and closing failures show the
dialog, which identifies the same incident and its saved location, or says when the record could
not be saved; after a runtime failure it offers **Restart Nodex**, which starts a fresh budget.

A view that fails to render never takes more of the window with it than its nearest boundary, and
never needs the window reopened: the boundary offers another attempt and resets when it shows
something else. The React roots of the Workbench and Mini record every such failure, contained or
not, so no boundary can hide one. Main writes the error, its stack and the components around it to
the [local log](product-specs/backend-logging-spec.md#window-rendering), and the renderer reports it
to Sentry when crash reports are active. A failure that repeats within a minute is recorded once.

Process termination signals are lifecycle ingress, not a competing shutdown owner. Electron Main
translates `SIGINT` and `SIGTERM` into the Main shutdown request and waits for Scope release before
asking Electron to quit. The development isolated-run supervisor owns those signals in its own
process, waits for the foreground application group to stop, then drains the exact claimed Core
generation and releases its Profile lease. Neither process entry installs another handler that can
interrupt this transaction halfway through.

The first-run Project bootstrap is one scoped, serialized recovery transaction. It durably records
intent before claiming a source and applying the idempotent Core command; presentation failure leaves
that exact intent recoverable. Closing Main admission prevents a second transaction while allowing
an admitted commit to finish its durable boundary.

Logical control planes have narrower lifetimes under the Profile Scope. A Core event stream advances
its checkpoint only after ordered delivery succeeds. A Codex endpoint generation stops admission,
settles its pending requests, interrupts deadlines, and retires its child before replacement.
Browser guests, PTYs, worker sessions, file watchers, and renderer request fibers are likewise
released by their semantic owner. Supervised isolated runs, including development and packaged-release
verification, release their environment lease only after exact child/Core cleanup is proven. Uncertain
external cleanup fails closed and preserves recoverable state rather than claiming success.

Isolated-run metadata retains exact file types, directory layout, generation and live-process
fences on every host. Windows uses inherited directory ACLs instead of POSIX mode bits;
metadata files are flushed before atomic publication without an unsupported directory fsync.
The same publication rule applies to Window Sessions, persisted preferences, startup journals and
fatal diagnostics, so desktop state creation cannot block Windows startup on directory flushing.

## Runtime-specific recovery

### Local Agent Runtime conversations

Nodex's own programs on its verified Node start with only Nodex's own Node options. A
`NODE_OPTIONS` in the person's environment configures the commands their Agents run, never Agent
execution, the Desktop Tools REPL or the ACP MCP bridge, so an option that Node rejects or a
preload it cannot load does not stop them. Agent execution restores the value before it starts any
child, so Agents' commands still see it.

The Host reports one diagnostic for each failed Agent Runtime startup attempt, even when the
process exits before publishing a generation identity. Desktop sends an error event to Sentry when
crash diagnostics are active. Search for `operation:agent-runtime.start` and filter by
`failure_class`, `exit_code` or `platform`. The process names each failure where it happens: an
exit before readiness reports its exit code even when a pipe noticed first, output the Host cannot
read is `protocol-failed`, and only a pipe that breaks while the process keeps running is
`transport-failed`. The event uses a fixed reason line for each class and excludes raw errors,
environment values, paths, and inherited SDK context. Headless Hosts record the same
classification in their local logs. Normal shutdown, interruption, and an occupied Profile writer
lease do not count as failed starts.

Agent Runtime owns local Thread and Run history, queues, delegated work and command
receipts in its execution store. Core retains the product Session and its immutable
execution reference. Restart recovery reconciles those identities before execution;
Main and renderer projections never become a second conversation writer. Stable
command identities replay durable outcomes rather than creating another Session or
starting the same task again.

The execution store's write cost is proportional to what changed. A projection write assigns only
the columns whose values changed, so an update leaves unrelated indexes alone and an unchanged
item writes nothing. A transaction moves the projection cursor and each Thread's recency once,
however many events it holds. Provider streams share commits: the node, message, turn item and
plan snapshots each Run observes commit together with other streams' queued snapshots, up to 64
snapshots or 1 MiB per transaction, and a later snapshot of the same entity queued in the same
stream replaces an earlier one. A lone snapshot on an idle writer commits at once; nothing waits
for a batch to fill. Requests and their cards, terminals, lifecycle changes and conditional writes
run on their own after their stream's queued snapshots, and any other write waits only for queued
snapshots of the Threads it writes, so a write that follows a snapshot also follows it in the
log.

Recording keeps up on a busy computer because a commit does not wait for the database once per
statement. The writer runs on its own thread, and every trip there and back wakes two threads,
which a busy computer delays by milliseconds each time while every other chat waits its turn. So
one read brings everything a transaction must know before it writes, for every row it was announced
to write: where the log ends, each item's position and the stored rows that repeated snapshots are
compared with. All its writes then travel with the `COMMIT`. A commit normally takes those two
trips whether it holds one event or sixty-four.

Writers take turns in the order they asked, so a chat that commits one thing after another cannot
keep the rest waiting until it is done. The search index has its own connection and takes its turn
in short slices; after a slice that kept a writer waiting, it leaves the database alone for nine
times as long, so rebuilding the index takes about a tenth of the writer while Agents work and
runs at full speed when they do not.

A failure costs only the stream it happened in, which recovers its observation. A snapshot that
fails as it is processed rolls back alone. A write the database refuses is found out only after
its caller moved on, so it undoes its stream's whole part of the shared commit. Events are
published once their commit has kept them, and the other streams' writes stand.

When more is queued than one commit takes, a chat whose transcript is open in a window goes first,
then the person's other chats, then delegated work; work that has waited 30 seconds ranks with the
person's chats. A commit that has run for 100 ms ends early when another write or an open chat is
waiting for none of what is left in it, and what open chats queued meanwhile goes before the rest.

Code-owned row limits and event types are part of the statement text, so a prepared statement is
never compiled again before it runs, and every connection keeps statement journals in memory. A
separate connection checkpoints beside the writer once the WAL holds about 32 MiB, so a page
rewritten by many commits is copied into the database once per checkpoint and no commit waits for
the checkpoint's sync; the writer checkpoints itself only as a backstop at four times that size.
Checkpoints flush the drive's cache, so what they copy survives power loss; the commits since the
last checkpoint are what a crash of the computer can lose. Chat search indexes each message and
command separately, so a change re-indexes only what it touched. Tests gate the WAL pages and the
trips to the writer a representative update costs, alone and shared across concurrent streams, and
fail when a statement is compiled again; see
[ADR 0094](adr/0094-execution-outlives-the-window-and-stores-each-fact-once.md) for the direction
beyond this.

[Claude Code chats outside Nodex](product-specs/external-history-behavior.md) have a database and a
thread of their own, so reading them never waits for the execution store's writer or makes it wait.
A file's new messages commit together with the position after them, so a pass that stops anywhere
resumes at the next file. A file is resumed only where its bytes before the saved position still
match, and is otherwise read again from its start. A home that could not be listed completely marks
no conversation as removed.

Native connection replacement invalidates the old source. Calls retain their exact
Session and, when proved by the Provider, Run and attempt; Session-only calls keep an
unknown Run null. Cancellation and native retirement cannot transfer old calls to
replacement work. History reads remain bounded in SQL before body decoding, and live
gaps recover from persisted cursors. Local voice and prediction use the Session's
managed native connection. Their source checks, pins and late-response cleanup do
not create another execution owner. See [Agent Runtime behavior](product-specs/agent-runtime-behavior.md).

The execution store's size follows current history, not how long a Profile has run. A background
pass deletes events the projections cover once they are a day old, and keeps each stream's newest
event and every event a command committed, so a retry of any age replays exactly. It publishes its
boundary before deleting: a client cursor below it that its thread has moved past fails explicitly
and the client reloads a snapshot, so a gap never passes silently. Passes work in short slices at
10% duty, and a process that stops mid-pass resumes on its next start. New stores return free pages
incrementally. An older store adopts that mode with one VACUUM at startup, once at least a quarter
of it is free; low disk space or a failed attempt leaves it intact and starts normally, and a failed
attempt waits a week before trying again. Projections are not rebuilt from the log, so a projection change must migrate its rows. See
[ADR 0077](adr/0077-bounded-execution-history.md).

The execution process is started lazily and stops when quiet, but recovery stays conservative:
a launch skips starting it only with durable evidence, bound to the exact store files, that it
last stopped with no live or pending work. Unexpected exits restart it within a bounded
sliding-window budget rather than once per user action.

The execution process never outlives its Host. It ends in one order: it admits nothing new, stops
following replies, then closes the Agents' sessions together. Following stops first because a
reply whose session closes while it is followed is recorded as ended, and only a reply recorded as
cut goes on when Nodex opens again. A session that closes then asks Main nothing: the process no
longer reads the answers, so asking would only make quitting wait, and what Main holds for its
lease, such as plugins, ends with the lease. All of it has 15 seconds, after which Main ends the
process. The process's watchdog thread keeps the same limit for when Main cannot: after a force
quit or a crash, even with the control loop stuck. The next start settles whatever such an end left
open.

Main never fails a request to the execution process on elapsed time. It waits on a local pipe
that does not lose frames, so a timer there cannot tell slow from stuck: it would end only Main's
wait while the work continues, report commands that may still commit as failed, and turn a busy
computer into retries that add load. A request settles on its reply or on the end of the process,
and a caller that needs a bound applies one with its own meaning. A caller needs one when it holds
something others wait for or owes the person a prompt outcome: a lock such as a Project lifecycle
gate, sign-out, quit, or ending a voice call. Reaching that bound decides what happens next, such
as stopping the process or releasing the microphone, and does not report a false failure of the
work itself. Being unresponsive is what the person sees, and it never makes a request wait: a
process with one stuck read still serves everything else. Reads that open a chat or the Subagents panel retry temporary failures in Main, where
their types are still known, because the failures that remain, such as Core's own deadline, are
real but brief. Starting is the one transport phase with a budget, because nothing depends on a
process that has not started. Liveness is a separate state with two levels, judged by whatever
waits for the process: Main's own requests, and the reads each window reports as waiting on its
own connection. Any path to the process has to say who waits on it, or a stuck read there is a
silent wait. A busy computer slows the process without stopping it, so busy is explained only
where something waits; unresponsive is reserved for a process that has made no progress for a
minute, measured by its own watchdog thread while its control loop is blocked.
The process keeps that loop free of storage I/O, so commits, checkpoints and cold reads cost
throughput rather than responsiveness. Silence is counted in scheduler ticks, so a stall of Main
or a sleeping computer counts once, and neither lag nor silence ever ends a process on its own.
See
[Execution process supervision](product-specs/agent-runtime-behavior.md#execution-process-supervision).

### Inbox confirmation handoff

Inbox confirmations retain complete dispatch text, the reviewed Page revisions,
the exact target and stable launch/message identities in Core. Main hands local
work to Agent Runtime and settles Core only after durable admission; a lost
reply replays the same command rather than rebuilding input from current Pages
or preferences. Busy chats accept their messages into the Runtime queue. A
durable rejection is an actionable failure rather than an endless transport
retry. Explicit remote native sends do not inherit this admission guarantee:
an uncertain result remains awaiting confirmation instead of being blindly
resubmitted. Inbox deletion removes unsubmitted snapshots but does not recall
messages already accepted by a chat.

### Inbox freshness

The Inbox stream is a Core read model over Inbox entries and their message Pages.
Core announces an Inbox change with every commit that touches what the stream
shows: its own Inbox operations, and any Module's commit to a message Page's
document, title, lifecycle or Database rows. Main adds the dispatched chats'
activity. Each window holds one subscription to that announcement and refreshes
its Inbox queries once per burst of changes; renderers do not subscribe to Page,
Library or Database streams to guess what changed in the Inbox.

### Explicit remote Codex conversations

For an explicitly attached remote conversation, the app-server endpoint generation
is the wire authority, Core Workspace is the durable Thread and execution-metadata
authority, and one private Main Conversation Entity plus causal lane owns each
live Thread generation. Protocol occurrences are generation-fenced before they enter that lane. Endpoint
replacement, failed hydration, or Thread removal settles the old generation's pending requests and
interrupts its buffers and command fibers; recovery seeds durable Core facts, performs a fresh
bounded-tail app-server read, and publishes one complete resident replacement generation. Sidebar summaries
and persisted renderer artifacts are never treated as a second transcript.

Endpoint loss also invalidates every loaded renderer stream role immediately: Main marks the exact
Conversation Entities `needs_resume` and sends targeted transport resets before reconnect. A visible
surface therefore either adopts the replacement generation from canonical history or reaches its
terminal attachment failure state; it cannot remain attached to a dead generation behind a truthful
global reconnect indicator.

The canonical protocol ingress is a supervised application actor with explicit health. Physical
reader/writer/decode failure, application occurrence or settlement overflow, deferred Thread-start
release overflow, and canonical consequence failure all terminate the exact endpoint generation;
an actor defect requests typed runtime shutdown instead of leaving a ready-looking queue without a
consumer. Generated protocol payloads are decoded once at the connection boundary. Internal
extensions remain explicitly tagged and cannot weaken generated-message validation.

Physical JSONL ingress switches to streaming parsing for large lines instead of rejecting them at
a fixed frame size. Its message-count and byte capacities are unbounded by default; size and queue
observations do not impose rejection quotas. WebSocket ingress preserves native message boundaries.
Explicit protocol capacity limits, when configured, terminate that exact endpoint generation rather
than silently dropping a command. Ordinary decoded history pages are admitted by their protocol page
boundaries; excerpt consumers may request a separate byte budget without advancing a rejected cursor.
Main observation hubs use bounded sliding publication
only where subscribers can reread the canonical owner. Terminal output stays complete and ordered
through its active consumer: a full queue pauses the PTY rather than dropping or truncating output,
and reliable command queues likewise use bounded backpressure and surface admission failure.
Before semantic routing, the application Inbox also applies process-wide admission of 4,096
occurrences / 16 MiB and rejects any single occurrence above 2 MiB. Queue and pending-request
references share one reservation ledger, so settlement releases bytes exactly once.
Main's no-renderer fallback coalesces prose/reasoning and command-output deltas in two manager-global
queues. Prose retains its pending deltas until the scheduled flush or explicit completion drain;
command output retains 20,000 UTF-16 code units per key. Queue size does not trigger an early
publication. Completion drains both complete manager batches. Notification ACK attribution is a
separate bounded ledger and does not set the queue's scheduling policy. A live Turn has its own byte budget;
an oversized lifecycle payload is replaced at the first typed Endpoint seam by an explicit overflow
marker instead of entering either the Inbox or observation hub. Thread teardown discards only that
Thread's queued entries.

History fan-out passes through one host scheduler with global, priority, background-lane,
per-conversation, count and expiry rules. Request origin determines coalescing policy. Tail and search pages
are generation-fenced and make cursor progress or fail closed. Active transcript retention keeps each conversation's live tail in a bounded window: owners release settled history above 1,000 resident items toward 500, including for a conversation nobody is viewing, while every mounted view protects its reading boundary. Pending requests, reads in flight, followers and timeline history veto that release; it is not a global byte or item hard cap, because live items and items a read cannot recreate stay resident. Passive owner cleanup retains at most ten inactive owners and releases inactive history after three hours. Complete export has its own bounded one-Turn working set, progress,
cancellation, and idle-job retention, and never mutates the resident snapshot.
Normalized read subscriptions await one callback at a time. Resets with at least 256 map entries are staged in parts and become visible only at commit. Pending changes above 262,144 serialized JavaScript code units, a pending reset or a failed changes callback force a fresh reset after the current callback; a failed reset ends the subscription. Closing the capability releases its retained RPC callback, viewport declarations and cached content. These limits are independent of native transport byte admission.

Scheduler admission uses queued request counts, not retained-byte ceilings. Critical work can
enter a full queue while any of the eight physical execution slots is available. Up to five
noncritical requests and three background requests may execute at once. Noncritical work other
than foreground `thread/read`, `thread/turns/list`, and `thread/items/list` uses at most four
slots, reserving the fifth for interactive history. The twenty-request
group cap applies only to a conversation or its widget; unscoped work uses its priority queue cap.
Byte counts remain diagnostic measurements. Physical transport and application Inbox limits are
separate boundaries.

Native request diagnostics capture JSONL receive progress before dispatch and retain the response's
physical receipt boundary, so later queued traffic is not attributed to an earlier response.
Competing large-message measurements exclude the response itself and bytes received before the
request began. Background work omits competing-traffic attribution; a busy WebSocket ingress queue
also omits it. Notification lag remains signed and carries a minimum observed clock-skew baseline.
Matched response consumers publish these measurements to their request trace and diagnostic log.
Typed Gateway decoding preserves stdio source-line byte metadata for renderer chunk selection;
WebSocket frame sizes remain diagnostics and do not replace structured-size chunk selection.
These measurements do not decide admission, deadlines, or request settlement.

Peer socket diagnostics increment frame, byte, decode-time and pending-write counters at the
wire boundary. A write callback settles its pending counters once; closing or failing a socket
records unfinished input and writes as abandoned and releases its gauges. Snapshot collection
visits live connections and retains no conversation content. A false socket write records pressure
but does not introduce a separate drain queue or change request delivery.

Responses to app-server initiated requests preserve renderer interaction trace context through the
Main settlement queue and emit that context on the physical JSON-RPC response. Tool calls and option
pickers use the tool-response interaction; other user-facing server requests use the approval-response
interaction. A semantic no-response completion is an explicit abandonment and never reaches the
transport as a response value.
Transport-owned internal requests bypass the application settlement queue and remain untraced. Their
handler lifetime is the stable Endpoint, so completion may cross a physical reconnect; success waits
for the currently ready session, while failure attempts the fixed internal-error response immediately
against the session that is current then.

Renderer-owned conversation operations carry caller identity and an optional absolute deadline
through their primary native request. The host scheduler admits that request before waiting for
session readiness; readiness consumes the caller's deadline, and no fresh Main response timer
starts at dispatch. Ancillary reads and operations on other Threads keep their Main lifetimes.
A renderer timeout and renderer destruction have distinct post-dispatch lifetimes. Work that has not
reached physical dispatch is cancelled. After dispatch, an ordinary timeout retains Main correlation
until the physical reply; retained mutations can still settle the original renderer request, while a
renderer that already rejected a non-retained request ignores its late response. A timed-out
`thread/queue/add` or `turn/addUserMessage` has an uncertain mutation outcome after dispatch,
just like Turn submission: it is not automatically retried, and its late result retains the
original caller and native-generation identity. A timed-out
coalesced follower detaches only itself. Resume and plugin catalog requests release scheduler
ownership on timeout according to their native request lifetime. Renderer destruction always removes
its logical destination while allowing already-dispatched native work to finish. If no coalesced
logical waiter remains, the physical completion is routed independently: request IDs beginning with
`thread/list:`, `thread/read:`, `thread/resume:`, or `plugin/list:` are discarded as orphan responses;
other request IDs fall back to the remaining renderer windows as a bare response without request
trace, request method, or delivery-time metadata. A surviving coalesced renderer waiter receives the
shared response directly, so the destroyed caller does not also trigger a broadcast fallback. Native
generation fences remain mandatory before dispatch.

Main Gateway requests always keep independent execution and response lifetimes, including
catalog and Subagent reads. The Gateway does not expose request coalescing as a caller option.
For callers that use scheduler coalescing, selected reads share execution only when their serialized
method, parameters, priority, source and timeout match. Parameter key order is preserved; item
pages do not coalesce. Routing metadata does not create a second execution for the same request,
and host generations retain separate queues. Each execution can have one original caller plus
128 coalesced callers; cancelling the original caller does not consume or free a coalesced slot.
A nonpositive relative timeout adds no explicit deadline; background queue expiry still applies.
Abandoning an already-dispatched resume releases its scheduler slot immediately. Its late response
cannot release the slot again. Other dispatched requests retain their slot until completion when
their caller detaches.

Thread catalogs and Subagent discovery are metadata projections with independent page, result,
byte, cursor-progress, and total-deadline budgets. Sidebar scan windows preserve their cursor
at budget boundaries and pace background reads. An incremental watermark and head overlap
bound later refresh work; only a completed full scan authorizes absence reconciliation in Core.
Fork-title selection publishes only a complete admitted result. Subagent discovery may durably admit a verified positive page while
keeping the root universe explicitly incomplete; truncation, cursor cycles, generation replacement,
or timeout can therefore preserve known children and a continuation but can never infer absence or
completion. A complete marker is accepted only for a reachable descendant closure. Neither path
falls back to child transcript hydration.

Persisted-history search separately bounds the query, occurrence page, each occurrence's ids,
cursor, snippet, and retained index. A renderer-supplied oversized occurrence is rejected before
host dispatch, and the per-Thread hydration tracker is a bounded last-write-wins registry rather
than a lifetime request map. Structured-title helper Threads likewise require a metadata-only
start response; a transcript-bearing helper is unsubscribed without starting a Turn.

Native host delivery keeps one FIFO per window when a large message needs chunking. Each chunk
waits for its matching transfer ID and sequence acknowledgement before the next part is sent.
Window loading pauses delivery, send failure retains the pending message for retry, and window
destruction releases the transfer. Critical inline messages can pass a blocked ordinary transfer.
These chunk ACKs belong to physical delivery and do not acknowledge canonical conversation state.

The effective owner peer publishes its canonical draft patches. Main is an ordinary peer, with
no central accepted replica or publication acknowledgement. Followers accept patches from their
current owner only when the base revision matches; snapshots may replace the owner and rewind
the revision. A mismatch or failed patch is dropped without hidden replay or resynchronization.
Ordinary follower history reads remain local. Owner replacement, disconnect, unfollow and manager
disposal settle affected revision waiters rather than leaving a conversation operation pending.
See [Thread Owner/Follower Streaming](product-specs/codex-thread-owner-follower-streaming.md).

Subagent recovery has one root universe coordinate: app-server host, source epoch, endpoint
generation, and root Thread. Main's Subagent Directory records spawn before metadata when necessary,
keeps status-before-identity evidence in a bounded host-generation buffer, and flushes it only after
Core atomically applies metadata and the parent edge. Page identity is idempotent, conflicting reuse
is rejected, and evidence comparison prevents metadata or an old generation from overwriting a newer
runtime notification or completion. `notLoaded` and interrupted Turn state remain unresolved rather
than becoming false terminal evidence. A later active occurrence may reopen a previously completed
child.

Core stores positive descendants and status evidence as a restart-safe projection and returns
separate bounded keyset windows; Main and renderers do not retain every child conversation. Initial
and expanded overview reads carry a projection revision and completeness, so an older revision or
same-generation incomplete result cannot replace a complete visible window. Parent notifications,
steady-state overview, and explicit expansion perform no child resume, Turn/item page, or
transcript-bearing read. Only a verified selected child crosses the existing sparse-history attach
boundary. A successful projection mutation publishes only a root-scoped invalidation through the
existing application event bus; renderers then reread Core rather than accepting a second pushed
Subagent snapshot. The invalidation is an ensured consequence of the Core apply, including the
ambiguous interval where Core committed immediately before interruption or transport failure.
Expanded scans pin their first projection revision and restart from page one when any later page
differs; after bounded repeated mutation they return one single-revision page instead of mixed rows.

Subtree interruption, archive, and permanent deletion treat the runtime response as an observation, not the final
postcondition. A root interruption gives the runtime cascade a bounded chance to settle, then reads
only the latest Turn summary for remaining unresolved children and interrupts only `inProgress`
Turns. An accepted interrupt is followed by bounded polling; typed terminal absence settles
idempotently. Before archive or deletion, Core durably freezes the complete expected descendant closure under a
deterministic operation identity. Reconciliation advances that closure in bounded batches and keeps
settled, unresolved, and failed outcomes distinct across retries. A root success cannot erase an
unresolved child or convert incomplete discovery into an empty tree. A transport failure after the
physical request may represent a partial mutation and therefore still reconciles under the same
operation identity. A physically accepted archive
does not hide the local root until this closure is complete; an incomplete postcondition remains a
visible retryable failure bound to the same durable operation identity. User-visible behavior is
owned by [Codex Subagent Behavior](product-specs/codex-subagent-behavior.md).

The bundled Agent runtime is an immutable, checksum-verified upstream app-server package. Nodex does
not change or strengthen its internal mailbox and completion-delivery semantics, and therefore does
not claim crash-durable or exactly-once parent delivery. Runtime notifications are observations, not
the sole visible-state authority: Core retains the bounded descendant/status projection, Main
reconciles it after reconnect or app-server replacement, and renderers reread that projection after
root-scoped invalidation. Current-generation active metadata fences terminal evidence inherited from
an older generation, while `notLoaded` preserves uncertainty and cannot fabricate completion. This
keeps stale `active` rows from surviving reconnect and keeps stale completion delivery from hiding a
child that the current runtime reports active, without coupling Nodex releases to a private runtime
fork.

Core Workspace remains the cold-restart authority for a managed Thread's execution host, cwd,
worktree path, and writable roots. Resume projects that location into the new app-server generation
instead of adopting a stale `thread/read` cwd. App-local worktree initialization activity survives
renderer replacement in the live Main entity but intentionally disappears with Main and is not
fabricated into durable protocol history.

A retained worktree removal leaves either the physical worktree or a complete snapshot reference.
Restore recreates only the authorized durable path and retains the snapshot on failure.
Execution-location handoff journals every external boundary and reconciles against Core after
interruption, preserving at least one complete usable source or destination. Settings, archive,
retention, automation, fork, and host-to-host movement use the same execution-location authority.
The durable execution-host commit shares the Thread causal lane with persistent fork dispatch, so a
fork either completes against the captured current host or observes the committed handoff and fails
closed; it cannot race through the read-to-dispatch interval on an obsolete host.

Detailed behavior lives in
[Codex Owner/Follower Streaming](product-specs/codex-thread-owner-follower-streaming.md),
[Codex Thread Transcript Behavior](product-specs/codex-thread-transcript-behavior.md),
[Codex Subagent Behavior](product-specs/codex-subagent-behavior.md),
[Codex Workspace Behavior](product-specs/codex-workspace-behavior.md), and
[Codex Managed Worktree Lifecycle Behavior](product-specs/codex-managed-worktree-lifecycle-behavior.md).

### Dictation

Eligible dictation sessions attempt streaming independently of remote rollout assignment and always retain a complete `MediaRecorder` recording. Explicit language selection can require buffered transcription; streaming and buffered requests share verified authenticated backend routing. Streaming failures recover the full recording or only failed segments when editor boundaries exist. Successful empty results and known-silent audio do not trigger another upload. Explicit cancellation suppresses fallback and text application; interrupted capture preserves recognized text and offers recovery without automatic delivery. Session/generation checks make stop, cancel, dispose, recorder finalization, history finalization, and transcript completion idempotent.

Recording history appends ordered five-second chunks in a private Profile directory. Metadata uses temporary-file replacement; startup removes stale temporary files, reconstructs valid chunk facts, and marks unfinished recordings `interrupted`. Retention keeps at most twenty non-active entries and never removes a current recording. Retry and download rebuild audio from the same validated ordered chunks.

Streaming transport has a Main-owned Scope per RPC attempt. Preparation/start deadlines and surface-specific finish deadlines bound recovery waits; renderer cancellation and account revocation interrupt pending authentication, proxy negotiation, and sockets. Main respects Electron's selected proxy route, rejects redirects, and reports safe handshake evidence so edge rejection is distinguishable from transport and session timeouts.

The Profile-scoped dictation runtime owns one session lease across native hotkey, correlated in-app acknowledgement, auxiliary-window readiness, transcription, and paste. A separate machine-wide ownership lease ensures that only one production, development, or disposable Profile can register global dictation at a time; loss is detected out of process and synchronously converges local native bindings and helper presentation to inactive. Renderer commands carry session/request identity; native events carry configuration/process generations, so late messages are ignored. Composer detach can finish transcription into its retained draft; full renderer teardown releases microphone/global ownership, and Profile Scope closure interrupts active transcription and supervision before releasing IPC, helper, window, and machine ownership resources. Native-helper crash cancels the lease, marks capability degraded, and wakes one supervised recovery loop. Recovery uses jittered capped exponential backoff and atomically replays the complete desired binding set; expected configuration or permission rejection does not poison transport health. Clipboard restoration is conditional, so process delay or a new user copy cannot replay stale clipboard state. See [Dictation Behavior](product-specs/dictation-behavior.md) for visible behavior.

### Browser, Computer Use, Terminal, and Files

These are Main-owned runtime aggregates. Renderer surfaces hold presentation
descriptors and generation-fenced host bindings, not the runtime itself.
Unmounting, panel animation, or navigation cannot implicitly destroy or reassign
a live runtime. Explicit close/kill, owner teardown, app shutdown, or bounded
retention owns termination.

Browser guest attachment, readiness-sensitive messages, capture geometry,
downloads, and Computer Use native helpers are bounded and fail closed when the
verified runtime is unavailable. Their sandbox and peer trust requirements are
owned by [Security](SECURITY.md); product lifecycle is owned by
[Workbench Shell](product-specs/workbench-shell.md) and
[Codex Workspace Behavior](product-specs/codex-workspace-behavior.md).

Editable Files retain recoverable local drafts and use compare-and-swap save.
External changes preserve both versions in a conflict surface; close or preview
replacement cannot discard a dirty/conflicted draft silently.

### Git Review

One dedicated generation-bound worker owns each repository read plane. A stale
or canceled read never replaces a newer generation. Mutation invalidates the
same worker, and Review preserves its current visible snapshot until a coherent
replacement is ready.

The ownership decision is [ADR 0036](adr/0042-dedicated-git-read-worker.md), and
the visible contract is [Review Right Panel Behavior](product-specs/review-right-panel-behavior.md).

### Automations and reminders

Core owns Automations, immutable clock Triggers, decisions, schedules, occurrences, leases, run/inbox state, and
receipts. Host executors and notification delivery revalidate authority after
every async claim. Recovery defers work; it never starts an agent or notification
from a lease tied to the previous authority generation.
The Main application scope owns reminder and scheduled-agent timers, native
reminder notifications, and the system-resume listener as one runtime.

Read [Automations Behavior](product-specs/automations-behavior.md),
[Schedules and Reminders Behavior](product-specs/schedules-and-reminders-behavior.md),
and [Desktop Notification Behavior](product-specs/desktop-notification-behavior.md).

## Failure matrix

| Failure                                | Required response                                                                                                                                                                                                                                                                            |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mutation validation/conflict           | No state change; preserve authored input and return typed recovery guidance                                                                                                                                                                                                                  |
| Response lost after commit             | Replay the immutable receipt for the same intent                                                                                                                                                                                                                                             |
| Projection patch gap or stale read     | Fence affected state and coalesce a bounded canonical read                                                                                                                                                                                                                                   |
| Document update bytes compacted        | Canonical Document resync; never fabricate an empty update                                                                                                                                                                                                                                   |
| Resource lifecycle or Profile retired  | Evict stale presentations and reject old handles before publishing post-state; later operations bind the current Profile, Store and resource lifecycle                                                                                                                                       |
| Core transport generation lost         | Single-flight reconnect to the same Profile/Library/Store epoch                                                                                                                                                                                                                              |
| Repeated Core losses                   | Show one app-wide unavailable state and keep reconnecting; Retry and Restart stay available                                                                                                                                                                                                  |
| Agent Runtime slow or silent           | Keep requests pending; explain a busy process only where something waits, and show one app-wide unresponsive state only after a minute without progress, clearing once it progresses and no read someone waits on is stuck; replace the process only on an explicit Restart, then reattach   |
| Local Codex package missing or invalid | Keep the Workbench and other Agents usable. Local Codex operations return its availability state until package verification succeeds.                                                                                                                                                        |
| Codex app-server session lost          | Reject that session's pending requests, retire its child, then reconnect with one bounded supervisor; never carry pending RPC state into the replacement generation                                                                                                                          |
| Thread resume/start buffer saturated   | Fail the exact Codex generation and canonically read the Thread after replacement; never apply a later occurrence ahead of a dropped predecessor                                                                                                                                             |
| Subagent discovery interrupted         | Preserve verified positive descendants and the durable continuation as incomplete; never infer a missing child is Done, and resume only under the matching host/source generation                                                                                                            |
| Subagent lifecycle partially settles   | Preserve the deterministic expected closure and per-member outcomes, return failed/unresolved members truthfully, and reconcile in bounded batches; root RPC success is not subtree convergence                                                                                              |
| Worktree worker ingress saturated      | Terminate the exact worker generation, reject its pending operations, and let durable worktree reconciliation recover accepted work; never drop a progress/result message while keeping that worker ready                                                                                    |
| Main shutdown requested repeatedly     | Close the one process scope idempotently; report finalizer failures and continue later cleanup                                                                                                                                                                                               |
| Document/Canvas stream gap             | New exact live barrier plus canonical engine sync                                                                                                                                                                                                                                            |
| Files external edit during local draft | Preserve local and external versions in explicit conflict state                                                                                                                                                                                                                              |
| Browser/Terminal surface unmount       | Preserve Main-owned runtime unless explicit lifecycle closes it                                                                                                                                                                                                                              |
| Managed-worktree removal interrupted   | Preserve the snapshot ref or physical worktree; never clear the durable Chat location to hide failure                                                                                                                                                                                        |
| Chat handoff interrupted               | Reconcile the Main journal against Core's canonical execution location; finish commit or compensate while retaining at least one complete checkout. Cross-host cleanup locates an unknown completed import by its operation-scoped destination ref before deleting any destination artifact. |
| Backup or maintenance authority lost   | Stop/defer remaining work; do not publish retention or notification side effects                                                                                                                                                                                                             |
| Restore interrupted                    | Journal recovery yields the complete old or complete new Store/assets                                                                                                                                                                                                                        |
| Store epoch changed                    | Invalidate every old transport, outbox, checkpoint, lease, and subscription; relaunch                                                                                                                                                                                                        |
| Unsupported/corrupt Store              | Fail closed after preserving diagnostic/backup evidence where safe                                                                                                                                                                                                                           |
| Packaged runtime missing/tampered      | Disable the dependent capability; never fall back to ambient binaries                                                                                                                                                                                                                        |

Desktop shutdown fences provider-server admission, interrupts and awaits pending
startup, and stops owned process groups within the enclosing shutdown budget.
Short-lived CLI probes and catalog commands share their execution owner's process
group. A separately supervised server or session owns its group and complete release.
After an execution process exits, Desktop reclaims its recorded servers through
the identity-checked ledger used for crash recovery. Entries that belong to a
live owner stay in the ledger.

Packaged runtime verification checks the entire isolated run after shutdown,
including reparented processes outside the application bundle. It also checks
for renderer query errors caused by the Agent Runtime closing.

## Operational evidence

Testing commands and suite selection live in [AGENTS.md](../AGENTS.md) and
[Development](development.md). Choose checks from the changed reliability seam:

- semantic mutations: focused Module/receipt/idempotency tests;
- projection delivery: gap, replay, revoke, reset, and canonical-repair tests;
- Document/Canvas: exact barrier, response-loss, generation, outbox, and
  compaction/resync tests;
- Core lifecycle: selection, authentication, same-authority recovery,
  shutdown fence, and idle-drain tests;
- migrations: frozen/current inventories, backup/staging, interruption, and
  semantic validation;
- backup/restore: every journal interruption phase, asset closure, epoch
  rotation, and stale-client rejection;
- release runtime: source gate, target-specific packaged verification, signed
  macOS arm64 rehearsal, and immutable Release Bundle checks.

For Core read-model or transport changes, run the repository read-budget gate
and retain its byte/request/query-plan evidence. The transport maximum is a
fault boundary, not a target for an interactive projection. For Runtime
conversation reads, observation or streaming changes, run the
[Runtime conversation work](development.md#runtime-conversation-work) gates on
the fixed corpora; they fail when requests, frames or bytes at any boundary grow.

Build, signing, notarization, appcast/delta, Homebrew, landing, runtime manifest,
and Release recovery procedures belong in
[the Application Release Runbook](release.md). Release identity and supply-chain
trust belong in [Security](SECURITY.md). Do not duplicate those inventories
here.

## Documentation ownership

| Information                                                 | Owner                                                                       |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| Cross-system reliability layers and failure outcomes        | This document                                                               |
| Core selection, generation recovery, Store migration policy | [Core lifecycle and Store](reliability/core-lifecycle-and-store.md)         |
| LocalCommit, delivery, projection freshness, visibility     | [LocalCommit and projections](reliability/local-commit-and-projections.md)  |
| Document/Canvas sync, semantic history, retention           | [Document sync/history](reliability/document-sync-history-and-retention.md) |
| Backup, restore, Store replacement, maintenance             | [Backup/restore](reliability/backup-restore-and-maintenance.md)             |
| User-visible feature failure/recovery behavior              | Focused document in [Product Specifications](product-specs/index.md)        |
| Runtime ownership and critical flows                        | [Architecture](ARCHITECTURE.md) and ADRs                                    |
| Trust, sandbox, authorization, supply chain                 | [Security](SECURITY.md)                                                     |
| Exact schema versions, limits, filenames, protocol versions | Source contracts, generated artifacts, and tests                            |
| Release procedures and operational recovery                 | [Application Release Runbook](release.md)                                   |

Replace stale statements at the narrow owner. Do not append migration history,
per-file behavior, release inventories, or feature acceptance rules to this map.

## Phone connections and personal Remote access

Core persists personal Remote access intent and the chosen bind address and
port in the Profile's private listener configuration. Desktop settings and native
CLI commands share this owner. Core restores the listener during startup only
when intent is on, reusing the saved port and certificate. Desktop owns no
restoration loop. An occupied port falls back to an available port and reports
changed routes;
other listener failures remain visible as enabled intent without a live listener.
Disabling persists across restarts. Team `serve` listener lifetime remains
operator configuration and leaves personal intent unchanged.

Phone sessions renew through Device credentials, and each connection replaces
its bounded projections. Core meters the authenticated stream and withdraws it
when the Device is revoked or the Member removed. The host façade cannot retain
or substitute local Host authority after withdrawal. Offline captures keep their
original operation and content identities and the `(Space, Member)` delivery key;
reconnect cannot deliver them under another Member. Revoked access stops retries
for that enrollment without removing other Spaces.

Personal authority must be running on the desktop. A team phone connects directly
to the running team host, so a joined laptop's lifecycle is irrelevant. Neither
transport recovery nor cached views create a replicated Core authority. See
[Nodex Mobile](product-specs/mobile-companion-behavior.md).
