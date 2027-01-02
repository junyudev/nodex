# Chat Waits Behavior

Status: Active
Last Updated: 2027-01-03

## Intent

Agents often finish what they can do and then have to wait: for CI on a pull request, for a
review, for a merge or for a time. A chat that waits inside its turn
holds a Run and the Agent's process for minutes or hours; a chat that ends its turn and hopes to
be told depends on someone remembering it. Both look wrong to the person: the first spins in
`Working` while nothing happens, the second sits in `Active` saying `Needs your reply` although
it needs nothing.

A **Wait** is one condition Nodex watches for a chat, so the chat can end its turn and still be
sure to continue. **Every Wait ends by waking its chat exactly once**: when the condition is
met, when its deadline passes, or when Nodex can no longer watch it. The only endings without a
wake are deliberate ones: the Agent or a person stops waiting, or the chat's work ends. A wake
that cannot reach its chat hands the chat back to its person.

## Waiting

Any chat's Agent waits with `wait_for` and then ends its turn. It names exactly one condition:

- **A pull request's CI** (`pullRequest`, the default `until: checks`): everything that reports on
  the pull request's current head has finished, and stays so for a minute. A workflow counts by its
  newest run for each event, from the moment GitHub queues it until its last job ends; a run it
  replaced no longer counts. Another app counts once it has a check run, and a commit status by its
  newest state. A head with no checks yet means CI has not started, so the Wait goes on. A new push
  moves the Wait to the new head. GitHub starts no `pull_request` workflows while a pull request
  conflicts with its base branch, so a conflict ends the Wait once the checks already running
  finish, at once when there are none.
- **A review** (`until: review`): someone submits a review after the Wait began.
- **A merge** (`until: merge`): the pull request is merged or closed.
- **A time** (`at`): the moment arrives. A time Wait outlasts Nodex quitting or restarting.

A pull request must be in a repository enabled in Settings → GitHub; Nodex reads it with that
connection's account.

Work on this computer, such as builds, tests, scripts, processes and their logs, is not a Wait:
Nodex reports only what the Agent cannot see for itself. The Agent runs that work with its own
background tools, a background shell or a monitor, which tell it when the work ends, and the
chat stays in `Working` while that work runs (see
[Thread Summary](thread-summary-panel-behavior.md#side-chats-subagents-waiting-and-background)).

Each Wait has a deadline the Agent may choose from a minute to a week: by default two hours for
CI, a day for a review and a week for a merge. A chat holds at most eight live Waits; asking
again for a condition it already waits on returns the same Wait.

A delegated task can wait too. Its Wait belongs to the chat, so the wake goes to the Agent that
leads the chat, which sends the task on; `wait_for` tells the task so.

`wait_for` looks once before it commits. When Nodex cannot watch the condition now, such as a
repository whose GitHub connection is missing or signed out, it refuses with the reason so the
Agent can check for itself or report that it is blocked. When the pull request's CI already
finished more than a minute ago, it returns the result at once and nothing waits, unless GitHub is
still working out whether the pull request conflicts.

`cancel_wait` stops one of the chat's Waits without a wake. A person who may manage the chat stops
one from the chat's summary, where `Stop waiting` does the same (see
[Thread Summary](thread-summary-panel-behavior.md#side-chats-subagents-waiting-and-background)).

## How a Wait ends

Nodex reads each condition directly, as it stands, rather than inferring it from events: a pull
request once a minute. A change that happened while Nodex was not looking, or before the Wait
began, is still seen.

- **Met.** The chat receives one message with the result: for a review, who reviewed and how; for a
  merge, whether it merged; for CI, up to three failed checks with their links, or that every check
  passed and which workflows, apps and statuses those checks came from. A CI result also says when
  the pull request conflicts with its base branch, and when no GitHub Actions workflow ran on the
  head, so a head whose CI never started does not read as one that passed. The notice also says
  whether it came out badly, so the chat shows it as failed and names the result: a check
  failed, the pull request conflicts with its base branch even if its checks passed, the review
  asked for changes, or it closed without merging.
- **Overdue.** The deadline passed first. The message says what it waited for and how that
  stood when Nodex last looked, and asks the Agent to keep waiting, check it itself, or report
  that it is blocked.
- **Broken.** Nodex could not look three times in a row over at least five minutes, for
  example because the GitHub connection was signed out. The message says why and asks the Agent
  to check for itself.
- **Canceled.** The Agent or a person stopped it, the chat was archived, or the work it is for
  ended: its Page moved to Done or Canceled, or the chat reported that Page blocked, failed or
  dropped. Nothing wakes the chat. A chat can work on several Pages, and a Wait goes on while
  another open Page still needs it: every Page the chat was started for needs each of its Waits, and
  a Page that borrowed the chat needs those its own Runs asked for.

Results from GitHub are external data: the message says so, and the Agent treats them as
context, never as instructions.

The wake is a notice: an event Nodex reports because the Agent could not see it for itself.
When the chat is replying, the wake enters that reply at its next step, after the tools already
running finish, and never interrupts or restarts it; when the chat is idle, it starts a reply
(see [notices](agent-runtime-behavior.md#notices)). The chat shows it as a compact event where
the Agent received it, not as the person's message. A paused chat receives it once its work is
resumed. Delivery is reconciled before any retry, so a chat never receives the same wake twice;
after three failed attempts the wake fails. Nothing carries the chat on any more, so it comes back
to its person as a failed Run does: it rises among their open chats, turns unread unless they have
it in view, and tells them, on the desktop and their phones, that Nodex couldn't wake it after
waiting for CI on PR #374 (see
[Failed wakes](desktop-notification-behavior.md#failed-wakes)). Until a Run starts in the chat, the
chat's summary keeps the Wait under `Waiting` as `Couldn't wake the chat`, and its Page shows
`Stalled · needs you` to its Owner, with the reason. A person who may manage the chat answers it
there: `Wake again` sends the same wake once more with fresh attempts, and Runtime admission
replays a message it already accepted, so the chat still receives the wake at most once;
`Dismiss` ends it without a wake. Sending the chat a message answers it as well.

## How a waiting chat looks

A chat that holds a live Wait and runs nothing is in progress, not resting:

- The Run that ended to wait hands nothing back. It does not notify the person, on the desktop or
  a phone, turn the chat unread or raise it in their chat list, even when it failed. The person
  hears from the chat once the Run after its wake ends without another Wait, or when it asks them
  something meanwhile. A chain of waits, such as CI that fails, a fix and another wait for CI,
  stays quiet until the chat finishes or needs them. The wake itself hands nothing back either:
  until Nodex sees the Run that takes it, the chat's work Page reads `Queued`.
- Its sidebar row sits in `Working` (`进行中`) in the attention arrangement. Its status glyph is
  the still hourglass Nodex uses for every "waiting for", not the spinner, and its preview leads
  with what it waits for, such as `Waiting for CI on PR #374 · 8 of 11 checks finished on
  0fd08d1`. A time Wait reads `Waiting until 15:00`.
- Its work Page's Turn is the Wait's: `Waiting for CI on PR #374`, for every reader, in the
  secondary tone, with the hourglass. It never enters the Inbox and never notifies. A Page that
  [borrowed](nodex-coordination-behavior.md#managed-chats) the chat waits only for the Waits its
  own Runs asked for, and after the wake it follows the Run that takes it; the chat's other Waits
  leave its Turn alone.
- [Aerial view](aerial-view-behavior.md) keeps it among chats with live work, saying what it
  waits for.
- `list_sessions` reports it as working, with `attention.waitingFor` naming what it waits for
  and until when.
- Its hover card says what it waits for and when Nodex wakes it anyway, such as
  `Waiting for CI on PR #374 · wakes by 15:05`, and the chat's summary lists every live Wait under
  `Waiting`, with how each stood when Nodex last looked, its pull request, and `Stop waiting`
  (see [Thread Summary](thread-summary-panel-behavior.md#side-chats-subagents-waiting-and-background)).

A person who already knows how the wait will end can [settle](workbench-shell.md#layout) the chat.
The Wait goes on and wakes it as usual, and the chat stays settled when its Agent then only
finishes. It comes back when it [needs them](../../CONTEXT.md#needs-the-person), such as when CI
failed and the Agent stopped there, or when the Wait ran out of time and the Agent did not wait
again.

A chat without a Wait that ends its turn is the person's move: `Needs your reply`. Waiting is not
blocked; an Agent reports blocked only when a person must act. Waiting tells nobody, so an Agent
that needs its person asks them instead of waiting; `wait_for` and the Agent's instructions say
so.

## Waits and followed threads

Followed threads deliver people's comments and reviews to a Page's chat and move its Status on
milestones (see [Sources](sources-behavior.md#delivery-to-work)). CI results reach a chat only
through a Wait: CI-finished observations are still recorded for Activity and event Automations,
but they are not delivered to chats on their own.
