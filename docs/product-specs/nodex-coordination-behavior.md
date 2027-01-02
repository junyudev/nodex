# Nodex Coordination Behavior

## Intent and authority

Running many Agent chats at once makes the person the bottleneck: every chat finishes, asks,
fails or stalls on its own. Nodex takes that coordination on without becoming another chat to
watch. It routes every Inbox message, derives whose move each piece of work needs, and tells the
person only when they must act or can use a result. The aim is the right help at the right time
and nothing at any other time.

Rust Core owns decision runs and the requests they settle, Managed chats, Work reports, Agent
work, Prerequisites, Page Turns and every Inbox record Nodex writes. The Desktop Host starts
decision runs, observes chats, starts work automatically and delivers notifications. Agent
Runtime owns each decision run's conversation like any chat's. The renderer presents intake,
Turns, answers and controls.

See [ADR 0090](../adr/0090-nodex-decides-in-single-purpose-runs.md), which supersedes the
persistent Coordinator chat of [ADR 0078](../adr/0078-nodex-coordinates-managed-work.md), and the
[Inbox behavior](./inbox-behavior.md) it extends.

## Nodex

- Nodex is what the app does for the person, not a chat they keep. It has no conversation of its
  own: nothing in the sidebar, chat lists or search is Nodex, and nothing needs to be opened to
  see what it did.
- Each judgment that needs a model runs as a **decision run**: one short Agent run started for
  one request, with only that request's context and the tools to answer it. Routing an Inbox
  suggestion request and assessing an event Automation are decision runs. Core binds the run to
  its request, and only that run may settle it. No context carries over between runs; everything a
  decision needs comes in its request.
- Decision runs use the Agent and model chosen under `Nodex runs on` in Inbox settings and work
  in a Nodex-owned folder, never one created per request. They never appear among chats and get no
  generated title.
- Every decision says why and links to its run. A suggestion shows its rationale. In Activity, a
  routed message, answered question or Automation assessment offers `How Nodex decided`, which
  opens its read-only transcript. When the request ends, a run that is still working may finish
  its last words for up to ninety seconds; after that Nodex stops it and withdraws its open
  requests. A run that already finished is left as it ended.
- Standing instructions reach each decision run: route but never do the work, never rewrite a
  request it starts on its own, attach a message to an existing chat only on an explicit reference,
  and keep every note short.

## Routing

Every suggestion request in the Inbox is answered by its own routing decision run, under the
same rules, fences, time budget and failures as before (see
[Suggestions](./inbox-behavior.md#suggestions)). Requests run side by side up to
`Suggestions at once`. Paused requests keep their reserved slots until they resume or end.
Event Automation assessments have their own budget of eight reservations. An assessment still
waiting to start five minutes after handoff fails and frees its slot. A routing request reaches
its run once, and its time counts from when that run starts. An answer that arrives after its time ends, or after the request was replaced, records
nothing. A form the run gets wrong is returned to it to correct, so a correctable mistake does not
fail the request. A run that ends without answering is asked once more in the same run; a second
unanswered ending fails the request.

The request names the eligible Projects and chats, the work already dispatched for its messages
and any explicit references, so a message that clearly continues ongoing work goes to that work's
chat. Replies to Nodex answers carry the answer with them.

Work handed to a Project chat is that Project's card. Confirming a new chat moves
the message Page into the Project's primary Database in the same decision; sending
a Page still in the Library Inbox Database to an existing Project chat does the
same. It receives the Project's Page key, appears in its Database and follows the
handling's Status while keeping Owner, Assignee, Workspace and thread follows.
Plan steps are created in their chosen Projects' Databases. Projectless chats keep
their Pages in the Library Inbox Database. The original entry keeps its intake
provenance, and Activity records where the work went.

A new-chat or send-to-chat suggestion's prompt is a short routing note: the chat receives the
messages themselves unchanged, so the note only says what to do with them. A routing note has at
most thirty words. Nodex marks each such suggestion that answers a request the person themselves
clearly made, and those carry no additions; Nodex corrects an overlong note, or additions on a
marked suggestion, before the suggestion can be recorded.

### Decisions Nodex makes without asking

`Nodex may, without asking`, in Settings and as `Without asking` in the Inbox panel, decides
what happens to Nodex's advice. Every kind is off by default, so every suggestion waits for the
person. Each kind the person turns on lets one kind of advice take effect at once:

- **Start what I clearly ask for:** a new-chat or send-to-chat suggestion that Nodex marked as the
  person's own clear request, for a message the person wrote and has not changed since, starts
  without its optional additions. The card says where the work went, such as `Nodex is starting a
  chat in Nodex`, and Activity says `Sent “<message>” to a new chat on your request`.
- **Return follow-ups to their chats:** a follow-up an Agent left goes back to that chat, or a fork
  of it, as Nodex advised.
- **File messages:** Add to Todo, Save to Notes, filing in a Project and Mark done.
- **Answer chats waiting on me:** the reply or answer Nodex advised for a chat waiting on the
  person, when they asked for Turn advice.

Plans, Snooze, accepting work, starting ready work and settling a chat always wait. While suggestions are off the
switches are unavailable. Turning a kind on never acts on advice written before it.
[Inbox Behavior](inbox-behavior.md#what-nodex-decides-without-asking) owns the exact conditions.

Nodex proposes Later when the message asks the work to wait until a resolvable time.
The routing request supplies the current time and time zone so Nodex can propose a future
instant with an offset. An indefinite request to wait gets Keep. Later always waits for
confirmation. The Member can confirm with a different time, including when the proposed
time has passed. A chat suggestion offered while its requesting Member has the message
deferred waits for review even after the message returns.

## Managed chats

A chat that Nodex hands work to is managed: every chat an Inbox dispatch starts or continues,
every chat a Page start or plan step opens. It stays managed for its life. A managed chat's Page
Turn speaks for it, so the person hears from the Page, not from each finished turn.

A Page’s active chat covers its whole conversation when it was started for the
Page. Sending the Page to an existing chat borrows that chat for the Run that
takes the delivery. The Page stays queued until that Run starts. Its Turn,
Status, notes and notifications follow work from that delivery. Sending a
reply to a borrowed chat gives the Page the Run that takes the new reply. A live
answer can resume the Run that asked. An explicit `report_work` or
`follow_thread` with role `own_pr` moves the scope to the Run that reported.
When that work [waits](chat-waits-behavior.md) for something outside the computer, the Page
follows the Run that its Wait wakes.
The linked chat still shows its current chat-wide activity. See [ADR 0091](../adr/0091-borrowed-chats-work-on-the-runs-they-are-given.md).

The root Agent of a managed chat receives work instructions on each turn. It reports
when the Page's work is ready for review, blocked, failed or unnecessary. Delegated
Agents return their results to the Agent that delegated the task. The root calls
`report_work` once with the outcome, a short summary and evidence.

Ready attempts In Progress → In Review. Review becomes the person's turn after the
chat and its execution tree go quiet. An unavailable chat keeps the last confirmed
quiet Run. When a whole-chat binding starts a later Run, including
a continuation after delegated work, its ready report stops being current. In a
borrowed chat, only a later Run for that Page can supersede the report. A Page that
entered In Review on that report returns to In Progress. The root Agent reports again
when the new round is done. Dropped attempts Triage/Todo/In Progress → Canceled. Blocked
and failed leave Status unchanged. Each automatic move requires the expected predecessor
and no person Status edit since that attempt began. An older chat's report remains evidence
and cannot move a Page whose active chat has changed. Nodex also records work facts for
collection Pages, where there is no Status to move.

Nodex observes every active chat and turns what it sees into Page Turn facts. For a managed
chat that means:

- a report of its work;
- a question or approval waiting on the person, including a question that remains answerable
  after its turn ends;
- a completed Run for an In Progress Page assigned to an Agent, with nothing
  reported and nothing waiting, which makes the Owner's reply next. In a whole
  chat the Run must have begun after the chat became active on the Page;
- a failure;
- an apparent stall: an Agent in its work owes the next step but has shown no progress for twenty
  minutes, with nothing waiting on the person.

A managed chat stays working while its root or any delegated task, native subagent,
workflow or continuation is running or queued. Nodex observes the tree before it
records an ended turn or failure and uses tree progress to decide when work has stalled.
A root waiting on delegated work that is still making progress has not stalled. Nor has a chat
whose Agents are only waiting on commands, whether a command runs inside a turn or in the
background, as a background command or Monitor that will wake the chat: Nodex cannot see a
command's progress. The stall clock restarts when that wait ends. A running command never hides
an Agent that owes the next step outside a tool call.
Live delegated approvals and questions
handed to the person count alongside root requests. Questions still owned by a delegating
Agent stay out of person attention. Page Turns and Inbox share this rollup.

A pending question remains Attention until answered, dismissed or no longer answerable.
An ordinary message from the person dismisses earlier optional questions waiting on them
in that chat, including those handed to them by delegated tasks. Ending a Run alone leaves
its questions open. A turn that ends with a question still
waiting on the person produces no unreported-turn update.

Nodex reads each chat's current state, without its transcript, when the chat changes, whenever
chats are invalidated, and every two minutes. Each observation records the state, pending requests,
queue, terminal outcome, stall and person-stop facts, and a short excerpt of the chat's last reply.
After a restart the saved observation stands until fresh state changes it. A working Run starts
with a fresh stall clock. An ended Run keeps its final progress sample when observed again.
Time with the app closed is never a stall. A chat Nodex cannot reach is
never taken to have failed, and a stall never changes the chat's status. A Run the person stopped
asks nothing of them: it produces neither a failure nor a reply Turn.

Nothing in this is narrated by a model. The Turn says what happened and whose move is next, and
the chat says the rest.

Managed chats yield their question, approval and terminal notifications to their Page Turn (see
[Nodex in the Inbox](#nodex-in-the-inbox)). Unmanaged chats keep their own notification policy.

## Waits

A chat that ends its turn to wait registers a Wait with `wait_for` instead of waiting inside a
turn. A Wait watches one condition:

- **CI on a pull request**: every workflow's newest run, every other app's check runs and every
  commit status are finished on the pull request's current head, unchanged for a minute. A new head
  starts the minute over. No checks and no statuses means CI has not started yet, unless the pull
  request conflicts with its base branch, which keeps CI from starting and ends the Wait.
- **A review**: a review submitted after the Wait began.
- **A merge**: the pull request is merged or closed.
- **A time** arrives.

Work on the Agent's own computer is not a Wait: the Agent watches it with its own background
tools.

Nodex observes the condition itself, reading the pull request with its Source's account; it
never waits for repository polling. `wait_for` observes once before it registers, so a
condition Nodex cannot observe is refused with its reason, and CI that has already settled is
answered at once. A Wait ends between one minute and seven days later; a time Wait ends at its
time. A chat holds at most eight live Waits, and asking again for a condition it already waits
for returns that Wait. Three consecutive failed observations spanning at least five minutes
break a Wait; any successful observation clears the count.

Every Wait ends by waking its chat exactly once: when its condition is met, when its deadline
passes, or when it breaks. The wake is one message from Nodex:

```text
Nodex · Wait over: CI on PR #374
Nodex · Still waiting after 2 h: CI on PR #374
Nodex · Can no longer watch CI on PR #374
```

followed by what Nodex saw. Text from GitHub is marked as untrusted data, and an
overdue or broken Wait ends with the next step: keep waiting with `wait_for`, check it
yourself, or report blocked. A wake keeps one message identity and body, honors the chat's
holds, and waits until the chat has an Agent to wake. After three failed deliveries the wake
stops and the Page's Owner gets a Stalled Turn until a later Run starts in that chat, or
someone wakes the chat with the Wait again or dismisses it from the chat's summary.

The chat's Agent cancels its own Waits, and a person who may manage the chat cancels any of
them; a cancellation never wakes the chat. Archiving the chat cancels every Wait that has not
begun waking it. A Page that becomes Done or Canceled, or that the chat reports blocked, failed or
dropped, cancels the Waits that are for it and for no other open Page. A ready report keeps them.

A Wait holds the quiet chat's Page Turn (Wait · Waiting) until its wake is accepted. Waiting
never enters the Inbox and never notifies. Chat lists carry each chat's earliest live Wait, so a
waiting chat shows what it waits for instead of asking for a reply.

## Nodex in the Inbox

The Inbox shows what is the local Member's to handle. Work Pages enter through
their current Turn. A row shows the fact behind it: the exact question, the report
summary, the failure reason, the finished Prerequisites, or for a reply Turn the
chat's last reply.

Turn episodes notify by rule when the Turn becomes the local Member's for a
question, an approval, review, blocked, failed or a reply. Stalled and
ready-to-start Turns wait quietly. The Member, Page and episode identify one
durable notification intent, so an episode interrupts at most once and a stale
episode cannot notify. Answers stay quiet. Main applies preferences, focus and OS
permission.

A routing decision run answers a pending intake question it can settle from Nodex's existing
facts with `answer_inbox_question`, which handles it in the same transaction. Each question has one quiet answer.
A reply to that answer is ordinary intake. A work-Page reply instead goes to its
active chat as the person's unchanged message or exact pending-question answer;
it creates no intake entry and never silently falls back to routing. The reply's
accepted message and requesting Member commit together before delivery. A later
Run uses that retained Member for application authority, including asynchronous
answers after the original native Turn completes or its provider Session goes idle. Actions
revalidate the Turn episode, and missing or ambiguous destinations offer Open chat.

## Work on the Board

Every Page has a Member Owner and one Assignee, either a person or an Agent.
A personal Library has one Member, You; the Owner row stays hidden there. The
Assignee picker lists People before Agents. Agent choices include provider, model
and effort. A Page in a Project's Database can start its Agent work:

Handing an unassigned Page to an Agent chat assigns that chat's Agent instance,
model and effort in the same transaction. This applies to Inbox dispatch, plan
step starts, Page starts and explicit handoffs. It never replaces an existing
Member or Agent Assignee and never grants automatic-start consent. The other way
round, a new chat started for a Page assigned to an Agent runs on that Assignee
unless the person chooses another for it; an Inbox message sent with a model
chosen beside Send is assigned to it from the start.

- **Start automatically** lets an Agent Assignee start once its Prerequisites are
  satisfied. It is a switch in the Assignee menu, and the Assignee row then reads
  `Auto-start` after the name. A person grants this consent, or an Agent grants it for the
  person it works for when they ask. Reassigning the Page clears it. Without consent, the Page
  waits for the person: its Status offers Start, and Nodex starts it only when the person asks.
  Person assignments never offer this switch.
- **Waits for** names the Pages it must wait for. A Page cannot wait for itself, and no chain of
  Waits for may lead back to where it started. A Prerequisite is satisfied only when it is active in its retained Data Source and Done.
  In Review awaits acceptance, and Canceled never satisfies a Prerequisite.

A Page's Turn names whose action comes next. Core resolves these rules in order;
Board cards, List rows, the Page, CLI and work briefs use that same answer.

| Actor and reason         | When                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| None                     | Status is Done or Canceled.                                                                                        |
| Paused                   | The most specific effective hold gives the Turn to the Member whose hold it is.                                    |
| Owner · Question         | The active chat has a pending question.                                                                            |
| Owner · Approval         | The active chat has a pending approval.                                                                            |
| Agent · Working          | The active chat is working with healthy progress. Its Agent executes for the Page's Assignee, including a Member.  |
| Agent · Queued           | The active chat awaits Runtime admission. If its Agent is unknown, the chip shows the queue ordinal.               |
| Owner · Stalled          | A [Wait](#waits)'s wake could not reach the quiet active chat, and no Run has started there since.                 |
| Wait · Waiting           | The quiet active chat holds a live [Wait](#waits); its earliest one is the actor.                                  |
| Owner · Blocked / Failed | The active chat's latest report is blocked or failed, or its execution failed without a person's Stop.             |
| Owner · Stalled          | Existing stall detection finds no progress.                                                                        |
| Owner · Triage           | An intake Page is in Triage with no active chat or delivery underway.                                              |
| Owner · Review           | Status is In Review. For report-driven review, the latest ready report is current and the execution tree is quiet. |
| Owner · Reply            | Agent work is In Progress and its active chat finished a completed Run with no current report and nothing pending. |
| Prerequisite Page        | The first Prerequisite, ordered by Page identity, is unsatisfied.                                                  |
| Start / Agent · Starting | An Agent Assignee has no active chat in Triage or Todo; automatic-start consent selects Starting.                  |
| Member · Working         | A Member Assignee is In Progress.                                                                                  |
| None                     | No earlier rule applies.                                                                                           |

Every surface words a Turn the same way for its reader: the Page's Status row, Board cards,
List rows, Inbox rows and the phone. A Turn waiting for one person addresses the local Member
as you and names anyone else:

| Reason   | For you               | For another person           |
| -------- | --------------------- | ---------------------------- |
| Triage   | Needs your decision   | Waiting for Alice’s decision |
| Question | Needs your answer     | Waiting for Alice’s answer   |
| Approval | Needs your approval   | Waiting for Alice’s approval |
| Review   | Ready for your review | Ready for Alice’s review     |
| Reply    | Needs your reply      | Waiting for Alice’s reply    |
| Blocked  | Blocked · needs you   | Blocked · needs Alice        |
| Failed   | Failed · needs you    | Failed · needs Alice         |
| Stalled  | Stalled · needs you   | Stalled · needs Alice        |

The rest read the same for everyone. Working names the executing Agent by its provider, such as
`Codex is working`, or the Member Assignee (`You’re working`, `Alice is working`); Starting reads
`Codex is starting`. Queued reads `Queued · 2nd` with the queue ordinal, or `Queued` once its
Agent is known. Waiting names what the chat waits for, such as `Waiting for CI on PR #374`,
`Waiting for a review on PR #374` or `Waiting for PR #374 to merge`. A Prerequisite reads `Waiting for NODEX-2` and links to that Page. Ready work reads
`Ready to start`. A paused Turn reads `Paused`; its tooltip says who paused how much, such as
`You paused this Project`. None says nothing. A phrase that needs the reader uses the attention
tone, or error for Failed; every other phrase is secondary text. Cards and rows lead the phrase
with its reason's glyph, a small spinner for Working, and show Start in place of `Ready to start`.
The interface never calls any of this a Turn.

Working and queued chats use their current Agent selection, falling back to the
admitted chat selection before execution is observed. An unassigned Page still
shows that executing Agent. With a Member Assignee, the phrase names the Agent
because it is the one executing; the Member remains the Assignee.

A Page's Status row carries its Turn: the stage control, then the phrase, then its primary
action: Resume for a Page hold, Resume Project for an inherited Project hold, Resume all work for
a Space hold, Start for ready work, Accept for Review, and Open chat for Question, Approval,
Reply, Blocked, Failed, Stalled or Working when there is an active chat. Start explains when this device
cannot run the work. When a Page has Status and no work activity, its Status row shows the
stage. Collection Pages have no Status row. The Assignee row names only the Assignee, such as GPT-5.5.
Its menu chooses the model and effort through the provider catalog.

Main records revisioned observations for all active chats, including unmanaged
chats: execution state, pending question/approval identities, queue class and
position, terminal outcome, stall and person-stop facts, and an excerpt of the
last reply. Unavailable observation is distinct from failed execution; it
preserves unresolved attention until a fresh available observation resolves it.
Effective execution holds take precedence immediately after Done
and Canceled and before attention. Core selects the most specific hold first: Page, Project, then Space. Resume clears only that hold; another applicable hold keeps the Page paused.

Each continuous actor/reason pair has a durable Turn episode and start time.
Repeated observations preserve it; actor or reason changes, including returning
to a previous pair, normally start a new episode. A Reply episode follows the Owner, Page,
active chat and completed Run. The same Run notifies the same Owner once across pause and resume.
Page-key renaming does not change the
blocking Page's identity. Changing applicable pause holds also begins a new episode. Hold changes invalidate every Page in their scope. Input changes and reverse Prerequisites invalidate
Turn through their LocalCommit.

Core identifies the bound chats affected by Pause, Resume, and changes to the
placements that inherit those policies. The Host reconciles those chats and
rechecks all bindings when the Agent Runtime comes back or during periodic
repair. Overlapping holds keep the same execution fence in place until the last
applicable hold clears.

**Starting.** `Start` on a card, in its Page's Status, on its Inbox Turn row, or an Agent's `start_work` hands
the Page to a new managed chat in its Project, on its Agent Assignee, moving
it from Triage or Todo to In Progress through the guarded transition. The chat receives a brief: the Page's key,
title, Owner, Assignee and body, and for each Prerequisite its key, title, Status and what it reported. `Start
again` opens another attempt and selects its chat as the Page's active chat. Ordinary
related links do not select an active chat. Archiving or unlinking that chat clears the
selection; restoring it does not take work back from a newer attempt. Replies and follow-ups
use the active chat. The brief names that chat as the work destination and lists its followed GitHub
threads. The Page reads as starting, such as `Codex is starting`, the moment the person presses
Start, while Nodex prepares the chat and its brief; it reads `Ready to start` again if the start
is declined. A start that can never succeed, such as one whose Agent or model is gone, ends with
its reason: the Page is its Owner's failed Turn until work starts again. Nodex repeats a start by
itself only while something it waits for, such as Core or the Agent Runtime, is unavailable.

In a git Project, starting a Page's work creates its own Workspace on an attached
branch based on the default branch's current commit. Work starts, Inbox new-chat
dispatches and a Page's Open in new chat use the same allocation. Every later chat
for that Page reuses it. The selected active chat identifies its work Page, while a first
start carries that Page in its launch. Sending a Page into an existing chat keeps that chat's
directory. Projects without Git keep their local path.

A Page with its own pull request or followed GitHub threads shows a GitHub row of compact
links, such as `PR #2 · Open` and `Issue #14`; its branch waits in the row's tooltip and behind
Copy branch name. A Page with only a checkout shows a Branch row with the branch name. Board
cards show a compact PR indicator. A pull request belongs to the Page only when its head
branch and head repository match the Workspace. Nodex refreshes that observation
after execution and on request, retaining known links when GitHub is unavailable.
Done or Canceled requests checkout cleanup after every consuming chat is idle; the branch
and PR link survive. Starting reopened work restores the same branch.

**GitHub updates.** Sources deliver followed-thread Triggers straight to the Page's
active chat as untrusted Host input through Runtime’s automatic-root admission and the
same execution holds. Nodex does not reassess these updates. New comments from
people remain eligible after completion. During catch-up, older lifecycle updates
stay in Activity. A verified own PR still supplies guarded lifecycle milestones.
Context follows never move Status. CI reaches chats through [Waits](#waits).
Unfollowed assignments, review requests and mentions enter the Inbox with GitHub
provenance and require the person's dispatch decision. See [Sources](sources-behavior.md).

**Acceptance.** The person accepts reviewed work with Accept or `nodex page accept <page>`,
which moves In Review to Done. An Agent may accept for the person it works for; its
instructions keep it from accepting its own work unless the person told it to. A verified
merge of its own PR also records Done. Done and Canceled share terminal View filtering,
sorting and `completed_at` behavior, but only Done records acceptance.

**When Prerequisites are satisfied**, a Page that starts automatically starts once, and one that
asks makes Nodex ask the person, naming what finished.

## Pause

A person can pause a Page from its actions menu, a Project from its sidebar context menu,
or all Agent work from the Inbox header. The Space control becomes `Paused · Resume`.
Page, Project and Space holds compose: resuming a Page never clears a Project or Space
hold. An Agent may pause and resume for the person it works for, including through its
attributed CLI, and the hold is that person's. Its instructions keep it from resuming work the
person paused unless they ask.

Pause commits before native execution is stopped. Runtime acknowledges either that pause
was requested or that all affected native work has stopped. Running work and delegated
Threads stop, while queued inputs, retry intent and delegated results stay durable.
Holds survive application and Runtime restarts. Paused time does not spend a pending
routing request’s deadline, including overlapping holds.

A pause or resume shows at once where the person made it and in every open window as soon as
it commits, including whether a Composer may send. Automatic starts, Inbox automatic
confirmation and chat delivery wait behind the effective hold. A Space hold also holds new decision runs and their follow-ups. Monitoring continues to
record facts. On resume, current facts reconcile and held work proceeds once. Already accepted
input stays with Runtime.

The Composer keeps the person's draft and blocks Send while held. A separate `Resume to
send` action clears the Page hold. Parent holds instead offer the explicitly named
`Resume Project` or `Resume all Agent work` action. Each clears only its own scope; sending
never silently changes policy. This keeps the pause's scope visible before broader work
is resumed.

The CLI offers `work pause --page <selector>`, `work pause --project <selector>`,
`work pause --space`, the corresponding `work resume` commands, and `work holds`.
`--idempotency-key` preserves the operation identity across an uncertain response.

## Plans

When one message asks for several distinct pieces of work that must happen in order or belong in
different Projects, Nodex may propose a plan instead of one chat. Its strip lists each step: the
Project, title, Agent and what it waits for. Confirming the plan creates each step as a Page in its
Project's Database, with its Agent Assignee, Start automatically granted by the confirming person and Waits for edges, and
starts the steps that wait for nothing; the rest wait until their Prerequisites are Done. A plan always
waits for the person.

A plan has 2–8 steps with unique local keys. Every prerequisite names another step and the
complete graph must be acyclic. A Project Inbox plans only in its own Project; the Library
Inbox may plan across eligible Projects, including prerequisites across Projects. Each step
has a title of at most 120 characters and a Nodex Markdown body of at most 4,000 characters.
Its Agent is an offered choice or the Inbox chat default frozen when the person confirms.

Confirmation creates all cards, bodies, automatic grants and edges together, with Status Todo.
A failure creates none of them and leaves the message waiting. Activity records
`Planned N cards from “<message>”`, and the plan keeps the created Pages in step order; retrying the same confirmation returns the same Pages.
Ready steps start through the Host scheduler after this transaction commits.

## Application tools

- `report_work { pageId?, outcome, summary }`: the root Agent of a chat linked to a Page reports its work on it.
  `pageId` may be omitted when the chat is linked to exactly one Page.
- `start_work { pageId, agent? }`: any Agent, Nodex included, starts a Page's work in a new
  managed chat for the person it works for. Its instructions start a Page that isn't set to Start
  automatically only when the person asked. Nodex's start of a Page set to Start automatically
  reads as Nodex on behalf of the consenting person; any other start reads as that Agent on
  behalf of the person it works for.
- `reply_to_origin { pageId, body }`: the root Agent of a Page's active chat tells the person who
  asked on GitHub, in at most 100 words, once that work started and what it will do, and once its
  result is ready or merged. It never sends routine progress or repeats itself.
- `inbox_suggest { request_id, generation, … }` and
  `answer_inbox_question { questionPageId, body }`: only the routing decision run bound to that
  request may settle it or answer its question; the answer is one quiet Inbox answer handled
  atomically.
- `automation_assessment_read` and `automation_assessment_submit`: only the assessment decision
  run bound to that request may read its evidence and submit judgments.

### Managed-chat handback

The root Agent uses `hand_back_message { reason }` to return its chat's Host-proved
inbound message to intake. It preserves the person's words, attachments and original author; it is
separate from a Page work report. After returning it, the chat stops working on
that message. A unique receipt supports retries, and the original message can be
returned at most twice. Answering a question prevents returning the earlier inbound.
If the answer starts a continuation, the reply can be returned as its own message,
with the question quoted above the person’s original words, and its delivery identity.

For Nodex, a returned message is a new routing decision, never new start consent.
It carries the previous chat and reason. Nodex sets `explicit_request: false` and
chooses another destination unless the person insists on the prior chat. A returned message
is never something Nodex starts without asking, so that suggestion waits for the person.

For triage advice, Save to Notes fits references and fragments with no task.
Nodex may choose an existing destination from the Inbox’s bounded Notes title
outline. It leaves section creation to the person. Add to Todo holds work
without a time and Later honors a stated return time.
