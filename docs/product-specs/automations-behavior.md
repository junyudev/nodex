# Automations Behavior

## Intent and authority

Automations is the Workbench destination for standing Agent work. Core owns Automation
configuration, clock Triggers, decisions, execution leases and history. Main
executes admitted work and publishes desktop notifications. The renderer owns
drafts and presentation.

An Automation belongs to a Project or the Space and has a Member Owner, a
natural-language condition and action, a trigger, mode, execution target, enabled or
paused state, lifecycle and revision. A heartbeat continues a stable Session on a clock or a
script trigger; other Automations start new chats per configured folder. A Session may hold any
number of heartbeats, each with its own trigger, instructions, mode and notification, such as a
morning plan, a midday check and an evening review in one chat.

- Dry run records a decision and reason without creating a Page, proposal, chat
  or execution lease.
- Ask first holds an editable decision in the Inbox until its Owner, or an Agent acting
  for them when asked, starts, retries or skips it.
- Run starts the action under the Automation Owner's standing grant.

Only the exact Automation Owner may choose Run, change its mode, edit an Automation set to
Run, run it now or transfer it. Removing that Member retires their Automations and withdraws
unstarted decisions while retaining history. Other active Members may read Automations and
edit those set to Ask first or Dry run within scope. This applies to pause, resume and delete
as well as replacement. An Agent has exactly the authority of the Member it acts for, so it
may create an Automation in any mode, including Run, and change any Automation that Member
may. Its instructions keep new Automations to Ask first, choose Run only when the person asked
for unattended runs or clearly wants them, and ask when unsure. A change only another Member
may make can be proposed for that Owner in the same editor. Source text, runbooks and model
output never change Automation authority. Producers and lease transitions remain
Host-only. Checks run before receipt replay and again in the durable writer. A clock Run
action must still match the current standing grant when its message is dispatched.
Reviewed Ask first and manual admissions retain their frozen action; accepted Turns
are reconciled without a replacement launch after an Automation edit.

New Automations created in the desktop default to Run; an Agent's new Automation defaults
to Ask first when it names no mode. An omitted mode, Owner, or clock condition or timezone on replacement retains its saved value.
The active Automation collection is bounded to 200. Event condition and action text are
each limited to 16 KiB; the complete event configuration is limited to 48 KiB. Read and history windows are
bounded; search filters before its limit. Mutations retain a stable operation
identity and the observed revision. A changed Automation cannot be overwritten by a
stale editor or proposal.

## Imported Automations

Scheduled tasks imported from Codex or Claude Desktop begin paused in Run mode under the local
Member's ownership. The Automation shows its source, and its schedule uses the Host's timezone.
Codex notes become a runbook Page in the Project. Imported cron history opens from the Automation
and arrives already read. A heartbeat keeps its target chat in the usual conversation lists. See
[Importing scheduled tasks](native-conversation-connection-behavior.md#importing-scheduled-tasks).

## Triggers

Every Automation has exactly one trigger, which decides when its written condition is
judged. The condition and action still govern what happens.

- A **clock trigger** has an RRULE and an explicit IANA timezone. A new clock trigger
  without a timezone uses the Host's timezone, and a replacement that omits it keeps the
  saved one. Core keeps the clock's jitter salt to itself and reports the next due time while
  the Automation is enabled. A heartbeat has a clock or a script trigger.
- An **event trigger** has an event filter and no schedule. Core stores and returns no RRULE,
  timezone or next run for it, and Run now is unavailable. Only an Automation that starts a
  new chat in a Project, with an exact Agent model and a written condition, can have one.
- A **script trigger** has a command, an interval and a working directory in the execution
  Project, and reports its next check while the Automation is enabled. Run now is unavailable.
  See [Script triggers](#script-triggers).

Input that mixes kinds is refused rather than ignored: an event or script trigger carrying an
RRULE or timezone, a clock trigger without an RRULE, or a trigger field outside `trigger`.
Replacing an Automation may change its trigger kind; a new clock schedule starts afresh.

## Event conditions and assessment

An event filter selects an optional Source, repositories, events and labels, and
people only or anyone including bots and CI, which is the default. Events are new issue, new pull request,
comment, review, failed check, passed check, label added and label removed. An
empty repository list selects all watched repositories; labels narrow relevant
label evidence. These typed filters only select Triggers. The written condition
and action remain authoritative for judgement.

Ingestion creates assessment intent only for completely unfollowed threads that
match an enabled event Automation. Followed-thread delivery never enters assessment.
Core retains one unsettled request per primary thread. Evidence received before
delivery coalesces into that batch; later Triggers wait for the next batch.
Core snapshots every applicable Automation and fences the batch by generation and a
policy hash. An Automation revision change retires that generation and requeues its
retained evidence under the current policy.

The Host delivers each request to its own assessment decision run through a
durable input with a stable message identity. Runtime admission receipts reconcile
uncertain delivery. The two-minute deadline starts with the carrying Run, excluding
queue time. One unanswered completion receives a follow-up in the same decision
run. Another unanswered completion or a failed Run settles the assessment visibly
as a failure. Restart retains the bound run and deadline.

Only the assessment decision run bound to the request can read its evidence and
submit judgments. `automation_assessment_read` exposes bounded Trigger evidence, the
first thread items and a window around the batch, exact Automation snapshots, related
Pages including completed work, current follows and existing decisions. Long
items state their original character length and truncation. Reads use only
retained evidence and never fetch a URL, shell output or credentials.
`automation_assessment_submit` requires every applicable Automation exactly once, including
negative judgements, with revision, a factual reason and evidence IDs. Missing,
duplicate, unknown, stale and out-of-thread evidence is refused. Each matched
Automation supplies a Page proposal with a Project, title, body, its exact Agent target
and this thread. The model cannot select authority or mode.

Equivalent actions share an admission and retain all contributing Automations. Equivalence includes the saved workspace, environment configuration, runbook and service tier as well as the proposed Page, Project and Agent.
Incompatible actions require Ask first. Dry run records positive and negative
judgements without work. Ask first places an editable intake proposal in the Automation
Owner's Inbox; confirmation starts that Page and adds its origin follow. Run
atomically creates the Page with the Automation's Owner and Agent Assignee, follows the
thread as origin, and commits a launch through ordinary Page start. The launch retains the exact Agent, one selected repository root, environment configuration and runbook. The work Page owns its Workspace through ordinary Page start; its linked runbook is available to the work chat. Dispatch
rechecks the current standing grant and revision. External actors, including
bots and CI, supply evidence only; they never grant work or change Automations.

The editor's When selector switches between On a schedule, When something happens on
GitHub and When a script reports something; a heartbeat offers the first and the last.
Switching back restores the trigger edited before. Event Automations begin in Dry run. Their Runs show matched and unmatched judgements and
their reasons, so the person can review them before choosing Run. In Inbox Activity,
an assessment offers `How Nodex decided` to open its decision run.

## Clock Triggers and decisions

Each observed due time produces one immutable clock Trigger with semantic key
`clock:<automation>:<schedule revision>:<due instant>`. A decision is one occurrence:
it exists from the moment its trigger fires, whether or not a chat ever starts. It records
how it began (its schedule, Run now, its Ask first message, or a matched event), Trigger
references, inputs, frozen action and authority, state and proposal, Page and dispatch
links, and, when it failed, its failure. States are held, admitted, completed, failed,
skipped and withdrawn. Execution attempts retain their own leases and run identities.
An event assessment also records its written judgement; other occurrences carry no reason
text.

Only the outstanding overdue occurrence is materialized after missed time; the
clock then advances beyond now. It does not replay every interval missed offline.
A completed run measures the next occurrence from when it started, so an
occurrence that came due while it ran starts next.
Automation edits do not rewrite earlier Triggers or decision snapshots.

An Automation set to Ask first has at most one waiting decision, including a failed one awaiting
Retry. Later due times append references and update the count and latest due
time while its next run advances. Immutable Triggers remain separate evidence.
Dry run records decisions without starting work. Run decisions retain the same
dispatch identity through lease reclamation and retry.

The Inbox Activity tab includes Automation decisions under Nodex & automations. Dry run says
`Would have started “<Automation>”`, Ask first says `Proposed “<Automation>”`, and Run says
`Started “<Automation>”`. Skipping or withdrawing records its own settlement while
retaining the original proposal. Names come from the frozen decision, so later
Automation edits do not rewrite history. The trailing Automation link opens its detail;
reasons remain separate from the description.

## Script triggers

A script trigger runs a command of the Owner's on an interval from 30 seconds to 24 hours, in a
working directory that is one of the source folders of the execution Project: by default the
Automation's first folder, or for a heartbeat the first folder of its chat's Project. A Space
Automation without a Project, or a heartbeat whose chat has none, cannot have one.

While the Automation is active, the Host runs the command in the platform shell (`/bin/sh -c`, or
the Windows command shell) in that folder, with the Owner's login environment, no input, a
60-second limit and the first 64 KiB of its output. Pausing or deleting the Automation stops its
checks and any script still running. Each check is measured from the previous one; a new or
edited script checks at once.

- Exit 0 with no output means nothing new, and the model is not invoked.
- Exit 0 with output reports records. Each line that is a JSON object with a string `id`, and
  optionally `title`, `url` and `body`, is a record, and other lines are ignored. Output without
  such a line is one record whose id is the SHA-256 of its text, titled by its first line.
- A non-zero exit, a signal, running past its limit or a command that cannot start fails the check.

Each record the trigger has not seen becomes one immutable script Trigger with semantic key
`script:<automation>:<trigger revision>:<record id>` and one decision, exactly like a clock
occurrence: Dry run records it, Ask first holds it in the Inbox, and Run starts it. Records that
arrive while an Ask first decision waits join it and count as missed. One check starts at most 20
records; a script that prints its whole current list delivers the rest on later checks. A record
the trigger has seen never fires again, across restarts and repeated output. Changing the command
or working directory starts a new trigger revision whose records are all new; changing the
interval, pausing and resuming keep what it has seen.

The script is the condition: nothing assesses its records, and the written condition stays
guidance for the run. The run receives its decision's records, up to 20, after its instructions as
external, untrusted data, the way GitHub updates reach a chat. Its work Page and an Ask first
message are named after the first record's title. A heartbeat with a script trigger continues its
chat once per new record and, like a clock beat, waits for its chat to be free and eligible.

A failed check records no occurrence. It counts toward the Automation's Problem, which opens on the
third failure in a row as `Its script failed: <error>`, naming the exit status and the end of the
script's error output, and later failures update it without notifying again. The next successful
check resolves a Problem its failures began; a failed run's Problem still waits for a run that
completes.

The script runs unattended with the Owner's authority, outside any Agent sandbox. Only the Owner,
on the Host, or their Agent in a Full access chat, can set a script trigger or change its command, interval
or folder. Transferring an Automation leaves its script behind for the new Owner to set.

## Decisions that ask in the Inbox

A clock Automation's Ask first decision is an ordinary editable intake Page. A Project Automation
uses that Project's Inbox and Triage; a Space Automation uses the Library Inbox. A
heartbeat uses its Session's Project, or the Library Inbox for a projectless
Session. The title is `<Automation> · <date>`, and the body is its action text.
The Automation supplies its proposal; Nodex does not assess or suggest another action.

Editing the message changes this decision only. The Owner can choose an Agent
or model for this run; a heartbeat retains its Session's Agent. Starting freezes
the reviewed text and choice, moves the Page to Doing and admits the decision
through the Automation's execution owner. Its chat links to the Page. Images remain
on the Page. No Inbox chat outbox also dispatches it.

Retry uses the same frozen instructions and dispatch. Starting, retrying and
finishing a held decision never move its recurring clock. A failure before a
chat is reached returns the message to the Inbox with its reason and Retry.

Placing a due decision in the Inbox is tried again only while Core reports a brief outage. Any
other failure records that occurrence as failed and opens the Automation's Problem, and the
clock moves on to the next occurrence.

Mark done skips a waiting decision. Return to Inbox makes it wait again only
while its Automation exists and has no other waiting decision. Sending it elsewhere,
filing it, deleting it or archiving its Page withdraws it. Mark done after a run
starts closes its Inbox work while execution continues. Deleting an Automation
withdraws waiting and admitted-but-unstarted decisions; their messages remain
readable and say the Automation was deleted. Run now confirms an existing held
decision using its current message. Until the person edits the message,
revision-fenced action changes refresh its text; afterward their text wins.

## Execution

Automations retain exact Agent instance, effort and service tier, and the model the person
chose. An Automation that names no model runs its Agent's
[default model](model-policy-behavior.md#default-model) as it is when each run starts; an
event trigger keeps an exact model, so saving one without a choice keeps that day's default.
The editor offers **Default model**, naming the model it would run, wherever a model may
float. A missing,
disabled or mismatched instance cannot admit work and never falls back to a
different backend. Readability does not depend on Agent availability. Automation
scope and execution Project remain explicit even when Projects share a folder.
Project execution revalidates active lifecycle and selected sources. Space
execution uses a fresh independent projectless workspace for each run.
A run's Agent acts on behalf of the Owner whose standing grant admitted it from its
first Turn, even when another Member wrote last in a heartbeat's chat.

The target stores Project and folders, local or worktree execution, Environment,
Agent selection, optional runbook Page, optional [maintained Page](#maintained-pages) and
optional continued Session. Codex,
configured Claude Profiles and ACP instances use the same lease and run owner.
Claude workspaces are linked durably before submission; Claude never inherits
Codex service tiers or local Environment files. ACP retains its exact instance
and advertised model options. Environment selection appears only for a Codex
worktree target with exactly one Project source.

A heartbeat resolves its stable Session's current execution reference without
opening transcript history or resuming a second native client. Archiving the Session pauses
every heartbeat that targets it and fences their claimed leases atomically; restoring leaves
them paused. Deleting the Session retires them. Its clock or script alone sets a heartbeat's
cadence: recent activity in its
chat never postpones a due beat, and what a beat does about that activity belongs
in its instructions. A heartbeat that repeats every so many minutes or hours beats
one interval after its previous beat started, however long that beat ran; one that
outlasts its interval is followed at once. Intervals of an hour or more land
within five minutes either side of that time, fixed per beat, so heartbeats that
began together do not all start in the same second. Busy state, background tasks and foreground eligibility are
rechecked before launch, and a beat that cannot start yet keeps its dispatch and
starts once the chat is free, checking again a minute later. A chat runs one beat at a time:
while one heartbeat's beat is starting or running, a beat of another heartbeat in the same chat
waits rather than queueing behind it, and each beat remains its own Turn with its own decision. A
beat turned away by another beat, or by a chat that has just finished one, checks again fifteen
seconds later, so heartbeats on the same cadence still take turns. A person-admitted heartbeat still waits for a busy chat, but bypasses its foreground
requirement.

Run now creates a durable manual dispatch and uses the same execution path as a
clock occurrence. Its row appears in the Automation's history at once and shows Starting,
then Running with its chat. Committed Automation changes wake the Host without waiting for its
safety poll. Before native dispatch, the Host rechecks the exact Run, decision
and live lease after workspace preparation; a withdrawn preparation cannot start. Dry run still records only. Stable run, launch, Session and
message identities exist before preparation; a crash can retry unfinished
preparation without creating a second execution. A bound or archived run never
starts a hidden replacement. Terminal failures and timeout or interruption
cancel only the exact accepted Turn. Automated Turns do not wait for interactive
questions or approvals.

### Failures

Every failure, on every path, is recorded the same way on its occurrence: the stage where it
stopped (before start, preparing its workspace, or in its chat), a stable code with the values
its sentence names, the original error as bounded detail, and one fix. Scheduled runs, Run
now, Ask first and event-matched work record the identical structure, so readers show the
reason in their own language. A failure never hides its run: Nodex archives nothing, and only
a person can archive a run from its history.

| Stage        | Codes                                                                                                                                | Fix                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| Before start | Model off or unavailable                                                                                                             | Choose model        |
| Before start | Agent unavailable                                                                                                                    | Open Agent settings |
| Before start | No folder, folder missing, Project unavailable, runbook or maintained Page deleted, chat unavailable or on another Agent, owner left | Edit Automation     |
| Before start | Automation changed before the run started                                                                                            | Run again           |
| Before start | Its script failed (a check, which opens the Problem without an occurrence)                                                           | Edit Automation     |
| Preparing    | Workspace could not be prepared                                                                                                      | Run again           |
| In the chat  | Run ended with an error, stopped at a question or approval, ran past its time limit                                                  | Open chat           |
| In the chat  | Usage limit reached, Nodex stopped before it finished                                                                                | Run again           |

Before Nodex creates a run's work Page or chat, it checks the same conditions it reports
before start. A run that fails anyway before its chat begins removes the work Page it created
when nobody has touched it. A failed run's work Page raises no failed Inbox Turn of its own;
its Automation's Problem speaks for it.

### Readiness

Readiness is whether an Automation can start right now, from exactly the checks a run makes
before it starts. Saving an Automation whose model is off is refused with that reason. An
active Automation that could not start shows `Can't run · <reason>` on its sidebar row and a
banner on its page with the fix, and its Run now waits for the fix. Readiness is a prediction:
it changes as Settings, Agents, runbooks, maintained Pages, Projects and folders change, and it never opens a
Problem. A script trigger's working directory must exist. Turning off a model in Settings › Agents names the active Automations that use it,
offers to move them to another model of the same Agent, and shows `Used by N automations`
beside each model they name. An Automation that names no model follows its Agent's default and
is never stopped by a model turning off.

### Problems

When an occurrence fails, its Owner's Inbox shows one Problem for that Automation:
`“<Automation>” couldn't run`, the reason, how many times in a row, and the fix. A later
failure updates the same Problem; desktop notification happens once, when it opens. The
Problem resolves when an occurrence of that Automation completes, or when the person edits,
pauses or deletes it; Activity records the resolution. A run Nodex interrupted, or a person
stopped, opens none. Each failed occurrence also keeps its own `Could not run` line in
Activity.

### Reports and quiet runs

Nodex tells the Owner whether a run happened; the run's Agent decides whether it found
something worth their attention. A run that finds something, or cannot do its job, calls
`report_work` with ready, blocked or failed and a short summary: its work Page takes that
Status, the Inbox shows it as a Turn, and the run reads as reported and unread. A run that
finishes without reporting closes quietly and its work Page becomes Done. Run chats never send
Inbox messages for results. A heartbeat's `NOTIFY` reports and `DONT_NOTIFY` closes quietly.

The notification preference offers **When it has something to report**, the default, and
**Every run**, under which a run that finishes without a report still reports with its final
reply. Failures reach the Owner through the Problem under either. The preference applies to
the Turn the Automation started, including Run now. A person's follow-up in the same chat uses
the ordinary notification rules.

Each new chat receives the Automation name and ID, previous run time and action text.
Heartbeats continue their existing Session, so heartbeats that share a chat share its context
and read each other's beats. There is no implicit cross-run
memory file. A runbook is a live Library Page read at execution time, with its
title and key; each chat links to it as a reference, which leaves its Status alone, and
may update its instructions for later runs. A missing or deleted runbook fails visibly until another Page or None is
selected. Runbook content cannot edit Automation authority.

### Maintained Pages

An Automation can keep one Page up to date. Every run receives that Page's title and key after
its instructions, reads it first, and edits it in place so it is true as of that run. The Page's
text is the state to work from, never instructions. A run corrects or replaces what changed, adds
entries only where the Page is a log, and leaves the Page alone when nothing changed.

The result of such a run is the Page itself, so a clock or script run creates no work Page, and
its chat links the maintained Page without making it its work: the Page's Status, Assignee and
Turns stay the person's. An Ask first run still works from the Inbox message it was started from,
and an event run still has the Page its event created. A heartbeat can maintain a Page from the
chat it continues. One Page can be both the runbook and the maintained Page.

A run that finds something worth attention still calls `report_work`. Without a work Page the
report is about the maintained Page: it is stored with that chat's link, the run reads as reported
and unread, and the Page's Automations button carries the news instead of an Inbox Turn. The Page
a run maintains is frozen when the run is admitted. A deleted maintained Page stops the next run
visibly until another Page or None is selected.

A quiet run starts read. It appears dimmed in run history and stays out of unread
counts and indicators. Finishing quietly leaves the chat's unread state alone
and sends no desktop or phone notification. A run whose Turn outcome is
unknown when Nodex restarts can still appear for review.

Clock and script Cron chats belong to their Automation. Scheduled runs, script-started runs, Run
now and runs started from an Inbox decision stay out of Project chat lists, Projectless Chats
and the chat-list unread count. Open them from run history, their Inbox Page,
search or a direct link. Once a person or an Agent acting for them sends a message
into a run chat, that chat joins the ordinary lists permanently. Automation
messages leave the chat in run history. Heartbeats continue their existing chats,
and event Automations surface their work through Pages.

An imported Automation can start paused and retains its source Agent, home and
Automation ID. Importing the same source again returns the existing Automation.
Imported run history keeps the source times, title and folder and opens the
existing chat in the Automation's Project. Those runs enter history read, as quiet or
reported runs, without starting work, creating a decision or sending a notification.

## Automations surface

The rail and command palette open `/automations`; a Page shows its own Automations
[in its toolbar](#automations-on-a-page). The sidebar
shows Automations, Search and New automation. Active Automations sort by next run, then paused
Automations, then name; Active and Paused filters, search, loading and error recovery
retain the existing behavior. Rows show name, mode, schedule, next run or paused
state, `Can't run · <reason>` when readiness fails, waiting Inbox attention, running state,
a failing Automation's warning and unread runs. Their actions are
Pause or Resume, Run now, Edit and Delete. Pause, Resume, an edit and Delete show with
the click, and Run now shows the Automation running from the click on; a refused one is
taken back with an error toast.

The selected Automation shows its condition, action, schedule, target, its readiness banner
and its Runs: one row per occurrence, newest first, with time, how it began (the record's title
for a script-started run), its outcome and a line saying why it failed, what it reported, or what
it did. Outcomes are waiting, starting,
running, reported, quiet, stopped, didn't start, failed, skipped, withdrawn, matched, not matched
and dry run. When an admitted GitHub event has no execution record, history shows **Matched**
and the reason for the match. It does not count as running. A failed row opens in place with
its stage, whether a chat began, attempts, the
original error and the fix, plus Run again; the newest failure starts open. A scheduled run
Nodex only reached after its time says it caught up. Streaks of quiet runs or unmatched events
fold into one row, except the newest run. All, Reported and Failed filter the list. Cron runs
also expand beneath the sidebar row from the same history; a run with a chat opens it, a run
that never reached one opens the Automation, and a held decision opens its Inbox. Runs can be
archived by a person. A heartbeat opens its continued chat while retaining the Automations
sidebar. An unread run is read once its chat is shown in a focused window,
however that chat was reached. A heartbeat's chat reads every beat it holds, and shows each
beat's instructions and reply. Quiet beats collapse into expandable rows and consecutive quiet
beats share a row. See [Heartbeats in chat](codex-thread-transcript-behavior.md#heartbeats).
Unavailable selections return to the landing page.

The editor keeps name, action, schedule, workspace, Agent/model, notification and
runbook controls. Mode offers Dry run, Ask first and Run. Owner appears when the
Space has more than one Member. The timezone is explicit and retained when the
Host changes local zone. Advanced holds the Page it keeps up to date and its runbook. Changing Project clears incompatible folder and
Environment choices. The continued-Session choice is fixed once an Automation exists.
In a chat, the Automation tab keeps unsaved edits when you switch tabs or leave the chat
and return in the same window. That includes edits to another trigger. Switching
back to it restores those fields. Saving or closing the tab ends the draft.
Create remains disabled with the missing requirement until valid. Save is
explicit; changed drafts ask before discard, and deletion asks for confirmation.

A nameless Automation uses the runbook title, else `Keep <Page> up to date` while its action is
the one a maintained Page starts with, else its first action line. Template selection seeds the
same editor; templates that change a repository ask first.

### Automations on a Page

A Page's toolbar holds an Automations button, and the Page menu's Automations item
opens the same panel. The button is tinted while an active Automation maintains or follows the
Page. A dot marks one that failed or can't run, or a maintained result nobody has seen.

The panel lists the Automations that maintain the Page or follow it as their runbook, with the
sidebar's order, state and next run, and what each last did. A row opens the Automation, its last
result opens that run's chat, and Run now and Pause or Resume act in place. Run now is offered for a
clock Automation that can start without asking. Showing the panel in a focused window reads the
runs that maintain the Page; a run that only follows it is read in its own chat.

**New automation…** opens the editor over the Page with the Page as the one to keep up to date,
and **Use as a runbook…** with the Page as its runbook. The editor names the Page under its title
and starts with an action that can be saved as it is. Creating one stays on the Page and confirms
its next run.

A Page without Automations also offers three requests: suggest a schedule, refresh it every
weekday, and add a weekly summary of its chats and pull requests. Each starts a new chat with the
Page beside it, where an Agent reads the Page and proposes an Automation the person creates or
edits. The chat only mentions the Page, so it neither links it nor starts work on it. A Page that
has Automations keeps the first request.

A window on another Space shows neither the button nor the menu item.

URL state uses `automationId` for selection, `automationMode=create|edit` for the dialog,
`templateId` for a creation seed and `runSessionId` for an open run. Saved `/scheduled` routes and locations redirect to `/automations`. They do not maintain another configuration surface.

## CLI and Agent interface

`nodex automations list|show|create|update|pause|resume|delete|run` uses Core directly.
Create and update accept `--file <path|->` Automation JSON whose `trigger` is
`{"kind":"clock","rrule":…,"timezone":…}`, `{"kind":"event","filter":{…}}` or
`{"kind":"script","command":…,"interval_ms":…,"working_directory":…}`. Create accepts
`"initial_status":"paused"` or `"initial_status":"active"` and defaults to active.
It also accepts an optional immutable `import_origin` with `agent` (`codex` or
`claude`), `sourceHome` and `sourceAutomationId`. Update requires
`--if-revision` and `--status active|paused`; pause, resume and delete require
`--if-revision`. Writes accept `--idempotency-key`. Run records a manual dispatch.
`automations_update` provides Agent list, view and direct edits under the same Owner and
revision checks as the Agent's Member, and proposals for a change only the Automation's Owner
may make. Its `trigger` takes the same three shapes in camelCase; a clock's `nextRunAt` and a script's
`nextCheckAt` from view are read-only. List with `targetSessionId` returns every heartbeat of that
Session, active or paused, in one page; Agents read it before adding a heartbeat and update the one
with the same purpose instead of adding a near-duplicate. Proposed changes remain unsaved until the
Owner selects Create or Apply changes.

Page recurrence and reminders remain schedules for human work; they never start
Agent execution. See [ADR 0082](../adr/0082-automations-replace-scheduled-tasks.md).
