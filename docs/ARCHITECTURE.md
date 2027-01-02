# Architecture

This document is the compact map of Nodex's system boundaries, state owners, dependency directions, and system-wide invariants. It answers four questions:

1. Which Module owns a piece of state or behavior?
2. Which boundary may mutate it?
3. How may the major runtimes depend on one another?
4. Where is the detailed contract documented?

It is deliberately not a file inventory, migration ledger, product specification, or reliability runbook. See [Documentation ownership](#documentation-ownership) before adding detail.

## System at a glance

Nodex is a local-first, block-based agent orchestrator. One native Rust Core is the exclusive content SQLite and collaborative-document authority for each Space. Electron is the Desktop Host: it supervises its personal Space's local Core and Agent Runtime, owns a registry of independently scoped remote Space connections, windows and operating system integration, retains native account capabilities, and exposes typed capabilities to sandboxed renderers. The Agent Runtime owns provider execution, its separate history store, and the shared chat search index. Main feeds canonical native Codex history reads into a disposable Runtime search projection; native hosts retain history authority. Main reads chat catalogs, and one shared search worker ranks them and merges Runtime history for every window. See [Chat Search Model](product-specs/command-palette-behavior.md#chat-search-model). The native CLI reaches Core contracts directly for local Member calls and through the Host for managed Agent calls.

```mermaid
flowchart LR
    Renderer["Sandboxed React renderer"] --> Preload["Typed preload bridge"]
    Preload --> Main["Electron Main / Desktop Host"]
    Main --> Core["Detached Rust Core"]
    Serve["Headless Space host"] --> Kernel
    Serve --> Core
    CLI["Native CLI"] --> Core
    Core --> Store["SQLite + Yrs/Canvas Documents"]
    Main --> Kernel["Space host kernel"]
    Kernel --> Agent["Supervised Agent Runtime / execution SQLite"]
    Agent --> Codex["Pinned native Codex app-server"]
    Agent --> WorkBuddy["WorkBuddy site accounts via CodeBuddy CLI / ACP"]
    Agent --> ACP["Capability-negotiated ACP Agents"]
    Agent --> Claude["Native Claude Code via Agent SDK"]
    Agent --> OpenCode["Native OpenCode via HTTP/SSE SDK"]
    Agent --> Antigravity["Antigravity accounts via agy"]
    Phone["Nodex Mobile · Member Device"] --> TLS["Core pinned-TLS listener"]
    TLS --> Core
    Core --> Facade["Host phone façade · Member invocation"]
    Facade --> Kernel
    Main --> Accounts["Native account and host capabilities"]
    Main --> NodexAccount["Optional Nodex account connection"]
    NodexAccount --> Clerk["Clerk OAuth identity"]
    Main --> Host["OS, filesystem, Browser, Terminal, Git"]
    Renderer --> Scene["Renderer-owned live Scenes"]
    Scene --> Catalog["Main-persisted Window Session catalog"]
```

The CLI is the default shell Agent content Interface. Its authenticated connection
has full content access to the current Profile. Native execution access is a separate per-Session
permission mode ([ADR 0074](adr/0074-content-access-and-native-execution-permissions.md)).
Native application MCP provides live Workbench context,
application operations and content operations under verified execution identity.
Both Interfaces share Core semantics. Per-Turn host connection
context selects the Skill and a task-bound shell entrypoint for the current
executable, Profile, and content placement. See [Agent Interface Behavior](product-specs/agent-interface-behavior.md)
and [ADR 0064](adr/0064-native-application-mcp.md).

The Host's Mod registry owns installing, updating, enabling and removing Mods, Project scope
and brokered MCP leases; Codex consumes the registry as a marketplace and stays the authority for
Codex-native plugins. The Agent Runtime resolves both through the Session plugin contract. A Mod's
commands run in its background module or on its own brokered MCP server, and its views render through
the MCP App host. Background modules run in an engine on a Host thread without Electron; one table
defines the places where they take part and what each may return. The Host stores what a Mod keeps for
its module and views alike.

Mods take part in a message at two points. A guard runs before anything of the message is stored: Main
checks what is sent through it ahead of its files, its chat's name and Core, and says so to the Runtime,
which asks the Host about every other message. A rewrite runs when the Runtime is about to hand the
message over, and its result is stored before an Agent is told. A message's text is always what the
Agent reads; the person's own words stand beside it under their own name and only the readers that show
a message to its author ask for them. See
[ADR 0103](adr/0103-mods-run-in-the-background-and-take-part-in-messages.md).

A native view runs in the same guest without being shown: it sends a description that Main compiled
the source for and the renderer checks and draws. Main owns the system prompts a chat can start with,
the person's and the ones Mods bring; a launch names one and is recorded with its words. See
[ADR 0098](adr/0098-nodex-mods.md), [ADR 0100](adr/0100-mods-describe-views-nodex-draws-them.md) and
[ADR 0101](adr/0101-mods-offer-system-prompts-people-choose-them.md).

The Main-owned Workspace Dependency Runtime exposes verified host document dependencies.
Its Node Adapter validates the packaged distribution; it owns no Project content or user
environment and does not install dependencies during application-tool discovery. Distribution
and execution-path contracts live in [the workspace runtime documentation](../resources/workspace-runtime/README.md).

The principal dependency rule is inward ownership:

Trusted desktop windows can acquire a dedicated bidirectional conversation peer service.
Its Profile-scoped socket router routes client messages without owning conversation documents;
the port, client identity and request lifetimes are specified in
[Conversation Peer Service](product-specs/conversation-peer-service.md).

```text
Renderer -> Preload -> Electron Main adapters -> Core protocol -> Core Modules
Native CLI -------------------------------> Core protocol -> Core Modules

Core Modules -> domain/infrastructure
Core server  -> protocol + Core Modules

Never:
Renderer -> SQLite / Node / Core internals
Electron Main -> nodex.db / Yrs transaction reconstruction
Core Modules -> Electron / renderer / transport presentation
```

### Remote identity

Core owns one remote identity model for every client form factor: a Member's
independently revocable Devices and renewable sessions, scoped to one Space.
Device form factor is presentation metadata. Listener activation is independent
of team membership. Core's remote frontier admits each command explicitly and
rechecks administrative role, ownership and revocation in its writer transaction;
administrative writes retain the same Member Actor evidence as content writes.
Main and the native CLI use those shared commands; desktop Settings binds them
through the selected Space authority. Core owns saved personal listener intent in
Profile infrastructure and restores its listener at Core startup. Headless
repository execution mode is separate from Space kind, so preparing a host cannot enable implicit Member
fallback. See [ADR 0083](adr/0083-one-remote-identity.md),
[Team Spaces](product-specs/team-space-behavior.md) and [Security](SECURITY.md).

### Nodex Mobile

Phones enroll as Member Devices in each Space and use Core's one pinned-TLS
listener. Core owns upgrade authentication, session and budget admission,
withdrawal and writer-time authority checks. Its invocation proof carries the
requesting Member into the host phone façade; presentation payloads cannot assert
identity. Main and `nodex serve` embed the same façade and semantic owners. Core
retains Member attention and content truth; the execution owner retains Runs and
history. Account usage goes one way: Main's owners read it on their own schedule and the
façade pushes their snapshots to the owner's phones, which have no way to ask for a reading.
The phone's bounded protocol, local caches and outbox do not create
another authority. See [Mobile behavior](product-specs/mobile-companion-behavior.md),
[Security](SECURITY.md#phone-access), [ADR 0084](adr/0084-phones-as-member-devices.md)
and the phone's [Effect boundary](adr/0076-mobile-runtime-effect-boundary.md).

### External Sources

Core owns Library-scoped Source configuration, leased read positions, immutable
Triggers, external threads, Page follows, delivery intent, frozen Channel replies,
unified Problems and the rebuildable Activity projection. The shared Host kernel owns the scoped Source
supervisor, GitHub network reads and writes including interactive thread reads and actions
for GitHub tabs, verified CLI credential lifetime, sender
reconciliation, and delivery through Runtime admission. Poll results commit
facts and their read position through one typed transaction; renderer and CLI
consume semantic reads. See [Sources](product-specs/sources-behavior.md).

Core derives Page Turns from the execution and reports admitted by each Page’s
[active chat binding](adr/0091-borrowed-chats-work-on-the-runs-they-are-given.md), and from the
[Waits](product-specs/chat-waits-behavior.md) its chat holds. A Wait is read level-triggered from
its condition's current state, never inferred from Source Triggers, so a missed or failed poll
cannot lose a wake; each Wait ends in exactly one wake, or the Owner's Stalled Turn.

Core owns each phone Device's notification registration and resolves who hears a chat event with
its answer-entitlement rule. The host phone façade projects the same attention occurrences that
desktop notifications consume, and every Member's current Page Turn notification intents, holds
each until its Member is away from the computer, then seals it for each of that Member's Devices and
sends. The separately hosted Push Relay
forwards those sealed notifications to APNs. It owns no content, Device registration or database; it
opens sealed device routing handles but has no notification decryption key. See the
[relay delivery and deployment contract](../packages/push-relay/README.md).

### Optional Nodex account connection

Main owns the optional Profile-scoped Nodex account connection and its OAuth
resource lifecycle. Clerk owns cloud identity; the Node/Electron platform
boundary verifies identity and stores credentials privately. Renderer receives
only semantic commands and revisioned public observations. Core content and
native Agent accounts remain independent, and cloud availability cannot gate
local startup or content access. See [Nodex Account Login](product-specs/nodex-account-login-behavior.md).

[ADR 0070](adr/0070-optional-cloud-account-and-subscription-authority.md) records
the prepaid model authority: sub2api owns billing, wallet usage and gateway
admission; the Nodex API exchanges Clerk access for a per-user gateway key. Main
owns its private lifecycle and account-isolated managed Codex/Claude instances.
Renderer receives sanitized credit and semantic commands. See
[Nodex Account and Model Access](product-specs/nodex-account-and-subscription-behavior.md).

## Domain and authority model

The canonical vocabulary and full domain invariants live in [CONTEXT.md](../CONTEXT.md). This section records only the ownership relationships needed to navigate the system.

### Content and execution are separate

```text
Profile
└── Library                         durable content scope
    ├── Member                      person identity + local Profile binding
    ├── Block                       persistent content identity
    ├── Page                        document-bearing Block
    │   └── Document                synchronized title/body authority
    ├── Canvas                      document-bearing Block
    │   └── Document                scene authority
    └── Database                    placeable Container Block
        ├── Page-key namespace      readable alias registry + counter
        ├── Data Source             schema + Page rows + typed Property values
        └── View                    presentation over one Data Source

Project                              execution context
├── primary Database binding
├── filesystem sources
└── Sessions / Threads / terminals
```

One Profile owns one Library. Library owns durable content; Project owns execution and presentation context. Archiving or deleting a Project never owns, moves, or deletes Library content.

Every semantic mutation has a Core-derived Actor in its bound context and sealed
LocalCommit evidence: a Member, an Agent Session and optional Run acting on behalf
of a Member, or a named Service. Missing required identity refuses admission.
Transport, origin channel and execution Project cannot author Actor identity.
A Service's authorizing Member remains separate from its Actor. Durable audit
identity survives retirement of the rebuildable delivery window.

Library owns Member identity and the local Profile binding. Each Page owns its
Member Owner, typed person-or-Agent Assignee, and consent to start automatically.
Data Source Views project those fields without owning another assignment value.
Core enforces assignment references and records the Member who granted consent; the Host resolves
Agent availability when starting work. See
[Database Pages and Views](product-specs/database-pages-and-views-behavior.md#work-prerequisites-and-agent-work).

Core owns each Session's nullable chat snooze, exact-value consumption, and
unfinished delivery receipts. One
Profile-scoped Desktop scheduler observes that authority, uses the existing native
identity or Core Session unread owner, and publishes through the desktop notification
owner. User-message acceptance confirms cancellation and Session activity through Workspace
with durable message identities; execution history stays with its existing owner. See
[Desktop Notification Behavior](product-specs/desktop-notification-behavior.md#chat-snoozes).

An Agent Runtime bound Session retains its Core product identity while its root Thread
has one external execution owner. Core atomically admits the immutable reference and
Page links, and records exact execution leases for verified Runs. Native and external
execution bindings are mutually exclusive. The execution runtime owns its separate SQL
transaction for history, delegated work, receipts and pending effects; it does not open
Core's content database or infer execution identity from its workspace. Runtime metadata
owns local execution location; Main owns the physical worktree transaction and durable
handoff journal. Core also owns each Page Workspace's stable repository/branch identity, lifecycle and normalized Session consumers; Runtime's Thread remains the cwd owner. Core retains product Session placement and binding. See
[Agent Runtime behavior](product-specs/agent-runtime-behavior.md) and
[ADR 0068](adr/0068-agent-runtime-execution-authority.md).

Core owns Member-owned execution holds over Page, Project and Space scopes and leaves held
Pages out of ready work. Main resolves that union at delivery boundaries, supplies held roots
before Runtime recovery, and forwards Core's hold invalidations to the Runtime and to windows.
Runtime owns native retirement, the durable execution fence and episode reconciliation; monitoring
continues to record facts. See [Pause](product-specs/nodex-coordination-behavior.md#pause).

Stock-Node programs and their dependencies live as detached Resources, outside
Electron ASAR and its unpacked companion. The standalone Agent Runtime and Main share the packaged Claude Agent SDK.
On Apple silicon, Main admits Nodex-managed Claude Code through the Profile's
[Components store](product-specs/components-behavior.md). Configured Agent executables
remain authoritative for regular instances. Main shares one login-shell environment capture across local Agent discovery and launch
environment composition. Packaging invariants live in
[the desktop runtime documentation](release-windows.md#runtime-closure).

The Session set follows the execution store's conversations. The Store and the execution
store are separate authorities that a restore or an imported execution store can leave
disagreeing; the Runtime records the Store coordinate it was last reconciled with, and Main
reconciles the complete Session set whenever that coordinate differs from Core's current
one. See [Backup, Restore, and Maintenance](reliability/backup-restore-and-maintenance.md#sessions-after-a-restore).

Blocks, Documents, owner registries, search/asset projections, and top-level placement are physically Library-scoped. A Project coordinate retained by a receipt, change log, automation record, recovery artifact, or delivery packet names actor/execution/delivery provenance, not content ownership. `library_block_placements` is the sole root-order authority; runtime mutations do not dual-write a Project-local placement graph.

Projectless execution retains a null actor Project. Authenticated Profile content access and event delivery remain independent of that actor coordinate; content location never supplies a fallback execution identity.

The Host binds Agent CLI invocations to verified Session execution and mediates
their content requests through a scoped audience. Core derives the Actor from
that provenance at the transport boundary. See [Agent CLI attribution](SECURITY.md#agent-cli-attribution).

Every active Page has exactly one `library | page | data_source` parent. Page ownership forms an acyclic forest. References, mentions, backlinks, relations, and Views are non-owning. Page ID is Block ID; Document identity remains independent.

The Library Module owns stable File identity, global metadata, immutable content
versions and lifecycle. The Profile owns physical Blob
storage; equal content hashes may share bytes without merging File identities.
A Page owns only its explicit File entries and their portable logical paths.
Canonical Document occurrences reference File IDs independently of entries.
Page Files is the deduplicated union of both relationships; descendant Pages
retain their own relationships.

Library navigation and placement use a closed Page/Database/Canvas target type.
Files are independent Library resources rather than navigable or movable Blocks.
An authenticated current Profile has full Library content access. File changes
publish File effects and invalidate current Page presentations. Entry revisions,
body-use revisions and File revisions remain distinct concurrency boundaries.
Cached bytes never substitute for canonical identity and current lifecycle.

Document history owns exact File content bindings and frozen default names in
its canonical snapshot. Its retention index is derived evidence, never a second
authority. Restoring content creates any required File forks and remaps the
Document in one LocalCommit, without rewinding shared Files or Page paths.
Shared File changes participate in Document history even when the Document head
does not advance. Page collection removes Page relationships and leaves Library
File identities intact.

Block move/copy, cut/paste, promotion, and Page copy preserve File IDs. Typed
structural operations carry exact File identities proven by their source or
authenticated snapshot, including after source detachment. They do not transfer
File ownership or change File versions and Page paths. Explicit entry transfer
compares both Page manifests and changes only their relationships. Core owns
the durable mutation and LocalCommit evidence; Electron and CLI transport
explicitly selected bytes. Physical locators are never File identity or general
renderer/Agent read capabilities. See [Page Files Behavior](product-specs/page-files-behavior.md)
and [ADR 0057](adr/0057-library-files-and-page-relations.md).

A Canvas has canonical Library ownership. Moving between Library and Page placement changes its structural parent atomically with the host shell and never rehomes content.

A Database is a Container Block that owns Data Sources and Views. An enabled Database also owns one Page-key namespace whose Library-unique prefix history, monotonic counter, and immutable Database/Page assignments provide readable aliases without replacing Page UUID identity. A Data Source owns its schema, row Pages, typed Property values, Page Property layout, and query identity. Its fixed `task_parent` Property is a cardinality-one self-Relation; the Relation value header is the sole concurrency authority for roots and children, and only its edge may carry sibling rank. The resulting task hierarchy is non-owning presentation semantics: it never changes a Page's structural `library | page | data_source` parent or changes content access, and there is no parallel hierarchy graph. A View targets exactly one Data Source and owns one durable Board or List layout, ordered query rules, presentation, conditional colors, complete Property order and visibility, and one View-global Page rank. Every visible View tab selects one View identity; an explicit layout conversion preserves that identity while replacing layout-specific settings. Per-View Member state has two independent authorities: one revision-fenced preference envelope with separately sparse rules and presentation overrides that cannot change layout or identity, and a bounded set of typed collapsed occurrences changed by idempotent per-target patches. Their delivery atoms bind the requesting Member and View identity but carry no shared projection coordinates, so personal changes converge without invalidating View content or Library navigation. The Rust Database Module contract owns the complete typed View-definition grammar and a tagged read command for each legal coordinate set; identity descriptors are typed responses, so unrelated target, window, group, and Page-ID parameters cannot cross the Core boundary. SQLite schema markers and canonical JSON are storage encoding, while Main and renderer casing and compatibility envelopes are explicit mechanical projections rather than parallel domain grammars. Core validates Property-typed operators and normalizes the effective rules and presentation against Data Source capabilities before query execution. Board consumes its established bounded group windows. List consumes a dedicated grouped/nested occurrence window whose complete Core projection graph also resolves semantic subtree moves; the renderer's bounded window owns provisional presentation only, pointer previews and value echoes over Core's occurrences, and never expands descendants or composes authoritative Property, Parent, or order writes. Both View layouts commit through the same atomic Database boundary. View display and Source-owned Page layout are independent identities and must not be derived from one another.

The content ownership decisions are recorded in [ADR 0017](adr/0017-library-pages-data-sources-and-project-resource-grants.md), [ADR 0020](adr/0020-database-identity-scopes.md), [ADR 0039](adr/0039-data-source-relation-properties-and-property-semantics.md), and [ADR 0043](adr/0043-database-scoped-page-keys.md). Current execution identity and Profile-wide access follow [ADR 0068](adr/0068-agent-runtime-execution-authority.md).

View manual ordering and semantic position history share one Database authority.
Physical rank generations and cached position metadata are neither history proof
nor content-retention roots. See [ADR 0059](adr/0059-complete-view-order-and-semantic-position-history.md).

### State authority table

| State or capability                                                                                                                                  | Authoritative owner                                                                                                                      | Adapters and projections                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Blocks, Pages, Library Files, Databases, Documents, search, schedules, history                                                                       | Rust Core Library/Database/Document Modules                                                                                              | Core protocol, authenticated blob streams, Electron adapters, CLI, renderer read models                                                                                                                                                                                                                                                                   |
| Page-key namespaces, prefix history, counters, assignments                                                                                           | Rust Core Database Module                                                                                                                | Contextual Core projections; CLI/Agent resolve to canonical Page IDs                                                                                                                                                                                                                                                                                      |
| Projects, product Sessions, execution bindings and workspace context                                                                                 | Rust Core Workspace Module                                                                                                               | Desktop Session adapters and bounded renderer queries                                                                                                                                                                                                                                                                                                     |
| Decision runs, managed chats, execution observations, Page Turns and episodes, Inbox answers, Work reports, notification intents and delivery outbox | Rust Core Workspace Module                                                                                                               | The Space host kernel starts decision runs and observes active chats. Core derives Turn episodes transactionally from intake, Status, effective holds, execution and work facts. Inbox membership, deferrals and notification intents follow the episode. See [Nodex coordination](product-specs/nodex-coordination-behavior.md).                         |
| Chat Waits: conditions, observations, endings and their single wake                                                                                  | Rust Core Workspace Module                                                                                                               | The Host kernel reads each live condition directly (each pull request through its GitHub Source's account) and delivers each wake through Runtime admission; Core owns settling, failure counting, deadlines, cancellation and the wake text. A held Wait gives its chat's Page a `waiting` Turn. See [Chat Waits](product-specs/chat-waits-behavior.md). |
| Inbound delivery identities, intake return receipts and handback limits                                                                              | Rust Core Workspace Module                                                                                                               | Host proves the current inbound execution; Runtime retains chat text and attachment bytes until intake publication. See [Inbox behavior](product-specs/inbox-behavior.md).                                                                                                                                                                                |
| Local Threads, Runs, queues, normalized history, delegated tasks and command receipts                                                                | Supervised Agent Runtime                                                                                                                 | Desktop Host binds Core Sessions before execution; renderer retains bounded Session query owners                                                                                                                                                                                                                                                          |
| Messages the person sent from this computer, until their chat takes them                                                                             | Electron Main outgoing-message outbox                                                                                                    | Core and the Agent Runtime admit each message by its identity; renderers show what is still on its way and may take it back. See [Reliability](RELIABILITY.md)                                                                                                                                                                                            |
| Connected native identity, external execution bindings and bounded native observations                                                               | Rust Core Workspace Module                                                                                                               | Main native history readers and explicit remote owners; connected local native history remains passive; independent conversation imports use the Runtime history and execution owner                                                                                                                                                                      |
| Sidebar Section identities, root order, mixed Project/Session placement, host links                                                                  | Rust Core Workspace Module                                                                                                               | Main bounded adapters, renderer projections, agent tools, per-host app-server ThreadSection synchronization                                                                                                                                                                                                                                               |
| Linked chat edges, Page Chat activity, and where a Project's or Session's new Page lands                                                             | Rust Core Workspace Module                                                                                                               | Effect Main Workspace Adapter; renderer joins bounded Workspace activity with Database Page windows                                                                                                                                                                                                                                                       |
| Page work launch intent and frozen outbox                                                                                                            | Rust Core Workspace Module                                                                                                               | The host Work Application renders briefs; the scheduler requests admission; Work and Inbox share local-chat delivery through the Agent Runtime                                                                                                                                                                                                            |
| Inbox entries, the place each waits in, follow-up batches, Dispatch proposals and confirmed-dispatch outbox                                          | Rust Core Workspace Module                                                                                                               | Main proposes and delivers confirmed work; renderer presents triage; Agent/CLI Inbox endpoints append entries                                                                                                                                                                                                                                             |
| Profile content access                                                                                                                               | Rust Core authenticated Profile and resource lifecycle boundary                                                                          | Workspace supplies execution routing; Electron and CLI bind the current Profile                                                                                                                                                                                                                                                                           |
| Automations, clock Triggers, decisions, execution runs, occurrences, reminder leases and receipts                                                    | Rust Core Automation Module                                                                                                              | Electron scheduler/executor and renderer queries                                                                                                                                                                                                                                                                                                          |
| Backups, restore, bounded operational journals, Store maintenance                                                                                    | Rust Core Administration Module                                                                                                          | Electron administration adapter, background backup jobs, and controlled relaunch                                                                                                                                                                                                                                                                          |
| Explicit remote Codex conversation document                                                                                                          | Attached remote conversation owner peer, seeded from app-server state                                                                    | Main and window managers are ordinary peers; followers apply canonical snapshots and patches                                                                                                                                                                                                                                                              |
| Codex wire protocol and remote Thread observations                                                                                                   | Pinned Codex-compatible app-server                                                                                                       | Main validates and routes generated protocol envelopes                                                                                                                                                                                                                                                                                                    |
| Agent usage ledger: per-transcript rollups, history-read consent and a copy of finished turns                                                        | Supervised Agent Runtime                                                                                                                 | Main names the provider homes and joins Core content reads; renderer projects periods and share cards                                                                                                                                                                                                                                                     |
| Model requests: tokens and timing of each, kept beside the event log                                                                                 | Supervised Agent Runtime                                                                                                                 | Adapters report them; chat and Turn usage and usage history's model speed are read from them on demand                                                                                                                                                                                                                                                    |
| Live local Provider processes, capabilities, prompt/cancel/interaction lifecycle, and bounded transcripts                                            | Supervised Agent Runtime Provider owners                                                                                                 | Core supplies durable Session/workspace identity; renderer invokes the Session Interface                                                                                                                                                                                                                                                                  |
| Explicit native Codex subagent observations, status evidence and discovery facts                                                                     | Rust Core Workspace Module                                                                                                               | Main `CodexSubagentDirectory` reconciles observations; shared pure rows drive all presentations; app-server owns the execution graph and lifecycle                                                                                                                                                                                                        |
| Managed worktree creation and lifecycle                                                                                                              | Host kernel and the worktree's execution-host worker                                                                                     | Renderer projects typed pending/availability/inventory state; Core owns Session/worktree metadata and native execution locations; Agent Runtime owns its local Thread locations                                                                                                                                                                           |
| Window layout, owner-scoped Scenes, surface placement                                                                                                | Renderer Window Session App aggregate                                                                                                    | Main persists the revisioned Window Session catalog                                                                                                                                                                                                                                                                                                       |
| Browser guests, Browser Use, MCP App guests, Terminal processes                                                                                      | Electron Main runtime aggregates                                                                                                         | Renderer holds presentation descriptors and host bindings only                                                                                                                                                                                                                                                                                            |
| Git repository live-read state                                                                                                                       | Main-owned Git worker process                                                                                                            | Typed Main/preload bus and renderer query projections                                                                                                                                                                                                                                                                                                     |
| Local workspace file-name index and ranking                                                                                                          | Main-owned file index worker, one shared watched index per root                                                                          | Main routes renderer-scoped search sessions and delivers only the best matches                                                                                                                                                                                                                                                                            |
| Structural clipboard preparing/ready/superseded lifecycle and native slot ownership                                                                  | Electron Main Structural Clipboard Runtime                                                                                               | Private MIME routes trusted windows; standard HTML/text stays portable; Core retains durable bundle and cut authority                                                                                                                                                                                                                                     |
| Durable File, Canvas, queue, and submitted-input bytes                                                                                               | Rust Core Blob infrastructure and concrete domain retention roots                                                                        | Authenticated streams and transaction-bound publication receipts; each domain authorizes its own references                                                                                                                                                                                                                                               |
| Where people are: seen chats, phone views, presence at a computer                                                                                    | Host `UserPresence`; Main supplies the personal Space's windows and desk; Rust Core holds each Device's latest, expiring presence report | Phone façades report what they show; desktop notifications, phone pushes, unread marking and reminders read it; see [Desktop Notification Behavior](product-specs/desktop-notification-behavior.md#presence)                                                                                                                                              |
| Anonymous product analytics identity, consent state, outbox and delivery                                                                             | Electron Main `ProductAnalytics`, the only analytics network exit                                                                        | Renderers and the Agent Runtime hand events to Main, which decodes them against a closed catalog; see [ADR 0077](adr/0077-anonymous-product-analytics.md)                                                                                                                                                                                                 |
| Preferences, temporary media, logs, OS notifications                                                                                                 | Electron Main local/OS adapters                                                                                                          | Typed renderer IPC and private media caches; persistent content is published through Core                                                                                                                                                                                                                                                                 |
| Display language: the Profile choice and the effective locale                                                                                        | Electron Main (`src/main/i18n`)                                                                                                          | Typed renderer IPC and change broadcast; each window activates the locale before mounting React                                                                                                                                                                                                                                                           |

Retained document edits and their resolution belong to Core's Owned Document Module.
Renderer IndexedDB stages unacknowledged packages, while the semantic DocumentRecovery
owner coordinates capture and review through typed Main/Core Adapters. Full Document
content and recovery evidence cross named bounded binary Adapters; capability metadata
and requested previews remain separate projections. Main owns scoped local export
output; export never changes recovery authority or acknowledgement. Recovery
resolution and any restored/copied content share one LocalCommit. Product actions
and retention are specified in [Document Sync and Recovery](product-specs/document-sync-and-recovery-behavior.md).

Authority and presentation are intentionally different. A Scene can present a Page without owning it; a renderer cache can display a Database window without authorizing it; Main can follow a Codex document without becoming its writer.

The native Codex app-server owns autonomous goal execution. Conversation managers observe runtime
status and expose explicit goal commands; an idle observation does not create a second execution
authority in Main or a window.

The [search kernel](adr/0088-one-text-matching-model.md) owns text matching,
common rank classes, and original-text ranges. Core links it natively. The
renderer, Main, and Agent Runtime use its WebAssembly binding. Find uses the
kernel's literal matching mode.

Core owns Library access, Page and Block indexes, and original-text evidence.
Agent Runtime owns its chat history index. Main’s [Find service](adr/0089-one-find-service.md)
federates those reads with the authorized chat catalog. It owns the ranked result
window, evidence coordinates, and per-source coverage for the palette, pickers,
and Agent search. Sources keep serving known matches while their indexes rebuild.
The renderer owns the interaction and uses the shared kernel for Find, local
list filtering, and the Core-authorized Page metadata preview shown while Main
answers. See [Command Palette Behavior](product-specs/command-palette-behavior.md#text-matching).

## Runtime boundaries

### Native Core

The Rust Core is the only production authority allowed to open `nodex.db`, write the WAL, reconstruct durable Yrs/Canvas Documents, execute semantic transactions, advance projections, or maintain receipts and history. It runs as one detached process per Profile and exposes authenticated HTTP/1.1 over a Profile-private local endpoint. An explicitly enabled HTTPS adapter binds remote Member, Device, Session and role identity without granting local Host authority. The same Core remains the single Space authority. Core owns its process isolation independently of the client that starts it; caller lifetime cannot terminate an authority later shared by Desktop and CLI. See [Core Lifecycle and Store Reliability](reliability/core-lifecycle-and-store.md).

Core is organized as seven deep semantic Modules under [`crates/nodex-core/src`](../crates/nodex-core/src):

| Module         | Owns                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------- |
| Library        | Block/Page ownership, Files, navigation, lifecycle, content operations, imports, Space Members and credentials |
| Database       | Database/Data Source/View schema, values, relations, queries, and positions                                    |
| Query          | Cross-domain SQL observations, lazy public projections, query budgets                                          |
| Document       | Yrs/Canvas persistence, live sync, versions, and content operations                                            |
| Workspace      | Projects, Sessions, execution references, sidebar order and Inbox triage                                       |
| Automation     | Automations, decisions, schedules, runs, occurrences, reminders, leases                                        |
| Administration | Backup, restore, retention, compaction, Store maintenance                                                      |

Each public Module presents a versioned `read` Interface and, where it owns mutations, an `apply` Interface in [`crates/nodex-core-contracts`](../crates/nodex-core-contracts). Module implementations may share internal transaction kernels, but callers may not compose several public Module calls and call the result atomic. A cross-domain mutation belongs to one owning aggregate that invokes the other domain seams inside the same Core transaction.

[`crates/nodex-core-protocol`](../crates/nodex-core-protocol) owns authenticated transport envelopes, compatibility negotiation, generated OpenAPI artifacts, event versions, and bounded codecs. [`crates/nodex-core-server`](../crates/nodex-core-server) owns local and HTTPS endpoint transport, connections, process lifecycle, stream admission, and health metrics. Library owns Space membership, enrollment, credential verification and persistence; transport binds its verified identity and withdraws connections when that authority ends. Transport code depends on semantic contracts; semantic Modules never depend on transport code. `nodex-platform` owns operating-system filesystem, process, and local IPC primitives for all native crates.

Core Server also owns one request-execution boundary for synchronous Module work. It admits `interactive`, `background`, and `maintenance` classes on separate bounded budgets, preserves execution capacity for interactive requests, runs admitted work outside async transport workers, and carries one absolute deadline and cancellation token through reader checkout, writer queueing, and SQLite execution. Electron supplies request identity and intent but does not decide when Core work has actually stopped; the class is ambient to the originating work, `background` unless a person-facing entry point grants `interactive` ([request admission](RELIABILITY.md)). A semantic deadline, caller cancellation, admission overload, and authority/transport loss are distinct typed outcomes.

That class continues through the serialized Store writer rather than ending at request admission. The writer prefers interactive commands, ages bounded background/maintenance work for fairness, promptly evicts interrupted queued commands, and checks the same cancellation/deadline again across dequeue races. Maintenance owns resumable orchestration and must yield through short writer commands; read-heavy planning belongs on a consistent reader snapshot with an explicit writer-side authority fence. A transaction boundary hidden inside one long writer closure is not a scheduling boundary. Administration snapshots use a dedicated online-backup reader and publish through a durable background-job coordinator, so database copying, validation, and hashing never borrow writer ownership.

Store formats and migration sequences are implementation/recovery contracts, not architecture prose. Their executable authority is under [`crates/nodex-core/src/infrastructure`](../crates/nodex-core/src/infrastructure), [`crates/nodex-core/schema`](../crates/nodex-core/schema), and the corresponding Core tests. Operational expectations belong in [Reliability](RELIABILITY.md).

Team Project sources are canonical Git repository identities. Only the execution
Host resolves them through its private clone mapping, and every launch on that Host
(Page work, Inbox chats, phone chats) asks its Agent Runtime owner where work runs
rather than reading a Project's local source path. Core retains repository and
Page Workspace identity and execution metadata; desktops never interpret host
locations as local filesystem instructions. Shared Project sources contain remote
identities, while personal Project sources remain local directory bindings. See [Team hosting](team-space-hosting.md).

### Electron Main / Desktop Host

The Electron-independent application kernel lives in [`src/host`](../src/host).
It composes Agent Runtime and starts decision runs. It owns workspace and worktree
workers, Work and Inbox dispatch, Sources, clock and event Automation, hold enforcement
and notification delivery for one Space. Core remains the durable admission, intent and
content authority. Runtime remains the sole execution and history writer. The kernel composes
app-owned Effect services in its embedding process Scope, without a second
runtime or shutdown coordinator. Main embeds it for the personal Space.
The headless serve process embeds the same kernel for a team Space, and delivers every
Member's chat snoozes there; Core keeps pins, snoozes and unread state per Member,
and a desktop presents only its own Member's. Core relays
authenticated Member reads and person commands to that Space's execution owner;
the Runtime retains transcript ownership. Core decides each person action on a hosted
chat from its own Store when it admits, delivers and uses the call, and admits the
chats or messages the action creates only with that live call's exact proof. A hosted chat's attachments have one
kernel reader for every Device form factor: desktops reach it through the relay and
phones through their façade, naming each attachment by its transcript identities.
Files a Member sends a hosted chat travel the other way as Library Files: every Device
saves them over its own authenticated connection, and the kernel's one message owner
reads them with the Member's invocation. Relay invocation identity never grants
the remote caller local administration or producer authority. Core derives its
Member Actor and attention audience from the invocation, while Agent Runs retain
their captured requesting Member and shared producers use Service Actors.

The Desktop supplies typed ports for native Agent tools, submission presentation,
application tools, projection broadcasts and notification presentation. Both
embeddings fit images for Agents with the same codec, so an image behaves alike on
a desktop and on a headless host. Browser, Computer Use, windows, tray, dialogs, renderer IPC and
OS notifications remain Desktop resources. The Host owns the verified standalone Node
execution runtime used by Agent Runtime, App Tools and workspace dependencies. Its
resolution is independent of Agent packages. The Desktop resolves the Desktop Tools
Component from the Profile store on macOS and admits its closure against the build's pinned
app-server identity. Host-supplied Desktop Tools can load their verified plugin roots directly.
A native Codex Thread can use that closure only when its executable matches the pinned pair.

A missing notification presentation sink leaves the Core intent unclaimed.
Portable content and Session tools share
one application implementation. Native conversation observation, attachments,
questions and controls are explicit desktop ports; the headless host advertises
only supported tools and uses its sole Runtime writer for Session operations. The static host dependency check resolves
the actual kernel graph and rejects Electron imports.

The Space connection registry owns a stable Core-authored identity and a separate
authority/client scope for each Space. Core owns the Space name; enrollment and
connection discovery refresh encrypted desktop caches, independently of transport
addresses. Each team connection has its own content,
event, projection-audience and Document services. It acquires no Core process,
Agent Runtime, decision-run service, scheduler, Source poller or other producer. Remote
loss, identity drift and access withdrawal fence only that Space; only the
personal authority retains fatal-Core relaunch and local process supervision.
Content IPC carries an explicit Space envelope. Main verifies it against the
sending renderer's fixed Space and resolves that connection without fallback.
Electron reaches only channels the process registered, so every Space-routed
channel is registered process-wide before any Space opens, and a Space serves only
channels the process routes.
Remote requests never acquire the personal conversation peer service. Desktop
settings, window management, device input and installation analytics carry no
Space and run on the desktop in every window ([Space IPC policy](../src/shared/space-ipc-policy.ts));
a team window never asks for the desktop's own Agents or native chats at all. See
[Team Spaces](product-specs/team-space-behavior.md).

Main's scoped [WebContents destruction owner](../src/main/platform/electron/WebContentsDestructionSubscriptions.ts)
shares one native `destroyed` listener per WebContents across renderer requests, subscriptions,
and sandbox guests. Consumers release their registration when their own lifetime ends;
request and subscription Effects bind that release to cancellation or Scope finalization.
Renderer queries belong to their requesting WebContents and IPC registration.
When either owner ends, Main interrupts and awaits the query before releasing its
dependencies; a live caller still receives dependency failures.
Direct native destruction listeners outside this owner are forbidden by the Main lint boundary.

[`src/main`](../src/main) owns the non-transactional desktop boundary:

- Core transport selection, authenticated connection, and compatibility checks through [`src/main/core-client`](../src/main/core-client); Space-scoped recovery through Effect [`CoreAuthority`](../src/main/core-runtime/CoreAuthority.ts), with process supervision only for the personal Space.
- Trusted identity binding and strict mapping between renderer/Host contracts and Core Module contracts.
- BrowserWindow, preload, IPC, application menus, deep links, clipboard, notifications, temporary media capture, logs, and platform integration.
- Native Codex account/catalog and explicit remote-host lifecycles. Local conversation
  execution belongs to Agent Runtime, whose Providers own their native Session and
  callback lifecycles; Main's native Turn commands and renderer native requests refuse a
  local host, so a connected local native conversation is read-only history. Shared projections carry only
  transport-neutral conversation data. See [Agent Backend Behavior](product-specs/agent-backend-behavior.md)
  and [ADR 0065](adr/0065-native-claude-code-backend.md) / [ADR 0066](adr/0066-native-model-selection-and-opencode.md).
- Native Agent homes own their account, configuration, and conversation persistence independently
  of the Nodex Profile. Profile-owned runtime resources and desktop plugin identities remain
  separate. Core Thread bindings admit native conversations into Nodex; a shared account home
  does not grant external conversations a Profile binding. See [Configuration](CONFIGURATION.md#codex-home).
- Browser, MCP App, offline Page File preview, Computer Use, Terminal, Git, worktree, and filesystem runtime aggregates.
- Revisioned Window Session catalog persistence and restore policy.

Windows notification-area resources and startup observations belong to the Main
application Scope. Hiding the last Workbench window retains that same Scope and
its execution owners; explicit Quit closes it through the existing shutdown
authority. The tray consumes existing Workspace, chat catalog and window/navigation
capabilities. User-visible policy lives in [Windows host behavior](product-specs/windows-host-behavior.md#notification-area-and-startup).

Main is an Adapter, coordinator, and runtime host. It may bind Profile/Library/Project/Session identity, perform host preflight, and coordinate external effects around a Core command. It must not open Nodex's SQLite, reconstruct a semantic transaction, infer authorization from renderer state, or provide a fallback data authority when Core is unavailable. Read-only native Agent format inspection belongs to a version-bound platform Adapter and never substitutes for Core-owned Thread bindings.

Electron Main is one Effect 4 application kernel. [`MainEntry`](../src/main/app/MainEntry.ts) is the Main-process Node runtime root; [`MainApp`](../src/main/app/MainApp.ts) owns ready, bootstrap handoff, shutdown admission, and the process Scope; [`MainApplicationLive`](../src/main/app/MainApplicationLive.ts) declaratively composes the pre-Core window state, Core, native account capabilities, Agent Runtime supervision, semantic application operations, post-Core Window activation, renderer-ingress, and host Layer clusters. Pre-Core state creates the canonical BrowserWindow and Window Session, installs only bootstrap IPC and deny-by-default navigation/guest guards, and keeps that outer Scope alive while the full authority graph acquires. Post-Core activation attaches capabilities to the same WebContents and opens its renderer gate; it never replaces the physical window. `MainApp` acquires that graph with one `Effect.provide`, so startup rollback and every normal or authority-driven quit close the same Scope. The acquired application owns an inner consumer Scope that completes bounded renderer persistence and window closure before its provided IPC and persistence Layers release; window cleanup remains one shared scoped operation. Physical Core and Agent Runtime generations, native account sessions, windows, workers, PTYs, file watchers, and callback fibers are subordinate scoped resources rather than parallel lifecycle owners. The Agent Runtime owns its provider-session Scopes; closing the supervised generation releases those native processes before replacement. Worker and standalone script processes have their own explicitly allowlisted `NodeRuntime.runMain` entries and never share Main's runtime.

Structural clipboard coordination belongs to one application-scoped Main
runtime because native clipboard ownership and cross-window rendezvous outlive
an individual renderer. The runtime owns only ephemeral claim state, pending
waiters, native claim-fenced presentation enhancement, sender lifetime, timeout, and
shutdown settlement. A bounded private MIME descriptor routes trusted windows
to that runtime while standard HTML and text remain the portable fallback. Core
alone owns the durable snapshot, capability validation, source deletion, cut
claim, paste identity, history, and exact File-reference authority. The decision is
recorded in [ADR 0053](adr/0053-structural-clipboard-private-protocol-and-host-lifecycle.md). The Library File Export Runtime owns bounded,
authorized materialization through the Node filesystem Adapter. Clipboard
entries own optional export fibers; Core's immutable export bindings retain
version and access authority independently of Cut/Paste history. Export and
native text enhancement never gate source LocalCommit admission.

Local workspace file-name and text search use the verified Nodex ripgrep runtime and have no Agent dependency. Main owns renderer-scoped file search sessions and their authorization; local file-name indexing and ranking run in the file index worker on the Rust search kernel, which keeps one watched, bounded index per root for every session that searches it and ranks names the same way as the remote hosts’ native file search that remote fuzzy queries use. See [Files Scope](product-specs/command-palette-behavior.md#files-scope). Main owns the local skill inventory, contained file commands and watch leases. Native Agent directories and configuration remain authoritative, and watch and mutation events invalidate host-scoped Composer observations. See [Skills](product-specs/mods-behavior.md#skills). Host-qualified assets use a scoped reader registered by the Codex runtime with the app protocol; protocol serving never guesses a local path for a remote host. See [Composer behavior](product-specs/codex-thread-transcript-behavior.md#composer-shell).

Main's Workspace Text Search Module owns bounded file-content search on an Execution Host.
Renderer request identities and IPC sender ownership delimit scoped search fibers; process adapters
stream ripgrep output and release children on replacement, cancellation, renderer destruction, or
application shutdown. Remote runtime discovery and integrity verification remain at the host
boundary. The renderer owns transient folder selection, current-request presentation and recalled
query/mask preferences; this service does not own Library content or a second Page index. See
[Command Palette behavior](product-specs/command-palette-behavior.md#text-scope).

Main's Workspace File query Module owns host-qualified directory, existence, metadata, text, and binary reads.
Its local Adapter uses the desktop filesystem; its remote Adapter uses the selected native host and
pins both connection generation and capability source epoch through publication. Renderer Files
state preserves that host with the exact path across navigation and Window Session restoration.
Remote reads never fall back to local IO; file writes and watches remain local
capabilities. See [Files behavior](product-specs/workbench-shell.md#workspace-files-search).

Native filesystem watching is one scoped Stream Adapter around synchronous `fs.watch`; readiness,
changes, and typed failure flow through the Stream, and stream finalization closes the native handle.
Workspace-file subscriptions are owner-and-subscription-keyed fibers, while a zero-idle `LayerMap`
shares one physical watch per renderer and exact path until its final subscriber releases. Each
subscription fiber owns its renderer-destruction registration and physical-watch lease, so explicit stop,
renderer destruction, acquisition failure, and Main Scope release interrupt the same resource
without IPC-owned lifecycle registries.

A fresh Profile is an ordinary empty Library: Core accepts its first Project like any other and owns
the read that says whether the Library holds any work. Setup is renderer presentation over the
Workbench that creates Projects and changes preferences only through their usual owners. See
[First-Run Behavior](product-specs/first-run-behavior.md).

Appshot is one process-scoped host runtime that works only on request; nothing
observes other apps between requests. Offering a target asks the native helper for
the window directly behind Nodex in the on-screen window order, which is the window
the person just left. Capturing it reads that window's pixels and accessibility tree
together. The helper answers one request and exits. The runtime's `Ref` owns the
recently offered target handles, and renderer IPC borrows the runtime without a
second cache or scheduler.

Saving a window to the Inbox borrows that runtime for one finding and one capture, and Main owns
the rest: the helper writes the picture straight into a private outbox folder in the Profile, the
outbox record fixes the message's Page, Document and operation identities, and Library and Inbox
commands replay from it until Core confirms the message. The outbox holds no content authority and
is empty between saves. Mini presents the outcome and owns none of it. See
[Saving a window](product-specs/inbox-behavior.md#saving-a-window).

Native application MCP invocation admission belongs to the exact Codex Endpoint generation's
request inbox Scope. Only canonical protocol notifications admitted after Turn authority capture
can establish invocation identity; MCP metadata must match the observed Thread, Turn, call, tool,
and arguments. Turn completion and generation closure revoke active claims. This identity boundary
does not establish a Profile connection or execution identity: Core admission remains required.
Application tool interpretation crosses a bounded, lossless invocation inbox, separating transport
resource acquisition from semantic application dependencies. Withdrawing a caller interrupts its
interpreter; duplicate delivery cannot execute a ticket twice. The inbox owns no content authority.

Remote Hosted PiP is one Main-owned, revisioned Effect Module. Desktop tool activity enters through
causal local Codex notifications or the Agent Runtime host bridge, which proves the live lease and
Run attempt. Both sources identify the Session’s execution root Thread, and retiring either source
fences its old generation. The Module owns source-aware task activity, durable Profile-local visibility, Browser
presentation identities and bounded raster leases. Renderer windows consume a bounded snapshot after
a revision invalidation and can send only visibility intent or observed host geometry; they never own
active or hidden task sets.

The native Platform loads `sky.node` only from the verified Desktop Tool bundle and requires the
addon's complete export set to match the manifest before exposing typed presentation, host-layout,
interaction, and Computer Use service capabilities. Its callback admission, native content host,
window registrations, presentations, and service connection share the Main Scope. A private host
coordinator derives eligibility and active Session ownership from `WindowRuntime`, starts native
presentation only while an admitted task and eligible host both exist, and stops it when either
disappears. One integration routes native click, layout, cursor, placement, visibility, and
service-loss events to Browser Use, Chrome Control, Computer Use, and Mini. The raw addon is
accessible only through the verified native Platform.

Main prepares the verified Desktop Tool runtime and owns native presentation. Main reconciles the
Profile's desktop plugins in each Codex home Nodex manages. Codex launches its own REPL. For other
local providers, Agent Runtime owns the REPL processes, gives each Thread a kernel of its own in
one, and exposes it through a credential-scoped MCP endpoint. Tool calls belong to the active Run
attempt, while the kernel's lifetime is independent of the provider session. Agent Runtime resolves
the host's ready skills for both provider controls and execution. See [ADR
0036](adr/0036-desktop-tool-runtime-native-trust-boundary.md).

Main selects the instance's Chrome native host registration authority at startup.
The host runtime uses that authority to keep disposable Profiles away from the
user's browsers, their registration directories and the Windows registry.

User-visible availability, placement, focus, visibility, lifecycle, and privacy behavior is specified in [Desktop control surfaces](product-specs/desktop-control-surfaces.md).

Browser Use sessions are a process-scoped keyed resource family. An infinite-idle
`LayerMap` owns one IAB API, native pipe server, CDP listener, and current Turn per
captured route generation; session release, renderer-owner release, and Main shutdown
invalidate that exact generation. Route mutation is single-writer. Listing and reading
the pages open beside a chat take nothing: control of a page starts when the Agent opens
it, when a page it controls opens it, or when its client attaches to the page's debugger
session, and the client hears when that session ends. The pages in control belong to the Turn
that started last. Its end takes them all back at once, whatever a script still does in
them, and closes those the Agent opened only for itself. A Turn whose process is gone
reports no end: the Agent Runtime host remembers the native Turns each lease started and
reports the unfinished ones lost when the lease ends, whatever ended it. A lost Turn's
pages are taken back as well, and all of them stay open. No Turn takes control again
after it ended. Browser Use application Modules exchange typed Effects; Promise exists
only at the native pipe/API adapters, where callback fibers belong to the session Scope.
The native-pipe factory registers its finalizer before listening and returns only
`pipePath` plus broadcast capability: the session Scope directly owns the listener,
accepted connections, and callback admission. The platform adapter supplies the Unix
socket or Windows named pipe. Native-pipe commands run beside each other, since one can
wait for what another does. IAB deadlines, cursor arrival, and WebContents attachment
waits borrow the session Effect clock and callback runtime, so closing the session
interrupts waits and removes registrations. The scoped IAB factory returns only command
and observation capabilities: its internal synchronous state machine retains Electron/CDP callback
causality but exposes no `dispose()` or independent lifecycle. Its Scope fences later
commands, wakes cursor waiters, detaches CDP listeners, and releases every controlled tab;
the state machine contains no EventEmitter, timer, or detached Promise waiter.

Main owns each Browser guest from the moment Electron attaches it, and owns its first
navigation. The renderer registers a host and creates its webview element. Main admits the
attachment against that registration, suppresses Electron’s automatic source navigation, and,
when the guest attaches, gives it to the host registration that is current then and restores
Chromium history or opens the destination. Nothing waits for the renderer to report the
guest: a webview element cannot name its guest before a page loads. A guest whose tab or host
is gone by then is closed. The host’s presentation alone decides whether the page counts as
shown. Native main-frame commits own page state. Asynchronous failures
must still belong to the attached guest and its current navigation before they can trigger
a fallback or surface an error. Only committed history replaces the durable page.

Main alone decides whether a page is heard, and derives it from three facts: whether its person
muted the tab, whether the page has been on screen since it loaded, and whether its chat is archived
while the page is off screen. A Space's own Session changes tell Main when a chat enters or leaves
the archive, so its pages follow it wherever it was archived from.

Browser page emulation is a Sidebar-scoped keyed resource family. One entry for each exact guest
generation owns that guest's debugger session, the only one a guest can have, and what the app
does in it: device metrics, touch, color scheme and captures. Commands go out in the order they
are given, and nobody waits longer than a second for a page that is stuck. Captures of a page run
one after another. One that is cut short, because the page moves on, gets another size or loses its
session, is followed by the state the page should have, since Chromium then puts nothing back. Guest release closes admission before invalidating the entry; the debugger detaches
once the commands under way are settled. An Agent works in the same session. However its control
ends, the session starts again and takes the emulation from the tab's state, so nothing an Agent
set in a page outlives its control of it.

Browser site-status policy is a profile-independent Main-scoped Effect runtime, not an HTTP client
or a Sidebar-owned cache. It borrows authenticated requests from `ChatGptDesktop`, keeps only valid
hostname decisions in a `Ref`, and coalesces each hostname's in-flight lookup in a scoped
`FiberMap`; malformed and failed responses fail open without entering the cache. Browser Sidebar
receives only the pure cached decision required to construct a synchronous context menu. Browser
state refuses comment mode on a known refusal, and otherwise starts it at once, invokes the typed
decision Effect and ends the mode again if the site refuses. It asks the same about every site that
an annotated page goes on to. Main Scope close interrupts all pending lookups.

What the Browser remembers between launches lives in durable files, which one Module owns:
`src/main/durable-file.ts`. An owner loads and validates its bounded file while its runtime is
acquired and answers reads from memory. A choice that somebody made reaches the disk before it takes
effect, so a failed write changes nothing and its caller hears why. What happens by itself, such as a
page's title, a visit or a download's progress, and what has to keep up with a person's hand, such as
a site's zoom, takes effect in memory and reaches the disk within a bounded delay, together with
whatever else changed meanwhile, and before the owning Scope closes; a failed write is retried and
never reaches the page that caused it. Files are replaced whole. One that cannot be read is set aside
under another name and its owner starts empty.

Browser Use approval policy is owned by the same Browser Profile but remains a distinct typed
runtime over its own durable file. Browser Use borrows the synchronous policy projection, while
renderer IPC invokes the mutation Effects directly; there is no second policy store in the Sidebar
graph.

Browser downloads are another Browser Profile-scoped runtime. Electron's synchronous
`will-download` callback performs identity validation, one-shot agent-grant consumption, and save
path assignment before returning; accepted progress then enters a scoped FiberSet. The bounded list
of downloads is a durable file, while the handles that pause, resume or cancel one belong to the run
that started it, so a download that was under way when Main ended comes back as interrupted. Scope
release removes session ingress, interrupts callback fibers, clears ephemeral grants and live
handles, and leaves completed files untouched. IPC calls typed download Effects directly, including
the one that clears the list with the rest of the browsing data.

Browser credentials and contact information share one Browser Profile-scoped Effect runtime. Its
immutable candidate `Ref` and single semaphore own candidate expiry, renderer-owner release, and all
credential/contact mutations; Profile release clears candidate plaintext. The encrypted vault is a
stateless synchronous security adapter for Electron `safeStorage` and atomic filesystem publication,
not an application service or a second write queue. Renderer and guest IPC invoke the runtime's typed
Effects directly, and decrypted values are sent only after revalidating the exact guest and HTTP(S)
origin.

Browser Profile import is a separate Profile-scoped runtime. The Main bootstrap supplies immutable
platform, home-directory, environment, and helper-path inputs; discovery never rereads ambient
configuration. One semaphore admits an import only after rediscovering and canonicalizing its source,
and the helper process is a scoped `ChildProcessSpawner` resource with bounded output and an Effect
deadline. Imported cookies enter only Electron's Profile cookie store, while passwords enter the same
credential mutation lane used by every other Browser credential write. Neither the helper nor the
importer owns a second vault, write queue, child-process registry, or timer.

Browser extension and site-information operations are stateless Profile capabilities, not a generic
service aggregate. The Profile exposes their typed Effects directly: filesystem/Electron extension
failures and cookie-store failures remain in the Effect channel until IPC maps them once. Synchronous
capability checks stay pure, while Electron's Promise APIs are confined to the operation Adapter; no
Promise provider object or duplicate Profile facade owns these calls.

Browser local-server display preferences are Profile-owned state, not a renderer or IPC cache. Partial
updates commit to one durable file in order, so concurrent ones cannot overwrite one another. IPC
reads and mutates this runtime directly.

Saved Browser annotations belong to Main-owned tab state. Guest pins and conversation composer
attachments project that authority; saving a note precedes asynchronous screenshot capture.
See [Browser annotations](product-specs/workbench-shell.md#browser-annotations).

Renderer commands cross one interface, the Browser application's. Its state owner takes the
site-status policy as a typed Context dependency rather than a late-installed setter or callback bag.
Browser Use owns the release of an owner's sessions as part of its session capability. Browser
Sidebar projections use one typed event hub inside the Sidebar Main Scope; renderer IPC, Browser
Use, and Remote Hosted PiP consume independent Streams whose fibers start before their owning Layer
reports ready and close with that Scope. The only callback observation capability is the exact
`webviewAttached` subscription required by the IAB Promise adapter to close its check/register race;
the hub closes and clears that registration with the same Scope. `BrowserSidebarService` is not an
EventEmitter and owns no projection subscriber or disposer list. Browser host/guest identity is a
synchronous functional state machine with no physical resource handles. A separate Sidebar-scoped
listener runtime owns the exact listener release for every attached guest; detach releases that guest
immediately, while Main Scope close releases all remaining listeners and replaces each live guest's
window-open callback with a deny-only handler. The presentation state machine therefore has no
`dispose()` lifecycle of its own.

Local-server thumbnails belong to the Browser Sidebar runtime rather than the Sidebar state machine.
An Effect Cache provides bounded TTL and same-URL single-flight, a semaphore bounds capture
concurrency, and a scoped FiberSet owns queued and active captures. Each hidden BrowserWindow is an
`acquireUseRelease` resource whose navigation and capture deadlines use the Effect clock; interruption
removes listeners and destroys the window. Sidebar state performs only Project/URL admission and emits
tracked invalidations, while renderer IPC executes the admitted capture Effect directly.

Local-server discovery is a separate Browser Sidebar-owned runtime. Terminal output enters through the
Main composition root only after its Project Session is resolved; one immutable per-Project `HashMap`
projection and semaphore own discovered routes, hidden identities, refresh generations, and cleanup.
Refresh probes borrow `ElectronNet`, whose Adapter forwards Effect interruption to Electron's request
signal, and use an Effect deadline rather than a timer. A PubSub stream is the sole renderer update
source, latest-generation fencing rejects stale probe results, and Project lifecycle cleanup deletes the
same runtime projection. The Sidebar class owns neither discovery maps nor probe work.

Browser history, site permissions and restorable pages are Browser Sidebar-owned repositories over
durable files. Every open page has a file of its own, so a page that changes all the time costs one
small write however many tabs are open. Renderer history reads and deletes invoke typed Effects
directly.

The MCP App sandbox runtime Scope owns both the synchronous Electron controller and its protocol
runtime. A scoped factory installs the sole guest-message/default-session ingress before returning;
it owns every configured partition permission, download, request-header and custom-protocol handler,
every owner/guest registration, and every pending attachment lease. Creating a per-window host
immediately binds it to owner WebContents destruction, without exposing `install()` or `dispose()` to
the Window runtime. Electron globals and application/platform identity enter through one platform
Adapter, so request-header policy is pure and does not read ambient process state. Scope release first
closes controller admission, detaches all global/partition/owner ingress and closes attached guests.
Conversation HTML responses use that same sandbox host with a distinct origin scope and presentation-only
MessagePort handlers. Their typed file query belongs to the conversation application and reads on the
source chat's execution host; guest HTML never receives filesystem or tool authority.
The renderer window owns retained HTML occurrences independently of file-query and transcript-leaf
lifetimes. Thread surfaces lease connected presentation anchors, while the window preserves each guest
and its document height until the owning Thread or window lifecycle releases it. Presentation revisions
revoke gesture and capture authority without retiring the guest's protocol ports; inactive or superseded
actions cannot publish after a later presentation resumes. The [transcript contract](product-specs/codex-thread-transcript-behavior.md)
defines occurrence identity, retention, and release behavior.
External navigation consumes a single native input gesture from the attached guest and its owning window.
Document download capabilities belong to their execution attempt and consume that same native gesture
authority. Image capture and guest release resolve the exact owner and init registration; release removes
admission before closing the native guest, so an in-flight capture cannot publish a retired response.
The protocol runtime then interrupts bounded Cache/FiberMap fetch and prewarm work and invalidates
responses. Pending attachment expiry belongs to a scoped FiberSet rather than a controller timer. No
protocol cache, handler, guest callback, or expiry task survives runtime replacement.

The process-scoped Computer Use Effect Module owns readiness, the current availability projection,
native-pipe lifetime, exact managed-service PID identity, and service validation time. One
readiness semaphore and one service semaphore serialize those two protocols; validation sleeps on
the Effect clock. Lazy native-pipe acquisition is provided with the Module's owning Scope, so a late
result racing Main closure is released immediately and cannot be committed. Scope release atomically
closes admission, fences late platform results, waits for active transitions, and terminates an exact
managed helper when policy requires it; it does not retain or manually close a parallel server
handle. The Electron platform Adapter owns only atomic helper/config filesystem operations,
native-addon calls, process inspection, and the pipe's scoped Promise callback projection; it has no
queue, timer, cached result, PID, or disposer state.

Project lifecycle mutation and admission of Project-owned host work share one Main-scoped,
Project-keyed coordination runtime. Codex turns, Terminal sessions, and background runtime
actions revalidate the durable Project lifecycle inside the same exclusive boundary used by
archive and restore. No feature owns a parallel per-Project lock map; projectless work remains
independent, and Main Scope closure interrupts admitted or queued work. Composite application
transactions may re-enter the same Project gate only from the exact owning fiber; a forked child
inherits no lock authority and queues normally. This permits deep Modules to compose smaller
Project-owned commands without either releasing the lifecycle fence between commits or exposing an
unsafe “already locked” bypass API. `ProjectArchiveBlockers` derives the archive gate from the
canonical Conversation Entity view, durable Project Session projection, background-process runtime,
and Terminal runtime. `ProjectLifecycleCommands` owns the double blocker read, durable lifecycle
commit, and best-effort runtime cleanup under that gate; Project IPC only authorizes and delegates.
`ProjectSessionCommands` likewise owns Session title persistence, Conversation archive state,
post-commit Browser cleanup, and Sidebar Section reconciliation around the single
operation-identified `ProjectWorkspace` command path. IPC does not pre-read entities or coordinate
those effects, so exact Core receipt replay reaches the same application boundary after an unknown
transport outcome.

Core application invalidation enters one process-scoped database notification runtime. That
runtime is the typed publication capability: it performs synchronous renderer projection itself
and exposes project-session invalidation as a scoped Stream for in-process consumers. Core
projection borrows the publisher directly; Sidebar sync consumes the Stream before Core ingress
starts. There is no EventEmitter, listener-registration API, or import-created local-store bus;
Scope release fences publication, shuts the PubSub, and interrupts every subscriber.

Git application actions enter the Main-scoped `GitActions` Module. It composes the typed Git worker,
`GitActionOperationRuntime`, and `CodexGitMessageGeneration` directly: no Promise worker port,
callback runtime, or parallel mutation helper exists. A scoped `FiberMap` owns commit, push, and
generated commit/pull-request-message work by renderer operation identity; replacement or explicit
cancellation interrupts the exact child, while the waiting IPC fiber observes its `Exit` and
returns the stable canceled domain result. Codex-backed text generation routes through the selected
host on `CodexGateway`'s narrow raw-extension seam and validates the untrusted response before it
reaches Git policy. Scope release closes admission and interrupts every remaining action.

Local Environment settings are a filesystem-backed host Module, not Codex conversation state.
Its scoped runtime resolves Project workspace authority through Core, owns one low-frequency config
mutation lane plus the physical write fibers, and exposes the five renderer operations through a
dedicated trusted IPC adapter. A caller may stop waiting after a write is admitted, but the durable
filesystem transaction remains uninterruptible and Scope-owned; release rejects all new reads and
writes, interrupts queued mutations, and drains the active write before returning. The filesystem helper is stateless; no application service owns a Promise tail or parallel shutdown path.

Renderer persisted atoms, Codex client-thread identity aliases and file-widget state share one
Main-owned `PersistedAtomStore`. The repository owns its in-memory projection
and process-local event revision under a Profile-scoped capability; renderer ingress and Codex application logic
receive the same instance explicitly. A commit takes effect in memory and has one scoped delivery
subscription, including Main-owned writes and batch deletions; IPC callers do not publish duplicate
atom events. The file is written behind commits off Main's event loop, one write at a time, each
carrying every change committed before it. Callers that acknowledge a write to a window wait for
the write carrying it, a failed write is retried by the next change, and the remaining changes are
written before Main's application Scope closes.
Rebuilding the Main application owner
reopens durable values from disk with a fresh delivery revision and never
inherits a module cache or test path override.
Main preserves ordinary interactive reply documents in the Profile at completion or first historical read. The isolated guest runs the bundled response runtime, and a copy that leaves the chat is completed with the same shared document kit. Renderer preview images are disposable. A phone receives a picture Main draws from that copy through a picture port the host kernel declares; a headless host has none and sends the view's title. See [interactive replies](product-specs/codex-thread-transcript-behavior.md).

The conversation visualization-state Module performs bounded single-file mutations in that repository;
guest documents cannot choose another file's state identity or replace a whole Thread state record.
Main owns the bounded, untrusted widget-context preparation used by ordinary and queued submissions.
Only a confirmed injection can advance the admitted conversation owner's context fingerprint;
renderer owners and Main owners retain the same generation and role boundaries.

On POSIX hosts, interactive login-shell discovery is owned once per Main or worktree-worker lifetime.
Windows resolves its captured environment directly. The Main
bootstrap admits its inherited environment, dropping another desktop host's Desktop Tool bindings
(see [Security](SECURITY.md)), and snapshots it, the process platform, and the home directory into
immutable configuration; every captured shell environment applies the same admission. `MainConfig`
derives immutable native integration capabilities from that snapshot;
platform adapters gate native acquisition through that policy and publish existing typed feature
availability observations. See [Windows host behavior](product-specs/windows-host-behavior.md).
Host Modules do not reread ambient `process.env` or `process.platform`. The
platform runtime owns one verified Node execution capability independently of Browser tooling.
Node-only consumers use that capability; its distribution source does not determine Browser availability.
The scoped shell-environment runtime keeps one lazy discovery child in a `FiberHandle`; individual callers may
stop waiting without canceling shared discovery, while release interrupts the child and rejects
later admission. Each worker entry snapshots its inherited environment and platform once, then
constructs the same runtime in its own root Scope. There is no cached Promise, AbortController
registry, manual `close()`, or environment cache shared across a process or Scope.

Native application tools receive their semantic services explicitly from the Main composition
root. The shared content contract validator remains a pure helper; production execution never
discovers authority through a module setter or import-time active-service slot. Historical dynamic
results remain presentation data and cannot reactivate retired local execution entrypoints.

Workspace owns durable admission of application-tool retry keys. The execution runtime owns
admission for its delegated-task tools alongside their command receipts. Each authority binds
the verified calling root, tool and opaque key to host-issued time and immutable arguments in
one writer transaction; Main and provider connections hold no parallel durable key map.
The public contract belongs to [Agent Interface Behavior](product-specs/agent-interface-behavior.md).

Promise, callback, EventEmitter, AbortSignal, and synchronous IPC shapes are allowed only at explicit external Adapter seams. Application Modules expose Effect values, typed state, and Stream/PubSub observation; renderer, preload, shared contracts, and generated wire protocols remain Effect-free. Synchronous preload contracts use a separate scoped pure adapter because Electron requires a result before an Effect fiber can run. [ADR 0048](adr/0048-effect-main-application-kernel.md) defines the completed Main application-kernel topology and frontier; the [external frontier ledger](effect-external-frontiers.md) records the permitted adapter categories and their constraints.

Codex Electron and app-server ingress convert external callback, Promise, and cancellation shapes
once at their scoped platform boundary. Operations coupled to renderer lifetime combine the exact
`WebContents` destruction signal with Main Scope interruption, so renderer disposal and application
shutdown cancel the admitted physical work rather than merely abandoning an IPC result.

The Effect architecture gate parses production sources rather than relying on
path conventions alone. It rejects Effect imports in frontiers, unstable or
experimental area APIs outside platform seams, runtime execution outside
allowlisted entries, static-root Layer builds, root-wide uninterruptibility,
production unbounded channels, private
Conversation Entity imports outside the owning application/composition seam, and
ambient process configuration or unscoped Promise/timer/AbortController/
EventEmitter construction inside application Module roots. The companion
Oxlint rule also covers `.test-support.ts`, so support code cannot hide a manual
runtime from `@effect/vitest` lifecycle checks.

Long-lived Core adapters target their Space's Effect `CoreAuthority`, not one raw socket generation. A replacement Core generation is acceptable only when it proves the same Profile, Library, and Store epoch. Authority drift requests application relaunch only for the personal Space; a team connection becomes unavailable within its own Scope. One-generation scenario and integration harnesses are bounded transport fixtures, not alternate recovery owners. The personal lifecycle decision is detailed in the [Core generation ADR](adr/0041-core-generations-are-supervised-runtime-sessions.md).

Each logical Document or Canvas live subscription is a `DocumentLiveRuntime`
lease under the Main Scope. That Module owns physical opening, bounded callback
ingress, serialized delivery, connection barriers, retry time, replacement and
release. The Core client layer exposes only a Promise-shaped renderer Adapter;
it does not own another timer, AbortController, delivery tail or recovery loop.
Compatibility and Store-identity failures remain terminal policy decisions at
the transport classifier rather than generic retry outcomes.

Main propagates renderer cancellation across IPC and the Core transport using the same request identity. Its transport timer is only a short liveness grace after Core's declared semantic deadline; it is not a competing execution deadline and cannot classify an ambiguous response loss as generation failure.

### Preload and renderer

[`src/preload`](../src/preload) is a narrow context-isolated bridge. It exposes the typed IPC surface required by the application and contains no general Node or filesystem capability.

[`src/renderer`](../src/renderer) is a sandboxed React application. Durable writes enter the renderer Module that owns their visible lifecycle and then cross a named typed command Adapter; queries and runtime bookkeeping use their distinct typed query and control Adapters. Shared operations may expose narrow methods from [`src/renderer/lib/api.ts`](../src/renderer/lib/api.ts), but no general channel-invocation facade is available to features. The renderer never accesses SQLite, Core sockets, arbitrary filesystem paths, or Node APIs directly. A personal Space window's one connection outside typed IPC is its Agent Runtime chat reader, granted by Main.

The shared IPC contract exhaustively classifies every endpoint as query, command, or control, and every command declares whether its result proves a Core LocalCommit, a Main revision, or only a plain typed result. The renderer semantic command contract is a separate source of truth for authority, visible owner, and presentation protocol. Transport evidence cannot own React presentation, and renderer presentation cannot weaken transport acknowledgement.

Renderer state follows explicit ownership:

- TanStack Query owns bounded, low-frequency server projections.
- Feature stores own high-frequency or optimistic projections such as Board windows and local conversation state.
- The renderer-window Composer draft-intent Module owns one-shot draft handoffs by product Session identity, qualified by child Thread identity for subagents that share a Session, or by host-qualified Thread identity for remote auxiliary chats without a Session. Project forms without a Session retain their draft identity through materialization. Execution runtimes and conversation managers do not own these intents; first-Thread attachment does not change a Session's channel.
- Mounted Document/Canvas sessions own collaborative content and surface lifecycles.
- The Window Session App aggregate owns live owner-scoped Scenes, navigation, surface descriptors, panel trees, and geometry.
- One Workbench-provided reference router opens every Page, View and chat reference ([Nodex references](product-specs/workbench-shell.md#nodex-references)). Reading surfaces only declare what they are; the pure gesture decision lives in `src/shared/nodex-reference.ts`, and no surface carries its own Page or chat opener.
- React components render these owners; component lifetime is not durable state authority.

Reusable transport-neutral helpers and contracts live in [`src/shared`](../src/shared). Shared code must not import Electron Main or renderer presentation. Protocol-facing Codex shapes come from [`packages/codex-app-server-protocol`](../packages/codex-app-server-protocol), with one generated Effect schema and RPC projection in [`packages/effect-codex-app-server`](../packages/effect-codex-app-server) shared by Desktop and Agent Runtime. All are generated from the repository-pinned app-server release; local types may derive or project those shapes but must not hand-write a second raw protocol model.

Cross-feature renderer construction, state-owner selection, and shared UI/editor conventions are detailed in [Frontend](FRONTEND.md). Feature presentation remains with its product specification; Workbench presentation is detailed in [the Workbench shell specification](product-specs/workbench-shell.md) and the Scene ADRs beginning with [ADR 0026](adr/0026-window-owned-project-session-views.md).

### Native CLI

[`crates/nodex-cli`](../crates/nodex-cli) is a native Adapter over the same Core contracts used by Desktop. It resolves explicit Profile and Project scope, performs bounded reads and semantic writes, and never accesses private Store SQL or private lifecycle authority. Local Member calls operate independently of Electron. Managed Agent calls go through the Host gateway. Both enforce Module identity, lifecycle and transaction validation. The offline exceptions are `profile check`, which runs Core's read-only Store identity check in-process without starting Core, and `profile clone`: because its target Core does not exist yet, the CLI invokes the Profile provisioning Module in-process. That outer Module composes an unpublished Core Administration Store clone with the backend-owned conversation closure, verifies local Thread requirements across those owners, and publishes one new Profile directory. Core reads only a published evidence-backed Store backup, preserves imported Store lineage, and remints instance secrets; it never interprets native transcripts. The native Adapter owns capture consistency and relocation of its selected rollout paths. A running source Desktop may lend a connection-bound snapshot window; its existing Endpoint supervisor exclusively owns Agent admission, pause, and recovery while the native materializer retains all capture and validation authority. Ordinary reads and mutations remain protocol-only. The result is an isolated local fork whose post-clone history is never merged or replayed into its source Profile. See [Profile clone reliability](reliability/backup-restore-and-maintenance.md#development-profile-clones) for capture boundaries and failure behavior.

Agent tools use versioned semantic contracts from [`src/shared/nodex-agent-tools`](../src/shared/nodex-agent-tools) and Core contract counterparts. They pass intent and semantic preconditions; Core resolves storage coordinates, resource lifecycle and exact mutation evidence.

## Critical flows

### Durable mutation and projection convergence

```mermaid
sequenceDiagram
    participant R as Renderer
    participant M as Electron Main
    participant C as Rust Core
    participant O as Other renderers

    R->>M: typed semantic command + access context
    M->>C: authenticated Module apply
    C->>C: authorize, validate, commit mutation + receipt + LocalCommit
    C-->>M: command result + optional authorized delivery
    M-->>R: admit delivery before command promise resolves
    C-->>M: scoped/durable stream wake
    M-->>O: route authorized packet or reset
    O->>O: apply contiguous projection or schedule canonical repair
```

Core writes the semantic mutation, immutable receipt, physical evidence, Document references and per-scope Projection effects in one transaction represented by one LocalCommit identity. Execution identity and presentation delivery routing are separate Core responsibilities. Main routes Core-authored audiences; it cannot broaden them.

The initiating renderer admits its authorized apply-response delivery before the feature Promise resolves. Its semantic owner may keep an identity-keyed local presentation after acknowledgement until the exact bounded projection materializes the intent and the subscribed React owner commits that canonical result. Acknowledgement and materialization may arrive in either order; neither a broad commit floor nor installation in an external store is a rendered handoff. Other renderers converge through the scoped live broker and durable replay. Scoped live delivery includes canonical metadata atoms and projection effects; engine update resources remain on Document streams. Main's Projection delivery capability directly composes Core authority/session access, application projection, Document sessions, LocalCommit delivery, and renderer audience ownership; the composition root does not reconstruct causal delivery as a callback bag or borrow a legacy data-authority client. LocalCommit owns Manifest/resource deduplication, exact-key causal Queue actors, shared completion signals, bounded pending work, retry, and checkpoint gating as children of the Main Scope; an interrupted tail waiter never becomes the physical delivery owner. The Projection live Module separately owns the multiplexed physical lease, replacement attempts, callback ingress, backoff, and release. Its audience Module atomically owns renderer subscriptions, Core-issued recipient leases, ACK correlation, reset recovery, and the desired-scope projection; audience membership does not own a physical Core connection. Apply delivery and later stream delivery are complementary copies of the same committed fact, not competing authorities.

Database-scoped Page-key namespace reads and prefix mutations belong to the Database Module. Project creation may provide the primary Database's initial prefix inside its aggregate transaction; after creation, Project surfaces only adapt the primary Database coordinate and do not copy namespace revision into Project state. A prefix rename authors bounded Database/View canonical-read floors plus `PageDetailDatabase` delivery in one LocalCommit, so mounted Views and Page Detail converge without advancing Project binding revision or enumerating Page patches.

Page-related Chat establishment is a Workspace transaction, not a Scene or Database mutation. A
Page-backed Session create commits the Session and initial Page relationships together after Page
access is authorized; later explicit send and Page-section actions add the same idempotent edge
before starting external Codex work. Workspace derives bounded activity from the relation, durable
Sessions, and optional Threads. Core application projection publishes the existing Project Session
invalidation through Main's scoped database notification runtime, and mounted renderer surfaces
invalidate batched Page Chat queries. Board, List, and Page Stage join that read with their current
Page projection; they do not write Chat state into Database rows or infer a relation from Scene
layout. [ADR 0049](adr/0049-page-project-session-links.md) owns the relationship, access, and
lifecycle decision.

Renderer projections advance by an exact Core-authored scope coordinate. A complete contiguous patch may apply synchronously. Revision gaps, missing patches, integrity conflicts, resets, incomplete windows, or resource-lifecycle changes fence stale state and schedule a bounded canonical read. The global LocalCommit sequence is replay progress, never a projection version.

Exact Document live sync is resource-addressed and separate from the global durable ledger. Opening a Document establishes an authorized live barrier, performs canonical state-vector or scene synchronization, and then admits later live effects. It does not replay LocalCommit history from genesis.

The Main-scoped Document Session Module is the single owner of Document/Canvas adapters, admitted subscriptions, pending owner reservations, delivery cursors, owner bindings, and renderer-destruction listeners. Scope release first closes admission, then cancels pending opens, closes every physical live lease, removes exact target listeners, and clears projection state. IPC and Projection delivery compose its typed Effects; only the Core transport and Electron handler edges adapt to Promises or callbacks.

The complete recovery and authorization contracts live in [Reliability](RELIABILITY.md), [Security](SECURITY.md), [ADR 0024](adr/0024-durable-projection-invalidation.md), and [ADR 0040](adr/0040-local-commit-authority-and-causal-structural-mutations.md).

### Document and structural mutation

A Document is an independently synchronized content owner. Page title/body Documents use Yrs; Canvas Documents use the scene-native engine. Store epoch, Document generation, durable head, Yjs state vector, and content hash are distinct coordinates with different purposes.

The public identity of a Document observation is `(libraryId, routingContext, documentId)`: Library owns physical lifetime, while `routingContext` is explicit Library or Project presentation routing. Core authors this identity; Main and renderer adapters validate it without projecting Library access into a synthetic Project. Workbench Pages always observe the Library-owned Document. A Page tab identifies only the Page, and its Scene supplies any execution context.

A mounted surface first resolves a current content descriptor and completes its canonical synchronization barrier. Multiple surfaces may share the same process-local Document session while retaining independent editor, cursor, camera, and presence state. Surface presentation never becomes durable content authority.

The renderer Content Interaction History Module owns the chronological interval,
command admission, preparation order and outcome state shared by Page bodies,
Page titles and Database Views in one window's Library and Store epoch, whatever
route each of them is shown through. It lasts until its Store is replaced. Retained
content participants own their native resources and presentation;
DOM focus chooses an input boundary, not replay order. Page body, title and
Database content Adapters prepare typed requests and interpret authoritative
inverses; they do not maintain parallel command queues or mutable history lists.
Native capture identities are Adapter-owned resources, not chronological
identities. Electron Main retains admitted exact requests across renderer loss;
late outcomes cannot reopen a retired participant. Mutation presentation shares
one receipt-fenced lifecycle while each semantic owner retains its canonical
projection and rendered-handoff proof. Read-only admitted-command observations
remain attached through exact recovery; presentation consumers never resubmit
content or acquire another command queue. Independent read authorities never
share render retirement merely because they present the same View. Workbench content issues borrow
observations and exact recovery actions from Content Interaction History, retained
Document sessions, and DocumentRecovery. This observation does not retain content
participation, own persistence, or introduce another command queue.
User-visible replay and retention
rules belong to [Page Editor Structural Editing](product-specs/nfm-editor-structural-editing-behavior.md)
and [Database Pages and Views](product-specs/database-pages-and-views-behavior.md).

The native Edit menu consumes only the focused surface's read-only capability
projection. Renderer attachment and focus ordering fence those observations;
execution resolves the current input owner again instead of treating a menu
snapshot as command authority. Native editing targets retain their own routing.

Canvas presence is an ephemeral Main projection, not durable Core state. The
Document Session Module borrows one `CanvasPresenceHub` from `CanvasPresenceRuntime`;
the hub is a synchronous state machine with no timer or process lifetime of its
own. Its TTL sweep is one scoped Effect fiber, and closing the Main Scope clears
the hub after interrupting that fiber. A Document adapter must never construct an
autonomous presence scheduler.

Before a structural command consumes a mounted Document's shape, the surface flushes pending durable updates and supplies an exact head token. Core rechecks the token while planning and applying the mutation. Ownership, membership, host-shell changes, Document updates, projections, and the receipt then commit atomically. Response loss is recovered by exact receipt replay or canonical synchronization, not by reconstructing the transaction in Electron.

Cross-surface structural commands may publish one renderer-local predicted
semantic revision as soon as command admission succeeds. That revision can hide
the moved source and project the final target shape before source fencing or the
durable receipt, but it never writes SQLite or a collaborative Document. When a
generated Page identity is needed, a read-only Core planner derives it through
the same deterministic transfer rules used by commit. Presentation ownership is
operation-scoped and Page-scoped: newer structural intent supersedes older
visible ownership, deterministic rejection rolls back only still-owned
prediction, and unknown outcome keeps the exact operation alive until receipt or
canonical evidence resolves it. The durable receipt normally confirms the
already-visible result and retires prediction only after the owning bounded
projection materializes it. Transient bounded-window coordinates are proof
inputs, not presentation-owner identity, so pagination or refresh cannot revoke
an admitted prediction before the same visible consumer commits its canonical
handoff frame.

Any editor selection containing an owning Page, Canvas, or Database is one Library structural edit; the complete selected forest and ownership closure stay outside generic Document mutation. Core owns delete, clipboard capture/paste, duplicate, move, retention, and forward-inverse recipes. Native clipboard data carries a bounded private routing descriptor plus standard portable presentation, never the ownership closure; only Core's durable capability and cut claim authorize structural materialization or an identity-preserving move. Main coordinates the ephemeral cross-window lifecycle without becoming semantic authority. A destination freezes its stable target intent and sanitized fallback before waiting, then fences the current Document immediately before commit, so selection drift cannot redirect Paste. Each editor surface merges structural tokens with its own local Yjs history in user-action order and releases tokens when they leave reachable history. The user-visible contract is [Page Editor Structural Editing Behavior](product-specs/nfm-editor-structural-editing-behavior.md), and the ownership decisions are [ADR 0048](adr/0048-typed-owner-structural-editing.md) and [ADR 0053](adr/0053-structural-clipboard-private-protocol-and-host-lifecycle.md).

When a structural commit invalidates collaborative addresses, its durable
Document write fences travel through authorized delivery and canonical sync.
The retained surface uses affected-field semantic evidence to request guarded
Core replay; Library validates stable identities and forest placement and emits
a new inverse in the same transaction. This preserves Document authority and
surface-local history without retaining a second durable content log. See
[ADR 0058](adr/0058-surface-history-and-semantic-address-recovery.md).

Database surfaces submit semantic gestures to a surface-local command owner.
The owner controls admission, sequencing, exact attempts and the reachable
history interval; a typed content Adapter prepares requests and interprets
whole authoritative receipts. Optimistic presentation consumes those results
without owning a second command lifecycle. Main retains sent attempts across
renderer loss, while Core remains the sole commit and inverse authority.

Each renderer window keeps one ledger of the Database edits made in it, from the
gesture until canonical data covers the receipt. Every Database write enters it:
values, creates, deletes, moves, and changes to Views, Properties, options, and
Page layout. The ledger sends edits one at a time in gesture order and carries
the revisions each one committed into the next. An edit takes its turn at the
gesture, whatever surface it came from; interaction history observes the commit
instead of scheduling it, and closing the surface cancels nothing. Pages, Boards, Lists, and
Database settings are participants that project its edits over their own bounded
canonical reads and decide for themselves when those reads cover an edit. No
surface keeps a private preview of a Database write, so surfaces cannot disagree
about what the person just did.
See [Database View behavior](product-specs/database-pages-and-views-behavior.md).

Every current Block type makes one closed-world choice about generic children.
Renderer commands and local collaborative transactions use that contract for
admission and layout; Core validates the complete candidate tree before
persistence. Store migration normalizes the preceding exact schema before the
current-only runtime opens it. The owning behavior is
[Page Editor Block Children Behavior](product-specs/nfm-editor-block-children-behavior.md).

Document identity, owner shells, relocation, history, and Canvas decisions are recorded in [CONTEXT.md](../CONTEXT.md) and ADRs [0002](adr/0002-document-bearing-blocks-yjs.md), [0004](adr/0004-atomic-block-relocation.md), [0005](adr/0005-canvas-scene-native-sync-engine.md), and [0048](adr/0048-typed-owner-structural-editing.md).

### Shared conversation presentation

A renderer conversation runtime Interface connects backend-owned snapshots, subscriptions and
lifecycle operations to one shared conversation presentation. Codex adapts its owner/follower
manager for native peers; Runtime-bound Sessions use the shared keyed execution cache. Semantic command
Adapters retain backend identity and capability boundaries. Presentation reuse never creates
Codex protocol authority for another backend. Product capabilities belong to
[Agent Backend Behavior](product-specs/agent-backend-behavior.md).

The Runtime instance reference supplies the Agent identity at every product boundary.
Core stores its open driver and exact instance ID. Desktop resolves Profile configuration
and presentation through the provider snapshot and the shared Agent definition registry.
An attributed Run records the driver and the Host's label so its history remains readable.

Model discovery belongs to the Main backend catalog, scoped by configured runtime identity and
Core-derived execution location. A renderer model choice carries the complete runtime/model/options
value; attached Thread routing remains immutable. Core stores generic runtime preferences separately
from native transcript ownership. Local OpenCode processes share an isolated instance profile for
native configuration, authentication and history, while each live chat owns its server and
application-tool claims. External endpoint connections retain no local process or application-tool
configuration authority.

OpenCode executable setup is a scoped Main host capability. It uses the official distribution in
the operating-system user environment; installing an executable never changes instance Profile
ownership or a conversation's runtime binding. See [Agent Backend Behavior](product-specs/agent-backend-behavior.md).

Native conversation discovery belongs to Main's backend-neutral catalog. Provider Adapters read
native metadata and capture the exact canonical source history identity. Core owns the imported
Session and immutable Runtime binding; the Runtime owns independent copied history, media and import
receipts. Source identity never becomes the copy's native execution identity. Existing connected
native history remains passive until an explicit same-Session adoption imports its settled
history and atomically transfers the execution binding to the Runtime; remote execution stays
with its native owner. Authentication location never substitutes for history identity. See
[Native Conversation Import Behavior](product-specs/native-conversation-connection-behavior.md).

### Agent Runtime conversation ownership

Profile model permission is Main-owned configuration and Runtime-owned execution policy.
Execution continuations retain the requesting Agent's Run authority across background work,
durable effects and native responses; message authorship does not grant that authority.
One live Runtime owner checks intake, provider execution and text generation independently
of catalogs, captured Run settings and deferred provider configuration. Project settings
cannot widen the Profile policy. Readable history retains its exact account binding even
when execution is refused. See [Model policy](product-specs/model-policy-behavior.md).

Main declares Provider instances; the Runtime admits each declaration independently and owns
every provider process environment. A declaration carries only the instance's own homes,
credentials and settings, never a copy of the host environment. The Runtime composes each launch
from its own host environment, removing the host's provider credentials for an isolated instance.
One declaration that cannot be admitted or prepared leaves only that instance unavailable. See
[Agent backend behavior](product-specs/agent-backend-behavior.md).

Ephemeral text generation uses configured Runtime provider utilities without creating product
Sessions. Main owns the renderer request lifetime; the Runtime owns execution and native utility
resources, which follow request interruption and process shutdown. [Page selection rewrites](product-specs/nfm-editor-ask-for-change-behavior.md)
use this boundary and leave Document mutation with the editor.

The Agent Runtime owns each bound Session's execution root, Runs, provider sessions,
history, delegated descendants, machine-wide automatic-work admission and durable result delivery. Main
supplies capacity configuration; the Runtime owns durable tree episodes and FIFO automatic starts
([admission contract](product-specs/agent-runtime-behavior.md#machine-admission-and-queue)).
The provider-session owner composes launch context for both prewarm and admitted Turns
from the current Host configuration. Main previews that configuration without issuing Run
authority and binds authority when it prepares an admitted Turn.
Live provider sessions own their threads' background-work observations across Runs. The
Runtime persists each roster for its current provider binding and clears it when that
session ends. See [Agent Runtime behavior](product-specs/agent-runtime-behavior.md).
Its projections are that durable history; the event log is a bounded delivery tail that cannot
rebuild them. The Run owner releases ready text suffixes. Each suffix commits with its event and
projection chunk in one transaction. Projection readers assemble the current item at their
snapshot watermark, and transcript observers patch a copy they already hold. Finalization stores
the complete item and releases its chunks. See [ADR 0077](adr/0077-bounded-execution-history.md).
The Runtime also owns admission receipts
for remote Native messages; the Native execution owner performs producer writes and resolves
uncertain delivery through producer evidence. Immutable staged launch input and owned resources
belong to the Runtime; execution begins only after Core admits the product binding. Core owns the product
Session, Project Sources and content authority. Main supplies current Source roots
as transient Turn context. Main's semantic Session Interface resolves the immutable
execution reference before querying or commanding its root and descendants;
the target selects this owner regardless of the calling Provider. Windows of the personal Space
read Runtime snapshots, history, item details and transcript observations directly, over a
loopback reader Main grants each window document and revokes with it; the Runtime serves those
reads through the same admission as the Host's requests. Main alone judges whether the Runtime
responds, so each window reports the reads it still waits for. Commands, exact content
continuations, passive native Codex Adapters and team Space reads stay behind Main. See
[Security](SECURITY.md). Discovery merges owner catalogs after Core validates
their current Session bindings; Runtime conversation recency, previews and indexed message
evidence remain Runtime facts. Core owns each Session's activity, its creation, the person's
latest accepted message or a chat snooze coming due, as the one ordering key for chat lanes and
pickers; the durable user-message acceptance that cancels a reminder also raises it, and Main
reconciles it from the Runtime catalog when a Runtime connection starts. Core owns durable foreground-open usage and a narrow search
revision for Workspace observations. Main owns one Scope per search query, with private source
positions and a disposable indexed projection of compact rank references and published output positions.
Core admits scoped execution identities before source work; append fences and canonical point versions
replace global query invalidation. Source failures retain retryable progress independently. The query
owns ranking and admission, while current bindings, visibility and content remain with their canonical
owners. Session and Task read adapters share one continuation,
version and response-admission Module while retaining their distinct authorization and
delivery responsibilities. Status observation selects an exact Run and its restart
continuations through the execution owner, shares Core, native and Runtime invalidations,
and never hydrates child histories. Runtime persistence owns the lifetime and transaction
affinity of its independent read-only SQLite connection.
Live Session activity (running, waiting, queued, background) is one Main-owned projection derived from
the Runtime per process generation and served to every window; it is never copied into Core.
The Agents map behind [Aerial view](product-specs/aerial-view-behavior.md) is a Main-owned composition of Session activity, Runtime subagent overviews and
Core placement that is never copied into Core.
Claude subscription usage is likewise one Main-owned snapshot served to every window, read only
through the Claude Agents' own Runtime provider checks rather than from the account directly.

The renderer owns a bounded, keyed presentation cache derived from execution snapshots
and events. Root and child views lease that same owner; the final reader releases
transcript bodies and transport observation. A personal-Space window also keeps working chats
observed and stores the Runtime's latest snapshot of each chat it shows; a stored copy is a
disposable mirror that observation from its sequence brings current, never a second authority. Session links and window navigation use
Core identity without creating a second Thread or transcript writer. Voice and composer
prediction use the same managed native Session through finite Runtime capabilities;
Main retains account policy, media ownership and renderer routing. Their owners acquire
after the Runtime facade, before protocol consumers, within the same Main Scope.
Composer prediction policy belongs to Main's Profile settings. Background preparation
consumes the existing Session activity projection and shares Runtime's native prediction
owner with renderer catch-up; it does not introduce another execution observer or cache.
Temporary side Sessions keep the same Core execution-binding boundary. Runtime owns their
frozen source context and independent provider conversations; Core owns temporary placement
and exclusion from ordinary Session catalogs. Renderer-local panel lifetime requests disposal
through the semantic Session Interface. The detailed contract is [Agent Runtime behavior](product-specs/agent-runtime-behavior.md).

Agent profile configuration and encrypted credential references belong to Main. Agent Accounts
resolves the saved backend and binds the initiating window to the Runtime's authentication controller
for that instance. ACP installation, connection probes and native-session work use ACP management.
Core remains the product Session admission owner. Runtime receives launch configuration in memory
without persisting a second configuration source. See [ACP Agent behavior](product-specs/acp-agent-behavior.md),
[Antigravity Agent behavior](product-specs/antigravity-agent-behavior.md) and
[ADR 0071](adr/0071-configured-acp-agents-and-explicit-management.md).

The Host starts a decision run for each Inbox routing request. Core binds it to the
request, whose generation and deadline fence suggestions and quiet Inbox answers.
Runtime owns the run's conversation, and Core records the deciding run in Activity
while keeping it out of chat catalogs and routing candidates. Core owns each Member's
routing consent across devices. ApplicationSettings owns host execution preferences.
Core checks the author's consent, proposal provenance, action and unchanged written
content together for automatic confirmation. A batch Nodex starts by itself also needs usage to
spare, which only the Host can read, so the Host decides when to confirm that offer.
See [Inbox behavior](product-specs/inbox-behavior.md).

Inbox confirmation freezes the reviewed message, its Markdown and images, target and execution
selection in Core before Main hands the stable command to the Runtime. Durable message
admission ends the local Inbox handoff; execution progress remains owned by the chat.
Uncertain remote delivery requires explicit reconciliation rather than automatic replay.
Inbox edits, Notes saves and grouped filing decisions compose Document and Library work inside one
Workspace transaction. See [Inbox behavior](product-specs/inbox-behavior.md).

The Host attaches role instructions to decision runs and managed chats during
per-turn preparation. It observes active chats and records revisioned execution facts.
Core combines those observations with Page work facts to derive Turns and creates
notification intents by episode rule. The Host delivers those intents. Core checks
that an Agent using `reply_to_origin` is the root Agent of the Page's active chat.

Page starts, whether the person's, an Agent's `start_work`, or an automatic start
once Prerequisites are satisfied, commit the Session, the handoff link, managed
membership and a frozen launch in one Workspace transaction. They reach Runtime
through the same launch outbox as Inbox dispatch. See
[Nodex coordination](product-specs/nodex-coordination-behavior.md) and
[ADR 0090](adr/0090-nodex-decides-in-single-purpose-runs.md).

### Native Codex conversation peers

Direct native Codex peers serve explicit native account/catalog and remote-host conversations.
Local Codex is an optional Host capability. The Host owns the selected Codex home and
verifies the executable package in the background. A successful activation publishes one
verified package for the process lifetime. Native Endpoint admission reads this capability
before acquiring a local generation. Agent Runtime reflects it in provider declarations and
refreshes a running generation when the package becomes available. These peer rules preserve
the Runtime-bound local Session's sole execution writer. Native peers have four distinct
authorities:

- The pinned Codex-compatible app-server owns the generated wire contract and its transcript
  history.
- Rust Core Workspace owns durable Nodex Project, Session, and Thread identity, parentage, recency,
  status, archive state, sidebar placement, and execution location. It does not persist a second
  transcript.
- Each authenticated execution host, account context and Endpoint identity has an ordinary
  conversation manager in Main and participating windows. Physical native generations fence
  asynchronous work independently of the retained manager lifetime. One peer owns each canonical conversation document; followers
  receive its actual Immer draft patches and snapshots. Main's Conversation Entity belongs to
  that Main manager, not to a second authority over window-owned documents. Canonical history,
  requests, local context and unread state belong to that document independently of loaded Turns.
  History readers and live reducers admit timeline records through the same physical-host
  capability and policy. Native generation or document ownership changes fence suspended work;
  sparse identity indexes derive from canonical patches and never become another content owner.
- Renderer presentation consumes a manager-derived normalized transcript read capability. The local manager supplies it through MessageChannel; the read owner stages atomic resets and independently subscribes to structure, Turn details, sparse item slots and keyed ordinary or realtime item values. Body composition consumes stable structure and presentation metadata; content readers subscribe to addressed leaves or fragments. Native mixed-history order is a derived presentation over the same document, never a second Turn authority. This projection accepts no canonical writes. Business reads materialize a Turn only when they request its content. Asynchronous question presentation observes source-owned questions independently of the source Turn lifecycle. Authored non-secret drafts use the existing Profile-backed renderer-state authority; accepted canonical messages remain the answer authority. A semantic answer command validates source identity and routes through current execution without acquiring a blocking request. See [Request User Input](product-specs/codex-thread-transcript-behavior.md#request-user-input).

Native history capabilities are bound to the concrete Thread history mode and current endpoint
generation. The owning manager adopts native history and mutation responses into its own document.
Durable Project/Session/Thread acceptance does not install a second canonical owner state. Main
retains filesystem, attachment and product transaction authority while a renderer performs its
native conversation operations. The request adapter preserves caller identity, native errors and
outcomes across queueing, timeout, cancellation and manager retirement. Owner selection and
operation-specific preconditions belong to the conversation manager; generated native request
routing does not repeat owner election. See [Owner/Followers](product-specs/codex-thread-owner-follower-streaming.md)
and [Transcript Behavior](product-specs/codex-thread-transcript-behavior.md).

Conversation Markdown consumes a shared immutable token projection; independent document Markdown
retains its own parsing policy. Source search derives its text projection from the canonical source,
independently of mounted presentation and its loaded rendering dependencies. Each mounted document owns
committed element identities, incremental presentation and animation lifetime independently of the
canonical conversation. Preparing a render cannot mutate those committed identities. Public rendering
leaves consume that projection without acquiring another source-text or conversation owner. See
[Transcript Behavior](product-specs/codex-thread-transcript-behavior.md#message-rendering).

Sidebar Sections are a Profile-wide organization projection owned by Core Workspace, independent
of Project execution ownership. Direct placement uses stable Project or Session identities; a
Session may otherwise inherit its Project's effective Section. Main projects only attached Threads
to each capable app-server host, with durable host links and generation-fenced reconciliation, so
remote `ThreadSection` state never becomes a second authority for Projects, threadless Sessions, or
root order. See [ADR 0054](adr/0054-core-authoritative-sidebar-sections.md) and the
[Workbench Shell specification](product-specs/workbench-shell.md).

The app-server transport has one physical owner per endpoint generation. The Gateway exposes typed
requests and generation-fenced observations without duplicating reconnect, timeout, request
correlation, or event buffering. A process-scoped request Inbox exists before endpoint attachment,
so startup and replacement cannot lose an accepted occurrence. The application protocol validates native
occurrences, gives Main's manager its own resume/start ingress buffers, and forwards original
native envelopes to participating windows. Each manager applies ingress according to its own
role and captured lifetime. Durable product consequences enter Main's Thread causal lane; that
lane does not serialize or authorize another peer's local canonical mutations. Reserving a command
lane does not establish a live native conversation. Native lifecycle authority belongs to the
captured Entity and its execution host and Endpoint generation; terminal observations preserve
that authority while serializing durable consequences with workspace handoff.

A Thread causal lane is intentionally non-reentrant. Admission capabilities that can materialize
or resolve a Thread—and therefore may enter that lane themselves—run before a command acquires the
lane; the admitted directory/projection value is then passed into the command. A command must not
call such a capability while already holding the same Thread lane. Creating an ephemeral child such
as Side Chat does not acquire the parent's lane because it reads but does not mutate the parent.

Every app-server operation that materializes a new Thread (`thread/start` or `thread/fork`) is
admitted by the application-scoped `ThreadCreationRuntime`. It assigns a local launch intent and
owns the physical operation after a renderer waiter disappears. Because `thread/started` may arrive
before the response reveals its Thread id, the runtime temporarily fences that exact host-generation cohort; the
response's exact Thread id is the commit correlation. The owning launch, fork, automation, import,
side-chat, or internal-thread transaction commits canonical and durable identity before emitting a
one-way release to the protocol actor. Application transactions never wait for replay
acknowledgement, and a failed or interrupted materialization drains otherwise-unidentified started
Threads when its launch cohort becomes quiescent. A replacement Endpoint cannot append to or release
the previous generation's start buffer; a mismatch fails and settles the affected generation.
Every notification retains its endpoint host and generation through replay and durable projection,
so a previously unknown remote Thread can never acquire local execution authority by default. Its
Core idempotency identity also includes a process-unique Inbox namespace in addition to the local
monotonic occurrence token; restarting Main therefore cannot alias a new notification to an old
persisted operation receipt.

Transport-owned server requests are claimed at the Endpoint before application Inbox admission.
Their handlers belong to the stable Endpoint lifetime rather than one physical generation: a
successful completion waits for the currently ready physical session, while a handler failure
attempts its error response against the session that is current at that moment. Ordinary
application-owned server requests continue through the generation-scoped Inbox and settlement
queue, so replacement still revokes every pending application occurrence from the retired
generation.

```mermaid
flowchart LR
    Server["Codex app-server"] --> Endpoint["Endpoint generation"]
    Endpoint --> Gateway["Typed Gateway"]
    Gateway --> Inbox["Request Inbox and protocol interpreter"]
    Core["Core Workspace"] --> Directory["Thread directory and durable projection"]
    Core --> Subagents["Subagent positive-fact and status projection"]
    Inbox --> Lane["Per-Thread generation and causal lane"]
    Directory --> Lane
    Inbox --> SubagentDirectory["Main Subagent Directory"]
    Subagents --> SubagentDirectory
    SubagentDirectory --> Projection
    Lane --> Entity["Private Conversation Entity state"]
    Entity --> Events["Application event hub"]
    Events --> Projection["Renderer and native projections"]
    Gateway --> NativeIngress["Native occurrence delivery"]
    NativeIngress --> Renderer["Window conversation managers"]
    Renderer <--> Peers["Conversation peer service"]
    Peers <--> MainManager["Main conversation manager"]
    MainManager <--> Entity
```

A Thread directory joins durable identity and execution metadata with explicit metadata,
bounded-tail, and live app-server reads. It exposes no generic complete-history fidelity.
Hydration, resume, and fresh launch seed durable facts first, buffer concurrent protocol
occurrences behind a generation fence, and publish only a complete accepted resident state. Endpoint
replacement, Thread removal, or failed hydration invalidates that generation's pending requests,
buffers, command fibers, and captured native request receipts. Recovery rebuilds from Core plus a fresh
bounded app-server tail; it never merges two generations or treats a sidebar summary as transcript
authority. Explicit full-history export is a separate cancellable iterator and never expands the
resident entity.

Semantic application capabilities own complete transactions at their domain boundary. Turn start
and steering, Session launch, resume,
fork, identity-based revert, side chat, compaction, history, goals and settings, read state, queued follow-ups,
archive, handoff, and background-process actions compose the same Thread lane, Gateway, Core
Workspace, and private entity state. Project-owned commands also enter the Project lifecycle gate before
admission. A transaction that already owns the Thread lane performs its entity transitions
directly; it never re-enters the lane through a sibling public command. Optimistic state is
committed or compensated within the owning transaction, and interruption reaches the same physical
Gateway, worker, or Core operation.

Execution-location handoff composes native capabilities with one journaled Git and
Core location transaction. A local Session keeps its Agent Runtime execution owner;
an explicit remote native conversation keeps its captured peer generation. Exact native
identity and provisional execution location remain owned by that execution source. The transaction seals new execution while retaining internal interruption
and rollback capability. Unresolved recovery seals survive Thread retirement and are restored
from the journal before execution startup; durable journal paths also protect recovery worktrees
from retention. Prepared requests are fenced by their execution admission epoch across moves.
Native application construction is reached through the existing scoped,
bound native extension; the handoff does not construct a second Agent runtime.

Long-running handoff preparation may perform reversible filesystem and host work outside the Thread
lane, but its durable execution-location commit enters that lane. Persistent fork holds the same
lane across its final Core host revalidation and generation-fenced app-server mutation. This makes
the durable host read, fork dispatch, and handoff commit one causal order without holding a semantic
lock across unrelated preparation I/O. The same handoff owner projects revisioned operation state
through a trusted renderer observation Adapter; transcript consumers select their operation rather
than authoring progress or polling from individual rows. See [Managed Worktree Lifecycle](product-specs/codex-managed-worktree-lifecycle-behavior.md).

Queued follow-ups are captured submissions independent of transcript residency. Core persists
their document; each host or window manager uses the shared queue coordinator with its actual
stream role. Queue updates and execution are routed through the conversation peer service.
The executing manager owns delivery locks, settings waits, terminal recovery and native start
or steer. Main provides durable storage and admitted input capabilities without owning a second
renderer queue projection. See [Thread Owner/Follower Streaming](product-specs/codex-thread-owner-follower-streaming.md).

Native Codex conversations outside the Agent Runtime keep a fixed automatic approval policy.
Genuine elicitation and user-input requests have one canonical pending request lifecycle. Admission records
the exact native endpoint and Session generation before presentation;
renderer or automation responses claim that identity once and send through the typed Gateway.
Replacement, timeout, renderer loss, server resolution, and Scope close settle the same authority
at most once. Automatic user-input resolution is a policy over this state, not a second responder
or timer registry.

Application tools have full access to the current authenticated Profile. Main re-proves
each Agent Runtime call live with the engine; Core validates the named Session binding and
transaction preconditions without persisting per-Run credentials. Plan is an Agent planning
mode. Parent completion does not end child or background execution; cancellation, native
Scope exit and process replacement do.

Each authenticated execution host has ordinary conversation managers in Main and its windows.
Their shared stream owns role selection, follow intent, canonical snapshots, patches and revision
waiters. Main owns the native app-server connection and execution correlation; its entity is a
canonical writer only while its manager owns that conversation. A window-owned document installs
in Main as follower state without a second publication or terminal-state rewrite.

Native notifications and requests retain physical occurrence identity into each manager. A
manager's canonical document is the input to its derived presentation. The conversation peer
service routes owner discovery, broadcasts and typed actions without a central accepted replica,
checkpoint barrier or notification ACK. Renderer presence and request presentation are separate
capabilities of the scoped window runtime. Native large-message delivery owns its own chunk ACKs.
Attachment is one observable lifecycle across resume, fresh launch and selected background
conversations. A failure settles that lifecycle and explicit retry starts a new attempt. The
ownership and recovery contract lives in
[Thread Owner/Follower Streaming](product-specs/codex-thread-owner-follower-streaming.md).

Shared transcript presentation requests history through its conversation runtime's owner-bound
capability; provider labels do not select a history transport. Runtime and native-import adapters
retain their own cursor and reader lifetimes. For native Codex conversations, history belongs to
the owning manager's canonical document. Sparse islands reference
stable entity keys whose values are direct Turns; display overlays do not become mutation targets.
Turn and item loads execute through the manager's native client. Boundary requests revalidate the
captured cursor after I/O, and item requests belong to the exact pagination object and manager
generation. Ordinary history pages install in the requesting manager, including a follower,
without acquiring execution ownership. Complete-history operations execute in the owner and
publish through its stream. Main and window managers share these loaders; no separate Main proposal or history ACK
advances their cursors. Persisted search hydrates a Turn neighborhood and continues the selected
Turn until its occurrence is found or the native cursor is exhausted. Whole-history release retires
all islands while retaining metadata and pending requests. The lifecycle contract lives in
[Thread Transcript Behavior](product-specs/codex-thread-transcript-behavior.md#ordering-and-identity).

Subagent discovery and control belong to Main's root-scoped `CodexSubagentDirectory`.
The app-server owns the execution graph, transcripts and native descendant lifecycle operations.
Core stores observed identity and status evidence as a restart-safe index. One pure shared row
projection derives presentation from those facts and resident canonical history; overview,
transcript, summary and mentions do not maintain independent status or messaging policies.
Host generations and durable Project/host coordinates fence discovery, selection and control.

Parent surfaces consume metadata and pending-request projections without attaching sibling
transcripts. Selecting one child delegates history loading to the existing history and peer
Modules. Read-only attachment can fetch history without native execution resume or writer
acquisition. Messaging authority comes from the immediate parent's canonical history and remains
separate from status and openability. Native archive/delete notifications drive local cleanup;
client-side graph completeness and lifecycle closures do not gate those operations.
See [Codex Subagent Behavior](product-specs/codex-subagent-behavior.md).

Execution hosts and managed worktrees are typed dynamic resources subordinate to Main Scope. Core
stores the durable host, cwd, worktree path, and writable roots; host runtimes and workers own
physical repository inspection, creation, transfer, cleanup, and bounded retention. Launch,
automation, fork, handoff, archive, and restore use the same execution-location and managed-worktree
capabilities, so a Thread cannot acquire a parallel filesystem owner or silently adopt stale
app-server cwd metadata.

Codex application observation uses typed Streams, the application event hub, or a session-owned
Effect delivery capability. Authenticated read-state sessions deliver accepted changes directly
to their observer or RPC Adapter; a second application queue does not own their lifetime. See
[Authenticated read state](product-specs/codex-thread-owner-follower-streaming.md#authenticated-read-state).
Promise,
callback, child-process, worker, and generated JSON-RPC shapes are converted once at the external
adapter that requires them; downstream capabilities remain Effect-native. Per-Thread generations,
endpoint generations, request deadlines, renderer clients, workers, and background fibers are
children of the Main application Scope or a narrower keyed Scope. Closing that owner first fences
admission, then interrupts work and releases physical resources through finalizers; there is no
parallel shutdown protocol or application-internal Promise adapter graph.

The detailed product contracts are
[Codex owner/follower streaming](product-specs/codex-thread-owner-follower-streaming.md),
[Codex transcript behavior](product-specs/codex-thread-transcript-behavior.md),
[Codex Subagent behavior](product-specs/codex-subagent-behavior.md),
[Codex workspace behavior](product-specs/codex-workspace-behavior.md), and
[Codex managed worktree lifecycle](product-specs/codex-managed-worktree-lifecycle-behavior.md).
The process and resource boundary is fixed by
[ADR 0048](adr/0048-effect-main-application-kernel.md).

### Dictation capture and global routing

Dictation splits media capture from privileged desktop effects. A mounted Composer or the compact global renderer owns one generation-fenced capture controller, browser `MediaStream`, `MediaRecorder`, waveform graph, AudioWorklet, and streaming session/audio protocol. A dedicated per-attempt MessagePort grants a send/dispose RPC capability to a Main-owned WebSocket. Main shares authenticated request preparation with HTTP transcription, applies workspace and proxy routing, and retains all credentials. Main also owns permission policy, history files, global hotkeys, and clipboard ownership.

The Profile Scope owns one `DictationRuntime` for shared microphone authority, settings, history, and global routing, and one `CodexMedia` capability for account-scoped policy, authenticated transcription, and streaming connections. Dictation and realtime voice share one account-owned policy SDK. A Main voice claim binds its registered renderer, execution host, native generation, and canonical lifecycle; the renderer window owns the corresponding WebRTC and media resources across Thread views. Voice and dictation exchange microphone ownership only after the previous capture releases its resources. Account dictionary requests share the account policy and retain their original identity. `CodexMedia` derives and publishes the dictation capability snapshot from account, connection, streaming, and native-helper changes; scoped media IPC admits only owned renderer surfaces. Each attempt Scope owns its pending authentication, proxy resources, and native transport work. Account revocation, host replacement, renderer disposal, and Profile shutdown retire that authority. Composer dictation detachment transfers pending text reconciliation to its editor owner and persisted draft while activation remains exclusive until settlement. Explicit cancellation, helper/window teardown, and IPC removal follow the Main application Scope instead of an independent shutdown graph.

Untrusted app model context has one writable owner in the originating Composer scope. Route composition exposes revocable recipient capabilities without copying attachment state. Ordinary submission and realtime Voice share that owner's claims; Voice retains its original committed scope across Thread presentation changes. The shared compiler projects validated app content into tool history, and Main admits Voice injection through the existing renderer-, host-, generation- and canonical-lifecycle-bound claim. A successful native acknowledgement consumes only the captured attachment values; later updates retain their own identity. Detailed behavior belongs to [Realtime Voice Behavior](product-specs/realtime-voice-behavior.md) and the [Thread transcript specification](product-specs/codex-thread-transcript-behavior.md).

The Host Scope owns authenticated workspace routing independently of media. The routing Module can use the verified Desktop Tools runtime when the primary runtime lacks supported discovery, while retaining the primary account, host generation, and network/residency authority. Companion credentials and process resources remain confined to a short-lived Scope; renderers never receive its RPC or filesystem capability.

Platform adapters combine operating-system shortcut registration with modifier-release observation and clipboard-safe foreground paste. macOS also uses a narrowly scoped signed helper for bare modifiers and microphone routing; Windows supplies its own native boundary. Binding replacement is atomic and generation-stamped. The Profile Scope owns the helper/window resources and a single supervised recovery loop. Main gives the focused Nodex window a bounded, request-correlated handoff; that renderer's sole in-app router admits only a visible focus-owning Composer target before falling back to a separate non-activating BrowserWindow with a dictation-only preload. That auxiliary renderer cannot access Core, filesystem, Workbench, or general application IPC.

The complete user-visible and recovery contracts are [Dictation Behavior](product-specs/dictation-behavior.md), [Realtime Voice Behavior](product-specs/realtime-voice-behavior.md), [Security](SECURITY.md), and [Reliability](RELIABILITY.md).

### Window Session and Workbench presentation

A Window Session owns a separate restorable Workbench layout for each connected Space, within one Desktop catalog. Scenes, surfaces, routes, history and return routes are relative to that layout's Space. A Scene owner is a Project, a Session, the window-local Library Inbox, the window-local Library, or the window-local Customize Scene. Project and Inbox Scenes use their Inbox as a protected Home, Customize uses a protected Home whose page and Project context come from the location, and a Session uses its Conversation as primary; the Library Scene has no protected primary. Right and bottom split trees are the only surface placement and ordering source.

Home and Space selection is derived from that canonical location. Space selects the Library Scene, while the Window Session retains the last stable Home route, including the Inbox Scene, for return navigation. This checkpoint participates in the same atomic navigation history and persisted layout as Scenes; authoritative owner removal repairs both the checkpoint and retained history. Settings retains its actual stable return route and derives its destination from it. No separate destination selector owns navigation.

Live Scene changes are pure renderer transitions. A transition that changes nothing a Scene presents keeps the stored Scene, so focus, hover and repeated commands that ask for the current state publish nothing, record no history and schedule no save; `touchedAt` stamps a write and is not content. A Browser tab's name, address, icon and device toolbar project Main's live page: the Window Session aggregate follows every page of its Scenes, is their only writer, and does so outside history and the presentation revision, which count what people and Agents do. Main persists validated, revisioned snapshots and manages open/closed window lifecycle and restore policy. Core stores no panel tree, tab geometry, active surface, or BrowserWindow attachment.

`WindowRuntime` owns one live physical-window registry and publishes a bounded typed snapshot plus lifecycle Stream. Primary entries alone attach to the durable Window Session catalog and own Workbench capabilities. Explicitly registered auxiliary entries share lifecycle and focus ordering. The [Mini panel](product-specs/mini-behavior.md) boots an app renderer in the personal Space. The Profile-scoped Mini runtime owns the panel window, its presentation policy, and its native keyboard and display placement. Each committed main-frame document receives a fresh renderer generation, revoked at navigation start, renderer loss, or window release. This identity fences live presentation requests independently of the durable Window Session. The active Session projection is derived from the persisted Workbench location, including Settings and Automations return locations, rather than from the renderer document URL.

Surface resource identity is independent of placement and preview lifetime. Surface descriptors contain stable resource or runtime references, not live Query observers, Documents, editors, Browser WebContents, PTYs, DOM nodes, or Promises. Browser and Terminal lifetimes remain with their Main-owned aggregates when a React surface unmounts.

See [the Workbench shell specification](product-specs/workbench-shell.md), [ADR 0032](adr/0032-workbench-window-state-and-routing.md), and [ADR 0034](adr/0034-owner-scoped-workbench-scenes.md).

### Startup, recovery, and restore

Electron's synchronous bootstrap configures the Profile paths, diagnostics, privileged schemes, isolated-run ownership, and single-instance lock before readiness. It does not construct process services. After `app.whenReady()`, the Main composition root acquires the desktop Layer graph directly. Its pre-Core state first installs the renderer protocol and shows a restricted startup renderer; Core migration events update that renderer, and the first fully capable application renderer replaces it after the remaining graph is acquired. The remaining graph's modules load only once the pre-Core shell exists, so the startup window never waits for them to be evaluated. The lifecycle root itself is never dynamically imported, and no import-time process observer participates in startup. Failed acquisition releases everything already owned; normal and authority-driven quit use the same process Scope.

Synchronous bootstrap is the only ambient configuration-discovery seam. It
reads only `server.home` from user/project TOML, selects one Profile, and
publishes an immutable `nodexHome`, absolute `profileSettingsPath`, and
environment snapshot to `MainConfig`. The Profile-scoped `ApplicationSettings`
Module owns all later typed reads and mutations. It never re-derives authority
from the current directory, OS home, or mutable process environment. One writer
semaphore serializes read-modify-write transactions; mutations preserve
unrelated TOML sections and publish a fully flushed sibling staging file with
an atomic rename. Each snapshot parses one bounded document generation, so its
revision and every projected setting share the same byte identity. Profile
assets, logs, databases, and credentials receive their roots separately from
the same immutable Profile identity rather than borrowing Settings discovery.
Agent instance environment secrets are a Main-owned Profile capability: Application Settings
publishes redacted metadata, while a separate launch read resolves OS-encrypted values for the
scoped runtime. Core and renderer read models never own the secret material. See
[Agent Backend Behavior](product-specs/agent-backend-behavior.md#native-claude-code).

Application scheduling is split by authority rather than hidden behind a
process-wide scheduler facade. `ReminderSchedulerRuntime` owns reminder claims,
delivery, power-resume recovery, and notification callbacks;
`ClockAutomationRuntime` owns scheduled execution leases and heartbeat
projection; `StoreAdministrationSchedulerRuntime` owns automatic backup and the
three Store maintenance lanes. Every schedule is a scoped Effect fiber.
Per-domain semaphores reject overlapping ticks, the maintenance lanes share one
Store-wide permit, and backup configuration replacement interrupts the previous
schedule through one `FiberHandle`. Each lane first reads its owning Core
Module's typed due-work plan and claims only the stable work token that plan
returned. Core re-plans inside the writer transaction before applying the
claim, so idle polling and stale ticks neither create semantic commits nor turn
Main's clock into a second due-work authority. Core remains the durable
Automation, Trigger, decision and lease authority. Clock Automations use the same frozen
execution owner for Ask first and Run; Dry run records a decision without execution.
Workspace commits a held Ask first decision, editable Inbox Page and proposal together.
Confirmation freezes reviewed instructions and Agent choice and admits that
same decision to Automation execution. There is no duplicate Inbox chat outbox.
Workspace also owns per-thread event assessment serialization and generation fences.
The Host starts an assessment decision run with bounded retained evidence. Core
binds it to the request, validates policy and mode authority, then commits event
work through the ordinary Page-start outbox. Runtime rechecks its standing grant after workspace preparation.
The Automation's exact Member Owner controls mode changes and edits in Run; event text
and model output cannot grant authority. See [Automations behavior](product-specs/automations-behavior.md)
and [ADR 0082](adr/0082-automations-replace-scheduled-tasks.md).
`AutomationRoutingIndex` owns the synchronous routing
projection from Automation Run IDs to Automations.
Automation Runs retain a stable identity and an immutable optional Session binding. Heartbeat
definitions own a Session target, and a Session may be the target of several; execution
resolves its current Workspace execution reference and starts one beat in a Session at a time.
Core-authored dispatch identity survives lease reclamation and retry, so physical scheduling
attempts cannot mint a second execution for the same decision.
Clock Automations own an optional Project identity; Core validates selected sources
against that Project, and execution places the new Session in the same Project.
Projectless runs receive independent workspaces.
Every occurrence's outcome, including a structured failure on every path, is Core state;
system code never archives a run, and failure attention is the Automation's Problem.
A complete cursor-paginated background read, including archived runs, atomically
rebuilds that projection. A newer committed mutation fences a stale read and
forces a new canonical rebuild; successful definition/run mutations apply their
routing consequence before returning to application code. The Automation
command adapters may borrow only that commit or pure
lookup capability; neither owns a parallel Map or synchronization policy. Core
recovery triggers an immediate projection rebuild and
clock Automation pass, while Main Scope closure interrupts every schedule and returns
admitted leases. `AutomationExecution` owns provider-profile normalization,
readiness, run-now admission, Cron and Heartbeat execution, worktree and projectless launch,
and report-based run settlement. The scheduler and Automation
IPC compose that Effect capability directly through the Session application and
scoped workspace owner. Agent Runtime admits and executes the exact message and
Run; native provider callbacks do not independently mutate Automation results.
Scope interruption reaches the owned Run and workspace effects without an
application-level Promise or `AbortSignal` adapter. Shutdown cancels active
external work in addition to stopping future ticks.
`DesktopNotificationRuntime` is the sole registry for active operating-system notification
occurrences and their Electron callbacks. It derives platform, home, packaged resources, and
development resources from immutable `MainConfig`, fences action admission before Scope release,
withdraws each application occurrence exactly once, and closes every remaining native object in its
finalizer. Window and Codex notification owners borrow only its synchronous native-boundary
capabilities; no disposable manager class or ambient process path owns a second registry.

`AppUpdateRuntime` is the single owner of application-update state and the
native updater lease. Status, settings, readiness, and automatic-check admission
live in one immutable `Ref`; channel/check/install mutations share one
semaphore. Packaged platform descriptors are stateless: Sparkle owns macOS
installation, while the Windows Node/Electron Adapter owns authenticated download
I/O and NSIS handoff. `AppUpdateRuntime` acquires one platform session with
`Effect.acquireRelease`; the enclosing Main Scope cancels and joins its I/O
before releasing it. A verified Windows handoff captured during ordinary quit
runs only after the entire application Scope, including Core, has closed.
Distribution and installer behavior live in the [Windows packaging runbook](release-windows.md). Native updater callbacks enter
the scoped callback runtime, publish the next status projection, and are fenced
before native release. IPC and window-load delivery read Effect snapshots;
there is no Promise updater service, lifecycle class, or duplicate
semantic update-state owner outside the Module. `IdleUpdateInstaller` only
decides when nobody would notice a restart, then asks `AppUpdateRuntime` to install.

The launcher selects a single Core candidate while holding the Profile lifetime lock, then proves authority with an authenticated handshake. Existing descriptors and PIDs are hints, not process identity. Core compatibility is evaluated across transport, event, Module contracts, artifact policy, and exact Store identity.

Each Space connection keeps its own Effect `CoreAuthority`. The personal connection supervises a local process and may select another compatible Core generation for the same Store epoch. A team connection replaces only its authenticated client and streams; it never acquires process supervision or application relaunch. Epoch or authority drift fails closed within the addressed Space. Long-lived stream owners reconnect from retained logical cursors or resource identities.

Personal whole-store restore is an exclusive Core maintenance operation. It drains admitted work, validates and journals the database/assets replacement, rotates the Store epoch, resets native caches and streams, and returns a committed receipt. Electron then performs a controlled relaunch so every Adapter binds the new authority.

The operational contract belongs in [Reliability](RELIABILITY.md); release and packaged-runtime recovery belong in [the application release runbook](release.md) and [the Windows packaging runbook](release-windows.md).

The Query Module owns the public SQL read boundary and one pinned Store observation
for its lifetime. Library and Database expose internal canonical projection seams
that borrow that same observation; Document and File semantics remain with their
domain owners. User expressions run against lazy read-only virtual relations in
an isolated transient database, never against private Store tables. Query owns
execution budgets and cancellation. Agent admission verifies exact captured execution identity within
that observation. Project filters are explicit query selections. Exact displayed-View
observations use the same Query execution boundary with Database-owned effective
occurrences and exact execution identity; they do not widen public SQL
relations. Domain owners retain visibility and value rules. The SQLite callback bridge is isolated in `nodex-sqlite-query`, while Core
retains its unsafe-code prohibition. Configuration scripts remain atomic Database
intents. [ADR 0063](adr/0063-sql-first-content-observations.md) records this boundary;
public scope and semantics belong to [Agent CLI queries](product-specs/agent-cli-queries.md).

## System-wide invariants

These invariants cross subsystem boundaries. Narrower domain and feature invariants belong in their owning documents.

1. One detached Rust Core is the exclusive durable SQLite and Document authority for a Profile.
2. Electron Main binds identity and coordinates runtimes but never opens `nodex.db`, reconstructs Yrs/Canvas transaction authority, or supplies a semantic fallback.
3. Renderer code reaches durable state only through an owning semantic Module and typed preload/Main Adapters; it has no general command-channel escape hatch or direct Node, filesystem, SQLite, or Core-socket access.
4. One Profile owns one Library. Project lifecycle changes execution routing and lifecycle, never Library content ownership.
5. `blocks.id` is the persistent content identity. Page ID is Block ID; Document, Database, Data Source, and View identities are independent coordinates.
6. Every active Page has one exclusive acyclic structural parent. References, Views, the `task_parent` Relation projection, other Relations, mentions, and backlinks are non-owning and non-authorizing.
7. Database Container owns Data Sources and Views; Data Source owns schema, Pages, and values; every View targets one Data Source.
8. Page ID remains canonical. A Page key is a Database-scoped secondary locator; candidate ambiguity is evaluated after lifecycle filtering, and the alias never becomes a Block, Document, cursor, reference, View-position, or mutation identity.
9. The current authenticated Profile has full Library content access. Core validates execution identity, resource lifecycle and transactional preconditions; Project and Plan are not permission boundaries.
10. Runtime validation occurs at transport, persistence, and external-data boundaries. Normalized in-memory domain state remains typed without repeated permissive parsing.
11. Core query collections use bounded count and byte windows with stable keyset pagination. Native conversation history follows its explicit paging and resource-lifetime contract; it does not inherit a universal resident-content byte cap. List and Board reads never hydrate full Page Documents.
12. A durable mutation has one semantic intent, exact-retry receipt, atomic LocalCommit evidence, and Core-authored projection impact. Response and replay deliveries represent the same committed fact; local presentation settles only from the proof required by its owning visibility protocol.
13. Projection authority is scope-specific. A LocalCommit sequence is durable replay progress and cannot substitute for a projection revision.
14. Structural mutations that consume collaborative shape fence every affected Document at an exact durable head before commit.
15. Exact Document live sync is a resource boundary with canonical repair, not a second global ledger reader.
16. Store epoch, Core generation, Document generation, Document head, state vector, and semantic revision are distinct and must not be conflated.
17. Window Session Scenes own presentation only. Durable content, Codex conversation state, Browser guests, Terminals, and collaborative sessions retain their deeper owners across React unmounts.
18. Generated app-server protocol types are the raw Codex contract. Local conversation models are explicit canonical extensions or derived projections, never parallel guesses at protocol fields.
19. Each Codex conversation has one effective owner peer. Main and window managers publish canonical mutations only while they own that stream; derived presentations and follower-local history reads cannot become competing publications.
20. Browser, MCP App and Page File preview guests are sandboxed Main-owned runtimes. Renderer-authored preferences, DOM attributes, or URLs cannot create or broaden guest authority. Page File preview admission and offline resource isolation are specified in [Security](SECURITY.md#offline-page-file-html-previews).
21. There is no catch-all persistence or generic mutation boundary. New durable semantics enter an owning deep Module and its typed Interface.
22. The Library owns File identity. Pages own relationships and paths; structural moves and copies preserve File IDs without changing shared content or global metadata. File and Page relationship identities remain separate.
23. Native clipboard descriptors and Main lifecycle state are routing evidence only. Core's durable bundle and cut claim are the sole structural copy and move authority; every non-authoritative path remains portable content.
24. Blocks have one exact text language, [Nodex Markdown](references/nodex-markdown.md). Core links its Rust implementation natively and the app runs the same implementation through WebAssembly; exact writes and portable exports share that writer and fixture. [ADR 0073](adr/0073-one-text-language-for-blocks.md) records the boundary, while [Markdown Interchange](references/markdown-interchange.md) owns clipboard and HTML conversion. Written messages are message text: a message's Page body, its bubble, its Composer draft, and what a chat receives from it are projections of that one document; see [Message Content Behavior](product-specs/message-content-behavior.md).
25. An Agent reply's outcome comes only from its Agent's evidence. A failure of Nodex's own observation leads to that reply's reattachment and reconciliation, never an invented outcome and never the end of a shared Agent process serving other replies; every unfinished reply is backed by an owned start, a live native turn, or a durable scheduled recovery, one failure classification decides both retry and presentation, and every settled delegated task converges to its delegating Agent; see [Agent Runtime behavior](product-specs/agent-runtime-behavior.md#request-recovery-and-continuation).
26. Backups capture only what Nodex alone writes, the Store and its managed assets, from one online snapshot. Backup, restore and Profile cloning never wait for, pause or coordinate with an Agent, and never read an Agent's native home; restore rewinds content while conversations stay with the execution store. See [Backup, Restore, and Maintenance](reliability/backup-restore-and-maintenance.md).

## Codemap

This map names stable regions and responsibilities rather than enumerating individual files.

| Region                                                                                          | Responsibility                                                                                                                                         |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`crates/nodex-core`](../crates/nodex-core)                                                     | Domain Modules, SQLite/Yrs/Canvas authority, transactions, projections, migrations                                                                     |
| [`crates/nodex-core-contracts`](../crates/nodex-core-contracts)                                 | Versioned transport-neutral semantic Module contracts                                                                                                  |
| [`crates/nodex-core-protocol`](../crates/nodex-core-protocol)                                   | Authenticated transport, compatibility, events, generated OpenAPI                                                                                      |
| [`crates/nodex-core-server`](../crates/nodex-core-server)                                       | Local endpoint server, connections, lifecycle, streams, health                                                                                         |
| [`crates/nodex-cli`](../crates/nodex-cli)                                                       | Native CLI and agent-facing Core Adapter                                                                                                               |
| [`crates/nodex-platform`](../crates/nodex-platform)                                             | Native private filesystem, process identity and local endpoint primitives                                                                              |
| [`packages/codex-app-server-protocol`](../packages/codex-app-server-protocol)                   | Generated Codex app-server TypeScript and runtime schema authority                                                                                     |
| [`packages/insights-cards`](../packages/insights-cards)                                         | Insights share cards, their numbers, copy and fonts; one drawing for the App and the CLI                                                               |
| [`packages/mod`](../packages/mod)                                                               | What a Mod's background module imports, the protocol it speaks with the Host, and example Mods                                                         |
| [`packages/mod-ui`](../packages/mod-ui)                                                         | What a Mod's native view imports: elements, hooks and the reconciler that turns its component into a description                                       |
| [`packages/insights`](../packages/insights)                                                     | The Insights page and its bundled Mod package; one document for the Nodex Mod view and the nodex-card preview                                          |
| [`packages/nodex-card`](../packages/nodex-card)                                                 | Published `npx` CLI that draws the share cards from local agent history                                                                                |
| [`src/shared`](../src/shared)                                                                   | Transport-neutral contracts, schemas, pure domain and projection helpers                                                                               |
| [`src/host/mods`](../src/host/mods) and [`src/host/mod-worker`](../src/host/mod-worker)         | Mod registry, storage and background modules, and the threads with the engine that runs them                                                           |
| [`src/main/core-client`](../src/main/core-client)                                               | Core selection, supervision, authenticated clients, Desktop Module Adapters                                                                            |
| [`src/main/app`](../src/main/app)                                                               | Main kernel, immutable configuration, composition root, shutdown and callback Scope                                                                    |
| [`src/main/codex-application`](../src/main/codex-application)                                   | Native account and host Modules, per-thread observation, tools and dynamic execution-host resources                                                    |
| [`src/main/codex-runtime`](../src/main/codex-runtime)                                           | Codex app-server endpoint, gateway, generation fencing and typed protocol runtime                                                                      |
| [`src/main/codex`](../src/main/codex)                                                           | Codex-specific host and external-runtime adapters that sit outside the application capability graph                                                    |
| [`src/main/host-runtime`](../src/main/host-runtime)                                             | Scoped operating-system and Electron feature runtimes                                                                                                  |
| [`src/main/platform`](../src/main/platform)                                                     | Dedicated Electron/Node adapters, including narrow unstable Effect/platform seams                                                                      |
| [`src/main/browser`](../src/main/browser) and [`src/main/browser-use`](../src/main/browser-use) | Main-owned Browser runtime and automation integration                                                                                                  |
| [`src/main/mcp-app`](../src/main/mcp-app)                                                       | Sandboxed MCP App guest attachment and MessagePort host                                                                                                |
| [`src/main/chat-search-worker`](../src/main/chat-search-worker)                                 | Shared chat catalog ranking and history merge worker                                                                                                   |
| [`src/main/claude-native-worker`](../src/main/claude-native-worker)                             | Reads what Claude Code keeps for one account, under that account's environment                                                                         |
| [`src/main/file-index-worker`](../src/main/file-index-worker)                                   | Generation-bound local file-name index and ranking worker                                                                                              |
| [`src/main/git-worker`](../src/main/git-worker)                                                 | Generation-bound repository read worker                                                                                                                |
| [`src/main/worktree-worker`](../src/main/worktree-worker)                                       | Main-internal execution-host adapter for cancellable managed-worktree creation, snapshot/removal/restore, setup/cleanup streaming, and handoff effects |
| [`src/main/local-store`](../src/main/local-store)                                               | Host-only preferences, temporary media caches, notification and persistence support; never semantic DB or durable Blob authority                       |
| [`src/preload`](../src/preload)                                                                 | Context-isolated typed bridge                                                                                                                          |
| [`src/renderer/features`](../src/renderer/features)                                             | Feature-owned application state and workflows                                                                                                          |
| [`src/renderer/components`](../src/renderer/components)                                         | Reusable and surface-level React presentation                                                                                                          |
| [`src/renderer/lib`](../src/renderer/lib)                                                       | Renderer API, stores, Window Session state, pure helpers                                                                                               |
| [`scripts/release`](../scripts/release)                                                         | Release identity, bundle assembly, publication state                                                                                                   |
| [`tests`](../tests) and colocated tests                                                         | Runtime-appropriate behavior and integration verification                                                                                              |

## Cross-cutting boundaries

### Reliability and security

Reliability and security are architectural constraints but their operational detail changes more frequently than this map.

- [Reliability](RELIABILITY.md) routes LocalCommit recovery, Document sync, backup/restore, retention, event delivery, and operational checks to its focused reliability contracts.
- [Security](SECURITY.md) owns trust boundaries, authorization, renderer and guest sandboxing, release supply chain, and the hardening backlog.
- [Engineering Learnings](ENGINEERING_LEARNINGS.md) distills reusable cross-cutting principles and routes narrower knowledge to its owner.

Security-sensitive Adapters fail closed. Core validates Profile identity, resource lifecycle and transactions; Main verifies local process, renderer, guest, and operating-system capabilities at their respective boundaries. No UI projection, URL, Project label, PID, or cached descriptor is sufficient proof of authority by itself.

### Build and distribution

The repository-owned Release Module under [`scripts/release`](../scripts/release) owns channel-neutral Build Identity, Nightly candidate verification, stable promotion, bundle assembly, publication state and downstream projections. GitHub workflows are Adapters over that Module rather than a second release decision engine.

The [`scripts/build-resources.ts`](../scripts/build-resources.ts) Build Resources Module owns the derived third-party notices and their canonical manifest. It derives a deterministic, exact-inventory tree under `.generated/build-resources/` from the repository dependency graph and exposes one resolver for development, tests, packaging, and release. Generated files are never source-review inputs or PR branch mutations. CI verifies two independent staging builds and keeps the existing read-only PR permission model.

Prepared Electron output, package provenance, and public Release Bundle identity remain distinct evidence. Production artifacts are built natively for macOS arm64 and Windows x64, verified as packaged applications, assembled into one complete release, and only then published. macOS distribution owns Developer ID signing and notarization; the protected update finalizer signs every platform's appcast and enclosures with the pinned Ed25519 key. A failed architecture blocks publication. The complete workflow belongs in [the application release runbook](release.md), with Windows packaging details in [the Windows runbook](release-windows.md).

### Test runtimes

Tests run in the runtime that owns the behavior:

- Pure shared/domain helpers run in Node.
- Main, Core-client, and SQLite integration use the repository's Electron-aware scripts so native addons load under the production ABI.
- Ordinary renderer components use jsdom.
- Layout, selection, pointer, observer, and computed-style contracts use Browser Mode with Playwright Chromium.
- Playwright Electron smoke tests cover complete Main/preload/IPC/renderer/Core workflows.

Commands and suite-selection rules live in [AGENTS.md](../AGENTS.md) and [development documentation](development.md).

## Documentation ownership

Update this file only when at least one of these changes:

- a durable or live state moves to a different owning Module or runtime;
- an allowed dependency direction changes;
- a new system boundary or deep Module is introduced;
- a system-wide invariant changes;
- a critical cross-runtime flow changes shape.

Do not add implementation chronology, current version inventories, individual file behavior, UI interaction detail, failure runbooks, or feature acceptance rules here. Replace obsolete architectural statements instead of appending a historical layer. Link to the narrow owner rather than restating its contract.

| Information                                                                                                        | Source of truth                                                                              |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Domain vocabulary and ownership invariants                                                                         | [CONTEXT.md](../CONTEXT.md)                                                                  |
| Significant decisions and tradeoffs                                                                                | [ADRs](adr/)                                                                                 |
| User-visible behavior and public contracts                                                                         | [Product specifications](product-specs/index.md)                                             |
| Reliability, sync, recovery, backup, retention                                                                     | [RELIABILITY.md](RELIABILITY.md)                                                             |
| Security model and hardening                                                                                       | [SECURITY.md](SECURITY.md)                                                                   |
| Cross-feature renderer construction, state ownership, shared UI/editor primitives, and UI verification conventions | [FRONTEND.md](FRONTEND.md)                                                                   |
| Cross-cutting engineering principles                                                                               | [ENGINEERING_LEARNINGS.md](ENGINEERING_LEARNINGS.md)                                         |
| Build, signing, notarization, distribution recovery                                                                | [release.md](release.md)                                                                     |
| Windows packaging, installer probes, and verification layers                                                       | [release-windows.md](release-windows.md), [windows-verification.md](windows-verification.md) |
| Executable migration and protocol versions                                                                         | Source contracts, migration code, generated artifacts, and tests                             |
| Temporary implementation sequence and evidence                                                                     | `notes.local/living-plans/`; see [plan requirements](PLANS.md)                               |

When two documents disagree, fix the narrow authoritative document first and then replace or remove the stale summary here.
