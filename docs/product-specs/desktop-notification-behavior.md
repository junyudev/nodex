# Desktop Notification Behavior

## Status

Active

## Purpose

This document is the source of truth for Nodex OS-level notifications produced
by Codex task lifecycle events, Agent Runtime Sessions, and chat snoozes, for the in-app
[Readback](#readback) that shows how an agent understood a request, and for the presence that
decides whether anyone needs telling. Phone notifications consume the same
occurrences and presence; their delivery rules are in
[Nodex Mobile Behavior](mobile-companion-behavior.md#notifications). Browser delivery, in-app
toasts, Page reminders, and remote cloud-task watchers are separate features.

## Notification Families

Nodex has these task notification families:

- `nodex`: one current local-Member Page Turn episode. Question, approval, review,
  blocked, failed and reply episodes notify by rule. Stalled and ready-to-start
  Turns, Inbox answers and [follow-ups](inbox-behavior.md#follow-ups) stay quiet. A durable Member/Page/episode intent is
  claimed once while current. Clicking opens the chat the Turn waits on, as that
  chat's own notifications do. A Turn without a chat, or whose chat can no longer
  be opened, opens its Inbox row, or the Page after the row leaves. Turns one chat
  hands over together, such as every Page a reply was about, are told once. The
  same Turn reaches that Member's phones while they are away.
- `turn-complete`: a local-host top-level task turn reached `completed`,
  `failed`, or `interrupted`.
- `question`: an asynchronous question arrived or a user-input request became pending, including ordinary
  questions and supported option/onboarding/setup inputs with no question
  rows.
- `approval`: an Agent Runtime Session started waiting for a native execution approval. The title
  says the Session needs approval and the body names the requested action. It has its own public
  identity but shares the question preference, open-only action and persistent lifecycle; it
  never answers the approval itself.
- `chat-wake`: a chat's Wait ended, but its wake could not reach the chat (see
  [Failed wakes](#failed-wakes)).
- `automation-problem`: an Automation's Problem opened because one of its occurrences failed.
  The title reads `“<Automation>” couldn't run` and the body is the failure's reason in the
  display language. It is sent once per opened Problem, never again for later failures while
  it stays open or when it resolves. It follows the Turn preference as a failed Turn does, and
  clicking it opens the Automation in the current window.

For native conversations, MCP elicitation, plan-implementation confirmation, setup context selection,
and unsupported private requests do not produce desktop notifications.

## Ownership and Ordering

Core owns durable Page Turn notification intents. Main drains and atomically
claims them while their episodes are current, then applies preferences, focus
and OS permission through the shared native notification owner. A restart or
repeated note never creates a second interruption. Migrated waiting episodes
start quietly. Question and approval use the question preference and suppress
while their chat is presented; note-requested notifications use the turn
preference, with the Turn's chat presented in a focused window counting as seen.
A desktop's claim is its own. The host's phone notifications read every Member's
current notifying Turns, claimed or not, tell each episode once to the phones of the
Member whose move it is while that Member is away, and withdraw one still waiting once
its episode moves on. Turns current when the host starts stay quiet there too; see
[Nodex Mobile Behavior](mobile-companion-behavior.md#notifications).

The chat notification feature has five owners:

1. `CodexProtocolNotificationEffects` publishes a typed application occurrence
   only after the canonical conversation transition or pending-request state
   change has committed. Hydration and renderer snapshot projection are not
   producers. Agent Runtime Sessions publish the same occurrences from Main's
   Session activity transitions (see [Agent Runtime Sessions](#agent-runtime-sessions)).
   Every channel, desktop and phone, consumes these occurrences; none derives its own.
2. The host's `UserPresence` answers where people are (see [Presence](#presence)).
3. The pure Codex notification handler decides policy, settings, focus,
   presentation, host, and target renderer; its Main-scoped runtime owns event
   subscription and action admission.
4. `DesktopNotificationRuntime` owns Electron `Notification` instances, exact
   occurrence records, and their native callback lifecycle.
5. `WorkbenchCommandIngress` owns renderer action ingress. Workbench session
   and panel commands perform navigation before any reply or question action.

One raw lifecycle occurrence emits at most one domain event. Owner/follower
renderer state, cold snapshots, and repeated projections cannot create another
OS notification. Re-showing the same native ID replaces the existing native
record; replacement is lifecycle behavior, not producer deduplication.

## Mini

While [Mini](mini-behavior.md) rests, Main skips the desktop banner for a chat's
completion, failure, interruption, approval or question when Mini lists that chat,
whose news it tells with a card, and for a personal Space Page Turn when Mini lists
that Turn's episode; such a chat's [Readback](#readback) shows on Mini too. Mini
rests on screen, or, set to `When active`, off screen until the news it covers
brings it on screen. Resolving a request still withdraws its existing banner.
Snooze notifications, Team Space Page Turns and anything Mini does not list follow
their usual rules. When Mini is focused, shown only by its shortcut, or the screen
is locked, the usual desktop rules apply. Phone delivery follows its own presence
and notification rules.
Mini's cards follow the same [presence](#presence): a chat seen on this desktop has
no card, what a seen chat asked or how its Run ended stays off Mini until the chat
asks or ends again, and a Page Turn whose chat was seen stays off Mini until the
Turn moves on; see [Mini cards](mini-behavior.md#cards).

## Presence

A conversation is **seen** while it is in front of someone:

- a focused Workbench window of the desktop that hosts the personal Space presents it
  while the screen is unlocked; or
- Nodex Mobile shows it on a phone with a live connection.

A locked screen puts no window in the foreground. Locking withdraws foreground
presentation from every window, and unlocking restores it to the focused window,
which counts as presenting its conversations again. Main tracks window
presentation per `(rendererClientId, conversationId, surfaceId)` and the host
tracks phone views per Member and open chat, so closing one duplicate surface or
one phone view does not clear another that remains visible. Stream ownership is
not presentation.

A conversation becoming seen, in a window or on a phone, dismisses all desktop
notifications for it and withdraws a phone notification still waiting for it.
Seen conversations are not marked unread and produce no request notifications. A
phone view belongs to its phone's Member: in a team Space it withdraws and holds
back only what concerns that Member, never another Member's notification.

Presence also answers whether a Member stayed at a computer after an occurrence.
The rule is the same at every computer: input after the occurrence means they were
here, and a locked screen or five minutes without input means they left. The
computers that count are the desktop hosting a personal Space, and every desktop a
Member has connected to the Space, which reports their presence there. A Member is
away once every one of these agrees, and at once when none vouches for them. Phone
delivery uses this answer; desktop notifications do not.

A team host has no screen of its own, so its Members' desktops report for them.
Each desktop with a team Space connected tells that Space's Core, with its own
Device session: every 30 seconds while its screen is unlocked and someone has used
it within five minutes, at once when the screen locks, and once more when five
minutes pass without input; then nothing until they return. A report says only
how long ago the computer was last used, or that it is locked, and speaks only for
its own Device and Member. Core keeps the latest report from each Device in memory,
forgets it after 90 seconds, and never counts a revoked Device, an expired session
or a removed Member; a restart forgets them all. The host reads a Member's
presence under its lease and checks again at least every 30 seconds while it
waits, so a Member who comes back is noticed within about a minute.

## Child Classification

A conversation is a child when either source of provenance is present:

- its direct `parentThreadId` is non-empty; or
- app-server `source.subAgent.thread_spawn.parent_thread_id` is non-empty.

Every notification family is suppressed for real child conversations. A child
question is not relabeled as a parent-task notification.

No blanket exclusion applies merely because a top-level conversation is
ephemeral, system-sourced, or a side conversation. `realtime_voice` suppresses
turn completion only. Internal helpers that are real children remain excluded
by provenance.

## Settings

The two app preferences are independent:

- `turnMode: "off" | "background" | "unseen" | "always"`, shown as `Never`,
  `When Nodex is in the background`, `When the chat isn't in view` and `Always`
- `questionsEnabled: boolean`

Defaults are `unseen` and `true`. They persist under:

- `thread_notifications_turn_mode`
- `thread_notifications_questions_enabled`

System notification permission is separate from these preferences. A denied
OS permission does not rewrite app preferences, and disabling task
notifications does not change OS permission.

## Turn Policy

Turn policy is evaluated in this order. Steps 1–6 decide whether the occurrence
is worth telling anyone and are shared by every channel; steps 7–10 belong to the
desktop.

A managed chat's Page Turn supplies its notifications. The host resolves managed
membership from the occurrence Session or the exact native host/root binding before
any channel decides. Both channels suppress its chat-level notifications for terminal
turns (reason `managed`), questions, approvals and reminders. The Host still observes
the chat for derivation of its Page Turn. See [Nodex coordination](nodex-coordination-behavior.md#nodex-in-the-inbox).

1. non-default hosts do not emit turn notifications;
2. for a completed or interrupted Turn, an Automation decision of `DONT_NOTIFY` suppresses;
3. for a completed or interrupted Turn with no Automation decision, a heartbeat
   decision of `DONT_NOTIFY` suppresses;
4. real children suppress;
5. `threadSource === "realtime_voice"` suppresses;
6. a terminal-specific pending continuation suppresses;
7. `turnMode === "off"` suppresses;
8. `turnMode === "background"` suppresses while any Workbench window is
   foregrounded;
9. every mode but `always` suppresses while the conversation is seen;
10. otherwise show.

By default window focus alone does not suppress. A person reading one chat is
told when another finishes, whether they or an Automation started it: the chat in
front of them is the only one they are known to have read. `background` is the
quieter choice for people who rely on the chat list while Nodex is in front, and
`always` also notifies for the chat in view.

Pending continuation is exact to the terminal state:

- a loading queued resource or unpaused queue head suppresses `completed` and
  `failed`, but does not suppress `interrupted`;
- an active thread goal suppresses `completed` only;
- a latest merged turn that is still `inProgress`, any running collaboration
  agent, or any active descendant suppresses every terminal state;
- a pending steer does not suppress on its own.

A chat its Member snoozed or settled notifies them of a completion only when it
[needs them](../../CONTEXT.md#needs-the-person), which also brings the chat back. Any other
completion stays silent on the desktop and the phone: a settled chat stays settled and read, and a
snoozed one waits, unread, for its time.

An Automation's saved notification preference takes precedence over the
heartbeat decision: **Every run** reports every finished run, and **When it has
something to report** lets the run decide. A quiet completion produces no desktop
notification or phone push and leaves the chat's unread state alone. A failed
Automation run notifies through its Automation's Problem instead.
Questions and approvals still ask for attention as soon as the chat needs them.

The title is the normalized task title, falling back to `Turn complete`. The
body prefers the heartbeat notification message, then heartbeat-visible text,
then the final assistant message, and finally `Nodex finished a turn.`. Turn
notifications may expose native inline reply.

## Request Policy

An input request is shown only when:

- the corresponding app preference is enabled;
- the conversation is not a real child; and
- the conversation is not seen.

Request policy does not consult `turnMode`. A foreground app showing another
task does not suppress the request.

Request presentation is:

| Raw request   | Title                           | Body                           | Native actions  |
| ------------- | ------------------------------- | ------------------------------ | --------------- |
| input request | task title or `Need your input` | singular/plural question count | none; open only |

The current production app-server source is the singleton local host. Request
events and actions retain a host-qualified contract so a future real host
source can register without changing request semantics. No synthetic remote
producer is created by the notification subsystem. Only the local host emits
turn completion.

## Request Resolution

Every raw `serverRequest/resolved` withdraws native request UI, including when
the canonical request reducer has no matching live request. Main attempts exact
dismissal of the question family:

- `question-${hostId}-${requestId}`

A conversation becoming seen dismisses all notifications for that conversation.
Window disposal dismisses records targeted to that renderer. The native runtime also supports exact notification-ID and exact
navigation-path dismissal.

## Native IDs and Presentation

Stable public IDs are:

- `turn-${turnId}`
- `question-${hostId}-${requestId}`

Public IDs intentionally preserve the native contract. Main separately indexes
each occurrence by family, host, conversation, and strict scalar request ID, so
numeric `73`, textual `"73"`, and equal public IDs in different conversations
cannot replace or resolve one another.

Main converts title and body to single-line plain text at native delivery.
Markdown structure is preserved until parsing, so fenced code, readable link
labels, and text after code blocks survive. Citation payloads, directive
attributes, script/style blocks, HTML tags, and excess whitespace are removed.
The reply's plain text is submitted to the operating system, which controls its
visible preview; notification presentation adds no fixed character limit.
It caps native buttons at four, uses `timeoutType: "never"` for
question notifications, enables reply for turn notifications only, and uses
the Nodex notification sound on macOS when the packaged resource can be
staged.

Click, button, reply, native failure, close, replacement, route dismissal,
renderer disposal, and shutdown cleanup are idempotent. Constructor/show/close
and callback-cleanup failures are isolated to their occurrence. The first
native action consumes its callback record; later callbacks from the same
native instance do nothing.

## Target Renderer and Focus

Main selects one live renderer for each notification:

1. the latest renderer whose presentation surface actually contains that
   conversation;
2. the last-focused live Workbench window;
3. the first remaining live Workbench window.

Main can show notifications while Nodex is running without a Workbench window,
including after a background login. Clicking one opens or focuses a personal
Workbench and waits for it to be ready before opening the notification's
target in the original Space. When a notification already has a target window,
an `open` click restores, shows, and focuses it. Inline reply is available for
`turn-complete` notifications with a target window and acts without forcing focus.

## Navigation and Actions

Every native callback carries `hostId`, actual `conversationId`,
`navigationPath`, optional `activateTabId`, and strict `requestId`.

- A root notification navigates to its attached task session. A Page Turn names its
  chat the same way, so it targets the window showing that chat and is dismissed once
  the chat is seen; its Page and episode travel along for when the chat cannot open.
  That fallback never moves someone who has gone elsewhere in the meantime.
- A side chat never opens as a Scene of its own. Its notification navigates to
  the conversation it was opened from and selects its side-chat tab there:
  `sidechat:${conversationId}` names a remote native side Thread, and
  `sidechat-session:${sessionId}` names a Runtime side chat's Session.
  If its tab is closed, Workbench reopens it without starting a new side
  conversation; a side chat that no longer exists leaves the source selected.
  A reply goes to the side chat, not to its source.
- Navigation must complete before reply or question execution.
- Reply trims only surrounding whitespace, preserves the user's Markdown and
  type-like text, and starts a turn through the manager for the payload's exact
  host.

Native ingress enters through `WorkbenchCommandIngress`; it is not converted
into request-tick props or handled by a global conversation controller.

## System Permission

Main reads the running application's native authorization before delivery. On
macOS, the native bridge queries `UNUserNotificationCenter` inside Electron's
process so permission belongs to the same bundle that sends notifications.
Only an undetermined permission triggers an authorization request, and delivery
waits for its result. Concurrent requests share the authorization gate. Every
later delivery reads the current system decision again, including changes made
outside Nodex. Authorized and provisional permissions permit delivery; denied
permission releases the notification occurrence without attempting native delivery.

Notification settings show the macOS authorization separately from the two app
preferences. An undetermined permission can be requested there; a denied
permission offers an action to open System Settings. Returning to Nodex refreshes
the status. Browser notification permission is unrelated and is never requested
by the task notification flow. `Notification.isSupported()` is only a platform
capability check.

macOS authorization belongs to the running application bundle, independently of
the Nodex Profile. A development Electron instance and an installed Nodex app
can have different authorization and signing identities. A rejected delivery
leaves the task's completion and pending question intact; it removes only that
notification's callback record. Resolving a question, disposing its window,
replacing an occurrence, or shutting down while authorization is pending prevents
that obsolete occurrence from appearing after permission is granted.

## Observability

Main logs structured suppression reasons, dropped occurrences with no live
target, denied/unavailable authorization, and native authorization, construction,
delivery, close, and callback-cleanup failures.
These logs must not contain prompt bodies, approval commands, or user replies.

On macOS, `UNErrorDomain error 1` means UserNotifications did not allow the
delivery. This identifies a native notification failure, not a failed Agent Run.
Check authorization and signing for the actual running bundle; the error alone
does not establish why authorization is unavailable. Do not infer native
permission from the renderer's browser permission or platform support check.

## Asynchronous Question Actions

A live asynchronous Agent message produces one question notification for its first question,
scoped by host, Thread, Turn, and question identity. Its body is `Nodex has a question`.
It uses the ordinary question preference and seen-conversation suppression rules.
History loading and repeated item completion do not produce another notification.

Opening the notification first navigates to its Thread, then opens the question panel only
if its Turn is still running. It has no inline reply or blocking-request identity. A stale
notification cannot send text or start another Turn. Accepted answers and Turn completion
dismiss the corresponding question notifications; seeing the conversation also dismisses
notifications through the ordinary visibility boundary.

## Agent Runtime Sessions

A Runtime-bound Session uses the same families, settings, policy, copy and
target selection. Its conversation identity is the Session's root Thread, its
title is the Session title, and its host is the local host.

- `turn-complete`: the root's foreground Run ends completed, failed or
  interrupted, including an automatic wake Run after delegated results. A
  cancelled Run counts as interrupted; a Run rolled back by conversation rewind
  does not notify. Live delegated or background work, a delegated result
  that will wake the root, or a live [Wait](chat-waits-behavior.md) the chat holds
  is a pending continuation for every terminal state; a queued follow-up that
  starts next suppresses completed and failed but not interrupted. These are the
  same facts that keep the chat in the Working lane. A Run with a pending
  continuation does not hand the chat back to its person: it leaves the chat's
  unread state and place in the chat list alone, and its failure asks for no
  one. Whatever carries the chat on tells its person when it ends. The body is the ended Run's last root assistant reply, read from its durable
  outcome by exact Run identity whenever the Run has no pending continuation.
  This remains available after native execution authority is released, including
  failed or interrupted Runs. A newer Run or child reply cannot supply its body;
  an absent reply uses the ordinary completion fallback. Missed terminal status
  is also read from that outcome. Delegated children never notify on their own.
- `question` and `approval`: the Session starts waiting for user attention or gains another
  pending request; an execution approval uses the approval family. Root approvals and live
  questions notify immediately. A waiting episode that changes between a question and an
  approval replaces its notification. An asynchronous root question notifies
  once its Run stops working, including when the provider turn ends. Live delegated
  approvals and delegated questions handed to the person roll up to the root chat under
  this same policy. Agent-owned child questions and provider-native child requests do not
  independently notify the person. Side-chat attention notifies through the source Session, whose own
  Runs still end and notify as they would without it. The Session's own attention replaces
  turn completion while it waits, so a question revealed at turn end produces one
  question notification. One identity follows the waiting episode across Run changes and is
  withdrawn when the Session stops waiting.

Questions, approvals, and completions that hand the chat back to its person (no
pending continuation and no quiet Automation decision) mark the Session unread in
Core unless its conversation is seen or the Session is archived. A Runtime conversation reports its presentation through
the same registry as native chats, so a visible root is not marked unread;
showing a delegated child does not present its root. Process
restarts and missed observations reread activity without producing notifications.

Its navigation path names the Session (`session:<id>/thread:<root>`), so opening
the notification selects that Session directly rather than resolving a native
Thread, and a reply is an ordinary follow-up through the Session's execution
owner.

A side chat's completion uses its own conversation, title and reply,
but its navigation path names the source Session it was opened from and it
selects the side chat's tab there, so the reply is read beside the source
conversation. Whether a Session is a side chat and which Session it came from
are read from Core's execution binding, not from live activity. A side chat
whose source cannot be resolved does not notify. A reply its person has in view
in neither the side chat nor its source turns the source unread as well, so the
source's row leads back to the side chat, whose tab keeps its own unread dot
until the reply is seen. A question or approval a side chat asks through its source
marks the source the same way. Such a mark only leads to the side chat: the source's
own conversation has nothing new, so no surface presents the source's last reply as
news because of it. Once the source has news of its own, the mark is its own.

## Readback

A Readback is the agent's opening statement for a Run a person started, shown in the window
they moved to, so a misunderstanding can be caught before the agent acts on it. It is an in-app
card: it never reaches the operating system or a phone and never marks a chat unread.

**What it says.** The Run's first assistant message that comments on the work rather than
answering it: one its Agent marks as commentary, or one an action follows in the same Run (a
command, file change, tool call or delegation). A message that ends the Run is its answer, so a
Run that only answers has no Readback. Only the Run's root execution speaks for it; delegated and
provider-native children never do. The text is the agent's own Markdown, unedited, up to 4,000
characters, and it never changes once chosen.

**When it appears.** Every condition holds:

- Readback is on: Settings → General → Notifications, independent of the turn and question
  preferences and of system notification permission, and on by default;
- a person's own message started the Run, from any surface: a chat's composer, the Agent Dock, a
  phone or a notification reply. Automations and their heartbeats, other agents, automatic wakes
  after delegated results, and work Nodex starts on a person's behalf, such as routing an Inbox
  message or starting a Page's work, never produce one. Steering does not change a Run's origin,
  and a restarted Run keeps the origin of the Run it continues;
- the chat runs on this computer through the Agent Runtime and is not archived;
- the conversation is not [seen](#presence) when the statement arrives: someone still looking at
  the chat has already read it.

Process restarts, Runtime reconnection, snapshot reloads and history loading never produce a
Readback. A side chat's Readback uses the side chat's own conversation and title, opens its source
chat with the side chat's tab selected, and sends Stop and Reply to the side chat. Chats running
on another host have no Readback.

**Where.** Main sends it to exactly one surface. While [Mini](#mini) stands in for the chat, it
shows there as a [five-second glance](mini-behavior.md#glances) with Stop and a Reply that
redirects the Run. Otherwise it goes to one window, chosen as a notification's
[target renderer](#target-renderer-and-focus). Cards stack at the window's trailing
edge under the titlebar, newest first and at most three: a newer Readback of the same chat
replaces its card, and the oldest card leaves when a fourth chat's arrives. Cards float above the
workspace and below menus, tooltips and dialogs.

**The card.** It shows the chat's live status glyph, title and Project, then the statement
clamped to five lines. Pointing at or focusing the card shows the whole statement and its actions:
`Stop` while the card's own Run is working, and `Reply`. Clicking the title or the text opens the
chat as its notification would; links in the text open as links. Escape leaves a reply first,
then dismisses the card.

**Time on screen.** In a window, a Readback stays for eight to twenty seconds depending on the
statement's length. The clock runs only while the window is focused and no card in the stack is
pointed at or focused. At least two seconds remain once attention leaves. A card being replied to
stays while its reply holds text or has focus. Moving on from an empty reply lets the clock run again.

**Stop and Reply.** Stop interrupts exactly the Run the card describes, never a later Run of the
same chat, then opens Reply. Reply sends to the chat that spoke without opening it. While the Run
is working, the chat's Agent takes it the way it takes guidance mid-Run: steering when it can,
otherwise stopping and restarting with it, otherwise as the next message. After the Run has ended
it starts the next one. A sent reply shows `Sent` before the card leaves; a failure is a toast and
the card stays.

**Withdrawal.** Main withdraws a card when its conversation becomes seen in any window or on a
phone, when its Run ends while the card's window is in the background or while it shows on Mini,
whose card then tells how the Run ended, when the chat is archived or deleted, and when Readback
is turned off. A Run that ends while the window is focused leaves its card to finish its time,
its status glyph showing how the chat stands.

While a working chat lists no steps, its sidebar hover card shows its active Run's Readback,
whether or not a card was shown; see [Workbench Shell](workbench-shell.md).

## App badge

The app icon shows how many chats the chat list shows as unread to you, across
every Project of every Space this desktop has open: its personal Space and each
team Space it has joined. Each Space's Core counts its own chats with the chat
list's membership rules and your own unread state there: root chats that are not
side chats, decision runs or archived, in no Project or an unarchived one.
Delegated children and side chats never add to it, and another Member's unread
chats never do. One read per Space keeps its part current.

The badge follows every chat organization change, Project change and Core
restart or reconnection in each Space, whichever window, phone, Agent tool or CLI
made it, and does not depend on window focus. A team Space that cannot be read
keeps its last count until it can; leaving it takes its chats out. On macOS it is set through the notification center, so it
appears only while Nodex may notify and the system's Badges switch for Nodex is
on. Linux launchers that support counts show it; Windows has no app badge. The
first count after launch replaces a badge an earlier run left behind, and
closing the Profile clears it.

## Chat snoozes

A Member can snooze any open chat, including one asking for a question or approval.
The snooze defers that request. Core records when it was set, unpins the chat, and
sets the same return time on the Member's current Inbox Turn if this is its Active
chat. A snooze may have no return time: it then ends only when the Member wakes the chat
or one of the events below ends it, and it delivers no notification. Wake on either surface ends both deferrals. Pinning, settling, archiving, or
the Member sending a message ends their chat snooze.

The chat [needing its Member](../../CONTEXT.md#needs-the-person) after that time wakes the snooze for
the Member whose attention Core records. The desktop and Space host Runtime observer
currently record attention for the Profile's local Member. Each Member's snooze
linked to a Page Turn also retires when that Member's episode changes. An ordinary
completion preserves the chat snooze and notifies nobody.

At its chosen time, Core claims the exact snooze before delivery and records a Woke
marker. The Member's next view, message, settlement, or snooze clears the marker.
An early Wake leaves no Woke marker. Core retains unfinished unread delivery across
a host restart or unavailable native identity. A concurrent reschedule survives and
another timer, window or restarted host cannot deliver the consumed snooze again.

One Profile-scoped Desktop owner arms a single timer for the earliest return time. Core
organization changes re-arm it. Startup, restored Core connectivity and system resume
catch up overdue snoozes without periodic polling. A seen conversation consumes the
snooze without an unread write or notification, using the same [presence](#presence)
as Session task notifications.

Otherwise delivery uses the same unread owner as `set_session_unread`: Core for
Runtime Sessions and threadless drafts, authenticated Codex identity read state for
native Threads. Its notification title is the chat title and its body is
`You asked to come back to this chat.` It is open-only and navigates directly through
`session:<id>/thread:<root>` to the Session. Drafts retain their Session identity.
Native notification attempts settle before presentation and are not replayed after
restart. System permission or process termination can prevent visible delivery.
The existing turn notification preference and native authorization gate apply;
suppressed or denied presentation does not undo the unread transition. Seeing the chat
dismisses its snooze notification through the ordinary notification lifecycle. The
Member who snoozed the chat receives the notification on their phones while they are away; see
[Nodex Mobile Behavior](mobile-companion-behavior.md#notifications).

Handback updates intake and its badge without creating a desktop notification of
its own. Turn notifications continue to depend on current Member episodes.

## Failed wakes

A chat's [Wait](chat-waits-behavior.md#how-a-wait-ends) wakes it with one message. When that
message cannot reach the chat after three attempts, nothing carries the chat on any more, so it
comes back to its person the way a failed Run does: it rises among their open chats, reopens when
it was Done, ends an earlier snooze and turns unread unless they have it in view. A side chat they
see in neither chat turns its source unread.

The Host then tells them once. The title is the chat's title and the body names what the chat
waited for, such as `Nodex couldn't wake this chat after waiting for CI on PR #374.` It is
open-only and opens the chat, a side chat as a tab of its source. It follows the turn
preference's `Never` and `When Nodex is in the background` choices, but having the chat in view
does not hold it back: nothing in the chat shows that its wake never arrived. A managed chat
tells its Owner through its Page's Stalled Turn instead. Phones hear about it as a chat that needs
you, addressed to whoever last asked the chat for work; see
[Nodex Mobile Behavior](mobile-companion-behavior.md#notifications). The chat's summary keeps the
Wait with `Wake again` until the chat runs again; see
[Chat Waits](chat-waits-behavior.md#how-a-wait-ends).

## Inbox returns

When a deferral expires, its message or Turn returns if the same episode still
needs the Member. Core
records a notification intent for that Member. The notification uses the Page's title and
says `Back in your Inbox`. Desktop applies the Member's notification preferences and
opens the Inbox at the message on activation. The Member's phones can receive the same
notification through push. A Page in Done or Canceled, or a message that has been handled,
erased or archived, produces no notification. Returning a message by hand is quiet.
