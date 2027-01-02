# Codex Workspace Behavior

## Scope

This document owns the product-level lifecycle around Chats: creation,
Project/projectless ownership, workspaces and worktrees, external discovery,
forks and Side chats, runtime integrations, and account/intelligence selection.
Visible turns, requests, tools, search, virtualization, and composer rendering
are specified in [Codex Thread Transcript Behavior](codex-thread-transcript-behavior.md).
Multi-window publication and recovery are specified in
[Codex Owner/Follower Streaming](codex-thread-owner-follower-streaming.md).

## Chat identity and ownership

Project Chats belong to durable Project Sessions and bind one root execution. A Page may mention a Chat or send an immutable Page snapshot to it but
never owns the Chat. The sidebar projects only Sessions already admitted
to this Profile; delegated Threads remain inside their root Session. Sharing a Codex
home never adds another client's root Chats implicitly; native history enters
Nodex through an explicit import or attachment.

A Workspace-owned **Linked chat** edge may associate a Page with a durable
Project Session. It records an explicit user action only: Open in new chat,
Send to chat, a Prompt send, or New page in that Session's Scene, which
creates the Page and its edge together. It is many-to-many, survives Window Scene
and optional Thread lifecycle changes, without changing content access. Ordinary Page navigation, Scenes, mentions, references, links,
prompt text, and recent-Page state never infer an edge. Explicit removal is
idempotent and removes only the relationship.

Only first materialization may infer Project ownership from the longest matching
configured source root. Once recorded, Project identity or explicit projectless
identity is durable and never reinterpreted from a later cwd observation.
Moving a Chat between Projects is an explicit domain action.

A Chat may move between active Projects from either sidebar drag-and-drop or
its context menu. The move atomically changes Session placement while retaining
its execution reference and existing working directory. Runtime placement
reconciliation follows that committed Session identity. Moving a Project Chat
to Chats removes its Project membership without discarding its workspace,
conversation or queued work. Project movement does not request folder or content
permission.

Attached Agent Runtime side chats share their source Session's Project. Moving a
source moves its attached descendants in the same transaction; a side chat cannot
move away independently. Permanently deleting a Session also deletes all attached
side chats recursively, with a separate durable execution-cleanup receipt for each
bound Session. Archiving a Session leaves its side chats attached and readable.
The source's side-chat read returns a bounded cursor window of direct children,
including archived chats, ordered by creation time newest first and Session identity
for ties. Each item carries its Session identity, display title, creation and update
times, and archived state. **Open as chat** ends the attachment and keeps the chat in its
current Project. Moving, archiving or deleting the former source leaves it independent.

Archived, deleted, internal helper, Side chat, reviewer, and parent-linked child
Threads do not become root sidebar Chats. If late ancestry proves that a row is
a child agent, Nodex removes its root-Chat presentation while preserving it for
the parent conversation.

The current Profile has full Library content access. Project supplies workspace
and presentation routing; Plan mode is a planning convention. Native configuration
remains owned by the selected provider instance.

## Starting and resuming

Opening an ordinary `New chat` atomically ensures and selects the one durable
default-draft Session for the Member in that Project, or the separate projectless scope.
Repeated New Chat actions return that exact Session, including its existing
composer, attachments, Scenes, and Terminal tabs. Explicit Page-backed, fork,
and externally materialized threadless Sessions are ordinary Chats and are not
eligible for this reuse.
When Core claims an unstarted Session for its first message, it gives the Session
that message's title and releases the default slot. The next New Chat opens a
fresh draft even while the first message's launch is preparing.
Creating an explicit Page-backed Chat commits the ordinary Session and bounded
initial Page relationships in one Core transaction before Scene presentation.
If any Page is missing, belongs to another Library or fails lifecycle validation,
no Session or relationship is created. A
later Scene failure keeps the valid durable Chat and relation. Send to chat and
Prompt sends first resolve a durable Session, then idempotently establish
the relationship, and only then start the Thread or Turn; a Codex send failure
does not compensate the already established user relationship.
The default-draft role does not reserve a visual slot: the Session participates
in the same persistent Project or projectless Chat order as every other Chat.
Dragging it changes that Session order, and first Thread attachment preserves
the chosen position.
An unstarted Chat moves between Projects like any Chat, whether from New Chat's
Project selector, the sidebar menu or a drag, and keeps its identity. A default
draft stays its Member's New chat in the scope it moves to and releases the slot
it left. When that scope already has the Member's draft, that draft stays as an
ordinary unstarted Chat with everything it holds.

First submit starts the Thread and first Turn on the same Session and links them.
Core refuses to replace an existing link with a different Thread, so concurrent
first sends have one winner and Main removes the losing unlinked app-server
Thread.
The successful link graduates that Session from the default slot; archiving the
draft also releases the slot, while restore and unlink do not reclaim it. The
initiating window keeps the draft surface until the canonical conversation and
optimistic first user Turn are visible; a durable Thread link alone never causes
a misleading empty transcript.

A direct local Project Chat runs from the primary source when present and a
generated per-Chat workspace otherwise. `New worktree` requires a primary Git
source, creates a managed worktree, optionally runs the selected Environment
setup, and starts the Thread there. Setup failure preserves a recoverable Session
and draft and does not create duplicate Sessions on retry. The complete target,
Git/setup, pending-route, handoff, and initialization-activity contract lives in
[Codex Worktree Creation Behavior](codex-worktree-creation-behavior.md).
The execution-location identity, post-creation snapshot/removal/restore,
retention, owner-transfer, and handoff contracts live in
[Codex Managed Worktree Lifecycle Behavior](codex-managed-worktree-lifecycle-behavior.md).

Turn preparation treats workspace selection as one owner-time transition. A selected native
Environment supplies its own cwd and runtime workspace roots and suppresses any pending workspace
transition for that Turn. Without an Environment, a pending Project workspace takes precedence
over the Chat's committed cwd, which takes precedence over a delayed caller's cwd. Only an unbound
Chat uses its requested initial cwd. The accepted pending revision commits that workspace as the new applied
workspace after native Turn acceptance. The writable-root update uses replacement semantics for
that transition so roots from the previous applied workspace do not leak into the new workspace.
Legacy Threads without durable workspace state may merge newly observed durable roots instead.

Environment metadata is generation-aware. Stored Thread metadata cannot overwrite a newer live
Environment selection, and an in-flight resume or Turn response may commit its captured selection
only if no newer live selection won while the native request was pending. The same acceptance
fence applies in Main and renderer-owned execution paths.

Stopping an ordinary Turn leaves the Chat resumable. Resume starts a userless
continuation with current Thread settings and creates no synthetic user message.
An archived Thread must be explicitly restored before resume.

## Projectless Chats

Clock Cron run chats appear in Automation history. Continuing one adds it to the
Project chat list or Projectless Chats and its ordinary unread count. See
[Automations behavior](automations-behavior.md#execution).

A Chat with a Project uses the Project's folder. A projectless Chat owns a Chat
folder as soon as its first filesystem action needs one. A draft can use that
folder before it has a Thread. The first Turn and later actions reuse it for
execution, Terminal, and Files.

By default, Nodex creates the folder under `Chats/<date>/<name>` in the
Profile's projects directory. The name is the first six words of the message
that opened the Chat, in lowercase ASCII joined by hyphens: accents are
dropped, and words in a script with no ASCII form are left out. A message with
no such words gives `new-chat`, and a taken name gains a number. Scratch work
belongs under `work/`, and
deliverables belong under `outputs/`. Before the Chat starts, the person can
choose an existing directory as its folder, change that choice, or return to a
new folder. Files and deliverables then share the chosen directory, and Nodex
adds nothing to it. Once the Chat starts, it keeps the folder. `Turn into
project` makes that folder a Project and moves the Chat into it without
changing where it works. A persistent fork
or Side chat inherits its source workspace. An explicit Environment or pending
workspace still supplies its own execution location.

Projectless Chats also support conversation, Browser, and exact-file previews.
Project-only Database and Pages capabilities require an explicit Project context.

## Deleting Chats

Deleting a Chat for good removes what only that Chat holds from this computer: its
messages and tool steps, its attached Side chats, the Chats its Agents delegated work to,
the pictures and files it kept, the history Nodex had an Agent start for it, and what the
person typed there: an unsent draft and the messages `ArrowUp` brings back. Original files,
the folder a Chat worked in, and a conversation it was imported from stay. Its generated
folder goes when it is empty and no other Chat uses it.

A fork reads the history it shares from the Chat it came from, so a Chat with forks cannot
be deleted before them. The confirmation says so while there is still a choice: it names
each fork, including forks of forks, can open them, and offers to delete all of them
together. When several Chats are deleted at once, those that can go do, and the
confirmation names the ones a fork outside the selection holds. Forks are checked again as
the deletion starts, and nothing is removed when one has appeared.

Files the person sent in the Chat can be the only copy left. When there are any, the
confirmation asks whether to delete them too. That is the default, and the last choice is
remembered. Left unchecked, each is saved to [Library files](library-files-behavior.md)
before the Chat goes, and a file that cannot be saved stops the deletion. The notice that
the Chat is gone then says how many files stayed and opens them. Pasted text and dictation
recordings are part of their message and go with it; an Agent's copy of an image it looked
at is part of its work.

The confirmation names the Agents that may keep a history Nodex cannot delete, either
because the Agent offers no way to or because it is no longer set up. A team Space's Chats
are deleted on its host, which does not report forks or files, so a Side chat there asks
for plain confirmation.

## Forks, Side chats, and child agents

A persistent fork creates an independent durable Chat from an eligible Turn.
An older-Turn fork asks for confirmation unless the user disabled that prompt.
The fork request carries the stable Turn identity directly to transcript authority and asks for a
metadata-only child response; neither the parent nor child complete history is loaded first.
Session-backed forks materialize and link the new Session before the bounded child tail is
published. The request captures one app-server host generation and revalidates the durable source
host immediately before dispatch. Execution-location commits use the same per-Thread causal lane,
so a concurrent handoff either waits for that fork or makes the stale fork fail before RPC.

A Side chat is an excluded-history fork for a focused question, attached to the
chat it came from. It inherits the parent workspace identity and exact execution
host, opens in a panel tab, and is excluded from durable Chat
navigation. An Agent Runtime side chat remains attached until it is opened as a
chat, or until it or its source is deleted. Closing its tab keeps it, and the source's
summary reopens it. **Open as chat** turns an idle side chat into a regular chat with the
same Session and conversation. A side chat of an
explicitly attached remote conversation is temporary and is discarded when its tab
closes. Creation uses parent metadata plus the stable source identity and is
independent of the parent's resident history size. It may not recursively create another
Side chat until it is opened as a chat.
Selected transcript text may prefill its composer without submitting.

Inline child agents remain descendants of one root Chat and open through the
single root-scoped Subagents surface rather than becoming root Sessions. Their
discovery, status, selected detail, and root lifecycle are defined in
[Codex Subagent Behavior](codex-subagent-behavior.md); summary presentation is
defined in [Thread Summary Panel Behavior](thread-summary-panel-behavior.md).

## Sidebar availability

Sidebar metadata reads are bounded Core projections. A refresh never starts the local
provider, scans its native Thread list, materializes another Session, or infers deletion
from a partial native listing. A failed Core read remains an explicit failure; no partial
page becomes a successful snapshot. Cached metadata is invalidated by Core Session changes.

Runtime Sessions use Core Session overview for identity, title and placement, and a
separate engine metadata owner for execution status. Explicit native history search or
import may access its provider on demand. Registering account/catalog state does not
acquire a provider process.

## Browser, Computer Use, Files, and Terminal

Browser pages, Computer Use, filesystem reads, and PTYs are Main-owned runtimes
attached through exact Window Session and Chat identities. Selecting another
Chat does not rewrite a runtime's owner. Browser Use captures the owning Scene
at Turn start and may materialize a visible or retained Browser surface without
destroying the page when panels hide.

Exact file previews may open outside a Project tree after top-level window
ownership is verified. Tree browsing stays within an explicit canonical root.
Files uses the shared file-tree model with 28px rows, native keyboard selection,
sticky folders, and an 8px search/tree inset. Browsing reads only the root and
expanded directories, includes hidden entries, and preserves explicit empty
directories. Search queries the whole workspace, compresses ancestor-only
paths, and distinguishes pending, failed, empty, and successful results. Clearing
the filter restores the root-scoped browse expansion, selection, and scroll;
results from another host or root never appear in the current tree. Selection
opens a preview; double click makes the Files tab durable. Files does not show
Git status decorations. Its file context menu shares external opening, native
Save as, full-path copying, and composer attachment behavior with Review.

Editable files use bounded reads, recoverable drafts, compare-and-swap save,
watcher refresh, and explicit external-change conflict presentation. The
conflict compares the disk version with local changes under the same limits
as Show changes; past them it keeps the choice of version and says the
comparison is too large to show. Source
text shows at once as plain text; syntax highlighting runs in background
workers and never blocks the window. Editing starts from the finished
highlight, so a file stays read-only, with a delayed Highlighting… status,
until its colors arrive. Highlights are cached by source, language, and text
for the window's lifetime within a bounded text budget, so returning to a Chat
whose Files panel shows an unchanged file reopens it highlighted and editable
without tokenizing it again. Only small text is ever highlighted on the window
thread; when the workers are unavailable, larger files open and edit as plain
text. Bounded
image previews use ephemeral object URLs that are revoked when the file or
surface changes. PDF previews decode the binary response into PDF.js,
render every page through a dedicated worker-backed canvas pipeline, and add
selectable text plus inert-form annotation layers. Pages fit the panel by
default, support percentage and Ctrl-wheel zoom without losing the reading
anchor, track page navigation during scroll, and keep distant pages out of the
render window. Embedded destinations stay inside the preview; external HTTP(S)
links cross a validated Main-process navigation boundary.

Terminal PTYs start from the Chat cwd or Project primary source and have one
active Window Session input lease. Moving or closing a presentation does not
silently kill the PTY; explicit kill, backend exit, Project cleanup, and app
shutdown own termination. On quit, Nodex waits for shells in parallel and
force-stops any that ignore the hang-up. Before first send, a Session Terminal
uses the real Project Session identity with no conversation identity; Thread
attachment may add the real Thread association without replacing the PTY.

Terminal observations are acquired in a caller Scope before create, attach,
or write operations begin. Subscription acquisition registers the bounded
observation immediately; starting its stream consumer later does not lose
events produced after acquisition. A process that exits during acquisition
is retired exactly once, retains its inspectable exit snapshot, and cannot
receive a new input lease. Runtime observation scopes close with the process
or their owning application Scope.

The native PiP layer is Desktop-Host presentation, not transcript or Scene
authority. It is shown only for a real active stream and is dismissed by the
owning runtime lifecycle. Thread Summary exposes only a host-backed show/hide
action.

Process Manager is the shared Workbench surface for registered background
processes across known Chats. It joins registry identity with live app-server
processes and Terminal-action sessions, polls only while open, and preserves
registered-but-missing rows instead of inventing live metrics. CPU is the share used since the
previous refresh, and every Chat in one refresh reads the same process table, which one shared
worker reads off Main and releases after half a minute unused. `Open output`
focuses the owning Chat when needed and opens the same live process-output
surface used by Thread Summary. Start/Restart require a retained command and
working directory; Stop acts on the exact live process or Terminal session.

## Intelligence and account state

A new Codex Chat selects a model, reasoning effort, service tier,
and collaboration mode from current app-server catalogs. Existing
Chats allow only catalog-approved same-Thread changes to mutable intelligence
settings. Fork creation leaves the execution profile to app-server unless the
specific caller supplies an explicit override. Persistent and Side Chat forks
therefore do not force the source Chat's model, reasoning effort, service tier,
approval policy, or permission profile into `thread/fork`; the accepted fork
response becomes the child's canonical runtime profile. Heartbeat restoration
likewise resumes with server profile selection, while cron runs use the
automation's explicit execution settings. A Side Chat's first prompted Turn may
still apply its own explicit Turn overrides after the fork is accepted.
The composer exposes one catalog-driven intelligence selector: a searchable model
list, an effort track, and a Fast toggle, the same menu every model choice uses. It
does not split model selection into simplified and advanced modes, so the same
layout remains valid as backend catalogs and capabilities vary. The trigger keeps the full model name followed by the active
reasoning effort, such as `GPT-6 Astra Medium`. A GPT name reads as its version and
then its variant, such as `GPT-6.1 Sol`, whatever separator the catalog uses; only
the shown name changes, never the model a choice runs. Model IDs without a distinct
catalog display name become readable names; the `max` effort is labeled `Max`.
Max and Ultra, the costly end of the effort track, take their own color there, and
the trigger names Ultra in that color too because it hands each task to a team of
Agents.
The selected execution profile is authoritative for both creation and the first
Turn. Thread creation, durable metadata, and first-Turn preparation consume that
same compound selection; scalar draft defaults are fallback only when no profile
was selected. Main revalidates a selected profile against the live model
catalog and rejects a mismatched Thread-start response before linking the Thread
or admitting its first Turn.
Managed-worktree setup preserves an explicitly selected model through queuing
and uses it for both Thread creation and the first Turn. Without a compound
profile, omitted settings continue to use the runtime defaults.
An explicit launch title is set before the first Turn. Omitting the title keeps
automatic naming available.

Speed is a global new-chat preference with the focused contract in
[Codex Speed](codex-speed.md). Codex
authentication remains runtime-owned and never enters renderer persistence.
Import of external-agent data is explicit, selective, and never imports
authentication or connection state, approval policy, or another product
database.

Within one Profile, Main owns one generation-fenced app-server lifecycle.
Concurrent consumers join the same cold start; stop, failed initialization, and
reconnect retire the previous generation before another process can become
authoritative. A recovered connection refreshes and republishes the canonical
account snapshot. Until that snapshot is known, renderer account controls stay
unresolved rather than treating a transport failure as a signed-out account.

## Task actions and export

Chat actions support the applicable Pin/Unpin, Rename, Archive, Side chat, Fork,
Clear context, working-directory/thread/deeplink copy, and Markdown export
operations. The menu groups them as Rename and Pin; New side
chat, Fork, and Clear context; Copy; Tasks and Status; then Archive. Export
first obtains complete canonical visible history, then serializes that view; it
does not introduce another transcript store or app-server export endpoint.
