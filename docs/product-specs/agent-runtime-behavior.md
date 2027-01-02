# Agent Runtime behavior

## Profile startup

One Agent Runtime at a time can run Agents for a Profile. Nodex briefly retries
during restart so the previous Runtime can finish shutting down. If the Profile
stays busy, Nodex identifies the writer by PID and, when available, start time.
Quit the other Nodex before trying again.

## Session execution references

A Session may have one external execution reference identifying its runtime and root
Thread. Native Thread binding and external execution binding are mutually exclusive.
Moving a Session changes its product Project placement while retaining its runtime
and root Thread identity. The execution tree follows that placement for Project
activity and lifecycle; existing working directories remain attached.

Launching promotes an unstarted Session without changing its identity or existing
Page links. A default draft graduates from the default slot exactly as a native first
send does, so no unrequested draft appears; the next New Chat ensures a fresh one. A
fresh programmatic Session can be created by the same operation.
The transaction admits the execution reference, stable launch request identity and
requested Page Linked chats. The operation checks current
Project lifecycle, resource existence and captured execution identity. Repeating the
same stable command returns the original Session without launching duplicate work.

Core admits the Session before any execution or workspace effect exists, so a Session
Core refuses never gains a Thread or worktree, and invalid Agent configuration is refused
before either. The binding names a deterministic root Thread that each later step creates
idempotently. The launch owns that Thread until it exists: opening the chat meanwhile waits
for it and then shows the conversation, and a bound Session whose launch stopped first gets
its Thread the next time the chat is used. Nothing slow sits between the two, so a launch
never waits on Git.

A checkout or projectless workspace is ready immediately. A managed worktree, the chat's
own new one or the checkout of its
[Page Workspace](codex-managed-worktree-lifecycle-behavior.md#page-workspaces), is prepared
after the first message is durable: its Run waits as preparing, shows worktree progress in
the transcript and starts once the Thread records the new location. A failed preparation
leaves the Run failed with its reason. The notice above the composer shows that reason with
Retry, which prepares the worktree again, and Work locally, which starts the Run in the source
checkout. The transcript keeps one failure row that opens to the full reason and offers no
Continue, since the message never reached its Agent; sending it again clears the row.

A Page Workspace's preparation resumes after an application restart, since Core keeps the
chat's claim. A worktree of the chat's own fails with that reason instead; Retry then creates
it from the source checkout's current branch.

**Writing model** in Settings → General chooses the model for chat titles, commit messages
and pull request descriptions. Nodex uses the chosen model when available, then the
originating chat's Agent, then the default available Agent that supports structured text
generation. Nodex uses the lightest offered effort. It favors an economical model on the
chat's Agent when available, otherwise the chat's model if available. An automatic fallback
does not spend Nodex credit unless the person selected that model in Settings or for the chat.

A chat a person starts is titled once from its opening prompt. Without an exact writing-model
choice, the originating chat's Agent writes the title first and, if it fails, the next
available Agent in that order tries once; an exact choice writes alone. When no writer
succeeds or none is eligible, Nodex can use the first nonempty native title reported for the
opening reply's root session. If none arrives in time, the chat keeps its provisional title.
Explicit remote native Codex chats keep the title of their opening prompt. Automatic titling
replaces only the original provisional title, so a rename that lands first wins. Chats an
Agent starts keep the title it chose. Forks follow the same order and retain their source
Session's title as "Fork of …". A worktree fork that stopped before recording its new location
completes that move when retried; a same-directory fork never claims its source's managed
worktree.

Page links and sidebar placement refer to Session identity. They do not own its Thread
history, title, model selection, queue, Run status or delegated tasks. Delegated Threads
remain within the bound root's lineage and do not implicitly create ordinary sidebar
Sessions.

## Imported Codex chats

Importing an existing Codex conversation creates a separate Runtime root and product Session.
Core admits its immutable execution binding before Runtime import effects. The Runtime owns the
copied visible transcript and all subsequent Runs; the original native conversation never becomes
the destination's execution identity. Imported history is historical content, not previously
executed Runtime Runs or pending work. The destination's next message continues through an
independent native conversation with the ordinary portable context handoff. The handoff remains
bounded, and omitted history stays available through Runtime history reads. Native hidden state,
live tools, queues, approvals and goals are not adopted or replayed.

Imported user images, local images in assistant Markdown, and images viewed or generated in a
tool step keep their own Runtime attachments when bytes are available. Imported MCP screenshots
stay in the result of the tool that returned them and use that result's indexed image reads.
Imported audio is retained as a file attachment. Opaque message media and remote-only URLs without
a producer byte export report `resource_unavailable`. Missing image files preserve the historical
message or activity with an unavailable-image record, so the rest of the import can complete.

Import source reads and history publication are bounded. A failed or interrupted capture cannot
silently become a complete import or an empty new conversation. Stable import requests retain
their source and destination across retries, including uncertain Core replies. A completed copy
has no dependency on the source's native history, ancestry or lifecycle: deleting the original
does not remove its Runtime transcript or prevent the next Run. The complete behavior and chooser
contract live in [Native Conversation Connection Behavior](native-conversation-connection-behavior.md).

## Machine admission and queue

Settings → Chats → **Automatic chats at once** limits unattended new work across this
machine, from 1 to 16, initially 4. Saving applies to the running Runtime and future
launches. Lowering the limit lets existing work finish; nothing preempts an episode.
Your chats and the tasks they delegate never wait for capacity.

The unit is a work tree: a root Thread and all its delegated descendants, identified by
`lineage.rootThreadId`. Each activation has a trusted origin, never inferred from its words:

- Person: person-authored messages, person answers and explicit person queue actions.
- Continuation: all activations on delegated Threads; completion and question wakes;
  [notices](#notices) such as Chat Wait wakes, and other notifications; restart, recovery and
  retry attempts; Agent answers, steering, and follow-ups to delegated children.
- Automatic start: other root-Thread activations, including Host-launched Page work,
  Start automatically and `start_work`, scheduled and event-triggered Automations,
  people's updates on followed threads, Agent-created Sessions and messages or forks into
  another root.

Only an automatic start into an idle tree waits for capacity. Person activations and
continuations proceed immediately, while execution holds and Pause still gate all work.
When a person activates a tree with a waiting automatic start, it becomes a person
episode. Its waiting start proceeds in the Thread's normal queue order without capacity.

An episode begins when an idle tree becomes active and retains its initiating class.
A continuation reactivating an idle tree inherits that tree's previous episode class.
Only automatic episodes count toward capacity. Delegated tasks share their root's
episode, so answers, child starts, recovery and completion delivery cannot deadlock
behind a capacity wait. Blocking task tools wait directly for their result; they do not
release or reacquire capacity and a Session-only `task_wait` needs no owning Run.

A tree becomes quiescent only when it has no non-terminal Run, live native provider turn,
or pending start effect. Native background work keeps its episode active after the
foreground Run ends. A terminal shell left behind by a finished turn does not itself
keep an episode active. A fully retired Pause releases capacity while preserving its
queued recovery intent. Restart reconciles durable episodes, waiting starts, Run
projections, native-turn evidence and pending effects before execution resumes.

Waiting automatic starts are FIFO. A ready start enters when the number of active
automatic episodes is below the limit. No capacity wait occupies an effect worker,
managed-worktree preparation or native-start resource.

Session read details publish waiting automatic starts as `{runId, position, waitingSince}`.
Position is 1-based FIFO among waiting automatic starts on this machine and changes as
work starts or is cancelled. Main's managed-chat observation carries the same queue facts
for Page Turns. The Page Turn and chat header show `Queued · 2nd` and refresh rank even
without new events in that chat. Internal wakes stay outside the editable Composer outbox.

## Provider turn startup

The Runtime claims a durably admitted message before it prepares the provider turn.
It can check the Git baseline while the provider opens or attaches and while Main
prepares Run attribution. A Git checkout with an existing baseline can start while
another chat captures a snapshot in the same directory. Capturing a missing baseline
still takes the workspace lock and checks again before writing.

The Runtime settles the baseline and waits for Host preparation before the Agent can
receive the prompt. A baseline Git cannot capture costs that Turn its checkpoint, never
the message: the Runtime logs it and starts the Agent anyway. If Host preparation fails,
the Run records the startup failure without sending the prompt. Main refreshes the
execution-hold check when preparation began before the baseline finished. The Runtime
also rechecks the current attempt and Pause fence before dispatch.

## Pause and Stop

Pause is a resumable execution fence backed by Core's Member-owned Page, Project and
Space holds. Runtime persists the affected root Thread fence before it retires native
execution, including delegated descendants. The fence denies tool authority immediately
and gates provider starts, retries, queued input, answers and internal wakes. Core policy
is loaded before startup recovery activates execution.

Pause returns `requested` until every native retirement is acknowledged, then `stopped`.
A shared provider process retains unrelated Threads. Capacity is released through normal
admission reconciliation only after native execution is stopped. An unfinished reply
retains its Run with a queued continuation attempt; pending input and delegated completion
cohorts remain intact. A scheduled recovery keeps its intent and cannot run while held.
Resume removes the Runtime fence only after retirement and returns queued work to normal
Thread ordering as a continuation. A reply can be paused and resumed repeatedly;
retries of the same attempt remain idempotent.
Independent Stop queue holds remain in effect.

Stop interrupts the conversation and delegated work, holds its queue for an explicit
queue action, and disposes pending delegated completion wakes. It does not create or
clear a Core hold. Resume is therefore not an undo of Stop.
Stop reaches the Agent's own subagents too, with those that earlier replies left at work
and the commands any of them started. Archiving, deleting or moving a chat ends the same work.
A Stop aimed at a particular foreground Run does nothing if that Run's Turn has already
ended. Its queued follow-ups and any newer Run continue normally.

## Notices

A notice is an event Nodex reports into a chat because its Agent could not see it for itself:

- a delegated task's result, its question, or its wait for a usage limit;
- a [Chat Wait](chat-waits-behavior.md#how-a-wait-ends) ending, whether met, overdue or broken;
- people's comments and reviews on a thread the chat [follows](sources-behavior.md);
- a background command finishing after a Codex turn ended.

Output the Agent's own tools already hold for it, such as a background task's output Claude Code
buffers for its next turn, is not a notice, and neither is Nodex continuing a reply that a
restart interrupted.

Every notice follows one policy:

- **Replying.** When the chat's Agent can take input at a boundary without interrupting running
  tools, as Codex, Claude Code and OpenCode can, the notice enters the running native turn at
  its next tool or sampling boundary and keeps that reply's model. Agents without boundary
  delivery keep it queued until the current reply settles.
- **Idle.** The notice starts a reply.
- **Handed-back updates.** People's comments and reviews on a followed thread are inbound
  messages the chat may [hand back](sources-behavior.md), and a hand-back addresses the message
  that opened a reply. So a followed-thread update opens a reply of its own once the chat is
  free, instead of joining one in progress.
- **Held.** A notice never interrupts or restarts work. Pause, execution holds, a Stop that
  reached the reply, archive, deletion and native maintenance commands such as `/compact` keep it
  out of a reply until they clear. A queue its person held keeps the notices in it, and stops a
  new notice from starting a reply, until the person resumes it; a reply the person starts
  meanwhile still takes the notices that arrive while it runs.

A notice that arrives while a reply is still starting or waiting to recover, or between the
automatic turns of a goal reply, waits in the queue until that reply's native turn is live and then
enters it, oldest first. A notice the running turn declined waits for the reply's next turn, or for
its own reply once the current one settles; it is not offered to the same turn again. Person
messages never move automatically, and person steering and question answers keep prompt delivery.

Where the Agent supports it, a notice reaches the Agent as Nodex's input rather than as the
person's words. The chat shows it as a compact event with a one-line summary, such as
`Wait over: CI on PR #374` or `2 new comments on PR #374`; expanding it shows the message the
Agent received.

Claude Code receives a notice as a synthetic message, which it presents to the model as
input from a non-user source. It accepts a boundary notice only when its native queue
acknowledges the message UUID, rather than when the host writes it. Native pickup and
completion confirm processing without replacing the original prompt's ownership; the
result of a turn names no notice merged into it. If the notice arrives too late to join
that native turn, the Runtime captures the CLI's follow-up as a separate wake Run without
sending the notice again. A notice that starts a reply waits behind any turn Claude Code
is running on its own, so that it gets a native turn of its own. Unconfirmed delivery
remains uncertain across a timeout or process exit.

Codex receives a notice as the output of a Nodex tool, such as `wait_for` or `delegate_task`,
which it keeps in the conversation. Codex queues it for the running turn's next model request
without preempting the model, or starts a turn with it when the chat is idle. Codex names the
turn that took the notice: when the turn it joined ended just before, or a goal reply is between
turns, the notice's reply continues into the turn Codex starts next. A reply waits at most ten
seconds for that answer. A turn a notice starts after its reply ended, after Stop or after that
wait, is stopped, and the notice stays in the conversation for the next reply. When that answer
is lost, the tool output Codex recorded confirms the notice, also from the conversation's recent
history when the chat resumes after a Runtime restart; without that evidence the delivery stays
unconfirmed and the notice is not sent again.

## Request recovery and continuation

A reply's outcome comes only from its Agent. When Nodex itself loses track of a reply,
for example because a local read failed while recording the Agent's output or because
its event stream broke, that is not a failed reply. Nodex retries recording the same
output in order, and otherwise reattaches to the Agent and reconciles the exact native
turn: a turn that is still running stays observed however long it has been quiet, and a
turn that already ended settles the reply with the Agent's own outcome, including the
output Nodex missed. An Agent too busy to answer has not said how the reply ended, so the
reply keeps running and Nodex asks again. Output still missing when the turn ends is asked for
once more before the reply settles. Only when the Agent says it has no such turn, or has
neither sent anything about the reply nor answered for ten minutes, does Nodex report that it
lost contact with the reply. It then recovers the reply like any other interruption, and stops
the native turn of an Agent that never answered only if the reply is over, because that Agent
may still be at work. A failure that originates in
Nodex says what happened instead of a generic provider error, and keeps a short redacted
diagnostic for Copy diagnostics.

A reply includes everything its subagents do, and dozens of them can return at once. Output
waits to be recorded for as long as recording takes, however many updates that is. Streamed text
that is still waiting is recorded in one piece, and of a subagent's or workflow's waiting progress
only the latest is recorded. When a reply has more than 32 MiB of updates waiting for its
writer, Nodex moves the oldest updates to temporary storage and reads them back in order.
Other chats and Stop can continue while the writer catches up. The temporary copy goes
away when the backlog drains or the reply stops listening.

Missed Codex output comes back for the reply and each of its subagents. Finished work is read
from Codex's own history, with the times Codex gives it. What Codex keeps no record of comes
from what it last told Nodex: subagents and how they stand, open questions and approvals, to-do
lists, work still going on, and text cut short by Stop. A subagent whose history cannot be read
yet does not cost the others theirs: Nodex keeps asking for it for ten minutes, also when the
reply has ended meanwhile. Work comes back in the order it happened. Codex keeps no history of
a side chat, so finished work Nodex missed there stays missing. Work that is already recorded
is not recorded again.

Claude Code tells Nodex once how each subagent and workflow ends, so Nodex keeps what it was told
for as long as the Claude process's session stays open. After a gap it brings back how every
subagent the reply started stands, with its result, and for a workflow every member with its
conversation and the times it ran. Tool calls and messages of an ordinary Claude subagent that
fell into the gap stay missing from its chat. A chat Nodex already knew keeps the name it has.

Every running reply is backed by an in-flight start, a live native turn, or a scheduled
recovery. One observer owns the start and its subsequent provider events. A slow start
keeps that observer until the start settles or reaches its deadline. Nodex checks an
unobserved reply periodically and when the Agent process or connection is lost. It also
checks a quiet Codex or ACP reply against the exact attempt, even if the opening event never
arrived. A finished turn can supply its outcome and retained assistant output directly.
A native turn left running after its reply ended is stopped. If a message is accepted into a
native turn whose reply had already ended, the new reply adopts that turn; a turn that
belongs to a live reply is never silently reassigned.

Several chats can share one Agent process. Each reply receives only the output of its own
chat and that chat's subagents, so the work of observing a reply does not grow with the
number of replies running beside it. Nodex ends a shared process only when it has
exited, when its connection can no longer carry messages, or on an explicit lifecycle
action such as shutdown, idle release or a sign-in change. A problem in Nodex's own
handling of one chat's output, such as a single update too large to keep or a failed
write, makes only that chat's reply reattach and reconcile. It
never stops the process serving the others. When a shared process does stop, every reply
it served recovers on its own as described below, and each failure keeps the reason the
process ended for Copy diagnostics. How much an Agent streams is never a failure by itself:
Nodex keeps only the streamed output it reads and limits what it holds by size, so a long
tool call cannot end a reply however many fragments it arrives in.

Agents retry their own requests first. Nodex shows their reported cause, attempt, limit
and next attempt time in the shared
[request recovery states](codex-thread-transcript-behavior.md). Codex keeps a turn alive
through a network outage and says it is waiting for the network. A retry record is
historical evidence after its item completes, fails or stops; it does not keep an ended
request retrying. Unknown provider errors do not establish a network failure, and
retryability alone does not establish an active retry. A retry's message describes the
failed attempt. Its HTTP status travels with the failure. When Claude reports an unknown
error without a status, Nodex suggests checking connectivity and proxy settings.
When Claude Code refuses to start, the reply ends with Claude Code's reason. Warnings
such as an unavailable optional sandbox appear in the reply while it continues.

When an Agent gives up on a reply for a transient reason, Nodex recovers it
automatically inside the same reply. The failed attempt stays in the transcript as a
recovery row, the reply stays running, and after a delay Nodex continues the same native
conversation from where it stopped, without resending the original request. If the Agent
turns out to be still working on that turn, or to have finished it, the reply takes the turn
back with its output instead of starting another, and Stop still reaches the subagents that
turn started. A request
the Agent never received is sent again unchanged, and a delivery Nodex cannot confirm is
never retried automatically. A reply woken by finished background work recovers the same
way: the turn it took over has ended, so the Agent is told to continue rather than the
reply ending as if it had finished. A reply woken by Claude follows the Claude Code process
that woke it and never starts another. When that process has ended, the reply shows what it
left and ends, or recovers if Claude had begun to answer. Stopping that background work
drops what it left, so a reply already on its way ends empty. Lost connections, including gateway errors from a proxy
while offline, retry after 5, 10, 20 and 40 seconds and then every minute, every five
minutes after the first hour, for as long as it takes. A busy or overloaded service,
including a model at capacity, retries after 10 and 30 seconds and then 2, 5, 10, 15 and
30 minutes, outlasting an hour-long incident. A request rate limit waits for the reset
time the Agent reports, up to an hour, or retries after 1, 5, 15 and 30 minutes. An Agent
process that stopped mid-reply, or whose event stream closed, resumes after 5 seconds,
30 seconds, 2 minutes and 10 minutes. Sign-in, a full context, policy
refusals, invalid requests, configured turn or budget limits and a conversation the Agent
cannot reopen never retry automatically; usage limits wait for their reset as described below. Each recovery streak has its own budget and ends
when the Agent produces output again; a reply that runs out of budget fails with the last
cause. A failure no evidence explains ends the reply at once with its cause instead of
retrying blindly, so the user or the delegating Agent decides what to do next. One
classification of each failure's cause decides whether it retries and how the
transcript, task cards and `task_status` name it. The schedule survives restarting Nodex.

A subscription usage limit leaves the account no room until a reset the Agent reports. With
Settings → Chats → **Continue after usage limits reset** on, as it is by default, a reply
stopped by a usage limit whose reset time Nodex can read waits for that reset plus a minute
and then continues the same way, from where it stopped. A reply waits at most three times
and only for a reset within a day; a reset Nodex cannot read, one more than a day away, a
fourth limit, or the setting turned off ends the reply with the usage limit, as a failure the
person resolves. Turning the setting off also ends the replies already waiting. While a reply waits, its recovery row reads **Usage limit reached ·
Continues** at the reset time with **Continue now**, its chat waits in the sidebar's Working
lane, it holds none of the automatic chats' capacity, and neither it nor a chat that only
waits for it counts as stalled. Continue now tries at once, as after switching to an account
with room; a limit that is still in force simply waits again in the same row, without
counting against the three. The row is the only thing in the chat that reports the limit:
the Agent's own wording of it is not shown as a reply. Redeeming a Codex reset credit
continues every reply waiting on the person's Codex account. A wait that comes due more
than a day late, after Nodex stayed closed through its reset, ends the reply instead of
continuing stale work. An Automation run that reaches a usage limit stops as usage limited
rather than holding its run for hours.

Stop ends a recovering reply immediately. A new message, a steer or a change of model or
Agent while a reply is recovering starts the next attempt at once with that input,
replacing the scheduled continuation. Archiving or deleting the chat ends recovery. A
delegated task that is recovering stays running for its delegating Agent: its card and
`task_status` say it is retrying, and the delegating Agent is woken only once the task
finally succeeds or fails. A task waiting for a usage limit is the exception, because the
wait can last hours: a blocking delegation or `task_wait` returns with the task still
running and its recovery naming the reset. A task delegated with completion wakes sends its
delegating chat one message per wait that names the time it continues, even when Nodex
restarts in between, so that Agent can wait, cancel it, or delegate to a model on another
account. Nodex delivers the task's reply when it ends and names the background work the
subagent leaves running, with start times when available. It retries
the handoff when a local read or write fails and rechecks unsettled tasks every minute and
whenever an Agent process stops.

Quitting, updating or losing Nodex cuts the replies under way. When Nodex opens again, each one
goes on in its own chat, whichever Agent works there and however many were running: Nodex asks the
Agent to continue the same conversation from where it stopped. A reply stays stopped when its chat
is archived, settled or snoozed, when it waits for the person's answer, or once Nodex has
continued it three times in a row.

Continue on the latest failed reply submits a new follow-up asking the Agent to
continue from where it left off, with the existing conversation context. It does not
rewind history or replay the original request. Only the current conversation owner
can admit it: the selected Run must still be the latest failed Run, with no active
or queued work and no pending information request. These conditions are checked
again after message preparation, before submission. A changed Session, Thread or
content source rejects the stale action. Repeated activation shares the pending
submission until its acceptance is observed, including across view reconstruction;
a preparation failure releases it for another attempt. Transport failures offer Retry and
preserve the native conversation identity, including after unloading or restarting the
provider process; a transport exit alone does not replace native history.

Only the Agent decides whether a request fits its context. Agents compact their own
conversations, so the occupancy Nodex last saw can be out of date; Nodex uses it to choose
how much history to send along with a request, keeping 16,000 tokens free for the reply, and
never to refuse one. When an estimate leaves no room, the request still goes out unchanged
with a short note on where to read the omitted history or delegated results.

Compact and retry appears when the Agent itself reports that the conversation outgrew the
model's context. It addresses the exact failed Run in its Session. One durable command
admits native compaction in that same conversation before delivering pending inline
history. Only successful compaction with a completed boundary and refreshed context
usage from the same maintenance attempt and native conversation can admit one retry, which
asks the Agent to continue: its conversation already holds the request and the work done on
it. When the request that failed was itself a compaction, there is nothing to continue and the
recovery ends there. Failed or unconfirmed compaction never sends that retry. Duplicate invocations reuse
the admission receipt, and a newer Run or changed native conversation fences stale
recovery. A completed maintenance boundary can resume its pending retry after Runtime
restart. Recovery retains prior Runs and transcript history; editing and branching
remain separate operations.

## Profile access and execution identity

Every Agent has full read and write access to the current Profile's Projects, Pages
and Library. Parent Agents, delegated children and background work use the same model
and may operate across Projects and Sessions. Plan changes planning interaction and
permits content writes. Native execution follows the Session's permission mode, and native
permission requests wait for the person as specified in
[Agent Permissions and Approvals](agent-permissions-behavior.md). Blocking information questions remain open until answered or explicitly settled. An ordinary message from the person dismisses earlier optional questions waiting on them in that chat. Native nonblocking synchronous questions follow the host's inactivity and snooze policy.
Standard ACP information questions belong to the live Session, with Run left null;
they can arrive after foreground completion or while another Run executes.

A Claude Code chat can keep its shell working directory across calls within any of
the Session's current Project Sources. Before each prompted Turn, Nodex reads those
Sources from Core and confirms them on the running Claude Code process. Adding or
removing Sources, or moving the Session to another Project, takes effect before its
next prompt while background agents, shells and workflows keep running. A prompt is
not submitted until that synchronization succeeds. The Session's execution directory
or managed worktree and its attachments remain available independently of Project
Source membership. These directories govern shell working-directory persistence and form
the workspace boundary of narrower permission modes. Desktop Tools follow the mode
Claude Code applies to the running session. If Claude Code ends an Auto mode reply
because its safety check could not run, Nodex shows the failed reply and its cause.

Host preparation creates and binds the product Session before its first Run executes. Every
application call carries exact runtime, Thread, native incarnation and connection
identity. A registered native call adds its Run and attempt. On a verified Session
connection, a call with missing or unregistered metadata has Session attribution and
leaves Run and attempt unknown. OpenCode shares a credential across its conversations,
so its call must identify the Thread through a registered native source. Model-authored
metadata cannot mint execution identity.

A request that proves its Run keeps that attribution after its native call registration
ends or another Run starts. The Host rechecks the Session and any captured Run and
attempt before work proceeds. A deleted Thread, retired Session, or cancelled or
replaced captured Run loses authority. An explicit HTTP MCP session ID must identify a
live incarnation, and a call without a session ID requires an exact native call that
proves its connection. MCP initialization can bind the credential's sole registered
incarnation before the first Run is prepared.
For standard ACP Agents, cancelling native execution retires its connection and
credential before another prompt is admitted.

On macOS, Desktop reads the active fixed web proxies when it configures models for
Nodex Accounts and API key connections. An explicit HTTP, HTTPS or all-proxy environment
setting takes precedence. Desktop passes system exceptions, existing bypasses and loopback
addresses through `NO_PROXY`. Each Agent interprets those patterns. Automatic proxy scripts,
discovery and SOCKS-only settings need explicit configuration. Restart Nodex after changing
network settings to refresh running connections. Other Agent profiles keep their own routing.

Provider utility processes for titles, Git drafts and change-request guides run read-only
with no approval prompts: Codex uses a read-only sandbox and Claude Code allows only reading and
searching tools. Their task prompts and output schemas remain specific to their purpose;
investigation can read the workspace but cannot change it or reach the network.
Structured generation that Nodex writes, such as chat titles, leaves out the person's agent
customizations: project instructions, skills, plugins, hooks, MCP servers and commands. It keeps
what reaches the model, so it connects the way the person's chats do: their account, endpoint,
and the proxy or certificates their Agent's settings define. On a person's own Claude Code this
is Claude Code's safe mode; a Nodex-managed installation reads none of its settings files. Codex
skips the person's `config.toml` except its model provider and endpoints, sign-in method and
workspace, and credential storage. A header or token written inline there reaches Codex through
its environment rather than its command line, and an endpoint whose URL carries credentials or
a query is refused.
OpenCode utility requests run in temporary sessions that refuse every tool and answer in the JSON
their prompt asks for. They still load OpenCode's own configuration and project instructions, stop
at the caller's time limit, and are removed once they settle, so they never join OpenCode's history.

Ephemeral structured generations follow the requesting client's lifetime. Cancelling a pending
request interrupts its native utility process and releases temporary resources without stopping
the Runtime or other requests. Durable commands keep their receipt and recovery semantics when
their caller disconnects.

Native event intake bounds retained messages and UTF-8 bytes before decoding or
normalizing provider payloads. Overflow fails the affected physical source and
retires its credentials while other providers continue. Outgoing image-capable
frames retain their larger input budget. Continuation notifications use a shared
512-message, 8 MiB mailbox with nonblocking admission; overload preserves already
accepted notifications and returns an explicit failure. Durable pending deliveries
remain in SQL for restart recovery rather than spawning unbounded retry waiters.

Connection closure invalidates only its own calls. After a restart, new calls are proven
against the new process while old calls remain invalid. Profile/Store identity, resource existence and lifecycle, transaction
integrity and exact execution routing apply to every operation. Project membership,
working directories and list filters organize content and execution.

## Runtime settings

External edits to Runtime settings apply through symbolic links, including atomic file
replacement, a repointed link, or creation of a dangling link's destination. Runtime
readiness includes attachment of the settings and destination directory watchers. When
a link changes, settings reload after the new destination watcher is attached so edits
made during attachment are included without requiring another save.
Native change notifications are hints: the Runtime also compares the settings
document every 500 ms and reloads changed contents after the 100 ms save debounce.
Unchanged contents do not generate periodic settings-change notifications.

## Conversation interface

Page Chat and Workbench use one Session interface for Agent launch, follow-up messages,
steering, selected-Run stop, information answers, model selection and planning.
App-supplied data — interactive response changes or an app's model context — travels beside
the user's words as a context record rather than inside them. A message's text is only what the
user wrote, so the transcript, queue, editing, Session search and Session reads never see
machine syntax; the Agent receives each record as data in a `<nodex_context>` block after those
words, marked untrusted. A message may carry records and no words. A slash command with a record
attached is an ordinary prompt rather than a native command.
Editing a queued message rewrites only those words: the record it carried stays with it.
State the user leaves in a chat's interactive responses travels the same way, with their next
message that starts a Run and once per change; a steer, a queued message or a message that
already carries app data leaves it for later, and a response's private content never travels.
The Composer can send [Page references](composer-page-references-behavior.md) for Pages visible beside the chat and insert Library-wide Page links with `@`, without creating Linked chat relationships.
Page editor submissions use that same interface. New submissions promote the chosen
Session with its Page links, model options and workspace configuration; existing
sections resolve a bound Session before sending. Connected read-only native history does not
acquire an execution owner when a section is sent.
Every command resolves the Session's immutable root before accessing an engine Thread;
explicit targets resolve their own Session and Thread identity. Responses carry the exact pending request
and its original Run, or null when the source is a native Session. A stale card cannot
answer a newer request. Session-origin Dismiss answers that request without stopping
an unrelated foreground Run. Runtime questions use this Session interface. Optional replies carry a stable submission identity for each answer batch; retries replay that batch receipt, while later answers and revisions use another identity. Controls address the exact original request and Run without hydrating transcript bodies, including after the request is completed. Native nonblocking synchronous questions share the host-owned inactivity and snooze controls; blocking and optional questions have no inactivity deadline.

Every Member input to a Runtime chat is admitted in Core under its message identity before the
Runtime commits the message or schedules a Run. This includes queued and steered input, question
answers sent as messages, and messages sent by an Agent acting for a Member. Core records the
requesting Member in the same transaction as admission. An Inbox handoff uses its frozen message
identity for admission and for tracking which Run works on a Page in a borrowed chat. An
Automation uses its Owner's standing grant. A new Host continuation names its source Run and
inherits that Run's requester. A queued edit, reorder, or retry of an accepted submission keeps
its existing identity and requester. A Run takes its requesting Member from its exact opening
input, independently of who most recently spoke in the chat. Live responses that resume the existing Run keep that Run's
requester. If skipping a question submits other answers or clears an existing answer, the
resulting answer batch follows the same admission rule.

Sending never waits on the computer. A message the person sends leaves the composer at once,
with its focus kept, and stands where it will live, in the person's own words, until the chat's own
row for the same message appears. That includes a chat whose history is still loading, such as
one just opened after a restart: the message shows below the loading indicator, and earlier
messages appear above it once they load. A message that starts a reply adds a turn with `Thinking` right
away, and that status stays visible while its Agent starts. A steer appears at the end
of the running Turn as an ordinary user bubble with a short fade, even while the opening
message is still waiting for its Turn ID. Its client message identity carries it into the
confirmed transcript. An explicitly queued follow-up appears in the queue above the Composer.
Queued messages appear after 250 ms, measured from submission. Older messages already in the
queue and failed rows appear immediately. Image thumbnails start loading at submission. The
decoded preview stays in place until the saved thumbnail is ready. The controls keep their
appearance and become interactive once the saved row is available. If the queue cannot refresh,
the submitted row stays visible with the load error. A confirmed page can retire it when the
saved row is on another page. A side chat uses its first sent message to choose its title after that Turn appears.
Stop reaches the reply after its send is admitted, even while a
follow-up is still waiting for delivery. Before that, Stop takes the opening message back.

A computer that is too busy to answer delays a message and never refuses it. This computer keeps
each message before anything has to answer for it, then delivers a chat's messages in order,
trying again for as long as only a busy or restarting process stands in the way. After two seconds
the message says `Sending…` with a `Cancel` beside it, in its bubble or its queue row. Cancel takes
the message back into the composer at once when its chat has not received it, even if no process
answers. A chat that received it first removes it from the queue or stops its reply, and a new
chat that already exists stays open with its first reply stopped; the message says `Cancelling…`
until that is known. Taking a waiting message back never lets a later one pass an earlier one.
Every message has one outcome: it reaches its chat once, or it is taken back and never runs. A
message still on its way when Nodex quits or crashes goes out when Nodex opens again; one that was
to steer a reply then waits in the queue. Cancel still works for it, but asks the chat first,
because the chat may have received it before Nodex ended.
A team chat's messages are kept by the computer that hosts it instead: the host waits out a short
stall, and a longer one returns the message.

Only a refusal that waiting cannot change, such as an archived chat or a missing folder, ends a send.
A message that is refused goes back into an empty composer with `Message not sent` and
the reason; when the person has written a newer draft meanwhile, the draft keeps its place and the
message stays where it was shown, marked `Not sent`. A new chat's first message leaves the
composer the same way; sending another stays unavailable, without a spinner, until the chat exists.

Launch returns execution identity without transcript bodies. Controls acquire only
execution metadata and observe control events. Activating a transcript reader opens
one bounded history page and publishes canonical items into the keyed
transcript cache. Text changes notify only the affected item. In paragraph streaming mode,
a buffered paragraph appears when its delivery window ends, even if the Agent pauses.
Scrolling near an unloaded history boundary automatically requests older pages through
the current conversation owner. Requests are serialized and reconsider viewport demand after each page; short or
hidden pages may continue until the gap moves out of reach or history is exhausted.
Older pages preserve resident items and the visible reading anchor, including when a page
adds earlier messages inside an already visible Turn. Page failures expose a retry at that gap while the loaded transcript and Composer remain usable. Missing or
repeated continuation cursors fail the page instead of looping. A transcript reader holds a bounded
window: past 1,000 resident items, the oldest settled history returns to 500, while a Run streams and
while nobody views the chat, under the viewport rules of the
[transcript contract](codex-thread-transcript-behavior.md). Anything the Runtime still reports as live
keeps its place. Released history continues from the first resident item it precedes and reads back in
order as the reader scrolls toward it or chooses **Show earlier work**; a later update to it waits for
that read rather than rejoining the tail. Older history a reader just asked for, including a jump's
target, stays resident for two seconds so they can reach it. Releasing the last transcript reader clears body caches; retained
controls continue observing metadata until their last reader releases. Captured fork ancestry identifies the source of inherited history.

File changes record every file a tool changed, whichever Agent made them: its operation
(create, edit, delete or move), its diff and the line counts measured from the complete diff.
The transcript carries each file's path, operation and counts, so a patch row shows them at once;
expanding the row reads its diffs, as opening a command reads its output, and Review reads the
diffs of the Turns it shows. A diff past the per-item budget is withheld whole; its row keeps the
measured counts and says the change is too large to preview. A failed edit keeps the Agent's error
in place of a diff. A file whose counts were never measured shows no counts rather than `+0 -0`.

Prompt navigation indexes each of the chat's own Runs with bounded previews of its opening
prompt and latest reply, read without loading their history; the index lists the newest 1,000
Runs. Every loaded Turn of the chat's own Runs keeps that Run's identity, including Turns whose
Run records the bounded snapshot omitted. Selecting an unloaded Run loads older pages through its
opening message, then scrolls to it. Rewinding to an earlier message replaces the loaded history
topology, so the index reloads without the withdrawn Runs. Inherited fork history and imported
native history have no Run of this chat; their prompts join the rail as their pages load.

Read-only history loading, retry and child observations use the conversation's
current owner, including for archived chats and provider-spawned subagents. Viewport
pagination uses that same owner and validates its current history boundary; a released
reader cannot publish a late page into a replacement reader. The
Agent kind selects presentation, not the history store. Runtime Thread identities
stay inside the bound Session's Runtime reads; opening their history never requires
a native Thread registration or acquires an execution writer.

Side chats capture the source conversation when opened, including the portion of an
active reply already received. Later source messages, streaming updates and context changes
do not enter that capture. They inherit the source Agent, model options, interaction mode
and working directory, with independent execution and a transcript containing only their
own messages. An exact native fork retains provider context when available; other Agents,
provider changes and unavailable native forks receive the frozen portable Context Handoff.
A source context clear bounds what is captured, and clearing the side chat retires its capture.

Inherited instructions, plans, requests, approvals and tool activity are reference material.
Only new side-chat requests define its task. Exploration is lightweight and non-mutating;
changes require an explicit new request, and side chats do not use subagents.
Side-chat commands retain these constraints. When an Agent's native command path cannot
carry them, Nodex sends the command as an ordinary guarded request.

Selected text appends to the side composer without replacing prose or sending. An explicit
side-chat prompt sends immediately in the captured conversation. Opening and retrying never
starts the source task; retries retain the same child identity and context capture. Side
Sessions stay attached to their source and out of ordinary chat catalogs until promoted.
Closing a tab keeps the side chat and its work.
Quitting and restarting retain its Session, frozen capture, transcript and provider history.
Opening it again reads the existing binding, and a new Turn resumes its persistent provider
thread or uses the captured portable context when native recovery is unavailable.

**Open as chat** detaches an idle side chat and lists it as a chat in its current Project.
It keeps its Session, conversation, transcript and captured context. Its next message starts a
fresh provider conversation with that context and ordinary chat instructions, and it can
delegate work. Further questions and notifications belong to the chat itself. Finish active
and queued replies, pending requests and background or delegated work before opening it as a chat.
Side chats of the promoted chat stay attached to it.

Deleting a side chat deletes its own side chats with it, and deleting its source deletes it;
both follow [Deleting a chat](#deleting-a-chat). Archiving the source keeps it attached. Existing side-chat bindings recover as
attached children after restart. Execution-root restore reconciliation excludes side chats
so it never adopts them as ordinary catalog Sessions. If a binding’s captured Runtime Thread
is missing, the side chat is unavailable; it is never recreated as an empty ordinary chat.

Native remote side chats attached directly to remote Codex conversations remain temporary.
Closing one discards it, with confirmation when it has messages and a saved Don’t ask again
choice. This lifetime does not apply to Agent Runtime side chats.

The first own turn can name a side Session when its request comes from the person,
without generating a title through an Agent or waiting for the reply. Inherited history and
requests still in the queue do not count as sent turns. A nonempty plain-text label replaces
only the default fallback title; an empty opening request, refused sends and later turns
leave it intact. Admission receipts expose the full `sideChatTitle` for the owning tab, while
durable Session metadata retains a prefix within ordinary title limits. A side Session the
person already renamed keeps that name, and its receipt carries no `sideChatTitle`.

Connected local native conversations use the same captured side-chat route while their
history stays passive. Runtime forks retain the selected source Run and prepare
the chosen workspace and environment for the new Session; they do not
resume a connected read-only native conversation or hydrate history to choose a workspace.
Native forks use the source Run's captured native incarnation. If its provider binding
has since changed, the fork carries the bounded source prefix through portable history.
Codex native forks request metadata and live state with `excludeTurns: true`; inherited
conversation context remains in the native fork without returning its history inline.

Started Runtime chats offer Fork from both the sidebar context menu and the header's
Chat actions menu, including Claude Code and OpenCode. Both menus use the same Session
fork command. Fork chat keeps the current directory; a managed worktree labels it
Fork chat in same worktree. Fork chat in new worktree appears only when the local
execution directory has a Git repository. A normal fork does not require Git.
The composer also offers `/fork`. These chat-level actions ask the Runtime for the
latest forkable Run, independently of which transcript page is loaded; the reply's
Fork chat from here action instead retains its explicit historical Run boundary.
The Runtime selects the newest completed, waiting, failed, interrupted or cancelled
Run, skipping active, queued and rolled-back Runs without requiring a file checkpoint.
The Host resolves that source before creating a destination Session and refuses a
chat with no eligible source without leaving an empty destination behind.
Claude forks and native subagent history lookups use the selected Agent instance's
history directory. Restored Profile history takes precedence when present, and
standalone history operations never change the process-wide account environment.
A Claude fork takes its images and documents from the source file straight to the new one, never
through memory, so forking a chat full of screenshots does not hold up the others.

Slash command catalogs contain only actions with working handlers or choices.
Fork, Merge back, Clear context, Side, Compact, Project and other shared Nodex
actions appear across Agents when the conversation supports them. The selected
Agent's section offers its advertised commands that work in chat, including
user-defined commands. A Nodex action stands for every Agent command it shares a
name or alias with, even where the Nodex action is unavailable in that chat, so a
capability is never offered twice. Skills join the catalog under their own heading,
and an Agent command that names an offered skill appears once, as that skill.
Status and MCP use the selected Agent's inspector. Codex-specific controls remain
scoped to their actual capabilities. Side opens a temporary chat with the current
conversation captured as reference context.

A fork can bring its work back into the chat it was forked from with Merge back (`/merge`)
or `merge_session_back`. The fork's newest finished Run is merged: a reply still working in
the fork holds the merge, and the source chat must not be running a reply. Merging starts
nothing and opens the source chat; its next message carries only the fork's local work
through that Run as a context handoff, on whichever Agent that message uses, and the transcript
marks it as a merged fork. Merging again before that message replaces the earlier merge.

Workbench presentation is captured before asynchronous submission work. Main binds
the ticket to the exact engine Thread and stable client message, then attaches it to
the Run only through causal provider evidence. A later foreground Run does not change
an earlier background call's origin. Queued edits replace the origin only after the
accepted edit receipt and a point read proving that its exact Run is still unstarted;
retries retain that edit's origin. Same-Run steering retains the captured Run origin.
Actual native-source or runtime connection retirement releases these bounded anchors.
Workbench tools resolve this origin with the verified engine Thread and Run, independently
of Core's execution lease coordinates. Session-only calls have no Run anchor.

Effect cleanup releases subscriptions and bodies immediately; a render-held lease can
be retained again without reviving old callbacks. Concurrent readers of the same
Session and Thread share one read owner.

The Composer queue is the user's outbox: messages a person sent, or another conversation,
schedule or question answer sent on their behalf. Runtime deliveries addressed to the Agent —
[notices](#notices), background notifications and automatic continuations — never appear in the
queue, its previews or counts, and do not make a conversation read as queued. They run ahead of or
among queued messages in delivery order and appear in the transcript where the Agent received
them. Nobody can edit, remove, reorder or steer them; Stop keeps pending notices from continuing
the conversation.

Queue observation reads at most 25 user-message metadata rows per page with canonical Run and
message identities. An open queue hydrates bounded previews only for its visible page; editing
explicitly reads that message. Collapsed queues and controls do not load prompts. A held queue
remains paused until an explicit queue command resumes it. Sending a queued message while the
chat is idle resumes the queue from that message; the others follow in their order.

The initial window admits at most five user Turns and 500 distinct items. Its complete
public envelope, including metadata, stays within 1 MiB. Root windows retain visible
entities and a bounded set of live control dependencies; an admitted Run never implies
reading all of its tasks. Task prompts, results, workflow bodies and delivery records
stay out of public metadata snapshots and events. Child history and explicit item
details provide those bodies. Long text appears as a bounded preview with a truncation
marker; full copy and export use explicit full-item reads. A control envelope that
cannot fit fails explicitly rather than exceeding the transport budget. History keeps at most
256 KiB of one command's output: its start and its end, with a marker where the middle was cut.
A window open long enough to fall behind the retained event tail reloads its conversation.

A transcript reader observes with transcript delivery, so streamed text crosses each process
boundary once. While an item is live, each new version reaches it as a patch against the version
the same subscription last delivered: the fields that changed, the fields that were removed, and
text appended at an exact UTF-16 offset. Text that is rewritten rather than extended arrives
whole. A patch that does not fit the reader's copy makes it reload from a snapshot. Assistant
message records repeat their items' text and are not delivered to transcript readers. Other
observers receive whole events. A provider republishes an item's execution node with each
streamed flush; the Runtime records a node only when it changes, so an unchanged node is
never stored, projected or delivered.

Opening a conversation through the Host proves its Session binding and its Thread's lineage once,
with the snapshot read; the window's observation and queue read that follow within five seconds
reuse that proof. An Agent caller always proves its access. A personal-Space window reads chats and
observes their transcripts over its own reader, straight from the Runtime: its chat lists already
name each chat's Thread and Project, and a chat whose Thread the Runtime cannot serve as it is, or
whose Project the window does not know, reads and observes through the Host instead. Choosing a chat
never waits on a busy Runtime when the window already holds it:

- A window keeps the ten conversations it most recently showed current for ten minutes after it
  leaves them; after that, or when an eleventh is left, the oldest releases its transcript and
  observation.
- It keeps every chat whose Agent is working current, up to 32, those waiting on the person first,
  whether anyone looks at it or not. A chat that stops working stays as one just left, so the chat
  that has just finished is already current.
- It stores the latest snapshot it read of each chat it shows, up to 400 chats, the least recently
  shown leaving first, and one fresh snapshot after each of its Runs settles. Opening a chat it
  does not hold shows that stored copy at once and observes from the copy's sequence, which brings
  it up to date in one step. The Runtime sends the latest version of each changed item together
  when the gap contains only ordinary output and fits within 128 events and 1 MiB. A larger gap,
  a change of state such as a Run ending or a question arriving, or an invalid cursor brings one
  current snapshot instead. Only events after that update stream live. Copies belong to the
  window's personal Space. Team Space chats are not stored.
- It stores nothing of a chat that has nothing to show yet, which would look like one nobody has
  written in. While the Runtime has yet to go on from a copy, the newest messages may be missing;
  after three seconds the composer says that Nodex is checking for new ones. Messages can be sent
  meanwhile.

Reads for a chat nobody is looking at wait behind those someone is. A transcript that must still be
read shows its loading indicator only after 400 ms.

Agent Session and Task reads share one independent metadata-only timeline window and canonical
text or JSON slices, rather than the renderer's bounded initial window. Each content slice
carries its exact source identity, offset, total length and content version; item changes
invalidate a continuation. Message extraction is shared with delegated-task history. Latest
reply and activity queries use the same indexed visibility rules without loading whole Runs.
The Runtime also owns a rebuildable root-conversation catalog with message recency and a
bounded first-user prompt preview, and a rebuildable full-message search index. The index
keeps each message and command as its own entry, so a change re-indexes only the entries it
touched and a long chat costs no more to keep current than a short one; a chat with changes
still being indexed is reported as partial coverage. They are
queried through bounded owner windows; Core stores
Session membership and placement, without retaining a second copy of Runtime conversation facts.
File-backed WAL databases route read-only queries and complete read transactions through
a scoped SQLite worker connection. Existing write transactions retain their writer;
in-memory databases and unavailable readers use the writer path. Reader failure cannot
silently move an in-progress transaction to a replacement connection.

Compaction admits one durable maintenance Run per request; compaction items recorded in
that Run are manual, and every other compaction is automatic. Editing is offered only
on sent user messages whose immediately preceding visible conversation Run has a recorded
root checkpoint and a Provider Turn; the first local Run targets the conversation start.
Cancelled queue or delivery records that never entered the conversation do not count as
predecessors. Failed Runs do not record checkpoints, so the message immediately after a
failed Run cannot be edited. A rewind never reaches further back to an older recorded
point. Editing a sent user message is one operation: it prepares the replacement, which
compiles it and persists its images, then admits a conversation rewind to just before that
message's Run and waits for that exact Run to become rolled back before dispatching the
replacement; every later Run leaves the conversation with it. The replacement carries exactly
the images the edit names, reading only those from the original message, and keeps its app
context. Because preparation comes first, a message the Agent cannot accept or an image that
cannot be read discards nothing. Document Agent config is resolved during this preflight so
image admission uses the effective model before history changes. Queued or active
work and native background tasks block editing.
Only Providers that explicitly advertise native rollback to an earlier Turn offer
editing, including Codex, Claude and both native OpenCode versions. Resetting an ACP
session alone does not grant historical message editing. The capability belongs to
the Agent whose conversation is being rewound; the replacement message can select
another Agent.
Conversation rewind leaves workspace files intact and can proceed without a Git file
checkpoint. Its boundary belongs to the whole chat, including Runs from other Agents.
The active Agent retains its own native history only through that boundary; any remaining
retained context is delivered before the replacement message. Other native conversations
that have seen discarded Runs, directly or through a context handoff, are permanently
retired. Selecting those Agents again creates a conversation from retained history.
A fresh conversation in a fork also inherits the source history captured at every fork
boundary, even when no local Run survives. Messages withdrawn before the fork stay out;
withdrawing source messages after the fork does not remove that captured context. The
visible timeline and Agent context use the same captured history. Delivery and history
budgets apply to the combined conversation.
A failed rewind leaves the chat history intact; retrying or restarting never revives a
retired conversation or removes additional retained messages. Context delivery proofs for
rewound Runs leave with them, so retained context is delivered again when needed.
Repeated commands retain their original Run and message identity; reusing an identity
for another target fails.
Active proposed plans can be implemented in another Project. Recording a created
Session also works across Projects; the source plan, parent Run and target Session
retain their exact product identities and content owners.

Message delivery intent resolves inside the serialized command writer, after its
durable receipt lookup. An accepted steer or restart therefore replays after the
Run completes. Application messages bind their original request fingerprint before
dispatch. An authorized retry recovers the original message, Run and delivery before
checking current execution holds or reading model settings and attachment sources.
The identity is bound to the original arguments. Run status is read from that exact Run.
A steer first targets the reply the person saw when they submitted it. If its opening
message is still starting, the steer waits up to 30 seconds from submission for that
reply's Turn. At expiry, Nodex uses the binding it can see once it acquires the chat's
dispatch lock. Under contention this can include a binding that arrived just after the deadline.
If the target has ended when delivery is attempted, including when the Agent reports that
it already ended, the steer joins a running reply with a live Agent Turn. This can be a
message the person queued earlier that is already running when the steer is admitted.
If no reply is live, the steer starts a fresh Turn ahead of ordinary queued messages.
The bubble moves to the delivered Turn with its original client message identity.
A failed opening or Stop settles a steer still waiting to be dispatched as Not sent.
A steer already dispatched before Stop remains pending until the provider result arrives.
Pause also settles steers waiting to be dispatched as Not sent, and steers awaiting the
Agent's receipt stay unconfirmed as the chat detaches. Confirmed delivery takes precedence
over an unconfirmed receipt. Not sent messages are excluded from provider handoff context.
Queue holds and execution pauses still apply to the work they cover.
Send Now on an idle chat starts the selected queued message.
Drafts that need their own Turn offer Queue up front, including standalone compaction, sign-out
and goal commands, image edits, app context, Agent configuration, an interaction mode change and
drafts a provider cannot steer. Pausing or clearing a Codex goal takes effect immediately,
even in an idle chat. The current Turn finishes normally. If the Run is waiting for another
goal Turn, it ends. Neither action sends a message or starts a Turn.
Explicit restart and promotion of a queued message into a steer require content that can
join the active Turn. Codex can retry a corrected provider ID when it still identifies the same
Run and attempt. A draft's first message retains its prepared model, mode, context and
owned attachment bytes before Core binds the Session; execution still starts only after
Core admission. An interrupted launch resumes that retained intent under the current
caller's permission ceiling. Receipt queries never create a missing Thread from defaults,
and acceptance atomically releases the duplicate pending message context.
Ordinary intake reads addressed control heads and input identities;
historical prompts and tool bodies stay out of planning. Provider handoff, captured
ancestry and queue promotion select the required control identities before reading
history. Portable history admits intact items within its database read and delivery
budgets, prioritizing the latest request, partial answer and original constraints.
Oversized items remain available through explicit history reads. Coverage records the
complete source range and exact omitted count; omitted item IDs appear only when
the list is complete and bounded. Native context estimates and delivery proofs use
stored scalars rather than loading the old transcript.
An existing user-input item resolves through its message identity and follows
that message into its queued Run, including when a Provider assigned the item ID.

Images are materialized from explicit attachments, then persisted by the runtime under
the admitted Thread and message before dispatch. Inline media transfers through temporary
Host-owned files scoped to each send; completion, failure and interruption release those
sources. Retained draft intent references independent Runtime-owned copies. The existing
image and message byte limits apply. Image URLs resolve on demand from that
exact visible item and attachment identity. Each user message owns its attachments in the
transcript, including steering, queue promotion and image-only input. Collapsing Agent
activity keeps those complete messages visible, and reopening history preserves their
image previews. Forked history resolves through its captured source Run prefix; later source
items are excluded. Resolution returns only the owned path, and conversation metadata never
hydrates image bytes. When an Agent reads a picture file, views a picture or generates one,
that picture becomes the step's own attachment as the step completes, so every Device shows
what the Agent saw or made from the transcript rather than from the file's path. A step whose
file is already gone names the picture as unavailable instead. Workspace creation and
environment setup use the same scoped filesystem owner as other native capabilities. The workspace
is retained when remote creation may have committed without acknowledgement, and its
managed-worktree ownership is attached only after the durable execution is verified.

## Model choices

Effort and speed are written under each model's own option names: Codex reasoning effort
and service tier, Claude effort with its thinking, speed, Ultracode and context choices, an
ACP Agent's thought level such as Antigravity's Thinking Level, and OpenCode's variant.
Every model choice uses one menu: the models, then effort as one track of the model's
advertised levels on every Agent, with Fast and Ultracode as icon toggles beside it whose tooltips say
what each does. Levels read alike on every Agent, except that Codex calls its lowest Light.
An Agent's other options, such as OpenCode's Agent, follow the track as rows of their own.
A Claude model that can turn thinking off shows Off below its lowest level, and an effort
the user never chose rests on the model default, marked Default. The model button shows the
Fast and Ultracode icons while they are on, and `/fast` and `/ultracode` toggle them from the
composer. A Codex model that offers Persistent shows it past the track as its own endpoint, a
loop: Codex then keeps the Turn working until the task is done. Choosing it joins the track and
the endpoint into one purple pill that notes the faster usage; choosing it again returns to the
level it was entered from, else the highest one, and any level on the track leaves it too. Ultra
and Persistent take the costly color on the model button. Moving to a model without Persistent
keeps that model's highest level.

An API key connection asks its endpoint which effort levels a model takes when nothing lists
them: for a custom endpoint on Codex that omits effort metadata, and for every connection on
Claude Code, because no Messages endpoint describes them. Nodex checks the endpoint's model group
and, when necessary, sends short synthetic requests in the background, in the API and shape the
connection's Agent uses, starting with an invalid level. When the endpoint refuses that level but
answers the same request without one, the model offers the levels the endpoint then accepts. The
wording of a refusal decides nothing. An endpoint that accepts the invalid level checks nothing,
so the model offers the Agent's standard levels with a note that some may have no effect: a model
may still follow them, and many think only when asked. The connection stores results by model.
Refreshing its catalog repeats discovery, and a model left without levels is asked again when
Nodex starts or the connection changes.

Codex API key connections start at Provider default and can return to it to omit effort; so does
a model during discovery, or when the endpoint takes no level. Their discovered values appear in a
list, while a model's advertised ordered levels use the track. Claude Code always sends an effort,
so its connections offer only Claude Code's own levels, on the track, and start at High or the
nearest level the endpoint takes. Levels the endpoint never checked appear in a list with their
note. These models show no Off: Claude Code turns thinking off for a model it does not know only
by leaving it out of the request, and the model may think anyway.
The gateway decides which requests it accepts and how it maps each level. The composer shows
the next message’s choice. Hovering over a Run’s opening message shows its recorded model,
followed by the explicit effort when present.

Effort and mode choices appear immediately and stay interactive while a change is pending.
Consecutive choices apply in order, including a return to the previous choice while an earlier
change finishes.

Ultracode is Claude Code's workflow orchestration for the session. It runs at the chosen
effort, is offered only for models that support it, and never applies to titles or other
generated text. When dynamic workflows are off for the Claude account, the toggle stays
visible but disabled with that reason and no request is sent; if Claude Code still runs a
chat without Ultracode, the chat says so.

A workflow member has a read-only conversation that updates while it runs. It shows the
member's prompt, thinking, tool calls and their results, and assistant replies. Retries
continue in the same conversation. Calls with no recorded result are interrupted when the
member stops, and the conversation labels the progress excerpt as a partial answer when
Claude Code hasn't recorded a final reply.

A Claude chat changes model, effort, Fast and Ultracode on its running Claude Code process
before the next message, so background agents, shells and workflows keep running. An
unconfirmed change prevents that message from being sent. Before every new turn,
Nodex checks the model Claude Code actually applied and reapplies the selected model if a
resume or native switch changed it. If Claude Code still reports a different model, the
chat says which model it selected and stops the send. If a reply uses another model
after the send, the chat records the model Claude Code reported on that reply. Turning
thinking on or off starts a new process, which waits until background work ends or
the user stops it.

Message text reaches Claude unchanged. Claude chats highlight the words Claude Code reacts to
in a message, `ultrathink` and `ultracode`, and explain on hover what each does for that turn.

A model,
effort and speed change from the composer is one choice, so concurrent choices never
overwrite each other, and options a newly chosen model does not offer fall back to its
defaults. Goal mode is not offered for Runtime chats.

New chat remembers its own model. A new chat starts on the last choice made in the composer
of any unstarted chat, on any Agent, with that choice's effort and other options, in every
Project and window and across restart. Each Space remembers its own: a team Space's hosts offer
their own Agents and models, so a choice made in one of its windows is remembered for that
Space and Member only, and the personal Space keeps the choice it had. A choice made in a
started chat stays with that chat.
An unstarted chat keeps what was chosen in it, whatever is chosen elsewhere later. Native
Codex's speed always comes from the global Fast preference, which only Settings and an
unstarted chat's choice change.

Only another choice replaces the memory. Until the Agent catalog answers, the composer shows
the remembered choice as it is. A remembered model switched off in Settings → Agents stays
selected and the composer says so. Otherwise, if its Agent no longer offers the model, the
chat starts on that Agent's default model; if the Agent cannot take messages, it starts on
Codex's default and then another available Agent's. Later new chats return to the remembered
choice once it can run again. With no memory, a new chat starts on Codex's default.

Each Thread retains its own speed, including a pending choice for its next message,
when another chat changes speed or starts concurrently. Returning to a chat restores
that choice across windows and restart. An explicit Standard tier takes precedence
over saved preferences and native model defaults; only an unspecified tier inherits.

Page and Scheduled actions that start a chat use its saved draft Agent, model, options
and interaction mode, scoped to that Session and Project. Without a draft choice they
start the way a new chat does, except that a remembered Nodex credit model never starts a
chat no composer shows; those fall back without spending credit.
An explicitly chosen unavailable Agent or model fails with a request to choose again;
it never silently redirects the message to another Agent.

Image input follows the selected model's reported input modalities. Native model
catalogs and ACP's negotiated prompt capability supply that knowledge. Missing
knowledge remains unknown, distinct from an explicit text-only model; neither admits
image input. The composer explains the difference when an image is added or sent,
and a refreshed catalog or a later handshake can enable or withdraw support without
losing model options. A pending model change checks the model that will receive the
next message. Text messages remain available while image capability is unknown.
Explicit Runtime controls override native presentation defaults.

Queue editing checks the queued Run's captured model rather than a later composer
choice. Its bounded control read includes that exact Run's metadata without loading
conversation bodies. The Host resolves document Agent config before checking image
support, so a document's model override is validated against the model that will
receive it. Launches, follow-ups and queue edits pass this check before image
materialization or message admission, including programmatic Page submissions.

In a started chat, the composer's choice applies from the next message the person sends
from it: sending, steering, queueing or editing the last message carries the choice with
that message, and the Run it starts uses it. Choosing alone changes nothing in the chat,
so a running reply is never interrupted by a choice. Once a Run has applied the choice the
chat's own selection shows again. Until then the choice stays with the chat's composer,
like its prompt draft, across windows and restart; an unstarted chat's Agent, mode and
[system prompt](agent-instructions-behavior.md#system-prompts) persist the same way until it
starts. Choosing another Agent's model starts from the
options last chosen for that model, so a round trip between Agents keeps each model's
effort and speed.

Antigravity lists models offered by the selected account. The session default resolves to an
available model, and each model shows the thinking levels it has reported. Changing Agents
and returning restores the model's saved options. See [Antigravity chats](antigravity-agent-behavior.md#chats).

Saved composer choices carry the runtime driver and instance ID alongside their model
and options. The instance ID is the catalog coordinate even if another Agent advertises
the same model ID.

### Agent readiness and failures around the composer

The composer's text field never carries status or error text. The attached notice states the most
specific standing condition, from worktree preparation or chat connection through loading Agents
and the readiness of the selected Agent. It leaves when the condition clears.

The composer, model picker, first-run rows and Settings summaries share an Agent readiness
model. It reads the Agent's checked account and model state alongside the installer that supplies
its executable. An Agent can be checking, installing, missing, turned off, too old, signed out,
unable to reach an account, unresponsive, waiting for a usable model or unable to start. When
the Agent supplies a useful explanation, the notice can show it below the diagnosis.
Each problem offers at most one next step for that surface, such as `Sign in`, `Check again`,
`Settings` or `Try again`. The Agent's definition determines where setup and sign-in happen.

Only the Agent a chat runs on, or one the person chose, raises a standing readiness notice.
A new chat without a choice asks the person to connect an Agent when nothing can run. The picker
keeps setup available for turned-on Agents as rows that end its model list and scroll with it, so
they take no room from the models; a search that names an Agent finds its setup even when no model
matches. The picker also describes the install state of any models those Agents already offered. A Component in progress can hold a selected send while leaving the choice in
place. An unchecked sign-in alone leaves sending available.

A started chat always shows its composer; only a request that needs an answer takes its
place. What keeps the chat itself from taking a message holds sending instead: the draft
stays editable, the send action is unavailable, and sending anyway says `Message not sent`
with the reason. The same notice names the condition and its fix, before any other notice:

- a cleaned-up worktree: `Worktree cleaned up` with `Restore worktree` and `Work locally`,
  which asks first because the worktree's saved changes stay in its snapshot;
- a working directory that no longer exists: `Working directory missing`. `Work locally`
  is available when the Project has another local folder and the missing directory is the
  chat’s managed checkout or its working directory outside a managed worktree;
- a chat moving to its Project folder: `Moving to the Project folder…`, until the move settles;
- a worktree Nodex could not inspect: `Couldn’t check worktree status` with `Retry`;
- a chat another app is writing to: `This chat is open in another app` with `Retry`;
- a chat that could not connect: `Couldn’t connect to this chat` with the reason and `Retry`.

Reconnecting does not hold sending: a message sent while the chat reconnects leaves the
composer as usual and goes once the chat connects, or comes back with the reason if the
connection fails. After three seconds the composer says `Reconnecting to this chat…`.
When the chat's own Agent is still installing, its install notice, such as
`Installing Codex… 76%`, takes that place and holds sending, because the install is what the
chat waits for; a failed or contested connection still comes first. A failed
connection is tried again each time the chat is shown and when the app reconnects, never in
a loop while the chat stays open. An empty transcript that already says the chat could not
be restored carries the failure and its `Retry` itself.

A one-off failure is a toast that says what failed with the reason underneath: a message
that did not go out keeps its draft and says `Message not sent`, and attachment, draft,
stop, resume, header, transcript, branch and Git actions name their own failure. A Run that
fails after it started is part of the transcript instead. A Run that could not send its
message because the working directory was missing waits for that directory to be fixed.
When the chat works locally or its working directory becomes available again, Nodex retries
the same Run and message if the Run is still the latest and the chat is available to run.
This also applies when the directory reappears outside Nodex and the chat next checks its
availability.

### Context window

The Composer ring shows the active Agent's current native conversation occupancy,
separate from billed tokens accumulated across requests or subagents. Codex, Claude
Code and OpenCode report the latest root execution measurement; ACP Agents can report
conversation usage directly through `usage_update`; completion token totals do not
replace that reading. Cached input counts toward occupancy. Compaction can
lower the reading, and finishing a Turn preserves its last measurement.

Measuring never holds up a reply. Where an Agent has to be asked, the question runs beside the
reply, one at a time and for its newest usage, so an Agent too busy to answer delays only the
ring. A Turn that the Agent ends waits a few seconds for a question still open, so its last
measurement is kept; one that is cut short does not.

For Claude Code, the ring's capacity is the window the conversation compacts at, as Claude
Code reports it with each measurement, not the model's full capacity. By default that is
400K tokens on models with a 1M window, and it can differ between conversations or change
during one: an auto-compact size the person set applies, and a conversation resumed past
400K keeps the full window until it compacts. The model's capacity stands in only when
Claude Code does not report a window.

Only a measurement tied to that native conversation and its root execution can supply
the ring. Switching Agents selects the other conversation's reading; clearing context
or replacing a native conversation cannot revive the old reading. A model change uses
the window established for the new execution, not the previous model's capacity.
Usage restores on reopening even when its Turn is outside the loaded transcript window.

A known count without a reported capacity shows tokens without a percentage. Missing
usage is shown as unavailable, never as zero or 100% remaining. A measured zero remains
valid. Context observations travel with bounded control metadata and live events;
reading or updating the ring does not hydrate transcript bodies.

From 80% of the capacity the ring shows its percentage beside it. Below that the ring alone is
enough, so the Composer carries no other number about usage.

### Chat and Turn usage

Hovering or choosing the ring, or running `/status`, opens one card about the chat in three parts:
where its Agents' time went, what they used and, next to the ring, what its context holds. Hovering
a finished Turn's [`Worked for` row](codex-thread-transcript-behavior.md#collapse-and-search) opens
the same card for that Turn without the context, which belongs to the whole chat.

Every part adds up to the total above it. What nothing accounts for is named rather than spread
over the other parts, and an Agent that does not report something leaves it out; no number is an
estimate unless it says so. The card stays short: a bar and one line of names under it, with what a
number rests on told on hover.

- **Time** counts each moment of the working time once, for the first of these that applies:
  waiting for the person, the model, tools, subagents. Starting up and retrying are `Other`. An
  Agent that does not tell when its model works has one part, `Model and other`, for what its tools
  and waiting leave. Times are whole seconds, and whole minutes once the total reaches an hour. The
  request count beside the heading is the chat's own Agent's.
- **Usage** is every token the chat's models processed: new input, which includes what was written
  to a cache, input read from the cache, and output, which includes reasoning. Subagents' work
  counts, at any depth, and hovering the total tells its share. The cost always reads
  `at API prices`, as [usage history](usage-history-behavior.md) labels it: it never claims anyone
  spent it. A model without a known price makes the cost a lower bound, shown with `≥`.
  - The cache hit rate beside the input read from the cache is that input's share of all input.
    Cached input costs a fraction of new input, so the rate shows tenths of a percent and is never
    rounded up to a full hit.
  - **Speed** follows the [usage history's rule](usage-history-behavior.md#what-is-counted): output
    tokens over the time from a reply's first output to its last. It covers the chat's own Agent,
    with every model and service tier it used together, and not its subagents. Hovering it tells how
    long replies take to begin. Without a reply long enough to time, there is no speed.
- **Context** divides what is in use into the system prompt, tool definitions, instruction files,
  skill and subagent descriptions, and the conversation. Only Claude Code tells how much each fixed
  part takes, so other Agents show the total alone. The conversation is the measured total less
  those parts. From 80% the card says whether the Agent compacts by itself and offers
  `Compact now`.

Work that happened stays counted: undoing a Turn does not lower the numbers. A fork starts at zero,
because the work before it belongs to the chat it came from, and a side chat counts for itself.
When an Agent reports less than it used, such as in a Turn cut short, the total is shown with `≥`. A
Turn recorded before Nodex kept requests uses the Agent's own total for the Turn and has no request
count.

Codex, Claude Code and OpenCode report each model request. The Runtime records what one processed,
when it was sent, when its output began and when it ended, apart from the conversation's history:
nothing in a chat depends on these measurements, and failing to store one never costs the reply it
measures. Codex and OpenCode report a response only after its tools have finished, so its end is
the last thing the model said or asked for. Claude Code bills some requests it never shows, such as
a summary or a subagent's last reply; the difference between its own totals and the requests seen
is recorded as the rest of that Turn. ACP Agents report totals at most.

Numbers are read when a card opens, and again every few seconds while it stays open on a working
chat. Nothing is computed in the background.

### Goals

Codex and Claude Code can keep working toward a goal on their own, whether the person sets it
with `/goal` or the Agent sets one when asked to. While a chat's goal is not yet achieved, a
row above the Composer shows its status (Pursuing goal, Paused goal, Goal blocked, Goal usage
limited or Goal limited), its objective, and the progress the Agent reports: Codex reports the
time spent, which keeps counting only while a Run works on the goal, or the tokens used
against a budget; Claude Code reports how many checks found the goal unmet, and expanding the
row shows the latest reason. Nothing the Agent does not report is estimated. The row follows
the Agent carrying the chat, so changing Agent shows that Agent's goal, if any. It disappears
once the goal is achieved, and the reply that achieved a Codex goal says Goal achieved with
the time it took. The goal restores on reopening and after restart, like the rest of the
chat's control metadata.

Whoever may stop the chat may pause, resume or clear a Codex goal from the row. Pause and
clear reach Codex at once, even while it works toward the goal: the current step finishes and
no further goal turn starts. Resume sends `/goal resume` as the chat's next message, which runs
as its own Turn after any reply in progress. A Claude Code goal can be cleared, which sends
`/goal clear`; Claude Code has no pause, so the row never offers one.

### Changing Agent in a chat

The model menu of a started chat lists every configured Agent. Choosing another Agent's
model continues the same chat, Session and transcript on that Agent from the next message.
The chat keeps one history: each Agent keeps its own native conversation, and the next Run
on a new Agent receives a context handoff of the chat's earlier Runs. Returning to an Agent
that already holds a native conversation resumes it and hands over only the Runs it missed.
Codex receives the handoff as earlier conversation history; other Agents receive it with
the message. The handoff uses the same bounded portable history as forks: it prioritizes the
latest request and reply and the opening request, never replays foreign tool calls,
reasoning or attachments, and tells the Agent how to read omitted history with `task_read`.
A finished, failed or stopped chat can change Agent the same way. Sending while a reply
runs follows the usual delivery: a queued message waits with its own choice, while
steering stops the running reply and continues that Run on the chosen Agent with the
conversation so far. Queued messages keep the Agent they were queued with.
Moving to another Agent releases the previous Agent's session for the chat, unless background
work is still running in it; once that work finishes and the chat still uses another Agent,
that session is released as well. Each Agent's session keeps its own connection to Nodex's
tools throughout, and returning to an Agent resumes its native conversation whether or not its
session was released.

Another Agent stays listed but cannot be chosen when the chat cannot hand over: while a
reply is starting before its Agent session exists, when the chat's Agent session cannot
hand off, or when a started chat has no native conversation to hand over. A chat with its own
[system prompt](agent-instructions-behavior.md#system-prompts) moves only to Agents that can use
it. A model change
within an Agent that keeps one model per chat is refused the same way. The disabled
choice explains why. The Session interface applies the same rule to every message that
changes Agent, including an Agent's `send_message_to_session`, and refuses it with the same
reason. The transcript marks each handoff above the Turn that continued it
with the Agents it moved from and to, each as its mark and model. Its description says what
it carried — the conversation so far, only the turns that Agent missed, or a merged fork's
work — and a failed handoff says the Agent may lack the earlier conversation. An unavailable chosen
Agent fails the message explicitly; the chat never falls back to another Agent.

### Missing native conversations

A chat's transcript belongs to Nodex; each Agent's native conversation is its own working
memory. When the chat's Agent no longer has that native conversation, for example because
its history was removed from the Agent's home, the next message starts a fresh native
conversation on the same Agent and hands it the chat's earlier Runs with the same portable
context handoff as changing Agent. Codex and Claude Code behave alike. Only a confirmed
absence starts over: a native history Nodex cannot read is resumed as usual. A Profile
clone detaches every copied chat from its source's native conversations, so each copied
chat continues this way on its first message.

### Clearing context

A started chat can clear its context with Clear context in the header's Chat actions menu or
`/clear`, which replaces any Agent's own `/clear`. The next message starts a fresh native
conversation on whichever Agent it chooses and carries nothing from before the clear: no context
handoff, fork ancestry or imported history. The Session keeps its title, Project, working directory,
panels, Linked Pages and transcript, which shows Context cleared after the Run it followed. Clearing
needs no handoff, so any configured Agent can take the next message.

Clearing waits until no reply, queued message, background task or subagent can still add to the
conversation, and a chat with no finished Run has nothing to clear. Clearing an already clear
context changes nothing, and a merge waiting for the next message is dropped. Rewinding an earlier
message removes the clear with the Runs it followed, so the replacement continues with the retained
context; rewinding a message after the clear keeps it. Forks and merges carry the conversation as it
stood at their source Run, so a fork from before the clear keeps the earlier context.

## Delegated work in the conversation

Wherever a conversation shows another Agent's work, Nodex identifies that Agent the same way.
Its mark stands for the harness that runs it — Claude Code, Codex, OpenCode, Antigravity or an ACP Agent —
not for the model's maker, so an OpenCode Agent running a GPT model carries the OpenCode mark. An
[API key connection](agent-backend-behavior.md#api-keys) shows its provider's logo or its own icon.
Rows, references and dividers show the mark beside the model, such as GPT-6.1 Sol; cards
and tooltips spell the configured Agent's name too, and assistive text always does. A
conversation's own header adds the effort it was given. A model already named after its Agent
stands alone. Names load with the Agents' catalogs and update in
place; before then a harness reads as itself.

Another conversation is named by its Agent's mark and its current title, as the sidebar
titles it, or by a subagent's own name. Names resolve live, so a renamed chat or one handed to
another Agent reads as it is now. A reference opens the conversation where it lives: a chat in
its own Session, a subagent in the Subagents tab beside its parent. Hovering or focusing it
shows the full Agent identity, and says when the conversation is archived, is a subagent, or
runs on an SSH execution host. An archived conversation stays named but no longer opens; one
Nodex cannot find, because it was deleted or never existed here, reads as another agent.

Product surfaces call delegated children subagents. Consecutive subagent items in the same
parent Run form a compact activity row: stable avatars, readable names and current status. A
workflow run, described below, always stands as its own row.
Messages and other raw items break groups, including hidden items; a group retains its first
anchor and first-seen task order when metadata changes. A task appears once within its group.
Up to three names appear; larger groups show the first two and an overflow count, with at
most four avatars. Long names truncate, with their full wording available in details. The
overflow opens the Subagents overview.

The Subagents overview draws the conversation's work tree as a map or as a list. A control
at the top of the overview switches between them. The choice belongs to the person, applies to
every chat and window, and starts as the map. Until the conversation has a subagent the
overview says so in words and offers no choice.
**Aerial view**, next to the switch, steps back from this chat's tree to every chat's: it opens
[Aerial view](aerial-view-behavior.md) beside the conversation, showing the chat's Project.

Beside that control, **Let subagents delegate** shows whether this conversation's subagents may
delegate or start chats, from the first delegation on. It follows Settings → Agents and reads
`This chat` only while the conversation answers differently; the order of who decides is in
[Agent permissions](agent-permissions-behavior.md#subagents-that-delegate). A choice made in another
window reaches an open overview without reopening it.

The map shows who leads and who runs what. The lead's card names its Agent as the lead, then
the chat's title, its model and effort, and how many subagents have reported back. Each
subagent's card names its Agent, its own name beside its avatar, its model and effort and its
status, with its line changes when its execution owner reports them. A card opens its subagent
as its list row does. Both offer Stop while the subagent is live, its Agent can end it alone
and the reader may stop its Run. When the Agent can only stop its subagents together, use Stop
in the chat.
A subagent that delegated work has its own subagents beneath it, stepped in, on a line that runs
down from its card.

An edge takes the color of the harness the work went to: Claude Code, Codex, OpenCode and
Antigravity each have their own, and other Agents share a neutral one. A line that several subagents branch from
stays neutral and takes a harness's color where it turns into a card. How it is drawn says how the work stands.
Dashes travel from the delegator while the subagent works and hold still while it waits for an
answer or approval. The line turns solid when a result comes back, and a dot returns along it at
that moment. An Antigravity batch that went idle is back the same way, and its card reads Idle,
because the batch reports only its own state. Work that failed, was stopped or was cancelled leaves a faint dashed neutral line.
With reduced motion nothing travels.

The overview lists, counts and draws subagents, not their turns. A follow-up that starts a
Run in a subagent's conversation is carried by a task of its own, yet the subagent still
appears once: under Active while any of its turns runs or waits to run, under Done
otherwise. It presents its current turn — the one it is executing, else the next one queued
to run, else the one that settled last. A follow-up held because a person stopped the
subagent's own chat waits for them and does not count as running. Status, elapsed time, attention and Stop come from that
turn; the name, avatar and place on the map come from its first delegation. The lead counts
each subagent once in how many have reported back. In the parent's transcript every turn
keeps its own card, status and result.

Cards keep the order their subagents were delegated in, so a card holds its place as its
status changes and as later turns start. Up to six subagents each keep a full card; beyond that, settled ones fold to
one line. The map draws the subagents the overview has loaded, and one control above the first
card brings in the rest. In a wide tab the lead sits beside its subagents and its edges fan out
to them; in a narrow tab the lead sits above them and they branch from one line.

Names, avatars and overview entries share the same subagent identity, whichever of its turns
is current. The chat's Subagents summary and the Composer's agent mentions list each subagent
once as well. Provider-supplied names
and user titles retain their wording; a Codex-native agent path supplies a readable final
segment while the full path stays in details. Names never change merely because a task's
status changes. The row reports running, retrying, waiting, stopping, stopped, cancelled,
failed or done, with a compact count summary when states differ. Retrying means the task
is recovering from a transient Agent failure; its details name the cause and the next
attempt. Failure and stopping remain visible
without hover and are not presented as successful completion.

Hovering or focusing a task reveals its full name, current status, available task description
or progress, the Agent that runs it with its model, and original agent path. The floating surface can be
entered and dismissed without moving the transcript. Clicking an openable name goes directly
to its child conversation. Tasks without a child conversation remain inspectable without
offering a false navigation action. Openable tasks keep complete descriptions in their child
conversation; tasks without one retain their complete descriptions in the details surface.

Presentation updates in place from the task's own item and metadata events; neither grouping
nor hover reads child history. A Claude Code subagent working in the background reports its start,
its work and its end as they happen, also after the chat's own reply has ended, so its card never
waits for the chat to reply again. A subagent that another subagent started appears at once, because
Claude Code tells only the subagent that started it. When Claude Code resumes a finished subagent on
its own, an automatic Run of the chat takes it up; that Run ends with Claude's reply, or after two
minutes without one while the subagent keeps reporting. A Codex or OpenCode subagent that is given
more work goes on in its own row and conversation, also after Nodex was restarted, and what it
starts itself is listed in its conversation.
The task's details offer Stop when the Agent can end the subagent alone and the reader may stop
its Run. The row shows Stopping immediately and keeps that state until the subagent reports how
it ended. A provider-native subagent is stopped through its owning parent Run. If it is no
longer at work, Stop settles it at once with its real outcome and output where the Agent's
session still knows them, and as stopped otherwise, together with everything it had started.
The reply that started it goes on. A Codex reply can wait for a subagent and Codex does not say
that one was stopped, so Nodex tells the reply while it is still under way. OpenCode 2 can end one
subagent alone since 2.6.6. Before that, a command the subagent left running could wake it again.
Stopping an application-owned subagent interrupts its executing turn, cancels its queued
follow-ups and stops the work it delegated. Those turns send no result or wake to their
delegator. Already-settled turns keep their results. Stop from inside the subagent's own chat
holds its queued follow-ups for the person to resume. Held follow-ups count as work again
when the queue resumes.

A Claude Code workflow, the multi-agent plan Ultracode runs, is one delegation with a plan of its
own, so it reads as a run rather than as a conversation. Its script names it: a script named
`promo-film-foundation` reads as Promo film foundation, and a name already written as words stays
as written. The script's description says more wherever there is room.

In the transcript the launch is one row, never a tool call beside a subagent; a launch that fails
before a run starts keeps its tool error instead. The row shows the run's mark and name, then the
phase it is working through and how long it has run, or once it ends how it ended and how long it
took. Beneath them a rail has one segment per phase that fills as that phase's agents finish, red
where they failed, beside how many of its agents are done and how many failed. Hovering the name
shows the description, the Agent and, when available, Stop. Clicking the name opens the run beside
the conversation.

The Subagents overview shows the run as one subagent, on the map and in the list, with the same
rail and agent count in place of a model or preview, and the lead counts it once. Its agents are
not drawn there; the run lists them.

The run's own view names the run and its Agent. Stop ends the workflow as a whole. Individual
members cannot be stopped separately. Beneath the name come the
description and one line saying how the run stands, how many of its agents are done and failed, how
long it has run and the tokens and tool calls it used. The plan follows in order: every phase the
script declares, listed from the moment it launches with its description, then any phase the run
reached without declaring, then the agents that ran outside every phase. A phase shows how it
stands, how many of its agents have finished and failed, and how long it took. A phase that is
working or failed opens to its agents, a finished one folds to its line, and once the run ends a
phase without agents says whether the run reached it. Each agent shows how it stands, its name, the
error it failed with, the answer it gave or the brief it is working on, its retry attempt, its
tokens and tool calls when the view is wide enough, and its time. A long phase shows its first ten
agents and every failure; Show more brings the rest. When the run ends its result follows the plan:
its closing summary and, once Claude Code has saved the run's report, the value its script
returned, shown as JSON up to 64 KB, and the lines it logged, up to 100. The script it ran is one
fold away, its path on hover. Nothing in the view is a message, and the run takes none.

Each agent opens its own read-only conversation: its computed brief, its thinking, the tools it
used with their results, and its answer, live while it works. A structured answer appears as JSON.
An agent whose transcript has no answer can show an excerpt from the run's progress. The brief
names the run as its sender. The header names the run first, and Back returns to the run.
Members open as soon as they appear in the plan, including after the launching turn ends.
Stop ends the whole run even after the turn that launched it ends. Unfinished agents read
Stopped. Agents of a run have no Stop of their own.

Imported Claude Code conversations show workflow runs and their available member transcripts.
When the saved history has no outcome for a launch, the run shows as Stopped and still opens its
script, plan, and any saved member conversations.

An Antigravity subagent batch appears in the transcript and the Subagents tab. Opening
it loads the children Antigravity can identify and their recent steps in the same
read-only detail view, without a composer. Each child's transcript can be unavailable
or truncated. When the launch has no matching records, the detail says so. An idle
batch counts as back with its lead, is listed under Done, and reports only its own state. Its children have no individual message or stop action.

Input the user did not type names its sender: Sent by, then the sending conversation's mark
and title, so a delegated task names the chat that sent it. Answers another Agent gave to a
question read Answered by the same way, and a fork names the chat it was forked from.
Messages Nodex sends itself say so. Queued input waits above the Composer and opens its
own Turn on delivery. A steer appears as an ordinary user message in the running Turn from
submission.
Subagents reporting back read like the row that started them: the same avatars and names
with the same details on hover, then how they ended — finished, failed or stopped — and each
name opens its own subagent. A workflow report shows the run's name, outcome and final phase
counts, and opens the run. A report whose subagents the parent no longer lists keeps the
Runtime's message and opens the one subagent it names. Other reported work — finished
background work or a restart continuation — appears as a compact row. When
a report starts an automatic Run, that row opens the Run's response, so the reason the
Agent continued is visible before its answer.

Background work an Agent leaves running, such as a Claude Code background shell or Monitor,
belongs to the Session: its Thread Summary lists every such task in the Session's
conversations under Background, by name, with its command, age and the end of its output.
The list is the same set of facts that keeps the chat's sidebar spinner turning. Stop ends
the named tasks through the conversation and Agent that own them: Claude Code stops the task
in its running process, and a task whose process has already exited leaves the list. Stop all
sends exactly the listed tasks and never interrupts the Agent's reply or its subagents. The
composer carries no background status; the sidebar's muted spinner and the summary action's
dot show that work is live after the reply ends. A subagent's task can finish while its
conversation still has background work. A delegated task's Stop cancels it the way its
delegating Agent would: its conversation stops, the tasks it delegated stop, and its pending
result is no longer delivered.

A model that hears audio receives attached WAV, MP3, M4A, WebM and OGG clips as audio. This applies
to whole files on this computer in chats that run here; the model's advertised inputs decide, after
any Agent config in the message, and again when the message reaches the Agent, because a waiting
message can move to another model. Each clip is sent once with the Runtime's own copy, so moving the
original changes nothing. The message still names an attached file by its path, for tools that work
on it. A dictation is never named, because its words are already the message. Other models get the
path alone. A clip may be up to 37.5 MiB: a larger, empty or unreadable one says so on its attachment
and holds the message back until it is resolved. Editing a sent or queued message keeps the clips its
words still link to and the dictations that were not removed, whichever model answers.

[Pasted text](message-content-behavior.md#pasted-text) is stored as a file attachment that keeps its
first line and length beside the bytes. The Runtime copies the file before it accepts the message
and refuses the message when the file cannot be read. Every Agent, whatever its model, receives the
line that names the Runtime's copy; the text itself never enters the message, a context hand-off or
a chat-reading tool's result, which name the same file.

An image inspection is a `dynamic_tool` step with `viewedImagePath`. When Codex `view_image`,
Claude Code `Read` or an ACP file read completes, Nodex keeps a copy of the supported image.
It uses the provider's returned bytes when available and otherwise reads the named file in the
execution directory. Native imports resolve relative paths in the source conversation's directory.
The step owns an image attachment named after the inspected file. When the image cannot be
recovered, the completed step keeps its path and an `unavailableImages` entry. A completed
`imageGeneration` step records its prompt in `input` and keeps the generated attachment or an
unavailable-image entry. `viewedImagePath` is reserved for inspection.

Identified MCP calls retain their server, tool, arguments and result content in `mcpToolCall`
in live and imported history. History reads list available pictures in `resultImages` even when
the output body is omitted. Each entry names a bounded image result block that can be fetched
through the owning step and its `tool-result:<index>` attachment ID. Tool results retain their
structured content and metadata. Claude's local image-path notes are omitted from MCP results.

Lifecycle hooks, automatic reviews, cited memory and the files a command read are Turn
metadata: they reach the reply's hook indicator and footer details as in any chat, and a
hook that blocks a prompt explains itself beside that prompt. A hook appears once it has
finished and only if it has something to show: it failed, blocked, stopped, or reported a
warning, feedback or an error. One that succeeded quietly leaves no record. Context a hook
injected for the model never appears. Application tool calls show under the `nodex_app` presentation
whatever spelling the Provider reports. Execution plumbing — listing available Agent models, polling or waiting
for subagent status — never appears in the transcript, and delegating or cancelling a
subagent appears only as that subagent's row unless the call itself failed. Request
bookkeeping such as pending questions, approvals and interrupt requests stays out of the
transcript; pending questions remain answerable from their request card. Optional questions
the Agent asks while it keeps working are the exception: they read as the message that asked
them, open the question panel above the ordinary Composer without replacing it, and stay
answerable across completion, Stop, provider loss and restart until answered, dismissed or
superseded by the person's own message in that chat. When the chat accepts that message,
including a steer or a message from the queue, it dismisses only questions asked before the
person wrote it. Answering or revising one question leaves its siblings open. Non-secret authored drafts survive view release, reconnect and restart; private text remains memory-only. Answers and their attachments are steered into the running Turn or kept as the next message, and read as question/answer content even when they open a later Run.

The message that carries answers keeps each question beside its answer. Its words quote the question
and put the answer beneath it, so previews, search, the phone, the Inbox and an Agent that takes the
chat over show what was answered and which words are the author's own. Codex alone gets the answers
to its own questions in its question-reply envelope, formed when the message is delivered. Rewriting
an answer that still waits makes it an ordinary message with the new words.

Answer admission records cumulative per-question answers and a separate message identity for each submission batch. Delivery distinguishes pending, unknown and accepted. An uncertain transport result never blindly queues another copy. Exact native client-message receipts, including bounded resumed history evidence after process recovery, settle the original message without appending another row. Accepted delivery cannot be downgraded by a late unknown receipt. Missing evidence remains unconfirmed rather than guessed. Pending input in a failed or interrupted reply shows Not sent; it never remains Sending after settlement. An unknown native delivery remains unconfirmed.

Synchronous question projection preserves custom-answer eligibility, private intent, initial answers, required questions and native blocking policy. A nonblocking synchronous question in a focused presented chat waits for 60 seconds of inactivity before a 90-second countdown; a background question starts that countdown immediately. Card interaction snoozes it, and timeout returns an empty response without choosing a default option. One host-owned deadline follows the exact request and process generation across windows; equal Thread and request IDs on different hosts remain independent.

Answered synchronous questionnaires appear as a collapsed question-and-answer history item. Expanding it shows the submitted choices and text, with private answers replaced by `Hidden response`. Copied and exported Markdown uses the same private-answer presentation. The source response record retains its metadata and attachments independently of that private presentation.
Agent-supplied responses also retain the answering Thread and, when known, its Session.
The Runtime request and question answer carry the same responder; an absent responder means
the user. Asynchronous Agent answers retain Agent message provenance and their answering
conversation while continuing to project as question/answer content.

## Execution location and worktree handoff

A local Runtime Session keeps its Core product identity and immutable execution root when
moving between a checkout and managed worktree. Runtime Thread metadata owns the complete
execution location; Core owns Session placement and binding. Main coordinates Git effects and
the durable handoff journal.
Launch and workspace preparation record the working directory, workspace roots,
execution host and managed checkout together. The location remains authoritative
when its directory is missing. Provider runtime observations cannot overwrite it.
When a Chat has only an older working-directory record, Nodex requires Git to
confirm an existing managed checkout is a linked worktree before it can transfer
changes. The layout of a missing directory can identify a possible snapshot or
a location-only move.
Session archive, deletion and Project moves share the handoff's per-Session admission
lane. They wait for an in-progress move and reject a durable recovery hold before any
Core lifecycle mutation. Stop and cancellation remain available during that hold.

One durable execution hold seals the root and its delegated tree before filesystem preparation.
Quiescence stops native root, child and background work, retires its source and tool credentials,
and waits for native terminal acknowledgments and durable detach effects. Captured source Runs
remain tracked through restart even if their main turn has already completed. A timeout or lost
reply leaves the operation sealed for recovery; detached metadata alone does not prove that
native work stopped. An idle shared Provider process may remain resident.
Queued messages remain durable, and a queue explicitly held by the user remains held after
handoff. No replacement Provider starts during preparation.

Prepared source and destination roots drive bounded, metadata-only reconciliation of delegated
Threads that share the moved workspace. Independent workspaces keep their location. Child
locations move before the root commits, and rollback restores them even if the root never
committed. The root's final location commit stays with the canonical Runtime command writer.
Subsequent Provider execution resumes at that location through the same owner; handoff does
not start a second native writer or prewarm a provisional connection.

The journal retains source, preparation and commit boundaries across restart. Recovery rereads
the canonical location and finishes the destination or restores the source before releasing
execution. Startup protects unfinished journal operations before admitting work. Paged orphan
hold reconciliation runs in the background without making window readiness wait for the Runtime;
those durable holds continue to deny execution until reconciliation succeeds. A hold
without a journal entry can be released after its captured sources retire because Git
preparation had not started. Pending native retirement still blocks release. Completed
operation reads do not repeat Git work or follow-up
messages. Follow-up retries share one durable message identity.

Runtime handoff supports local checkout and worktree moves, including continuing a
Chat in the Project folder after its working directory disappears. Explicit remote native Codex Sessions
retain their own execution-host path and native location authority. Git transfer, staged and
untracked state, compensation and progress contracts belong to
[Managed worktree lifecycle](codex-managed-worktree-lifecycle-behavior.md#moving-a-chat).

## Native voice and prediction

Local voice and Codex prediction use the bound Session's managed Codex connection.
Claude predictions arrive on the Session’s live Claude Query. Runtime holds the latest
eligible suggestion and signals the Thread change so open Composers can read it.
Runtime owns native calls, source-bound observations and helper lifetimes; Main owns
account service eligibility, microphone/media admission and exact renderer routing.
Explicit remote native conversations retain their own Gateway source.

Voice input is admitted through the existing durable command writer after its real
native Turn and early frames have been captured within count and byte budgets. The
Run adopts those frames without starting that native Turn again. Cancellation and
failed admission discard the captured bodies; terminal frames release the pending
source even when the terminal frame itself crosses the budget. Runtime and native
generations fence persisted input across process replacement. Known settled Runs
continue receiving their own late background events.

Codex prediction sampling can return a cold cached empty result without acquiring a native
connection. Actual inference uses the latest Run's exact native boundary and a hidden
ephemeral helper on that source. Bounded output failure settles the request without
waiting for a delayed Turn acknowledgement, while an independent source-owned wait
still interrupts any late accepted Turn and releases its helper. These lifetimes
participate in ordinary Session residency.

See [Realtime voice](realtime-voice-behavior.md) and
[Composer prediction](composer-prediction-behavior.md) for their product contracts.

## Application tools

Application tools receive the product Session and exact engine Thread from the
verified Host invocation. A causal Run is included only when the provider transport
proves it; unknown Runs remain null and never focus another Turn. Core execution coordinates remain authority evidence; they
never stand in for a product Session or native Thread. Caller copies, cancelled calls,
and expired native generations cannot reuse that context. Each operation recaptures
Core execution identity before accessing content or changing application state.

Session observation uses bounded metadata and only loads conversation items for an
explicit history read. Session waits acquire their metadata subscription before the
initial inspection. Completed results repeat only when their observation cursor changes.
Workbench, sidebar, terminal, account, plugin and Automation commands use their existing
application owners with the same caller checks. Session messages, launches and forks
use the canonical Runtime writer and stable command identities.

Work tools follow [Nodex coordination](nodex-coordination-behavior.md#application-tools).
The root Agent of a linked chat can call `report_work`. Any verified Agent can call
`start_work` to start a Page in a new managed chat on behalf of the person it works
for. Nodex's automatic starts act for the Member who granted consent. The root Agent
of the Page's active chat can use `reply_to_origin` to acknowledge the request on
GitHub and announce its result.
When the provider identifies a native subagent as the caller, Nodex refuses
`report_work` and `hand_back_message`. Session-only calls proceed to each tool's
own authority checks.

Nodex offers Inbox routing and Automation assessment tools only to decision runs.
Core binds each decision run to one request. Only the bound routing run can use
`inbox_suggest` and `answer_inbox_question` for its request. Only the bound assessment
run can use `automation_assessment_read` and `automation_assessment_submit` for its
request. Host input to these runs reads `Sent by Nodex`. The Host attaches instructions
for decision runs and managed chats each turn through Session preparation, so
compaction and model changes preserve them.

Every provider attaches the application tools as one MCP server named `nodex_app`. Session
tools address product Sessions by sessionId across Projects. The Runtime's task tools
(`list_agent_models`, `delegate_task`, `task_status`, `task_wait`, `task_send`, `task_read`,
`task_question`, `task_cancel`, `stop_workflow` and `update_steps`) address delegated children by taskId only; canonical
history retains source Thread provenance and complete typed items without granting target
selection by those identities. A task resolves through its indexed owner to its
actual parent, so observation does not scan every Session. `task_read` without a taskId reads
the caller's own conversation. Ordinary Session creation goes through the Host's product binding
transaction before execution. Background tools retain their captured execution identity while
their native process remains live.

Every follow-up that starts a Run in a delegated child is carried by a task of its own, whether the
addressed task is still running, queued behind other work, or settled. `task_send` returns that
task's taskId as `taskId` and the conversation's delegated task as `conversationTaskId`; the
conversation task remains a valid handle for reads, follow-ups and cancellation. No task's result is
replaced by a later follow-up. A message steered into a running
Run joins that Run and returns the task that Run belongs to; a message that joins a Run no delegated
task owns returns no taskId. A Steer waiting for the provider Turn to start names the intended
receiving task. If the message starts a separate Run instead, that Run gets its own task and
an exact retry returns that task. A restart keeps the interrupted Run's task, which carries
the restarted Run. Each task also owns the Runs that wake its turn to read delegated results,
including further wakes started by those Runs. Once the task's Runs and the Nodex tasks they
delegated have settled, the last reply is the task's result. The wake and `task_status` name any
background work the subagent still had running at settlement. When a command, native subagent,
or other background task later wakes the subagent, its new reply reports to the original
delegator as a separate result. Monitor wakes stay in the subagent's conversation. A notice that joins the subagent's running reply reports through that reply's task; one that starts a reply of its own gets its own task then.

`task_cancel` stops the subagent conversation identified by any of its task IDs. Its response
reports the addressed task's status. A Stop authorized for one Run requires separate authority
if an unfinished follow-up belongs to another Run.

`list_agent_models` reports whether the caller may delegate now and, if not, why, with the same
checks and reason `delegate_task` would give. `delegate_task` accepts `mayDelegate: false` to keep
that task from delegating or starting chats; a caller that may not delegate is refused with
`delegation_denied`, as [Agent permissions](agent-permissions-behavior.md#subagents-that-delegate)
describes. A caller with no reply to own the task is refused with `parent_not_active`: the call
matched no reply, the conversation's latest reply was stopped or rewound, or another Agent now
runs the conversation.

`delegate_task`, `task_send` and `task_cancel` accept optional `idempotencyKey`, an opaque
1–128-character string. Omit it for a first attempt; reuse it with identical arguments only
when the previous outcome was not observed. The execution store atomically binds the calling
conversation, tool and key to one host-issued operation for seven days. Provider credentials,
Runs and process restarts do not replace that identity. Changed arguments fail with
`idempotency_key_reused`; exact retries reuse execution receipts without another child or
message. After seven days, reusing the key admits a new operation independently of expired
receipt cleanup. Omitted keys retain native-call derivation.

The delegating Agent answers its delegated children's information questions through
`task_question`: `list` returns pending user-question requestIds, `read` returns the
question set for a requestId, and `respond` submits answers through the Runtime's
question-response command. `dismiss` drops a pending asynchronous question through the same Runtime dismissal used by a person; live questions require an answer or Stop. Every action requires a taskId owned by the caller;
permissions and approvals cannot be answered through this tool. Live questions resume
the waiting provider, while asynchronous questions send answers into the child's conversation.
Answered or dismissed requests cannot be answered again through the tool. The answer is
attributed to the coordinating Thread, including its asynchronous answer message or dismissal. An answer that needs a new Run in the child creates a follow-up task with the same ownership and completion delivery as `task_send`. The response identifies that task and explains that its result will wake the coordinator; the original result remains unchanged.

Each pending question in an application-owned delegated task has one current answerer:
its immediate delegating Agent, until the Runtime hands it to the person. A person can
always answer from the task's chat, and the first accepted answer wins. If a Run receives
the question through a steered notice, a wait result or a wake and ends without answering
or dismissing it, the Runtime hands it to the person with reason `unresolved`. Stop of the
delegator or its delegated work, archive, deletion and disposal of completion delivery
hand off pending questions with reason `owner_unavailable`; questions raised afterwards
in that state go directly to the person. Pause and execution holds keep the Agent as
answerer. Stop covers only work already admitted in the stopped conversation. A new
delegation or fork starts its own Run sequence, even when the source was stopped earlier.
The request retains the hand-off time and reason across restarts, and repeated
observations cannot hand it off twice. The Agent receives no hand-off message, and a later
Agent answer is accepted while the question remains pending. Nested questions belong to
their immediate delegator; a hand-off always goes to the person at the tree root.

`session_question` provides the same question selection and response semantics for an
explicit product Session, including a selected Runtime child. Its Profile-wide access is
subject to current execution authority and the caller's runtime and Plan permissions.
Fresh responses require a pending user question under the command lock; exact retries
replay their accepted operation without answering twice. Informational elicitations
normalized to user questions are included, while approvals and permission elicitations
remain excluded. Partial asynchronous responses retain unanswered siblings.

Task status and wait results report `workState: "recovering"` and the recovery's kind,
attempt, limit, next attempt time and failure message while a task's reply is recovering;
a wait does not return for recovery alone. Results expose `pendingQuestions` with each pending
user question's requestId, blocking flag (live callback versus message capability), askedAt and
short preview, including questions left open after a task finishes. `pendingApproval` reports
the oldest live approval on an active task Run (requestId, kind and runId), or null.

A blocking delegation or `task_wait` returns on a result, a live or message question from
**any task owned by the waiting Agent's Run**, the awaited task's approval, the awaited task
starting to wait for a usage limit, or timeout.
Only a timeout sets `waitTimedOut`. Newly received questions are returned inline in `questions`,
with taskId, requestId and bounded question detail. The awaited task keeps running and later
completion delivery remains armed. Approvals remain the person's decision.

Questions and completion wakes are [notices](#notices). Question notices include the task
title/id, requestId, whether the child is blocked or still working, and the question headers,
text and options within a 12,000-byte detail budget. Oversized sets direct the Agent to
`task_question read`. Agents must answer or dismiss each delivered question.

A question is delivered once in the normal path, through a notice or a wait result. Wait
consumption is claimed durably per task/request under the parent Thread lock. Native waits
confirm receipt through the completed tool result, fenced to its Run, attempt and native
conversation; until then a queued notice is withheld. Confirmation cancels the notice.
Startup recovers confirmed tool results and retries claims that never reached native history. Deterministic message identities prevent repeated events and
startup recovery from creating duplicates. An interrupted listener resumes after the last
event it handled. If replay cannot progress, the Runtime checks current pending questions
and native receipts while preserving live waits and outstanding delivery claims.
Startup sweeps pending user questions on app-owned
tasks, including terminal tasks, and retries undelivered notices. Resolved requests never
create new notices; answering or dismissing cancels a queued notice. Provider delivery and
local persistence cannot commit atomically, so crash recovery retains the Runtime's existing
at-least-once native delivery boundary. Approvals do not create coordinator question notices.

`task_read` shares Session history semantics: text messages or complete activity JSON,
newest-first or oldest-first order, independent page and content cursors, a reusable forward
tail, content-version and owner-binding fences, and 24 KiB complete MCP envelope admission.
Task-relative `itemId` point reads use opaque continuations. Its input and item envelope
do not publish Runtime Thread routing fields; private source locators still bind each cursor
and admitted read proof. Canonical activity JSON remains diagnostic data, preserving typed
provider fields and outputs without turning those fields into Task routing parameters.
Reading complete admitted coverage of a terminal child's current result acknowledges delivery;
missing fragments and omitted items do not acknowledge unseen results. Task authorization remains
with the delegation owner, independently of source identities retained in canonical history.

Completion wakes carry each task's title, terminal status and complete current result
within a shared 16,000-byte UTF-8 inline budget, including the task headers. A result
that is absent or does not fit is replaced by an instruction to read `task_status`;
results are never truncated. Queued wakes can batch newly settled siblings before
starting. Once dispatched, retries preserve the message's text and result coverage;
later siblings use a successor delivery. Agents can continue from inlined results
and need `task_status` only when the wake requests it. Completion wakes also list still-open
questions by requestId and short text, explaining that answering starts a follow-up task whose
result will wake the coordinator when the answer needs a new Run.

A delegated result's handoff has one durable native delivery receipt, scoped to its
destination provider Thread and native conversation incarnation. A wake's complete
inlined results count as received and acknowledge the tasks once the Run it started
completes successfully, or once its native steer is accepted. A wake whose Run fails,
is interrupted or is cancelled leaves its results pending for later delivery. Starting
or accepting a queued wake's message does not settle its result receipts. Results
omitted from a wake remain pending until read or otherwise delivered in full.

Completed native task result responses, including synchronous delegation, status,
wait and complete history reads, also settle the receipt. Tool responses carry verified
delivery evidence in MCP metadata, separate from the public task view, fenced to the
admitting attempt and native conversation. A notice that only announces completion
does not prove that the result reached native history. Acknowledgment before a tool
response returns is not native acceptance. Received results do not become pending
context when their parent Run later fails, unloads or restarts. Unseen results remain
eligible until received; a receipt from an earlier native incarnation cannot suppress
delivery to a replacement.

Delegation attaches to the native call's exact source Run, including a completed
foreground Run that still has live native background work. A Session-only delegation
joins the Session's active Run owned by its provider, or its latest such Run while the
caller's native session is still live; that owner never becomes a claimed source Run.
Retries with the same command identity replay their durable receipt and create one
child. Child follow-ups use the sending Agent's captured Run for task ownership. A Session-only or human follow-up retains the
original task owner and does not infer the current foreground Run. Owner lookup reads
one addressed task and Run metadata, without task prompts, results or native workflow bodies.
Information questions can belong directly to a Session or to their original
Run. Their native lifetime closes them after cancellation; another foreground Run
does not own or dismiss them.

An independent fork creates a new execution root and keeps the captured conversation
prefix as read ancestry. Delegated forks retain their parent's root and task lineage.
Both have full access to the current Profile.

### Steps an Agent keeps

A chat's own Agent lists its [steps](codex-thread-transcript-behavior.md#steps) with its provider's
own plan or to-do tool when that provider has one that is always there: OpenCode 1 and ACP Agents
that publish a plan. Nodex gives the others, Claude Code, Codex and OpenCode 2 among them,
`update_steps`, and never offers it beside a provider's own list, so one Turn has one list. Codex's
optional checklist stays off in Nodex chats, whatever its configuration says: it can neither state
what the person gets nor follow a delegated task. The tool is always loaded where the provider lets Nodex ask
for that, because an Agent that must search for it first never lists its steps. Codex finds tools
from its scripts instead, so the Agent's rules also say how to call this one.

- One call can write the list and move it along: `goal`, `steps` (the whole list, in the person's
  language), `done`, `current` and `tasks`, applied in that order. Steps are addressed by their
  position from 1, and repeating a call changes nothing.
- The Agent is on one step of its own at most. The next step starts by itself once every step before
  it is done, so `current` is only for work that is not simply the next step, such as a step the
  Agent works on beside its delegated tasks.
- Sending `steps` again revises the list. A step whose text is unchanged keeps its state, so a
  revision never forgets finished work.
- A reply that ends normally finishes the step its Agent is on when the Agent has no other to begin:
  it is the last one, or the steps left wait for delegated tasks. The Agent spends no call on marking
  it. This holds for a provider's own list too. A stopped or failed reply, a list with a step left to
  begin, and a step a delegated task does stay as they are.
- `tasks` links a step to a delegated task by taskId. Only the caller's own tasks can be linked, and
  each task at work has a step of its own, so no step finishes while part of it still runs. From then
  on the task moves the step, in the same write that records the task's own state: the step is
  done when the task completes and failed when it ends any other way, and `done` cannot finish it
  while the task is at work. More work the delegator sends to that subagent opens the step again. A
  failed step stays so until a new task takes it on or the Agent finishes it or makes it its
  `current` step, which ends the link.
- The list belongs to the Run that wrote it and stays as that Run's record. A Run that Nodex opens
  to carry on earlier work, for a delegated result, a Wait or a background task, starts with the
  unfinished list of that work, so the steps never vanish between a reply and the wake that
  continues it. A last step that only the end of the earlier reply finished is under way again, in
  both records. The new list names the Run it goes on with, so the conversation
  [shows the steps once](codex-thread-transcript-behavior.md#steps). A list from work the person has
  moved on from stays behind. When the newer work has no steps left, a delegated result brings back
  the unfinished list that handed over its task.
- A Run the person starts has no list until the Agent touches one: moving steps along without
  sending `steps` continues the latest unfinished list, and sending `steps` starts a new one.
- A call that names a missing step, moves a list that does not exist, or links a second task to a step
  whose task is at work is refused with what to send instead.
- When a conversation compacts during a Run whose list is unfinished, Claude Code and Codex get that
  list again, with its goal and the number, state and text of every step. A summary keeps few of the
  steps, and an Agent that recalls their numbers from it can finish the wrong one.

A delegated task lists no steps, and neither does a provider's native subagent. The person follows it
on the step of the Agent that delegated it, so a list of its own would restate the brief and take the
subagent's attention from its work. It gets neither `update_steps` nor the rules below, and a call it
still makes says to return its result instead. Work worth following in more detail is several tasks,
each with a step in the chat. A provider's own list still shows when a subagent keeps one unasked.

Every chat's own Agent is told that the person follows this list, and gets the same rules for it,
whether it keeps the list with its provider's own tool or with `update_steps`. A provider's tool
says how to call it, not when. A list is due whenever a request edits files or content or runs more
than one command: a rule the Agent can apply before it knows the work. The list goes out with the
first tool call and moves with the call that begins each next step, so it costs no call of its own.
It is the Agent's best guess, never a commitment: the Agent follows what it finds and sends the
whole new list when a finding or the person changes what is left. `update_steps` takes the place of
any task list the Agent's own harness offers, so the person never follows two. Only `update_steps`
can link a step to a delegated task. In a provider's own list, the Agent moves on to the step that
waits for the tasks before it stops, and the chat shows [whom it waits
for](codex-thread-transcript-behavior.md#steps) there.

### Warm local Agents

The local Agent Runtime keeps up to six idle provider processes warm across Projects.
It releases the least recently used idle process when the pool fills, and releases
any process after eight hours of inactivity. Active Turns and native background work
keep their process outside the idle budget. Silent background work still has a
bounded pin. The process and its MCP resources are released together.

Chats that share one Agent process are also released one by one, since the process stays
busy as long as any of them is. Each shared process keeps the ten chats whose Turns ended
most recently and unloads any chat after three hours without a Turn, together with the MCP
servers it started. A chat with a Turn, native background work or live voice stays loaded
and takes none of the ten places. Opening a finished chat also loads it, to predict the
next message; it takes a place once ten minutes pass without a Turn. The next message in an
unloaded chat loads it again, and starting to write one loads it ahead of time. Subagents
count as part of the chat that started them: what they do or left running keeps it loaded,
and they are unloaded with it. OpenCode reports commands left running since 2.6.6.

When the person starts writing to an idle chat, the Composer asks for its Agent ahead of
the message, at most every 30 seconds per chat. Desktop can request prewarm for an existing
local Session with a resumable Claude Code or Codex Thread. The request may include the Composer's next model and Plan
choice. Concurrent requests for a Thread share one attempt. When the person sends,
Claude Code uses the prewarmed process if its launch settings still match the
current chat. These settings include the chat's instructions, tools, and shell.
Prewarm prepares the process without sending a message, creating a Run, recording
transcript items, or writing to Core. It skips held or paused Sessions, Threads with active or queued
Runs, unavailable workspaces, and hosted or remote conversations. A skipped or
failed prewarm leaves the ordinary send path available. A ready prewarmed process
uses the same idle budget and ceiling as a previously used process.

## Metadata catalogs

Conversation and queued-message images retain native attachment descriptors. A mounted
image resolves its exact item and captured read ancestry to the Runtime's stored file
path, then uses the desktop image reader. Metadata, cold history and closed queues
never read image bytes. Editing a queued message resolves its own image paths and
preserves the images when submitting the edited prompt; editing a sent message resolves
only the images the edit keeps.

Session titles, archive state and placement come from Core Session overview; Core is
their only writer. The engine keeps placement and archive only as execution gates (the
working Project, and no wakes for an archived chat). Main repairs both from Core after
each change, whenever an operation touches the Session, and for every live root when the
engine starts, so a missed update cannot leave an archived chat waking. Runtime status and
child metadata come from bounded engine readers. A task overview includes tasks delegated by
the conversation and by its descendants at every depth. A chat's Subagents tab starts with
four active and ten terminal tasks, with independent continuation cursors and totals across
the work tree, most recently updated first. A batched overview can request 0 to 64 tasks per
section for each chat and show the earliest delegations first without continuation cursors.
Each task carries its direct parent reference even when the parent's row is on a different page,
and the model and options it was given, so a reader can name its effort.
The overview omits prompts, results, item bodies and native workflow payloads.
Native task observations without an application-owned child Thread never acquire Thread
navigation or command authority.
Visual identity follows the shared [subagent identity contract](codex-subagent-behavior.md#visual-identity).
The durable child Thread ID supplies the avatar seed across activity, summary,
overview, child navigation and mentions. A task with no child Thread shows the
generic subagent glyph; its task ID remains a row/control key, never an avatar seed.
The Subagents panel marks each subagent's Agent beside its model and offers the same Stop
action as its transcript row. Task metadata events from across the work tree
update the pages already loaded in place. A newer report wins over an older one, and
later status changes preserve the pages the user loaded. When settling or reopening subagents
leave a section with fewer rows than it showed and more remain unread, the panel reads its next page. A selected
provider-spawned subagent opens read-only beside the overview, without a Composer; stopping
its parent stops it. Its detail header marks the child's Agent, and it and any interactive
child Composer show the child's own model, effort and Fast state from its persisted execution
selection. Parent choices,
new-chat defaults and model catalog defaults never replace an observed child choice.
Codex native children hydrate their complete selection through a metadata-only rejoin in
the owning provider session, without configuration overrides or starting a Turn. A newer
settings observation wins over an older lookup; an explicit Standard tier remains distinct
from an unknown tier. Opening read-only details reads stored Runtime history and never
performs that native rejoin itself.

Choosing a subagent starts opening its transcript alongside inspection. A child still held by
the window under the same Session and root Thread is readable immediately. Inspection confirms
whether the person can interact with it. A child listed as done skips a stored copy that still
shows it working. The panel keeps its header and Back action while waiting for content and uses
the same delayed loading indicator as other chats.

A delivery gap or Runtime restart attaches the panel again,
and a failed read keeps the last pages visible with Retry, which also happens automatically
when the Runtime is ready again.

Project lifecycle checks read one metadata-only blocker for each category: an active
Run, a pending runtime request, and active provider-native background work. Descendant,
archived and deleted Threads remain relevant while their execution is active; terminal
foreground work does not hide a live native background task.
Closing an idle Project detaches its native provider bindings through durable Runtime
commands, which ends their tool calls. The close waits for provider cleanup to
finish and preserves Session and Thread history. An active execution blocks detaching;
an empty Project does not start an execution process just to close it.

Sidebar refreshes read stored Core metadata. They never scan native history, create or
link Sessions, or reconcile missing native Threads implicitly. Provider history and
imports remain explicit operations. Registering the local account/catalog endpoint
leaves its process cold; its first real request acquires one supervised connection.
A launch resumes an existing execution database under the supervised Host after application
tools are ready unless the process last stopped with no live or pending work (see
[Execution process supervision](#execution-process-supervision)); recovering interrupted
execution moves follows the same rule. Durable Session deletion
intents are reconciled after each connection;
their acknowledged tombstones prevent a deleted execution from being adopted again.

## Deleting a chat

[Deleting Chats](codex-workspace-behavior.md#deleting-chats) describes what the person sees.
`thread.deletion-impact` answers it from stored rows: the live forks that still show the
conversation's history, the files the person sent in it and the Agents that may keep a history
of their own. Main reads it for the confirmation and again before it commits the deletion.

Deleting the Thread stops its work and hides it at once. Its content is erased afterwards, in
steps that can each run again, so a failure or a stopped process only delays it:

1. Delegated and provider-native child Threads are deleted with it, and its settled work drains.
2. Its attachment files go, found by attachment identity, together with an image's original. So do
   the files the Host saved because they had no path of their own, which its messages name by path.
   A file another conversation refers to stays.
3. Each Agent is asked to delete the conversations Nodex started in it, newest first. The source
   of a native import is never touched.
4. Its rows go last: projections, queued work, receipts and its event stream, in short
   transactions that leave room for live chats.

What remains is a marker with the Thread's identity and times but no title or text, which keeps a
late event from bringing the chat back, and the counted usage it contributed. A conversation waits
whole while a fork that is not deleted still shows its history, and is erased once the last one is.
An Agent that refuses or cannot be reached is asked again two minutes later, then less and less
often, at least once a day and at each start. The first wait outlasts the minute for which Codex
holds a conversation its chat has just left. Only the identities needed to ask are kept until it
answers. They also keep what is left of the chat out of the
[chats outside Nodex](external-history-behavior.md).

## Session activity

Main keeps one projection of live execution for Runtime-bound Sessions and serves it to every
window. Waiting takes precedence over running and background. The root's pending approvals
and live user-input requests wait immediately, including non-blocking live questions. Its
asynchronous questions wait only while it has no preparing, starting or running Run; a waiting
Run has ended its provider turn and only drains effects. A pending secret card waits only while
its own Run is live. Delegated conversations roll up approvals, including MCP elicitation,
while their Run is live, and pending questions handed to the person even while the task
continues working. The person's own message dismisses earlier optional questions in that
chat, including those handed to them by delegated tasks. Agent-owned questions stay out
of person attention. Root Session details,
Page Turns and Inbox use the same tree attention policy as Session activity. Provider-native
children's live information requests, including informational MCP elicitations, belong to the
native tree's root conversation and Run; answers resume the originating child callback.
Codex's synchronous question tool and optional asynchronous questions are root-only.
Provider-native requests therefore need no separate activity rollup. Tool calls and
authentication refreshes never count as user attention.

Side chats have independent execution roots and no catalog row. Their questions,
secret cards and approvals also reach their source Session whenever their own conversation
would wait; nested side chats follow the source chain. A message in either chat leaves the
other chat's questions open. Their execution activity remains
independent: a side chat's activity names the Session it came from, so that chat shows the
side chat's work, but the source's own status, lane, Page Turns and Readback never include it.
While a side chat asks through its source, the source's activity waits and also names what the
source is doing itself, so the source's own Runs still end and tell their person.
The Host observes the same execution tree for Page Turns and the sidebar.
A Session is otherwise running while its root or a delegated conversation has a
live Run, and background while delegated or native background work is live or a delegated
result will wake it; idle Sessions are absent. A Session whose next Run waits for the Runtime to admit it
is queued, with its place in the queue; the sidebar, chat tabs and the phone show it as idle, and
[Aerial view](aerial-view-behavior.md) shows it as queued. Each live Session also keeps when
its current stretch of live work began, which moving between running, waiting, queued and
background does not change. Only requests that make the Session wait count
in its pending request count. Each activity names the root Thread, active Run, provider, model,
and up to 25 live background tasks with their owning conversation, name, command and start time.
Core never stores these facts.

For one selected chat or subagent, Aerial view reads where its own work stands now. The read
looks only at the thread's latest Run that has begun, never at queued Runs, earlier Runs or
inherited history, and returns:

- its latest words: the start of the Run's newest message with text, commentary or answer, as it
  streams, up to 320 characters, ending in `…` when cut;
- what it is doing, while the Run lasts: the action under way (reading, running, editing, calling,
  searching or compacting context), or the subagent it delegated to and has waited on since, with
  up to 140 characters of its path, command, tool, query or subagent title and when it began,
  including an action waiting on approval; else writing while a message streams; else thinking, named by the latest heading of
  its summarized Thought, never by thinking prose; or waiting once the Run has ended its Turn while
  delegated or background work goes on;
- the [steps](#steps-an-agent-keeps) the Run lists while some remain: how many are done, how many
  there are and the step under way;
- why the Run failed, in up to 140 characters of the provider's words.

The reader phrases each part in its own language. The read decodes only bounded windows of text
and excludes tool arguments, output, diffs and thinking prose.

The bounded subagent overview carries `attention` directly from live pending requests:
`approval`, then `question_person`, then `question_agent`, otherwise null. Attention is
independent of task status, including asynchronous questions from running tasks. The panel
shows `Needs approval`, `Needs your answer` or `Asked a question` in the existing trailing
status label; a waiting task without attention still shows `Waiting`. Attention labels do
not repeat in the preview. The panel observes task metadata and refreshes bounded overview
pages rather than reading every child's control state.

A conversation lists background tasks for as long as its live provider session reports them.
The provider session updates the list as work starts and ends, including after the reply
that started it has ended. This work remains visible and stoppable after a delegated task
reports its result. The list clears when its provider session ends. Claude Code
reports background shells, Monitors and workflows. Codex reports background terminals with
their exact command text, up to 2,000 characters. Nodex checks the native terminal list
when it resumes a Codex conversation and reconciles any reported background work when
Stop finishes. Safety refreshes run only while terminals are live, backing off from 2 to
30 seconds while the list stays unchanged. Antigravity reports shell commands once it has
handed them off and supplies their live output from its task log.

When supported by the Agent, stopping an individual background task ends that task. If it already ended, Stop removes
the stale entry. A conversation's Stop ends its background work, including work that its
subagents left running and work in delegated tasks stopped with it. Output reads
return at most the last 8 KiB of a task's output: Claude Code supplies it, and Codex keeps a
bounded in-memory command output tail while the command runs, including after its Turn
finishes, with the matching item's projected aggregate as a fallback. Streamed deltas never
enter execution history; the live buffer is discarded when the command exits or the Agent
process restarts. Restarting an Agent's process ends the tasks it owned; they leave the list,
and the Agent learns of it with its next Turn instead of being woken for it. Resuming a native
Codex Thread replaces its stored roster with the current native list.

Each execution process generation is read once in bounded pages. One execution observation
then reports which roots changed, and only those roots are re-read and mapped to their Session
through the Core binding, so idle Sessions cost no execution or Core reads. Changes carry one
increasing sequence. A process replacement, missed observation, or slow observer overflowing
the bounded activity channel publishes a reset, after which windows read a fresh snapshot of
at most 500 Sessions. Reading activity never starts an idle
execution process; while none runs, the snapshot is empty and complete. Finished foreground
Runs and new questions mark unseen Sessions unread and raise
[desktop notifications](desktop-notification-behavior.md#agent-runtime-sessions).

The root chat displays Core Session unread state independently of execution history and uses
the shared [conversation read rules](codex-thread-transcript-behavior.md#conversation-read-state).
Accepted completion and new questions reach visible chat observers after their unread write, so reading the
current chat clears its indicator even when the Session projection arrives later. Viewing a
delegated child never clears its root Session's unread state.

## Execution process supervision

Main supervises one execution process per Profile and publishes its connection state to every
window: idle (not running; the next Agent action starts it), starting, ready with its process
generation (marked busy while what someone waits for is moving slowly), unresponsive with that
same generation, restarting with the recovery attempt, or failed with a readable reason. An
unexpected exit or failed start makes the next start a recovery. At most three recoveries
start within any five-minute window, whether automatic or requested by an Agent action, so a
crash loop cannot restart once per user action. When the budget is spent the state stays
failed until the window moves on; the next Agent action after that starts the process again.
A failed command is never resubmitted automatically; only reads may retry, as described below.

A slow process is not a failed one. A request to the process ends only with its answer or with
the process itself, however long that takes, so a busy computer delays a chat or the Subagents
panel instead of failing it, and a command is never reported as failed while it may still
commit. Work with its own deadline, such as generating structured text, enforces it inside the
process and answers with the outcome. Generating structured text and searching chat history only
compute an answer for their caller, so a caller that stops waiting cancels them: one still
waiting for a slot is dropped and a running one stops, which keeps a search overtaken by further
typing from holding a slot or the store's read lane. Chat history search is background work, and
continuing a search sends only its cursor. A request has the class of the work that sends it, as a
Core request does: interactive under someone's own action, such as opening a chat or sending a
message, and background for what Nodex does on its own, such as watching managed chats or
reconciling Sessions. Each class has its own 64 requests in flight from Main and 32 execution
slots shared by Main and window readers. Main can queue up to 1,024 further requests. Inside
the Runtime each connection can queue 128 requests, so one busy window cannot fill another
window's queue. Releasing an observation or revoking a reader bypasses the queue.
Interactive reads of the execution store use up to three foreground readers, so opening one
chat can overlap another and never queues behind maintenance, search or background work.
Background work asking for the same read, as monitors do, reads with the other background reads.
A start, including the work that follows readiness, fails after ten minutes and follows the
failed-start path above.

Opening a chat or the Subagents panel stays in its loading state through a temporary failure, such
as Nodex Core being too busy to answer or the process being replaced. Nodex tries up to five times,
waiting 0.75, 1.5, 3 and 6 seconds between attempts, before showing the failure with its Retry.
A definite answer, such as a chat that no longer belongs to its Session, shows at once.

The process keeps its own control loop free: execution storage commits, checkpoints and reads on
worker threads, and a watchdog thread reports to Main once a second, apart from the process's
replies, how long that loop has gone without running. Main judges the process only while someone
waits for it, in checks every five seconds. That covers Main's own requests and the chat reads a
window makes over its own connection to the process. Main sees neither those reads nor their
answers, so the window reports each one that has waited for a second until it is answered:

- Busy: the loop has gone two seconds or more without running, no report has arrived for about
  ten seconds, or an interactive read on that lane has taken about ten seconds. Busy is still
  ready. No window says anything about it; a chat that is still connecting says that the computer
  is busy and that it opens when Nodex catches up, and one that shows its stored copy that its new
  messages appear then.
- Unresponsive: the loop has made no progress for a minute, no report has arrived for about a
  minute, or such a read has gone unanswered for about two minutes while the process keeps
  making progress. Work that is slow by nature, such as generating text or importing history,
  does not count.

A report showing progress or the stuck read's answer, or nobody waiting for it anymore, restores
ready at once. Nodex counts checks rather than elapsed time, so a pause in Nodex itself or a
sleeping computer counts only once, and an idle process is never judged. Gaps of two seconds or
more in the process's loop go to a small rotating `event-loop-stalls.log` beside the process's
other logs. Each entry covers the gap from the last heartbeat, with process CPU time, page faults,
context switches, system load and the queue at detection. On recovery it includes the control
thread's own CPU time. A fixed operation name, when available, identifies what was in progress
when the gap was detected without logging arguments or content. That sample alone cannot
establish why the loop stalled. An entry with the phase `killed` records a process that took too
long to end. While
unresponsive, other requests are still sent, passive reads such as Session rows pause, and
surfaces read again and retry what failed once the process answers. Neither lag nor silence ever
ends the process, because the Agents it serves may still be working. Every window shows "Agent
execution isn't responding" with a Restart action for as long as this lasts. Restart is the
person's explicit decision: it replaces the process, ends its pending requests, lets its replies
recover as they do when any shared process stops, and spends none of the recovery budget.

The process always ends with Nodex. Quitting gives it 15 seconds, and it keeps the same limit by
itself when Nodex is force-quit or crashes, even while its loop is stuck.

The process runs only while needed. It stops after three quiet minutes once it reports no
active Run, pending question, live delegated or background task, delegated result waiting to
wake a root, execution handoff hold or window connected to read chats, and while no request, Host call, Session or voice
observer or product write is using it. An idle stop is not a crash and the
next Agent action starts the process again. After such a stop, and after quitting while the
process reports no work and no product write is in flight (reads and observers do not count),
Main keeps durable evidence bound to the exact execution store files; a launch starts the
process at once whenever that evidence is missing or no longer matches, including after a
crash, restore or copy.

Listing providers and models starts the process only when nothing current is known. While it
is stopped, model pickers, launch defaults and provider checks see the catalog it last served,
as long as the execution build and the provider settings and installation it described are
unchanged; otherwise the listing starts the process. A running process always answers live,
and an explicit refresh always reaches it; a refresh that names Agents checks only those, from
scratch so the Agents check their reported usage again. Claude and Antigravity share a
five-minute usage refresh that runs only while Agent execution is running and their meter is on.
Opening a usage card or enabling its meter can start execution for an immediate refresh.
Chat search keeps native Codex history in its index the same way: indexing runs only while
the process runs and never starts it, and history that changed while it was stopped joins once
it runs again.
Antigravity reads its limits only when that refresh asks: its health checks, chat starts and
sign-ins never read them.
See [Workbench shell](workbench-shell.md) for the rail's usage behavior. A provider check that ends without an answer, such
as when the provider's service cannot be reached, is retried on its own after 15 seconds,
doubling up to the provider health interval, until a check settles; a signed-out provider
waits for the user instead. Opening the model menu reads the catalog again without forcing a
check, so a provider that has recovered appears without a manual refresh. A listing may name the Agents it needs; it then waits
only for their first checks. A first message sent before any model is chosen takes Codex's
default as soon as Codex is checked, and reads the whole catalog only when Codex has none.

### Inbound routing identity

For active chats, Main records delivery evidence before sending and the Host binds
the admitted Run's inbound identity to Core. The trusted application-tool context
carries that identity. Queued edits are reconciled from Runtime's admitted message
before binding. Submitted question answers fence handback before Runtime can resume
the chat. `hand_back_message` requires this captured Run context; a native-session
invocation without causal inbound identity is refused. Runtime retains the original
text and attachment bytes; Core stores control evidence and publishes content only
when the message returns to intake. See [Inbox behavior](inbox-behavior.md).
