# Core Lifecycle and Store Reliability

## Authority selection

Electron fixes one Profile, Library, Store epoch, and Core authority before
initializing product Adapters. The launcher selects or starts one authenticated
ready Core generation and completes compatibility checks across transport,
events, Module contracts, Store identity, and packaged artifact policy. Initial
selection failure is terminal for that launch; Electron never opens SQLite or
falls back to a JavaScript writer.

Core establishes its own independent operating-system session and disconnects
interactive stdin before starting runtime threads. This guarantee belongs to
Core itself, including when a CLI starts it before Desktop connects. Exiting or
cancelling that client, closing its terminal, or cleaning its process group
cannot terminate the shared Core. The bounded startup selection response and
authenticated explicit shutdown remain separate from caller lifetime. A native client that reuses an existing authority waits for its short-lived selection launcher to exit before returning the connection; that launcher never becomes a second daemon.

Core is a detached per-Profile process. An active authenticated Host connection,
event stream, CLI client, Document subscription, Store operation, or due
Automation is demand. Core may idle-drain only after every demand source is
gone. Draining is a state every part of Core observes, including a listener that
started with Core and each live stream, whichever began waiting first. In-flight
requests finish within their own deadlines, and Core stops no later than 60
seconds after drain begins, even when the client that started a request has
disappeared; that bounded stop is recorded as unclean. A lifecycle breadcrumb
under the Profile run directory is bounded, contains no content or secret, and
remains diagnostic rather than authority.

The Electron Profile Scope owns the exact generation it selected. On normal
Scope release it first closes application admission and live leases, then sends
that generation the authenticated graceful-shutdown command and waits a bounded
five seconds for its OS process to exit. The generation identity captured at
acquisition fences this finalizer from targeting a later or foreign process;
failure remains in the Scope-closing Cause instead of being hidden by a global
shutdown checklist.

## Local endpoints and private storage

The runtime descriptor records an `endpoint`: the fixed Profile-private
`run/core/core.sock` on Unix, or a fresh
`\\.\pipe\nodex-core-<32 lowercase hexadecimal digits>` on Windows.
Windows names contain 128 random bits per Core start. Descriptor readers reject
foreign Unix paths, remote pipe names, alternate prefixes, and malformed names.
HTTP/1.1 and SSE use the same authenticated byte-stream contract on both systems.
Windows response shutdown drains buffered bytes before closing, with a five-second
bound and native cancellation for stalled readers.

Unix authenticates the socket's peer credentials. Windows creates the first pipe
instance exclusively, rejects remote clients, and grants access only to the current
user SID. Core checks the client PID and its process-token user SID before admitting
the connection. The next pipe instance exists before the connected instance enters
HTTP. Native clients check the pipe server PID against the private descriptor and
verify its user SID; the generation-bound authenticated handshake also fences reuse.

Core's native platform boundary owns private file creation, ownership validation,
no-follow opens, process identity, free space, and atomic replacement. Unix uses
0700 directories, 0600 files and effective-user ownership. Windows uses protected
DACLs granting only the current user, verifies owner SID, and refuses every reparse
point, including directory junctions. Profile and shared `run` directory initialization
convert the current token’s default directory owner to its user SID before reading
content; this handles elevated Windows accounts without accepting another user’s owner SID.
Immutable search snapshots use read-only
access, restored only by the cleanup owner. Unix shares sealed files by hard link;
Windows creates independently sealed copies. The read-only DACL denies content
and namespace mutations while retaining the metadata access required for atomic
sealed-file replacement. Files are flushed before publication.
Directory synchronization is a no-op on Windows. Ordinary replacement requests
write-through; sealed-file replacement uses native rename flags that preserve the
old file’s read-only access. Both retry sharing/access/lock violations for at most
one second to tolerate
transient antivirus and indexer handles.

On Windows, Core re-executes once through its native bootstrap, retaining the
readiness pipes while the authority requests a detached process, a new process
group, hidden console operation, and job breakaway. Desktop identifies the
authority by its selected descriptor PID. The bootstrap waits for that authority
and relays its exit; Desktop observes bootstrap completion before releasing the
launched process. If the parent job forbids breakaway, creation
retries without that flag; a restrictive non-breakaway job can still constrain the
Core lifetime. Direct invocation disconnects its console before runtime threads
start. Ctrl-C, Ctrl-Break, console close, and system shutdown enter the same drain
path when delivered. Unix establishes its own session and disconnects stdin.

Profile snapshot coordination publishes a bounded private `ipc/clone.json`
rendezvous containing the endpoint, server PID and random capability. Unix uses
`ipc/clone.sock`; Windows uses a separate random `nodex-clone` pipe. Acquisition
requires the capability before either capture owner pauses. Release or disconnect
ends the connection-bound lease. Windows Node pipes cannot install an explicit
DACL, so this endpoint relies on its unguessable name, private rendezvous, server
identity verification by the native client and authenticated protocol. Main protects
the rendezvous owner and DACL through the bundled Core's bounded one-shot native
filesystem command, without starting a daemon or invoking a shell.

Windows CLI defaults to `%USERPROFILE%\.nodex`, independently of `HOME`.
Desktop links use the registered URI handler on Windows and macOS; launcher
diagnostics stay inside the structured CLI error envelope.
Managed Skill directories use junctions, which need no Developer Mode or symlink
privilege. Only completed junctions are published, atomically and without replacing
an existing target. Browser-profile import reports `unsupported_platform` outside macOS.

## HTTPS listener

Core can enable an additional rustls HTTPS listener with `--listen <host:port>`
or the private local `nodex space listen --address <host:port>` command.
It serves the same HTTP/1.1 Module, blob and SSE routes through a distinct remote
Member adapter. The local endpoint, descriptor and per-start bearer remain
private and unchanged. The listener is process-scoped and counts as demand,
preventing idle drain. Graceful Core shutdown closes its TCP and SSE connections.

The generated certificate/key pair is published atomically in the private
`<Profile>/team-transport/server-identity.pem` and persists independently of
per-generation runtime files. It is an owned private regular file opened without
following aliases. Operator-provided PEMs may be
selected with `--cert` and `--key`. The listener returns its leaf-certificate
SHA-256 fingerprint. See [Security](../SECURITY.md#team-transport-threat-model)
and [Team Space enrollment](../product-specs/team-space-behavior.md).

Remote transport limits are layered before the shared request executor: 128 TLS
connections, at most 32 logical connections per Member and four per Device, five-second TLS and ten-second header deadlines, bounded enrollment
body reads (64 KiB / ten seconds), authenticated bodies (32 MiB / twenty seconds),
eight admitted remote requests globally, two FIFO admitted operations per Member with a two-second admission wait, and
sixteen active streams per Member and eight per Device. Per-minute windows admit 240 pre-auth events
per IP, 240 requests / 64 MiB per Member and 120 requests / 32 MiB per Device.
Inbound and outbound bytes share the byte budget. Slow readers have a
15-second socket-write bound; TCP keepalive probes detect dead peers.
Remote clients may select interactive or background work, never maintenance.

## Generation recovery

Electron's process Scope retains one Effect `CoreAuthority` and one logical Core
connection identity. Definitive transport loss may start one scoped,
single-flight selection of another ready generation only when Profile, Library,
and Store epoch still match. Stable Module facades, projection cursors,
Document/Canvas subscriptions, and schedulers survive the physical connection
change. Scenario and integration harnesses may acquire one standalone generation
for a bounded Scope, but they do not implement production recovery.

Every logical Document/Canvas subscription has one Main-scoped live lease. Its
callback ingress is bounded to 512 queued items and delivered serially. A repair
first marks the lease disconnected and closes the physical stream before the
repair reaches consumers; retry/backoff uses the Effect clock and is interrupted
with the owner Scope. Transport compatibility and Store-identity failures are
terminal and deliver a typed terminal event before releasing the renderer
binding. Logical lease recovery consumes explicit missing-subscription evidence;
Core releases physical subscriptions only when their lease identity still
matches. Older physical cleanup cannot revoke a replacement stream. Binary
Document calls propagate the owning Effect scope's AbortSignal to HTTP.

Reads and writes with stable idempotency identity may retry once with their
original input. Ephemeral Awareness triggers recovery but is never replayed.
A request timeout alone is ambiguous and does not prove writer loss.

A premature HTTP event-response closure is connection loss even when the
platform emits an `aborted` callback before its socket error. It reopens from
the last successfully delivered checkpoint through the existing authority
recovery owner. Explicit caller cancellation and normal subscription close do
not imply generation loss; malformed protocol, capacity rejection and integrity
failure retain their distinct classifications. Recovery never creates another
Inbox decision or re-admits an Agent turn: stable operation receipts and
execution admission identity remain authoritative.

## HTTP error contract

Every Core HTTP error response uses the Module error envelope: `status` is
`"error"` and `payload` is a `CoreError` (`code`, `message`, `retryable`,
`recovery`).
The generated OpenAPI declares this shared response for every operation. One
router-wide boundary normalizes framework rejections, including JSON syntax and
shape errors, missing or unsupported content types, path/query parsing, and body
limits. Request validation uses `invalid_input` and is not retryable; HTTP status
still distinguishes malformed syntax (400), shape (422), media type (415), and
size (413). Authentication and server failures retain their own error codes.
Transport bounds carry exact capacity and application-effect evidence in
`recovery.kind = recovery_package`.

Desktop classifies `invalid_input` from either an HTTP rejection or a Module
response as a request failure and preserves Core's message. It never starts
generation recovery for request validation. A residual non-JSON error response
remains an HTTP failure classified by status; malformed successful JSON is a
protocol failure. Socket loss, HTTP availability errors, and response limits
retain their separate transport and capacity classifications.

## Request execution

Every Core Module request has a connection-scoped request ID, an execution
class, and one absolute Core-owned deadline. The production executor admits at
most 128 requests, runs at most four synchronous Module operations at once,
allows at most three background operations and one maintenance operation, and
therefore always preserves one execution slot for interactive work. Default
deadlines are 20 seconds for interactive work, 60 seconds for background work,
and 120 seconds for maintenance; clients may declare a bounded deadline from
250 milliseconds through five minutes.

Admitted synchronous work runs on Tokio's blocking pool rather than the async
HTTP workers. The request context follows the work into Store reader checkout,
writer queueing, and SQLite progress handlers. Transported work uses that one
request deadline throughout; the Store's defensive fallback budget applies
only to direct calls outside a request context and never shadows the declared
request lifetime. Caller cancellation is sent to `/core/v1/requests/cancel`
with the same connection/request identity and interrupts SQLite cooperatively;
Core attributes SQLite's generic interrupt outcome back to the originating
deadline or cancellation token. A response may return before an uncooperative
blocking closure exits, but its execution permits remain held until the closure
actually stops. The serialized Store writer is a cooperative boundary: callers
poll the same cancellation/deadline while queued, release their blocking worker
promptly, and immediately evict a cancelled command that is still queued. A
command racing with dequeue retains the same cancellation token and cannot
execute domain side effects after the boundary expires.
A completed writer outcome takes precedence over later waiter cancellation or
deadline checks. A waiter that resumes late returns that known outcome; it does
not turn a committed write into a timeout. Pending work retains the same
cancellation and deadline enforcement.

The writer schedules a bounded total queue by request class. Interactive work
runs before unaged background and maintenance work; aging promotes one older
lower-class command so sustained interaction cannot starve upkeep. Maintenance
commands must therefore be short slices. Block collection plans a bounded pass,
loads its evidence once from a consistent WAL reader snapshot, and validates
that snapshot's LocalCommit head before every writer slice. Each candidate
commits in its own transaction, and the coordinator leaves the writer between
slices. An intervening product commit invalidates the plan and defers collection
instead of deleting from stale evidence. Increasing a request deadline is not a
substitute for these cancellation and yielding contracts.

Core reports `deadline_exceeded`, `cancelled`, and `overloaded` as semantic
Module errors. Electron's HTTP timer is the semantic deadline plus a five-second
liveness grace. Crossing only that outer grace is a transport timeout and still
does not prove Core generation loss or mutation failure. Interactive Page
search cancels stale enrichment requests end to end. Scheduled Store
maintenance is globally single-flight before it enters Core, then also uses the
executor's maintenance lane.

Core health reports active and queued requests, admission wait and execution
duration, and cumulative deadline, cancellation, and overload counts. Store
writer/reader/query metrics remain the next-level evidence for locating where
admitted work spent its time. Deadline logs also identify the bounded execution
phase (`admission`, `module_cpu`, reader checkout/query, writer queue/execution,
or response), admission wait, and request class without logging request bodies
or resource identities.

A recovery makes a few quick attempts while its callers wait. When they all fail, those callers
get the failure and the renderer shows one app-wide unavailable state rather than accumulating
feature-local errors, while Nodex keeps trying every five seconds for as long as the failure can
pass. A computer that was only busy therefore recovers without anyone pressing Retry, which with
Restart stays available to a person who does not want to wait. Shutdown advances a lifecycle
fence so a late selector, health result, or recovery cannot republish readiness
or start work.

Store restore, Profile/Library mismatch, and Store-epoch change are authority
replacement, not generation recovery. They require controlled application
relaunch.

## Background producers

During recovery or while Core is unavailable, backup, retention, reminder, and scheduled-
Automation producers keep their timer/configuration state but neither claim nor
start new Core work. They recheck admission after every asynchronous claim or
initialization step. A lease returned after authority changes is settled for a
bounded retry without delivering a notification or starting an agent run.
Scheduled claims, lease settlement, reminder delivery, interrupted-run recovery,
and native agent Document work run in the background class like all host work
that no person-facing entry point started; user-initiated Automation editing
is interactive because it arrives through a renderer invocation.

## Store formats and migrations

The leaf `nodex-store-format` crate owns the published Store catalog: lineage,
supported revisions, exact normalized schema fingerprints, and current
identity. Core protocol manifests and Host requirements derive their Store
identities from that catalog instead of restating version or fingerprint
constants. `PRAGMA user_version` is the only revision authority in the SQLite
file. `core_store_metadata` records current Rust Core ownership state;
`core_store_migration_history` retains completed migration evidence without
duplicating the current revision.

Supported formats are an explicit catalog, not a numeric interval. Migration
paths may skip unpublished revisions; compatibility manifests advertise only
catalog entries with a supported path. The current acceptance window retains
v130 through v152 as predecessors, with a direct v152-to-v159 step. Existing
v159 Stores retain their exact identity; v153 through v158 are not accepted.
The direct upgrade preserves inline history, transfer capabilities, ledger
evidence, and sparse View positions from supported predecessors for bounded,
resumable maintenance. Those import paths are required for old Store content,
not optional historical migration steps.

`prepare_profile_store_with_observer` is the only live Store-open preparation
entry point. An empty Store installs the complete `current.sql` snapshot and
mints its Profile-specific singleton rows in the same transaction, so an
interrupted first open remains an empty, retryable database. A current Store
must match the catalog's exact current fingerprint. A supported predecessor
must match its catalog fingerprint, complete revision-independent semantics,
and reconstructible Yrs Documents before a migration write begins or a backup
is published.

Deep Store validation checks SQLite integrity and foreign keys, exact schema
and Core metadata, durable semantic invariants, current Document materialization,
Block-index, owner-scoped projection coordinates, scheduled-Page source
coordinates, and LocalCommit coverage and parentage. Migration-source validation
intentionally uses only invariants owned by that source revision; the target's
current-only projection checks run after its corrective steps and before the
revision commits. Validation is required before fresh Stores, migrations,
restores and other replacement recovery, and whenever opening cannot prove that
the immediately previous Core generation closed cleanly. A clean Core shutdown
publishes one private, atomic validation receipt after graceful drain. The next
generation consumes that receipt before opening SQLite and may take the trusted
path only when its current schema revision, Store epoch, and LocalCommit head
exactly match, after rechecking schema and Core metadata. Receipt consumption is
single-use: crash, interrupted startup, missing/invalid/stale receipt, or any
changed Store identity forces deep validation. An unsafe receipt filesystem
entry is rejected as an invalid Profile rather than trusted. Failure to publish
a receipt is safe; it only makes the following startup validate deeply.

Startup logs record durations for SQLite integrity, foreign-key, semantic and
canonical timestamp validation, LocalCommit validation, planner maintenance,
and runtime startup so large-Profile opening cost is attributable without
logging content.

A migration follows one durable pattern:

1. identify an exact recognized source inventory;
2. report migration preparation and emit periodic heartbeats while long source
   validation and backup work remains in progress;
3. validate source semantics;
4. create and verify a regular content-addressed SQLite Online Backup;
5. apply the ordered forward step in one `BEGIN IMMEDIATE` transaction;
6. rebuild affected projections and validate exact current physical and
   semantic authority inside that transaction;
7. commit the target revision and one migration-history row together.

The verified backup exists before the write transaction and remains available
after either success or rollback. A failed transaction leaves the live Store at
its exact source identity. A successful reopen observes the current identity
and does not repeat the backup or history row. Native migration does not replace
the Store file with a staging copy or enter the Store-replacement journal. A step
that retires durable delivery coordinates rotates the Store epoch in the same
transaction and ends old editor, structural Undo and clipboard lifetimes through
Library's replacement boundary. It publishes retained dormant sources before
releasing ephemeral roots. Consumers reacquire current projection cursors after
reopening, and later maintenance never tries to close an old lifetime under the
new epoch.

Yrs is the authority for Document content during migration. If a migration
changes the interpretation of derived materialization records, Core validates
the Yrs update chain, state vector, canonical tree, and unchanged projections
before the transaction. It rebuilds affected fields through the owning Document
or Database persistence boundary, then validates the current projection byte
for byte. A new exact reader can interpret predecessor text differently, so a
derived Markdown string that will be rebuilt does not authenticate a Yrs
Document. Frozen Inbox input is independently authoritative and retains its
own content fingerprint checks. Changes to inline formatting can split or join
text runs. Core writes Markdown, plain text, preview and the corresponding Page
summary together at the same Document head. An upgrade may replace stale text
only when the original derivation reproduces the entire plain text and preview
pair and the canonical tree and other projections still match. A serializer-only change preserves
unaffected indexes, references, search, assets, and modification times. The Block
identity index stays unchanged when the canonical tree is unchanged; retained
recovery Documents can contain Block IDs currently indexed under another Document.

Dependency refreshes must preserve Yjs V1 numeric wire types as well as
Document materializations. Yrs remains pinned to `0.27.4`: `0.28.0` merges
BigInt and Number, so checkpoint encoding can turn a stored BigInt into a
JavaScript number. The numeric wire-type conformance test guards this boundary.
An upgrade requires an upstream preservation fix or an explicit supported
Document/Store migration; changing only the dependency pin is insufficient.

Page File collision keys also retain their normalization algorithm. The
`unicode-normalization` dependency is pinned to `0.1.25` (Unicode 17);
`0.1.26` adds Unicode 18 compatibility mappings that can change persisted keys
and introduce collisions. Advancing those tables requires a Store migration
with an explicit collision policy, rather than a dependency-only update.

Retained unowned Documents keep restore-grade materialization and index state
without leaking through owner-scoped projections. Migration checkpoints cover
only Documents with current Block ownership; retained unowned Documents preserve
their recovery data without acquiring new current-content checkpoints. The
materialization derivation version is independent from the Document schema
version. Every persisted derivation change, including serializer escaping, must
advance that version and the Store revision together, retain an exact predecessor
validator for the supported source window, and add an atomic projection rebuild.
Offline Profile-clone validation uses the same source contract as startup; it
never rewrites the source or substitutes current rendering for source integrity.

Unknown, future, ambiguous, drifted, partially migrated, or damaged inventories
fail closed before backup or mutation. Reopening a current Store validates its
exact physical and semantic invariants rather than silently repairing damage.

Before every Store revision bump, maintainers must check in a database produced
by the exact current Core under
`crates/nodex-core/tests/fixtures/store-v<revision>.db`, before changing that
Core's schema. The repository retains fixtures only for the deliberately
supported migration window. The aggregate migration gate copies the minimum
supported artifact into a disposable Profile, opens it through the real Store
path, proves the content-addressed backup and source revision, validates
convergence with a fresh `current.sql` Store, closes it, and reopens it without
another migration. Reverse-removing current schema objects remains acceptable
only for narrow failure injection; it is not predecessor-boundary evidence.

Migration progress is authoritative evidence, not elapsed-time estimation. The
startup UI remains quiet for ordinary opening, shows migration language only
after Core classifies a supported older Store, receives heartbeats throughout
reader-heavy validation and backup preparation, and changes to opening language
as soon as Store readiness commits. A preparation heartbeat asserts liveness;
it does not imply the Store has been mutated.

## Validation owner

The version-surface source gate, Store catalog identity test, migration
matrix, current/frozen inventory tests, previous-published reopen gate,
process-lifecycle tests, and packaged runtime verification are executable
authority. Every retained Rust and TypeScript version declaration is classified
as runtime compatibility, durable format, or algorithm identity with an owner
and a coexistence, migration, invalidation, or rejection strategy. Same-build
DTO contract versions are forbidden.
Release packaging and supported-baseline acceptance are documented operationally in
[the Application Release Runbook](../release.md).
