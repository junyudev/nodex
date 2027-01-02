# Inbox Behavior

## Intent and authority

The Inbox shows Pages whose current Turn needs you, Nodex's answers to your
Inbox questions, and open Problems. Intake Pages that need routing show as messages.
Nodex advises what to do with each row when asked, and its mark in the composer opens what
it can handle across the whole Inbox; see [Tidying up](#tidying-up). The Library Inbox includes
all Projects and messages without a Project; each Project Inbox filters the same
set. Captured messages remain ordinary Pages and keep today's routing, suggestion
and dispatch rules.

The Inbox holds what the person asked for or has to answer. What Agents noticed while they
worked on something else waits beside it, in [Follow-ups](#follow-ups), and never counts
toward the Inbox.

Rust Core owns intake provenance, which place a message waits in, follow-up batches, Page Status, Turn episodes and versioned dispatch proposals. The Desktop Host owns
routing admission and validated settlement, handoff of confirmed chat work, and the Profile's Inbox
preferences. Agent Runtime owns accepted messages, execution queues and Runs.
The renderer owns route presentation, durable authored drafts and pending capture
intents, and selection.

## Library and Project Inboxes

- The Inbox of capture stays on the entry as provenance. The Inbox window
  follows the Page's current Project.
- Every Inbox is the Home of its own tab set: the first tab, which cannot be
  closed or moved. A Project's Inbox is its Project's Home, with the Project's
  Views as ordinary tabs beside it; the Home's `Project tasks` button opens the
  Project's default View, or focuses it when it is already open. The Project's
  Agent Dock is hidden while the Home is showing, since the Home has its own
  composer. The Library Inbox is the Home of the Inbox's own tab set: the Inbox
  Database and Library content opened from it open as tabs beside it.
- Every Inbox opens a message's Page beside itself, so reading or editing a
  message keeps the stream in view. The Page opens as a preview in the group to
  the Inbox's right, which the first Page opened creates. Opening another Page
  replaces the preview until the reader works in it or pins it, and closing the
  last tab beside the Inbox returns it to full width. `Project tasks` and
  `Open Inbox as a Database` open in the Inbox's own group instead, since a Database
  needs the width.
- The Inbox composer sends to the Inbox it shows. The all-Projects Library view
  captures without a Project. Agent and CLI ingress use their Project when present.
  Desktop and [Mobile](mobile-companion-behavior.md) choose destinations explicitly.
- **Save to Inbox** in [New Chat](new-chat-home-behavior.md#save-to-inbox) saves to the
  selected Project or, with no Project, the Library. Nodex can suggest what to do with the
  message. Any decision involving it needs confirmation, even when the user has enabled
  automatic starts or filing.
- The sidebar's Inbox entry opens the narrowest Inbox that holds Home's scope:
  the Project's own Inbox when the scope shows that one Project alone, and the
  Library Inbox otherwise. It counts actionable intake, Turns and Problems in
  that Inbox, and shows the waiting glyph when that Inbox has a question or
  approval Turn for the reader outside Snoozed. Follow-ups are never part of it.
  Each Project row shows its own count, muted at zero.
- The Library Inbox names the Project of every row that has one, since rows
  from every Project share its stream: the Project's marker and name on the
  line above a message or Turn, ahead of who sent it, and beside a Problem's
  fix. A Later line names it before its Page key. The name opens that Project's
  Inbox. A row without a Project names none, and a Project's own Inbox names
  none, as everything in it is that Project's.

Mobile uses the same Member-scoped projection in the personal Space. Intake
alone offers routing and triage decisions. Turns offer episode-fenced Reply,
question options, Accept or Start, plus Open chat. Answers link their chat.
Problems retain their own identity and one exact fix; desktop-only fixes state
that limitation on the phone. A Turn has no independent Done or dismissal state.

## Problems

A fourth Inbox row kind, `problem`, shows a warning glyph, one-line summary and
one fix. It shares the scope, chronological ordering, counts and sidebar badge
of intake, Turn and answer rows. A Problem is durable failure evidence, not a
message Page; it has no suggestion, message menu or selection actions.

Reconnect opens GitHub settings. Retry re-arms the exact failing delivery or
reply without changing its destination; success removes the problem. Open card
opens an unresolved delivery's Page so the person can start or select a chat.
Resolved problems remain in Activity. The [Sources contract](sources-behavior.md#health-and-problems) defines
problem kinds and their opening thresholds.

A failing Automation is one Problem in its Owner's Inbox, whatever its run's Project:
`“<Automation>” couldn't run`, its reason, `N times in a row` after the first, and the fix its
failure names, such as Choose model, Open Agent settings, Edit Automation or Run again. The name
opens the Automation. [Automations Behavior](automations-behavior.md#problems) owns when it
opens and closes.

## Activity

Activity, the last of the header's views, is the one timeline of everything handled or
done in its scope, newest first and grouped by local calendar day. Its filters read the same
Core projection, each with one cursor bound to the scope and filter:

- **All:** every fact below, with deliveries and Channel replies.
- **Messages:** handled messages. Each decision about a message is one fact: sent to a chat,
  filed in a Project, saved to Notes, added to Todo, marked done, or returned to the Inbox after handling. A routing suggestion is not a
  fact of its own: one still open belongs to the Inbox, and the decision that settles it is the
  message's fact, carrying Nodex's reason.
- **Nodex & automations:** what Nodex, Automations and Sources decided: starts, Automation
  decisions, Trigger dispositions and their reason, own-PR milestone moves and skipped moves,
  handbacks, and the messages Nodex handled on someone's behalf.
- **Problems:** Problems opening and resolving.

When GitHub catches up, **All** and **Nodex & automations** summarize older updates
recorded without notifying chats. Each Project gets one summary per Source,
repository and minute of receipt. A thread followed by several Pages in that
Project counts each update once. A single-thread summary links to the thread,
and a multi-thread summary links to the Source. Status decisions remain separate.

Rows are dense single lines: time, actor glyph, a past-tense description, a quiet reason when
one exists, and a trailing link naming its subject. Clicking a row expands it on the same
surface, without nested cards. Activity has no message composer. Actors are Nodex, a Source, a
Member or a chat, as supported by each committed fact. Pages, chats and remote URLs remain links
to their own evidence. Windows are bounded and newest first. Project Activity shows the
associated Project's facts at the time of each decision. Expanding a routed message,
answered question or Automation assessment with a recorded decision run reveals
`How Nodex decided`, which opens that run read-only.

Descriptions name the committed event with a past-tense verb and a quoted message or chat,
retaining the reason separately. Actor glyphs use the monochrome Nodex mark, GitHub, person or
chat glyph in the same tertiary tone; Activity's tab glyph is a list. A trailing link names its
subject: the Page key (or title), Automation name, chat title, or `owner/repo #number`.
Automation links open that Automation's detail. Only Source-level problems name `GitHub`, which
opens GitHub settings. Reasons truncate before descriptions; rows stay on one line. Skipped
milestones retain the stage at observation time and why it did not move.

A handled message reads `Sent “<message>” to “<chat>”`, `Sent “<message>” to a new chat`,
`Filed “<message>” in <Project>`, `Saved “<message>” to Notes`, `Added “<message>” to Todo`, `Marked “<message>” done`,
`Planned N cards from “<message>”`, or `Returned “<message>” to the Inbox`; an Automation's run
the person started reads `Started “<Automation>”`, and a question Nodex answered reads
`Answered “<message>”`. A chat's handback reads `Sent “<message>” back`, by that chat, with
its reason. A start Nodex made reads `on your request` to the person who asked, and
`on Alice’s request` to everyone else. The reason is Nodex's routing reason. A message sent to a
chat links that chat, with a dot for its live state while its work is under way; any other
message links its Page. Expanding the line shows the message
as its Page holds it now, the full reason, who decided, the Page key, and icon buttons:

- `Open chat` or `Open in Project`;
- `Open page`;
- `Copy`;
- Work actions for a Page handed to a chat use its ordinary work commands.
- `Return to Inbox`, for a handled message with no active chat;
- `Delete`, while the Page is still in its Inbox's Database.

Each line records its decision as it was made; its buttons act on the message as it stands now.
Deleting a message erases its lines, and a message whose Page is no longer in use leaves
Activity. An empty filter reads `Nothing here yet` and says what collects under it.

A move taken on a Turn from the Inbox is a fact too: `Replied to “<chat>”`, `Answered “<chat>”`,
`Settled “<chat>”` or `Accepted “<Page>”`, by the reader, by Nodex under what the reader lets it decide, or by a chat
acting for them. It appears under All, and under Nodex & automations when the reader did not take
it themselves. A move that confirmed Nodex's advice keeps its reason and `How Nodex decided`.

Automation decisions appear under Nodex & automations and All. Dry run says `Would have started
“<Automation>”`, Ask first says `Proposed “<Automation>”`, and Run says `Started “<Automation>”`. Skipped,
withdrawn and failed settlements begin with “Skipped”, “Withdrew”, or “Could
not run”, alongside the original decision at its original time. An Automation's generic
routing proposal does not duplicate its Proposed row; the person's confirmed start is the
message's own fact. The original decision keeps its name when the Automation
is renamed before confirmation; the confirmed start links to the resulting chat
under its current title. Run now without a held proposal says
“Started” under its explicit manual admission; Dry run still records only what
would have started. A terminal record without a dry run, proposal or
admission shows only its settlement; it never invents an earlier start or proposal.
The reason stays separate; the Automation
is the primary link even when Dry run created no Page or chat. Execution links
hydrate only after the bounded fact window is selected.

## Messages are Pages

- A message sent to the Library Inbox becomes a Page in the Library's Inbox
  Database. Core creates that Database lazily on the first send, under the
  Page-key prefix `IN`. It is the Library Inbox's primary Database, as a
  Project's Database is its Inbox's: Space lists it with the Library's other
  content, and it cannot be archived while it is the Inbox's.
- A message sent to a Project's Inbox becomes a Page in that Project's Database,
  in Triage, with the Project's Page key. It is in the Project's Database at once.
- A message's Pages follow its work. Confirming a new chat in a Project puts
  its message Pages in that Project's primary Database as part of the same
  decision, whether they wait in the Library Inbox or in another Project's.
  Sending them to an existing chat files them with that chat's Project. The Page
  gets the Project's key and appears in its Database. Handoff advances early Status to In Progress. Owner,
  Assignee, Workspace and thread follows stay with the Page. A projectless chat
  keeps the Page in the Library Inbox Database, or files a Project's message
  there. A plan creates each step's card
  directly in its chosen Project's Database.
- Dispatch preserves the entry's original Inbox, authoring Member and origin
  Actor. Relocation and assignment history name the Actor confirming the handoff,
  including Nodex acting on a Member's behalf. The receiving Agent stays
  separate from this authorship. Library Activity still shows the message and the
  Project chat or plan it went to.
- The whole message, read as message text, becomes the Page body, and the stream
  bubble renders that body as the Page holds it now, images included; see
  [Message Content Behavior](./message-content-behavior.md). An edit made in the
  Page, by the user or an Agent, shows in the stream as it lands, as does a
  rename, move or deletion made anywhere else. The Page title labels it on the
  Board, in List, search, tabs and new chats; in the stream it shows only as a
  [brief's](#briefs) headline. `Open page` on the message text opens the Page.
- A sender may give the title. Otherwise Core labels the Page with a provisional
  title: the message's opening words, cut to about 48 columns, where wide
  characters count twice. Later, Nodex replaces that title with
  a short name in the message's language. A title the user or an earlier
  suggestion has changed is never replaced.
- A message is saved whether or not any suggestion runtime is available. The
  composer accepts message text and images by paste, drop, or `Add photos`.
  `Enter` sends, and `Shift+Enter` starts a new line. It formats text as
  [every Composer](./message-content-behavior.md#composers) does. A title given with
  `C`'s `Add title` (see [Entry points](#entry-points-and-settings)) shows above
  the text in whichever composer holds the draft, so it is never sent unseen;
  `Enter` there returns to the text, and `Backspace` or `Escape` in an empty
  title closes it.
- The composer has a chat composer's rows: the text above, and beneath it
  `Add photos` at the left and send at the right. The text grows with what it
  holds up to a quarter of the window's height, then scrolls by itself, so the
  controls and any title stay in place. An image dragged over the composer marks
  it as the place to drop.
- Beside the microphone, where a chat names its model, the composer names what
  the message's work runs on. Left to the Inbox, it reads `Auto` while
  suggestions run and choose models, and otherwise names the model the Inbox's
  new chats run on. Its menu is the composer's model menu, led by that choice
  (`Auto`, or `Default` with the model it names), then every Agent's models
  and the chosen model's effort; a chosen model runs at its own speed. Choosing
  one assigns the message to that Agent, model and effort as it is sent, as its
  Page's Assignee, so its work runs on it wherever it goes next. The choice is
  part of the message, like its images: the draft keeps it, a recovered capture
  brings it back, and the next message starts from the Inbox's own again.
  `Set as Inbox default` makes it what the Inbox's new chats run on. A reply
  goes to its chat and names no model. Below a line, `Suggested by` names what
  writes every message's suggestions and opens its model menu beside this one.
  A team Space's Inbox runs on its host's Agents and offers no model here.
- Each image becomes a Library File as soon as it is added and shows in the row
  above the text; the message is sent once every image is in. A sent message is
  its images followed by its text, so its Page opens with them as the stream
  shows them. An image the draft imported and then let go
  of before sending, by removing it, cancelling it while it imports, or
  cancelling the rewrite it was added to, goes to Trash. It stays in the
  Library if it changed or came into use anywhere since it was imported. A
  message's own images are never trashed by a rewrite that drops them.
- A message joins the stream with the click that sends it, its images included,
  which stay in place while it is saved. One that could not be saved leaves the
  stream and can be retried.
- Drafts, with their images, belong to the current Profile, Inbox and window.
  Submitting preserves a recoverable capture before clearing that draft, so a
  failed earlier send never overwrites the next message. Retrying the same
  capture preserves its identity, and recovering it restores its text and
  images. A read failure offers retry rather than appearing to be an empty Inbox.
  A reply stays in the composer until its save is confirmed. A capture being saved
  offers no recovery action; Retry appears only after saving fails or recovery
  cannot establish the earlier outcome.
- The Inbox entry records who sent the message. That source is written by Core
  from the connection and never by the caller:
  - **User:** typed in the Inbox composer. Renders as a right-aligned user bubble.
  - **Agent:** sent by a verified Agent Session, with its Run recorded when the
    Provider proves it. Renders left-aligned and labeled
    `From <chat>`; the label opens that chat.
  - **GitHub:** an external request found by a Source, with a quiet glyph,
    `owner/repo #n` and its author linking to the thread. It retains external
    authorship and requires a routing decision; see [Sources](sources-behavior.md).
  - **Command line:** sent with `nodex inbox send`. Renders left-aligned and
    labeled `From Command line`. The label names the Project only when a message
    sent from inside one could not land in that Project's Inbox.
  - **Automation:** an Ask first decision from a clock Automation; see
    [Automation decisions](#automation-decisions). Renders left-aligned and labeled
    `From <Automation>` with the Automation glyph; the label opens the Automation.
- A message is its Page body, read as Nodex Markdown, with the Library images in
  it. That is what the stream shows, what a suggestion reads, and what a chat
  it is handed to receives; the Page title is only its label and a brief's
  headline. A long message shows its opening in the stream, with its images and
  folds, and its Page holds the rest.
- A suggestion is about the message it read. Editing the message, its text or
  its images, in the stream or in the Page, makes the suggestion outdated rather
  than withdrawing it, and never asks for new advice by itself; see
  [Suggestions](#suggestions). A write that leaves the message as it was, such
  as a rename, a move, or opening the Page, changes nothing.

## Briefs

The Inbox is where a message is decided; its Page is where it is read. The
reader's own messages and Nodex's answers to them are a conversation and read
whole, collapsing only after as many lines as a chat message. A message someone
else sent, an Agent, GitHub, the command line or an Automation, is written for
the reader and reads as a brief, so a stream of reports scans as easily as a
stream of notes:

- Its title is the headline once it is a name: one the sender gave, Nodex's
  name for it, or the reader's. A provisional title only repeats the opening
  words, so until it is named the brief opens with them. Choosing the headline
  opens the message's Page beside the Inbox.
- Beneath the headline, the message's opening three lines recede to the muted
  color and end in an ellipsis when there is more. They are the text as written,
  up to its first code block, table, checklist or image; text that opens with
  one of those shows its words as one paragraph. Images that lead the message
  keep their row above the text.
- `Show more` opens the whole message in place at full strength, and
  `Show less` closes it. A message that changes closes again.

A Turn's fact reads as a brief beneath its Page's title, so a report an Agent
files and a finding it leaves read alike. A chat suggestion's prompt and each of
its additions show at most three lines the same way.

Agents write for the brief: `send_to_inbox` requires a title, and its guidance
asks the Agent to open with one or two sentences the reader can decide from,
put the evidence after them, and write in the reader's language; see
[Agent Interface Behavior](agent-interface-behavior.md).

## Saving a window

On macOS, `Save window to Inbox` saves the window in front of the person, its picture and its
text, as one Library Inbox message. `Shift+Option+S` does it from any app, and so does the window
button on [Mini's dock](./mini-behavior.md#on-screen); the person never leaves the app they are in.

- **Only when asked.** Finding, picturing and reading a window all happen inside that one request.
  Nodex never watches other apps, and nothing else starts a save.
- **Which window.** The frontmost window that is not Nodex's own. While a Nodex window is in front,
  the save says so instead of taking a window hidden behind it.
- **The message.** It opens with the picture, a Library File, then one line with the window's title,
  its app and when it was saved. The window's text comes last, in a closed fold named
  `Window text`, so a long window never fills the Inbox. The text is literal: nothing a window says
  reads as markup, a mention or a link. Search finds it, and a chat the message goes to receives
  all of it.
- **The text** is what the app offers assistive technology: what is on screen first, then what the
  same window holds beyond it, up to 40,000 bytes. Password fields are left out. Past that, the
  fold reads `Window text, shortened`. An app that offers no text gives its picture alone.
- **Who reads it.** A saved window can hold anything, so Nodex's Agent never sees it on its own,
  however `Suggestions` is set: the row says so, and its picture and text go to an Agent only when the
  person asks with `Suggest`, `Suggest together` or a selection. Grouping the whole Inbox leaves it
  out. `Settings → Inbox → Include windows you save` treats saved windows like other messages.
  Either way, a decision about one always waits for the person to confirm it.
- **Where it goes.** It lands in the Library Inbox of this desktop's own Space, whichever Space a
  window shows, and is seen there like any other message: on the person's paired phones, by any
  [Member](team-space-behavior.md) who joined that Space, and by an Agent asked to look.
- **Nothing captured is lost.** The capture is kept on this computer before it is sent. When the
  Inbox cannot take it, or has not within a few seconds, Nodex says so and keeps trying, also after
  a restart, until the same message arrives once.
- **Feedback** shows on Mini, also while Mini is hidden: that the save is under way, then
  `Saved to Inbox` with `Undo` and `Open`. `Undo` deletes the message and moves its picture to
  Trash. A window that gives only its picture or only its text is saved with what it gave, and the
  notice says what is missing. Missing Screen Recording or Accessibility permission offers
  `Allow…`, which opens that page of System Settings; Nodex never asks for either by itself.

## Editing a message

`Edit` rewrites a message that is still waiting in the Inbox, in its own bubble,
with the composer's text and images: images can be added or removed, and those
kept are written back exactly as the Page has them. `Enter` saves,
`Shift+Enter` starts a new line, and `Escape` puts the message back. While it
is rewritten, what Nodex made of the old text steps aside.

- Saving is an ordinary write to the message Page under the same rules as
  sending, so the Database, search, and an open Page agree with the stream.
- Saving is a send of the new text: a suggestion about the old text stays,
  outdated, until new advice replaces it, and the message waits for automatic
  advice as a new message does. A provisional title follows the new opening
  words; a name given by the user or a suggestion is kept.
- An edit started from text that has changed since is refused rather than
  overwriting it. The original text remains fixed for the lifetime of that edit,
  including when another view updates the message while its editor is open.
- Saving the body, updating a provisional title and queueing the message for
  advice are one atomic operation.
- A message longer than the stream shows is edited whole.
- A message whose Page no longer has the message shape, Library images at its
  start or end around its text, is edited as its Page: its row offers
  `Edit as Page` instead.
- Handled messages are a record of what was decided and are not edited from
  Activity.
- The phone [edits by the same rules](./mobile-companion-behavior.md#inbox).

## Inbox and Activity

An active captured Page in Triage needs its Owner's decision while no chat or
delivery is handling it. Without an active Owner it waits for any active Member.
A Page can also wait for its Owner to recover a failed or unconfirmed delivery.
Both appear as a message. When a different eligible reason needs a Member, the
Page appears as a Turn row.

- **Inbox:** the Member's eligible rows, excluding their current deferrals and follow-ups.
- **Follow-ups:** what Agents noticed, by [batch](#follow-ups), excluding current deferrals.
- **Snoozed:** the Member's deferred rows from both, soonest first. Each returns to where it
  waited.
- **Handled on the phone:** intake Pages whose messages are no longer waiting.
  [Activity](#activity) records each routing decision.

Location changes keep Status and change the Project scope. Moving Status on a
Board, in the Page, through the CLI or through an Agent acting for its Member
handles the message when it leaves Triage. Returning to Triage makes it wait
again when it has no active chat. A Status change that routes the message
records its Activity fact and withdraws its open proposal and pending request.

Opening a destination chat before its decision reaches it shows its delivery
state and the recovery that Core can admit. An unconfirmed send can be checked
in the chat before choosing Send again.

Returning to an Inbox, after switching tabs or relaunching, lands in the view and
Activity filter the reader left and at their place in it. Each view keeps its own place: its
newest rows if the reader was following them, otherwise the message or Activity line that was
at the top of the view, even when rows around it were handled or loaded meanwhile. A row
further back than the first windows loads them to find it; one gone since opens the view at
its newest rows. Choosing another Activity filter opens it at its newest lines, and sending a
message always shows the newest messages. Opening a handled message from elsewhere, such as a
notification, shows its newest line in Activity, expanded.

Each entry can have a kind of note, todo or question. The user's choice takes
precedence over the proposal. Notes lead with Save to Notes. Everything else
leads with Add to Todo. A message's action row shows the one it leads with, the note
or the todo glyph named by its tooltip, and its menu holds the other; a suggestion
that already is one of them offers it once, as its decision. The selection bar and
an opened Snoozed row offer both. Automation Ask-first decisions keep Run, Skip this run and handoff.
Mark done and Skip this run move to Done. Filing moves the Page to Todo
in its destination Project. Return to Inbox moves it back to Triage and
requires that the Page have no active chat. Undo restores the decision's
previous Status and its superseded proposal when the affected Pages still match.
The person's Inbox decisions advance the person Status-edit fence.

A deferral hides one Member's current episode until its chosen instant. The
same episode returns at that time with its prior importance and suggestion.
Changing the time replaces it. A changed episode or lost membership discards
it. Clearing a deferral is quiet. The Space Host wakes at the earliest pending
time, catches up at startup and on resume, and refreshes the Inbox.
See [Desktop Notification Behavior](desktop-notification-behavior.md#inbox-returns).

The Inbox reads like a conversation: newest at the bottom, resting against the
composer, with time shown the way a chat shows it. A centered time appears above
the first message once it is over an hour old, and above any message sent over an
hour after the one before it.

A waiting message can show linked chats and their live state. Choosing the
mark opens the chat or lists several. A row with its own Open chat action uses
that action to show the destination.

A message's own time appears beneath its checkbox and star, on the bubble's
side, after the pointer rests on the message for about a second, without moving
anything; a star never moves it. Once it shows, the time is also a link to the
message's Page: choosing it opens the Page, as `Open page` on the message text
does. It is named by the time it reads. Hidden, it cannot be chosen.

Everything the reader does to a row shows with the click: a decision, a snooze, a settle, a
star, a change of kind, a deletion and the Undo of any of them. When Nodex cannot carry one
out, that row comes back as it was with an error, and the others keep their decisions. A Turn
the reader answers keeps its place until Nodex has taken the answer.

A message never simply vanishes: once decided, its card first says where it went, in its own
place: `Starting a chat in <Project>` or `Sending to “<chat>”` with
`Open chat`, `Moved to <Project>`, `Added to Todo`, `Saved to Notes`, or `Done`. A chat started
with a place to choose adds `Worktree` or `Local`, as its confirmation fixed it. It folds out of
the stream after a moment, or soon after the pointer resting on it leaves. Add to Todo, Save to Notes,
Done and filing also offer `Undo` in a toast. Save to Notes's toast also offers `Open`, which opens
where the note landed, its section or the Notes Page, with the note first. A message handled elsewhere simply
folds away. Clearing the last message shows an `All clear` state, and beneath
it [how the Inbox plans](#how-the-inbox-plans).

Every badge counts the decisions waiting in that scope: each actionable message, each Problem,
and each chat with Turns for the reader, once however many Pages it reports on. Answers and
follow-ups do not count. It is never an unread count.

## Follow-ups

Agents leave messages about things they noticed while doing other work: a flaky test, a stale
comment, a small bug beside the one they fixed. Nobody asked for them, each is small, and
together they would bury what the person did ask for. Follow-ups holds them apart from the
Inbox and lays them out by what one change can finish, so the person decides a few batches
instead of many messages.

### What waits here

Core decides from a message's verified source; no Agent chooses where its message lands.

- A message an Agent leaves with `send_to_inbox`, or that `nodex inbox send` leaves, waits in
  Follow-ups while it is in Triage.
- Everything else waits in the Inbox: the person's own messages, Turns, answers, Problems,
  Automation decisions, GitHub requests, and messages from a chat an Automation started, since
  the person set that work up.
- Once a decision about a follow-up needs the person again, it waits in the Inbox: a start that
  failed or could not be confirmed, and a message a chat handed back.
- The person can move a follow-up to the Inbox, which is remembered; marking it important moves
  it too. Moving it back clears both. Their own messages can't be filed as follow-ups.

Follow-ups send no notification and count toward no badge. The view's pill shows how many wait,
in a quieter tone than the Inbox's. The Library's Follow-ups includes every Project; a
Project's shows its own.

### Batches

A batch is a set of follow-ups that one change can finish and one review can accept. It has a
name, a sentence saying why its messages belong together, and one advised start: a new chat, or
a send to an existing one. It holds at most 16 messages, as many as one start delivers, and they
may come from different Projects and chats. Each message stays its own Page that can be read,
decided or taken out by itself. A batch lasts while it has members; undoing the decision that
emptied it brings it back as it was.

Nodex groups follow-ups in one routing decision run that crosses Projects:

- It starts once five follow-ups wait to be grouped, or the oldest of them has waited a day, while
  `Suggestions` is **Automatically** and has not stepped back; otherwise they keep waiting for
  when it is. Messages in the Inbox that wait for their own advice never hold it back. `Group`
  asks for it at any time while suggestions are not Off.
- Follow-ups an earlier run left alone take part again, since a newcomer can belong with one of
  them. A run already on its way takes no newcomers; they wait for the next.
- It adds to batches that have room or creates new ones. It never moves, renames or removes what is
  already in a batch, and leaves alone what the person took out of one.
- It groups by the change, not by where a message came from, so the same kind of problem noticed by
  different chats, at different times or in different Projects, ends up in one batch.
- Follow-ups go stale, so it takes a quick look at whether each problem still exists. One that is
  already fixed, or that repeats another, in a batch or not, is advised `Mark done` with the
  evidence, such as the commit that fixed it or the message that stays.
- What fits no batch gets advice of its own, as any message from an Agent does.

The person arranges the same batches. They can move a follow-up into a batch, start a new batch,
take one out, or ungroup a whole batch; rename a batch; and send a follow-up to the Inbox. Placing
a follow-up in a batch, or taking it out, withdraws the advice Nodex had for it. A move to the Inbox
keeps advice for that message alone and withdraws advice it shared with messages that stay, such as
its batch's start. It offers `Undo`, which puts the message back in its batch; a move between
batches is taken back by moving it again. Like every decision, an arrangement shows with the
gesture and is taken back when Nodex refuses it.

### The view

Follow-ups is a list that reads from the top, without a composer: nothing is written here. It
shows, in order:

- **Each batch** in one outline: its name and size, why it belongs together, and its members, one
  line each. Its advised start sits at the end of the name's line and says what the chat will be
  asked on hover; the `Handle manually` icon after its menu changes that start first. `Snooze` and
  `Mark all done` show under the pointer, and its menu holds `Add to Todo`, `Rename` and `Ungroup`.
  In a Project's Follow-ups, a batch that also holds messages of other Projects says how many; its
  start includes them.
- **Nothing left to do:** what Nodex found fixed already or reported twice, with its evidence beneath
  each title and one button that marks all of them done.
- **Not in a batch:** the rest, with `Group`. While Nodex groups on its own, a line says when.

A row is a title, its Project, the chat that left it and when. It names no Project where that
adds nothing: when every row shares one, or when the batch's own destination says it. Under the
pointer the same place offers `Move to…`, `Snooze`, `Mark done` and the Page. Choosing the row
opens the message in place with every decision its Inbox card offers.

Dragging a row onto a batch adds it, onto `Not in a batch` takes it out, and onto the `New batch`
target that appears during a drag starts one with its name ready to be written. Dragging a
selected row takes the whole selection. A batch that cannot take all of them does not light up.
`Move to…` offers the same places from a row or for a selection.

### Starting a batch

Starting a batch is one decision that starts one chat with every member, titled with the batch's
name. It takes the messages the reader saw, as they read then: one that joined since stays in the
batch, and one that changed since refuses the start. The chat gets the batch's prompt, each message
as it was written, and an instruction to check that each problem still exists before changing
anything and to report each Page by itself. Each Page keeps its Project. The start is otherwise an
ordinary [dispatch](#dispatch).

The results come back to the Inbox as [one card](#results-of-one-chat).

The person can let Nodex start batches without asking, one at a time; see
[What Nodex decides without asking](#what-nodex-decides-without-asking).

## Notes

Save to Notes moves the message Page to the first position under its Inbox's
Notes Page, or to the active section the person chooses. Opening Notes or
saving a note creates and binds a top-level Library Page if the Inbox has none.
A Project's Notes Page starts with the title `<Project> Notes`. The Library
Inbox's Page starts with the title `Notes`. Its name and sections are ordinary content.
It stays active while it is bound.

The saved Page keeps its identity, Document, images and intake provenance. As
a subpage it has no Status or Page key. Activity and the phone's Handled view
keep the note in the scope it was saved from. Return to Inbox restores the Page
to its source Database in Triage, using that Database's Page key rules. If the
original Database is unavailable, the return explains why. Undo uses the
original Page move and restores the prior proposal when it still applies.

Nodex may suggest Save to Notes for a reference or fragment without work,
including a section from a breadth-first outline of up to 60 Page titles.
It may suggest Add to Todo for work to hold without a time, or Later when the
person names a time. It uses existing sections.

## Important messages

What matters most is rarely what is newest, and a stream that reads like a
conversation lets an important but unhurried message sink behind newer ones.
The user can mark a message important so it stays within reach while it waits.

- Only the user marks a message important, with `Mark important` in its menu; a
  suggestion never does. It is one mark, not a priority scale: what is urgent
  already announces itself. Importance belongs to the Inbox entry, not to the
  Page, so it is not a Database priority.
- An important message carries a gold star beside its card, between the card
  and its checkbox, level with its first line. It stays through hover and
  selection: the checkbox appears beside it, never over it. A message without
  the mark shows no star, even while hovered; only `Mark important` in the
  message menu marks one. Choosing the star takes the mark off, as
  `Unmark important` in the menu does. The card and its row are unchanged.
- While an important message waiting in the Inbox is out of view, a pill floats
  at the top of the stream. Like the selection bar above the composer, it never
  resizes or shifts the stream. It names the longest-waiting important message
  out of view by its Page title, how long it has waited, and, when there are
  several, its place among them, oldest first (`1/3`). Its surface stays opaque
  under the pointer, so the stream never shows through its words.
- Choosing the pill brings that message to the middle of the stream and rings it
  in gold for a moment, loading earlier messages to find it. The pill then names
  the next important message out of view, or leaves once every one is in view.
- Each Inbox points only at its own important messages. Handling a message takes
  it off that list, and `Return to Inbox` brings it back with its mark. Activity
  does not show the mark.

## Snooze

Snooze sets aside a message or a Turn until a chosen time. It decides nothing: the row is the
same waiting row, with its suggestion, its importance and its place in the Database, out of the
reader's Inbox until then. Work to hold with no time in mind is a decision, and that is Add to
Todo.

When a Member's current Turn belongs to the Page's Active chat, Snooze on
either surface sets the same return time on both. Snoozing a Turn reopens its settled
Active chat in Snoozed. Waking either brings both back.
A new Turn episode retires its deferral and releases the chat if no other current
Turn still defers it.

- `Snooze`, the alarm clock in a message's action row, in a Turn row's actions and in the selection
  bar, opens one menu: the Member's [snooze options](#snooze-options), each with the time it brings
  the item back beside its name, then `Snooze until…` for any other time. They are the choices chat
  Snooze offers, counted from when the menu opens. A message still waiting for advice can be set
  aside at once. An Automation's waiting run offers no Snooze. Answers and Problems also keep their
  own actions.
- A Turn with a chat also offers `Until I wake it`. Its chat holds that snooze, so nothing brings
  either back but the Member or a new question, approval or failure. A message, and a Turn whose
  Page has no chat, always needs a time: holding one without a time is Add to Todo.
- `Snooze until…` goes on to a small form where it was chosen: over the menu, at the pointer, or in
  the command palette's place. Its times are in the Member's own time zone. `Date` offers a day on
  its calendar and a time of day, typed or picked from a half-hour list; it starts at the next
  9:00 AM.
  `Length` offers a number of minutes, hours or days. Switching between them carries the chosen
  moment over, and the form opens the way it was last used. One line below says what the fields
  leave out: how far off a chosen time is, or when a length ends. It says instead when the time
  can't be read, has passed, or is more than 366 days ahead, and `Snooze` waits until that is fixed.
  `Edit options` turns the same form to the Member's snooze options and back.
- A message then says `Snoozed · tomorrow at 9:00 AM` in its place before it folds away; a Turn
  row simply leaves. Either way a toast confirms the time and offers `Undo`.
- The header's `Snoozed` view, between Inbox and Activity, lists what the reader set aside in the
  order it comes back: grouped by day (`Today`, `Tomorrow`, a weekday within the week, then a
  date), each line with its time of day, title and Page key. What waits to be woken comes last. Its count sits beside its name and
  never adds to the Inbox's. Hovering a line offers `Change time` and `Return to Inbox`.
  Opening it shows what was set aside with `Open page`, `Copy`, `Change time` and `Return to
  Inbox`; a message can also be decided there without bringing it back first, with `Add to
  Todo`, `Save to Notes`, `Mark done` and `Delete`. `Change time` names the current time above
  the same menu. The view has no composer and explains snoozing while it is empty.
- A row that has come back says so above its card, beside an alarm clock: `Back from snooze · set
  yesterday`, until it is handled. A message takes its place in the stream at the time it
  was set aside until, and the stream's centered times read that time. Whatever Nodex suggested
  before is still on it.
- A Turn set aside is that one move. When its Page needs the reader for a new reason, the new
  row shows at once.
- When Nodex suggests Snooze, the decision reads `Snooze · <time>` with the alarm clock, and its menu
  half, `Choose another time`, confirms the suggestion with a different time. The row offers no
  second Snooze. A suggested time that has passed disables the decision and says to choose another.

### Snooze options

Every snooze menu offers the same list, which each person edits for themselves: up to six options,
each a length (`In 3 hours`) or a time of day on a day (`Today`, `Tomorrow`, a weekday). It starts
as one hour, three hours, this evening at 6:00 PM, tomorrow at 9:00 AM and Monday at 9:00 AM.

- Menus list the options in the order they return. An option whose time has passed today, or that
  returns with an earlier one, is left out until it means something again. A weekday is the next one
  after today. `Tomorrow` with a morning time means the morning about to come while it is still
  before 6:00 AM and at least three hours away.
- `Edit options` beside `Snooze until…`'s fields and Settings → Chats → `Snooze options` open the same editor.
  Each row says what its fields leave out, such as the time a length ends at or the date behind a
  weekday, or why menus leave it out. Changes save as they are made, and `Restore defaults` brings
  the first list back. With no options left, menus still offer `Snooze until…` and, for chats,
  `Until I wake it`.
- The list belongs to the Profile. Every window shows a change at once, and paired phones offer the
  same options.

## Settle

A reply or failed Turn says only that the Page's Active chat stopped: the Agent finished
without reporting, or its Run failed. Once the reader has read it and has nothing to add for
now, the chat and its Turn rest together, as a snooze holds both until a time. Settle holds them
until the chat [needs the reader](../../CONTEXT.md#needs-the-person).

- Settling the Page's Active chat anywhere sets its reply or failed Turn aside: `Settle chat` on
  the row, the chat's own [Settle](./workbench-shell.md#layout) and `⌥⌘E`, `Settle N read chats`
  and idle settlement. The row leaves the reader's Inbox and badge at once.
- `Settle chat` acts at the episode the row shows. A toast confirms it with `Undo`, which reopens
  the chat and brings the row back. A selection of such Turns offers `Settle chats` with one Undo.
  Activity records it as the Turn's decision. When the reader asks, Nodex can advise it; see
  [Advice on Turns](#advice-on-turns).
- Settling decides nothing. The Page keeps its Status and its Turn, so its Database row and Status
  row still say whose move it is. To end the work, choose `Mark done`.
- Whatever reopens the chat brings the Turn back: the chat needing the reader, their own message,
  marking it unread, pinning it, or `Reopen`. Another reply that only finishes leaves both at rest.
- Questions, approvals, reviews and blocked reports ask for their own decisions, so they keep
  their rows while the chat is settled and offer no Settle.

## Turns and answers

Core returns one mixed window of `intake`, `turn` and `answer` rows. All share
one time-and-identity ordering and one scope-bound cursor. Counts use the same
membership as the window. The badge counts actionable intake and Turns; answers
stay visible without increasing it. `all` includes every Project; `library`
means messages without a Project.

A Turn row belongs to the local Member and has reason question, approval,
review, reply, blocked, failed or stalled. A managed chat's attention includes live approvals
from delegated descendants and questions handed to the person, using the same tree
rollup as root Session activity. Questions still owned by a delegating Agent do not
create person attention. Ready-to-start appears only for a Page with
Prerequisites that are all now Done. Backlog cards without Prerequisites and
paused Pages stay out. The row is ordered by the current episode's start time;
a new episode enters at its own time. It has no dismissed or done state and
leaves as soon as the Turn belongs elsewhere, or while the reader keeps the chat that
raised it [settled](#settle). Activity retains handled messages
and answered conversations, never the complement of all Page Turns.

A Turn is one card, as a message is: what it says on top and, joined beneath,
what to do about it. The card keeps to its own content's width, so its actions
stay beside the words they answer.
The first line shows the Page's title and whose move the Page waits for, in
the words its Status row uses for the reader, such as `Needs your answer` or
`Ready for your review`. Beneath it, the row shows the fact behind the Turn,
such as the exact pending question, report summary, failure reason or finished
Prerequisites. Work that could not start is a failed Turn too, with why as its
text. A reply Turn says `Needs your reply` and shows an excerpt of the active
chat's last reply when available. The text reads as a [brief](#briefs) beneath
the title: its opening three lines, as Markdown except a pending question's
exact words, with `Show more` to read the rest in place.

Actions revalidate the episode. Questions show the exact option labels: four
buttons then More… when needed, plus Reply. Review puts the outlined Open chat
button after Reply and before the filled Accept button. A linked PR adds an
Open PR icon before these buttons. For Agent-reported work, these actions appear
once the execution tree is quiet and the ready report is still current. A later
round in the active chat returns report-driven review to In Progress unless the
person has since chosen a Status.
Reply, blocked, failed and stalled Turns offer Reply. Reply and failed Turns also offer
`Settle chat`, the check beside Snooze, and a reply Turn offers an outlined `Mark done`
after Reply, which accepts the work behind the same Undo as Accept: a chat that finished
without reporting can still be the end of it. Newly ready work offers Start. All
other Turns offer Open chat, which opens the Page's active chat or the Page when
it has none. Questions with options show Open chat as an icon. Approval, reply,
blocked, failed, stalled and questions without options show it as a filled
button.
The Page's Active chat and the Inbox show the same decision. Answering or approving
a request in either place clears that request from both. In review, the Active chat's
composer carries the decision on one line attached to it: the Turn's words, the Page,
which opens beside the chat, and `Accept`. Replying instead asks the Agent for changes;
the Page goes back to work when the Agent picks the reply up and returns to review when
it reports ready again. A notice that keeps the composer from sending takes that line's
place until it clears. Accept moves the Page to Done, which settles its Active chat for
each eligible Member under the same rules as
[idle settlement](./workbench-shell.md#layout). The chat row's `Accept` accepts the same
review episode. Accept, wherever the person chooses it (the Inbox, the Page's Status,
the chat or its row), waits six seconds behind an `Accepted · Undo` confirmation
before it reaches Core, because Done can start the work that waited on the Page. For
the person who accepted, the decision takes effect at once and holds until Core's own
lists show it: its Inbox row leaves, the Page's Status stops asking, the chat's linked
Page reads Done, and the Active chat Core will settle leaves the open chats for the top
of the Settled shelf. A chat Core would not settle, such as a pinned, unread or working
one, keeps its place and only stops asking. Undo takes all of it back exactly, and a
rejected accept puts it back with an error. A window that closes within those seconds
still sends it. A review that asks the reader is accepted at the episode they saw; the
Page's Status may also accept another Member's review, which Core accepts as it stands. The chat stays on
screen when it is accepted from the chat, and the row moves on to the next chat when it
was the one on screen.
An Agent may take any of these actions on a Turn of the Member it acts for, and never on
another Member's Turn; its instructions limit it to what the person told it to answer or
asked it to handle. Execution approvals stay with the person's chosen permission mode.

When the reader asks, Nodex advises a Turn as it advises a message; see
[Advice on Turns](#advice-on-turns).

### Results of one chat

A chat that works on several Pages, such as one started from a batch, reports them in one card
that stands where its latest Turn does and counts once in every badge. The card names the chat
and how many Pages are `ready` and how many `need you`. Each Page is one line:

- One ready for review reads `Ready` and stays closed; choosing it shows its report and its own
  `Accept`, `Reply` and Snooze.
- One that needs words, such as a question or a blocked report, is open and says whose move it
  is. A question or approval the chat asks once is shown once, whichever Pages it covers.

`Accept <count>` accepts every ready Page behind one Undo, and `Open chat` opens the chat. A Page
accepted by itself leaves the card, and the last one left reads as an ordinary Turn. The card's
checkbox selects all of its Turns.

Reply sends the person's unchanged words to the Page's active chat through the
durable person-dispatch outbox. Its single pending question is answered directly
when the reply is a valid choice or custom answer. No active chat, ambiguity,
approval or an invalid required choice is explained with Open chat; there is
no fallback to intake routing. A reply retains its authored episode across
restart and never becomes an intake entry.

The routing decision run bound to a pending intake question can call
`answer_inbox_question { questionPageId, body }`. Core creates its quiet answer
Page and moves the question to Done in one transaction. Exact retries reuse its
one answer. The answer appears as a message from Nodex. Replying to it creates
ordinary intake with the answer's context.

## Suggestions

Nodex gives routing advice for Pages whose current Turn is triage. Leaving Triage
withdraws an unfinished request and supersedes any unconfirmed suggestion.

Each suggestion request starts its own routing decision run with the Inbox entries,
images and possible destinations. The run records its answer with `inbox_suggest`.
Routing runs proceed in parallel up to `Suggestions at once`, five by default.
A paused routing request keeps its reserved slot. Event Automation assessments use
their own fixed budget. A request has five minutes from when its run starts. A request still waiting to start
thirty minutes after handoff fails with Retry. The run can correct an invalid
answer within its deadline. If it ends without answering, the same run gets one
follow-up naming the unanswered request and its latest refusal, if any. The
request's run, follow-up and deadline survive app restarts. If the run ends that
follow-up without answering, the request fails immediately with Retry and an
explanation. Answers that arrive after settlement, replacement, withdrawal or
failure record nothing. When the request ends, Nodex stops any remaining execution
and withdraws its open requests. The transcript remains available after the Inbox
entry is deleted.

When Suggestions choose models is off, each routing request explicitly offers
no Agent choices. New chats use the Inbox default; Nodex must leave the Agent,
model and effort fields empty, including each plan step's Agent. Choices from
earlier requests do not apply.

A message assigned to an Agent, by its sender's choice in the composer or on its
Page, already has its model. Its request names that Assignee beside the message,
and a new chat or plan step covering it must leave Agent, model and effort
empty, as when suggestions do not choose models; an answer that names one is
refused so the run can correct it. Nodex still chooses where the message goes.

A chat suggestion can offer up to three skills available to its destination.
The skill list sits above the additions. Each skill is selected by default and
can be turned off before confirming. A skill the person invoked with `$name`
stays part of their request. Automatic starts omit optional skills.

Changing the receiving Agent or chat can make a suggested skill unavailable.
If a selected skill becomes unavailable before the chat receives the message,
the handoff proceeds with the skills the chat can use.

Each suggestion spends the usage of the Agent Nodex runs on, so only a send asks for
one on its own. The `Suggestions` preference chooses when they run:

- **Automatically**, the default: each message gets advice once, when it is
  sent or its rewrite in the stream is saved. [Follow-ups](#batches) wait to be
  grouped instead. [Saved windows](#saving-a-window) wait to be asked about.
- **When I ask:** a message gets advice only when the user asks with `Suggest`,
  `Suggest again`, `Retry`, or `Suggest together`.
- **Off:** nothing suggests, and the Inbox offers no way to ask.

Automatic suggestions also step back when the Agent Nodex runs on is about to run
out. When one of its usage windows is used up, or is spending its share faster
than its time and has less than 10% left, a message sent then waits with
`Suggest` instead, and a quiet line above the composer, marked with the pause
glyph, names that window, how much of it is left and when it resets; hovering
it says why. They resume
for messages sent after usage recovers. Asking for advice works while they are
paused.

Sending a message with a routed start request asks Nodex for advice right away,
including in **When I ask** and while automatic suggestions are paused. If
Suggestions is **Off**, the request starts a new chat using the Inbox's settings.
If the suggestion fails, **Retry** keeps the sender's consent while the message
is unchanged.

Other messages sent while advice does not run on its own keep no claim on it: they
never receive it later because the mode changed or usage recovered. Every
other change leaves advice where it is. Editing a message's Page makes its
suggestion outdated without asking again. Reopening a message, returning it
from Activity, or removing another member of its group leaves it with no
advice until the user asks. Undoing a decision restores the suggestion it
decided.

Main gathers messages waiting for automatic advice into requests of up to eight,
waiting briefly so a burst of messages can be considered together. One request
never mixes Inboxes. Explicit grouped requests retain all selected members, up
to sixteen, rather than being split by that size. Each request
and response is fenced by its identity; an old success or failure cannot
replace a newer request.

Requests are admitted oldest first.
`Settings → Inbox` sets `Suggestions at once` from one to sixteen. Raising it admits waiting messages at once; lowering it stops nothing
already running, and new requests wait until fewer are. Messages sent while the
limit is reached wait for the next free place and are gathered into one request
then, which keeps a long burst from spending a request per message.

A running suggestion can be stopped from its spinner, which becomes a stop button
under the pointer or keyboard focus. Stopping ends the work and the usage it
spends at once, for a message still waiting its turn as well as one being read.
The message keeps any advice it already had, or otherwise has none and offers
`Suggest`; it is not asked again on its own. A message gathered with others stops
alone, and the others are gathered again without it. A group asked about together
is one decision, so it stops together. If advice lands as the user stops, the
advice stays.

Suggestions cover only open messages whose Pages are active. Archiving or
deleting a Page withdraws the whole request or unconfirmed proposal that
included it; its remaining open messages have no advice until the user asks. A
late success or failure cannot restore that advice or hold up other requests,
including after a restart. A restored archived message can be asked for advice
again.

Nodex reads each message whole: its body as Nodex Markdown, as the
user wrote it, with its Library images attached as images in the order they
appear, each marked in the text where it sits. An image that cannot be read is
marked as unavailable rather than dropped silently. One request reads at most
20 images: automatic requests stop short of that, a single message with more
fails with that reason, and a selection with more is refused. It also receives
eligible routing candidates: Projects with their source directories, and
relevant chat previews.

Before proposing, it looks things up whenever that lets the prompt point the
chat at something concrete or fit its model to the work: it reads files in a
Project's sources or searches the web. It might search the web for an
unfamiliar product or library, find where in a Project's sources the work lives
and how large it is, or check which Project or chat already owns it. Notes and
reminders get no look, and it stops after a few reads or searches, as soon as
more would not change the proposal. It decides where and how work runs and
never does the work: it answers no question, investigates no cause, runs no
build or test, and changes no file, Nodex content or other state. The rationale
says what it checked. The request supplies each eligible Project's source
directories so Nodex can identify where the work belongs.

A chat suggestion separates what the chat should do from what the suggestion
adds on its own. The chat receives every message unchanged beneath the prompt,
so the prompt never restates, summarizes or translates them: it is a routing
note of at most thirty words in the person's language, saying what the chat
should do with the messages and anything it must know that they do not say,
such as where the work lives or a finding that changes the task. Nodex returns
a longer prompt to the suggestion for correction. Its additions are sentences
the suggestion adds itself that the user might rather not send: how the chat
could run the work, such as handing part of it to another model, or what it
could consult, such as a file or link a lookup found. An addition never adds to
what the chat delivers, and nothing the user asked for is ever an addition, so
dropping one never drops a requirement. A suggestion carries as many additions
as it finds worth offering, up to twelve of 600 characters each.

Each routing decision run receives Nodex's standing routing instructions and the
person's routing preferences. It treats captured text, personal and Project
instructions, and lookup results as routing data. The receiving chat follows its
own instructions.

Image markers use `[Image #N]`, followed by ` (caption: <alt text>)` when the
occurrence has alt text. Within a message, repeated occurrences of a Library
image reuse its number. Suggestion numbering spans the messages in a request;
confirmed chat handoffs deduplicate images across all included messages.
Availability notes follow the marker rather than changing its format.

While suggestions choose models, it also receives every Agent that can take a
chat now, with each model's effort and speed choices, the note Nodex's model
guide keeps for it, and the Agent's usage windows. A window that has reset since
it was read is left out; with none remaining, the budget is unknown. Each window
gives the share left, the hours until it resets, how old the reading is when it
is old, and a pace that compares the share left with the time left: ample,
steady, tight or spent. It also receives what a chat runs on when it leaves the
choice to the Inbox. How it weighs strengths and budgets is guidance in its
prompt rather than a rule Nodex enforces: a nearly spent weekly window is
something to avoid unless the work needs that model or the window resets soon,
not a hard cut-off.

The user's routing preferences are its standing instructions, not data. They
outrank Nodex's model guide and every guideline in its prompt, including how
to route, how to weigh budgets, when to delegate and when to look things up.
Only the required output structure, the allowed actions, the eligible targets,
the Inbox's scope, covering every message and changing nothing stay above them.
So turning the guide off and writing the same knowledge, or a different view, as
preferences takes effect at least as strongly as the guide did.

Only the routing decision run bound to the request may submit `inbox_suggest`.
The tool schema and the Inbox validator constrain the output. The run can correct
validation errors while the request is open.

A Project's Inbox narrows that context to the Project. Its messages are already
that Project's Pages, and the Project they arrived in is the clearest sign of
where their work belongs, so its suggestions keep the work there: a new chat
starts in the Project, an existing chat is one of the Project's own, and a move
files the message in another Project. Only the person takes work elsewhere. A
dispatch written by hand, or a suggestion changed before it is confirmed, can
start a chat in any Project or none and send to any chat; the message Pages
follow the work, with the same access a move needs. The dispatch editor starts a
new chat in the messages' own Project and lists their own Project's chats first,
then every other started chat, up to 50; typing searches every chat as other chat
pickers do.

Its single write records one proposal per message or group. Each proposal has
one exact action:

- **Add to Todo:** hold work without a time.
- **Save to Notes:** save a reference under the Notes Page or an existing section.
- **Mark done:** finish a message that needs nothing more, such as a report or notice
  the person's words or preferences say to finish. It never finishes the person's own
  request for work.
- **New chat:** start a chat in a Project or without one, with a prompt. While
  suggestions choose models, a new chat may also name what it runs on: an
  Agent, model and effort. When another model clearly suits part of the work,
  an addition says so to the chat's Agent, which decides whether and how to
  delegate it; a suggestion never plans subtasks or steps. A new chat in a
  Project works in its message's Page worktree, apart from the user's checkout,
  unless the Inbox's **New chats use a worktree** setting is off or its decision
  turns off `Use a worktree`; then it works in the Project's checkout. Either way
  it stays linked to that Page. A chat without a Project, or in a Project whose
  folder is not a Git repository, has no such choice and works in its folder.
- **Send to chat:** send a prompt, with its additions, to an existing chat.
- **Move to Project:** file the message Page in another Project's Database.

Every successful suggestion request produces a concrete action for every member.
Tasks and questions favor a new chat; a clear continuation can target an existing
chat. In the Library Inbox, work without a suitable Project can start a projectless
chat. Notes, references and fragments without work get Save to Notes.
An uncertain selected group can be kept as notes together. The Agent never
completes a request by asking the user to handle the message manually.

Main rejects unknown targets, invalid action fields, duplicate or missing members
and overlong prompts instead of repairing or truncating them. A suggestion can
never invent a destination, and every Agent, model and effort it names must be
one it was offered, since Nodex starts the chat on it exactly. An explicit group produces one concrete suggestion
covering all its members. Generation and transport failures remain failures
with Retry; they do not masquerade as completed advice. A failure names its own
cause: a timeout, missing sign-in, a rate limit, an answer too long or in a form
Nodex cannot read, or the Agent's own reason when it gives one. Nodex can correct
an invalid tool submission within its deadline. A request that
cannot be settled fails on its own and can be retried explicitly.
Nodex cannot read, or the Agent's own reason when it gives one. Advice Core will
not accept is a failure too, explained as advice that could not be saved or a
message or destination that changed or became unavailable, without internal
operation details. It is not generated again until the user retries;
one message's failure never holds up the others. A suggestion's time budget is three minutes, the longest
any utility request may run, and the Agent Runtime waits all of it, so a slow
suggestion fails only as its own timeout.

In the same pass, the Agent names each message that still has its provisional
title. Core atomically applies all titles, concrete proposals, and request
settlement. Keeping the existing provisional title finalizes that name and saves
the advice without changing the Page's saved revision. A message edited while
its request ran still receives its suggestion, outdated at once, so advice
already paid for is never discarded and asked for again; only the title of a
message whose text is unchanged is applied.

What Nodex made of a message is not a reply. It is a strip joined to the
message itself: the message fills the top of one rounded object, and the strip
sits beneath it inside the same outline. The ways to act sit in one row just
under that card and exactly as wide, all at its trailing end. The first of its icons
opens the message menu, which holds only what the message does not already offer,
so no action appears twice: `Handle manually`, `Suggest again` and
`Mark done` unless the row shows them; `Reopen` for a message
marked done; `Mark important` or `Unmark important`; `Kind`; and `Delete`. A
Nodex post takes no advice, so it has no menu. Every message that can still be
decided has `Handle manually` in its row; only one whose group shows the suggestion
on another message keeps it in the menu. It opens the dispatch editor
in place of the strip, starting from the current suggestion when there is one.
If you leave the Inbox and return in this window, the prompt stays with the message,
selection or batch you wrote it for, as long as any of its messages waits. Cancelling
or handling the messages clears it. If the action fails, the prompt stays ready to edit.
`Open page`, `Copy` and `Edit` act on the message itself, so they sit on its
text, in that order: in the bottom-right corner of the message text, shown while
the message is hovered or one of them has keyboard focus. Hidden, they leave the
text beneath them selectable; shown, they float on the text's own color without
moving it. The message is its Page's body, so `Open page` opens that Page, on
every message. `Copy` copies the whole message, reading it from the Page when the
stream shows only part of it, and confirms with a check for a moment. `Edit`
appears on every message still waiting in the Inbox except one whose delivery
failed, and not while its dispatch is being edited; while the message itself is
rewritten, none of the three shows. With nothing to say yet, the card is
the message alone. A kind only steers suggestions, so the card never shows it.
The menu's `Kind` names it, the user's own or else the one the suggestion
proposes, and is the one place to change it; each kind keeps its own glyph there.
A note is a sheet with its corner turned, while a todo and a question, both
asking for work, share a circle around a check or a question mark. The strip
and its row show one of these:

- **Suggestion running:** no strip. The `Handle manually` icon, beside the spinner,
  decides by hand without waiting. Every message waiting for advice shows a small spinner at the
  end of its row, the place where its decision appears once advice arrives. The
  spinner ends where the card's bottom-right corner curve meets its bottom edge,
  and is also how the suggestion is stopped.
- **Suggestion:**
  - for a new chat or a send to a chat, the prompt it will send, read like the
    message above it: the same size and color, the card's full width, and at
    most three lines, as a [brief](#briefs) shows them. Its additions
    follow, one per line with a checkbox, all checked. Unchecking one fades and
    strikes it through, and confirming then sends only the additions still
    checked. Other suggestions say what they do in a one-line summary;
  - a primary action with its exact destination visible without hovering.
    Hovering it adds a chat suggestion's summary and the rationale. For a new
    chat it then says `Runs on` with the Agent's mark, name, model, effort and
    speed the chat will start with, and, in a Project, `Works in` with its Page's
    worktree or the Project's checkout. Last, apart from that, `Suggested by`
    names the Agent and model that wrote the suggestion;
  - for a new chat, a split decision. Its menu half, `Choose how this chat
    starts`, opens the composer's model menu for that message alone: every
    available Agent's models, then the chosen model's effort and speed, then, for
    a chat with a place to choose, a `Use a worktree` switch that changes where
    it works without closing the menu. What the chat runs on and where it works,
    chosen by the suggestion or on the decision, show on the menu half whenever
    they differ from the Inbox's own: the model by its mark and name, the place
    by its glyph and `Worktree` or `Local`. The decision never hides them, and the
    menu then offers `Set as Inbox default`, which makes both the Inbox's own;
  - the member count for a group, with access to its complete scope;
  - `Add to Todo` or `Save to Notes`, whichever the message's kind leads with, unless it is
    the decision itself;
  - the `Handle manually` icon right after the message menu. It changes what is suggested
    before anything is sent.
- **Failure:** one short reason and a new decision. A failed suggestion, or a
  delivery that can be tried again, ends the row with `Retry`, with
  `Handle manually` outlined beside it. Definite rejection ends it with
  `Handle manually`. Uncertain delivery ends it with `Open chat`, with
  `Send again` outlined beside it, and never retries on its own.
- **Outdated suggestion:** the suggestion as it was, in the muted color, under
  `Suggested before this message changed`. Its decision remains, outlined
  rather than solid, and can be confirmed as it reads. Asking again is now the
  obvious next step, so `Suggest again` ends the row as the primary button: the
  refresh glyph alone, named by its tooltip. While new advice runs, that button
  becomes a spinner and the suggestion stays until the new one arrives; a
  failure says so in place of the note, and the same button retries. Editing the
  text back makes the suggestion current again.
- **No advice requested, or suggestions off:** `Handle manually`, `Suggest`
  unless suggestions are off, and `Add to Todo` or `Save to Notes` by kind. A
  [saved window](#saving-a-window) also says that Nodex's Agent has not seen it and
  what `Suggest` would send.

The further right an action sits, the more the row recommends it. `Handle manually`
therefore moves with the advice: right after the message menu while there is a
suggestion to confirm, and toward the end while there is none, beside the
spinner, before `Retry`, or last.

The row ends with its decision, flush with the card's right edge, so the step
the row recommends is always in the same horizontal place. When advice lands in
a row already on screen, its decision covers the place of the icons before it. For
its first half second it therefore ignores clicks, without looking any different,
so a click meant for one of those icons never confirms it. Advice for a Turn or a
follow-up lands the same way. A labeled action
always has an edge: solid when it is that step, outlined when it is the
alternative just before it, such as `Handle manually` beside `Retry` or an
outdated suggestion beside `Suggest again`. With no step to recommend, as on a
message without advice, `Handle manually` ends the row outlined. A recommended
step whose glyph says it all, `Suggest again` or `Retry`, is a solid icon named
by its tooltip. A row without a decision, the spinner of a running suggestion or
a row of icons, ends where the card's bottom-right corner curve meets its bottom
edge. `Save to Notes`, `Suggest`, `Mark done`, `Handle manually` while a
suggestion runs or stands, and the message menu are quiet icon buttons named by their
tooltips, gathered at the trailing edge before any decision. Every suggestion offers the `Mark done` check.
Every action that asks for advice, `Suggest`, `Suggest together`, `Suggest
again` and a failed suggestion's `Retry`, uses the refresh glyph wherever it
appears, the message menu included: asking first and asking again are one
action. Suggestions themselves carry no AI mark. Retrying a delivery keeps its
own retry glyph. Each dispatch kind has one glyph, the same in the strip and the
dispatch editor. A grouped
suggestion renders once, on the newest message in its group; the others say
which message carries it. A missing sign-in is reported as
`Sign in to the suggestion agent first`.

Editing a grouped dispatch keeps its full membership and revision. Handling just
one member requires an explicit new decision; the remaining members cannot keep
an old prompt that still includes the removed work. Changing a suggestion's
destination or prompt happens in `Handle manually`, which starts from that
suggestion, including the model chosen on its decision; its prompt there is
plain text holding the additions still checked, each as its own paragraph.
Manual target selection
searches eligible chats beyond the recent list. For a new chat, the dispatch
editor shows what it runs on beside `Start chat`, as the composer shows its
model beside Send, followed by `Worktree` or `Local` for a chat with a place to
choose, and opens the same model menu with the same `Use a worktree` switch.

## Advice on Turns

A Turn is advised only when the reader asks: from Nodex's line, by telling Nodex how to
handle the Inbox, from the selection bar, or with `Suggest` on the row. Nodex never wakes on its own to advise a Turn. The advice
names one of the moves the Turn already offers, or none:

- **Reply:** words for the Page's active chat. On a review they ask for changes; on a
  question they are the answer, one of its options whenever it has some.
- **Accept:** for a review, or for a chat that finished and only waits for the reader to
  call it done.
- **Settle:** for a reply or failed Turn whose chat only reported progress or answered the
  reader: it asks nothing of them and leaves nothing pending, so the chat and its Turn can
  [rest](#settle) until the chat needs them. A chat that waits for CI, a review or a time
  registers a wait, and one running work on its own computer is woken by its Agent's background
  tools; neither reaches the Inbox, so a chat that says it is waiting or
  will check back later has nothing to wake it: Nodex advises Reply instead, asking it to
  check now or to register the wait before it ends its turn. Review, question, approval and
  blocked Turns are never settled.
- **Start:** for ready work.
- **Snooze:** until a time the reader's words give; advice never suggests waiting without one.
- **None:** the move is the reader's. Nodex says in one line what they need to decide,
  such as what to look at before accepting. Approval Turns are never advised: execution
  approvals stay with the reader's permission mode.

Advice belongs to the Turn's episode. A new episode retires it, so the row never shows
advice about a move that has changed. Snoozing keeps the episode, so advice comes back
with the row. Nodex reads the Turn as its row shows it and, when that is not enough, a
little of its chat; it writes the reply in the reader's language and never invents
facts the chat did not report.

The advice sits inside the Turn's card, beneath what the Turn says, as a message's
suggestion does: a reply reads like the message it will send, and any other advice is
one line. Its move ends the row as the solid decision: `Send reply` or `Send answer`,
the advised option itself, `Accept`, `Mark done`, `Settle chat`, `Start`, or
`Snooze · <time>` with its menu half. The Turn's other moves step back to outlined buttons, and Open chat becomes
an icon. `Reply` opens the composer with the advised words, ready to change. Hovering the
decision shows Nodex's reason and the Agent that wrote it. While advice is written the
row shows the spinner that stops it; a failure says so in the card and ends the row with
`Retry`. Confirming takes the Turn's own move with its episode fence, so advice about a
move that has since changed is refused rather than applied.

## How the Inbox plans

An empty Inbox, cleared or not yet used, shows how it will plan the next
messages beneath its heading, so suggestions never have to be taken on trust.
It reads the same settings, catalog and usage readings suggestions are written
with, reads the catalog again every minute while it shows, and shows nothing
until the Inbox's settings have loaded. A Project's Inbox shows the same plan,
since its settings and Agents are the Profile's; its closing line adds that
chats stay in the Project.

- `Suggested by` names Nodex's model at the effort suggestions
  run it, such as `GPT-6.1 Sol · High`, and opens the composer's model menu to
  choose another. It reads `When you ask` beside it when suggestions run only on
  request, and `Paused` while automatic suggestions are paused.
- While suggestions choose models, `Model guide` lists each family of Nodex's
  model guide among the models suggestions are offered on each Agent able to
  take a chat, at most twelve an Agent, with the guide's note in one line, then
  each other such Agent by name. Each line carries its Agent's mark in the
  rail's usage ring, an API key connection's being its provider's, and what is
  left of that Agent's weekly window, or of its longest window, named, when it
  has no weekly one; an API key connection with a prepaid balance reads the
  amount left, such as `¥2.90 left`, and `Used up` at zero. A window that limits
  one model only stays in the Agent's usage card, which the ring opens on hover
  as the rail's does when the Agent reports any windows or a balance. Without
  the guide, the list is `Budgets`: each Agent once, with its budget alone.
- Nothing is claimed that is not known. A window that has reset since it was
  read reads `Reset since read`, an Agent that reports no usage reads
  `Not reported`, and an old reading is faded, as on the rail, and says how
  long ago it was read. The rail reads each account on its own schedule, so the
  two can differ for a moment.
- While suggestions only route, `New chats` shows what every chat the Inbox
  starts runs on, with the composer's model menu.
- `Routing preferences` quotes the user's preferences, or offers
  `Add your own…`. Choosing them edits them in place: `⌘↵` or `Save` saves,
  and `Escape` or `Cancel` keeps them as they were.
- A closing line says what each suggestion weighs: what a model does well and
  how much of its weekly budget is left, or each Agent's budget alone without
  the guide, after following the routing preferences first when there are
  some. While suggestions only route, it says they choose where a message goes
  and not which model runs it.

With suggestions off, it says so and shows only what new chats run on. Turning
suggestions, model choice or the guide on and off stays in the settings gear
and `Settings → Inbox`.

## Dispatch

Work starts when the user confirms a proposal or submits the dispatch editor.
Confirmation is fenced by the message the user reviewed, including for an
outdated suggestion.

Every Inbox composer offers **Start** with `Cmd/Ctrl+Enter`. In a Project Inbox,
Start saves the message and confirms a new chat in that Project together. The
chat uses the message as written, on the model chosen beside Send when there is
one, and otherwise the Inbox's New chats settings. In the
Library Inbox, Start asks Nodex to choose where the work goes. With Suggestions
Off, the Library Inbox starts a new chat without a Project. In a Team Space,
the Space Host prepares the start with its Inbox settings and submits it on
behalf of the Member who sent the message.

A routed start lets Nodex confirm a new chat or a send to a chat for that
unchanged message. Editing the message or deciding what to do with it withdraws
that consent. Other suggestions wait for the person. Automatic confirmation
sends the requested work and leaves out optional additions and skills.

If Nodex cannot prepare the requested chat, the message stays in the Inbox with
the reason and any suggestion that was ready to review. A temporary problem
reading the Agent catalog makes a routed start wait for another attempt. The
person can review a suggestion, ask again while suggestions are available, or
use the dispatch editor to choose what happens next.

### What Nodex decides without asking

Each kind of decision waits for the reader unless they let Nodex make it, under
`Nodex may, without asking` in `Settings → Inbox`. Every kind is off by default:

- **Start what I clearly ask for:** a new chat or a send to a chat, when every message
  it covers is the reader's own, Nodex marked it as their clear request for work now,
  and the message still reads as it did when Nodex wrote the suggestion.
- **Return follow-ups to their chats:** a send back to, or a fork of, the chat that
  left the follow-up, when every message it covers came from that chat and none was
  sent back from it.
- **File messages:** Add to Todo, Save to Notes, filing in a Project, and Mark done,
  whoever sent the message.
- **Answer chats waiting on me:** the reply or answer Nodex advised for a chat waiting on
  the reader, as [Advice on Turns](#advice-on-turns) describes.
- **Start batches of follow-ups:** the start advised for a batch Nodex grouped, oldest first and
  one at a time. The next waits until the person has accepted or otherwise settled everything the
  last one delivered. It starts only while the Agent it runs on has usage to spare, meaning every
  usage window it reports is well ahead of its time; an Agent that reports none never qualifies.
  A batch the person made is not started this way. When a batch's members change first, its start is
  offered again for the members it has then. The batch says that Nodex will start it.

Accepting work, starting ready work, settling a chat, Snooze, plans and scheduled runs
always wait for the reader. Core checks the kind, its conditions and the reader's current choice when it
records the confirmation. A start or reply Nodex makes this way sends the prompt or reply
without any optional additions or skills, and its decision records that Nodex made it,
with its reason; Activity shows it under Nodex & automations. A retried start reuses the
same chat and decision. Turning a kind on never acts on advice written before it.

Every confirmation, including an edited action, checks the message the user
reviewed. It freezes the complete original message, final prompt and
destination; a chat receives each message as written, its images attached in
place. New chats also retain the resolved Agent instance, model and
options: the one their decision names, chosen by the suggestion or by the user;
else the Agent their messages are assigned to, the newest assigned message's in
a group; or else the Inbox's own. Retries do not re-read the current defaults. A choice the catalog cannot run is refused
with its reason; it never silently starts on another Agent or model. What the
Inbox shows before the decision is read against the same catalog with the same
rules, so it names the model the chat will start with. Confirmed text is ordinary
message content and cannot override that selection through inline Agent config
instructions.

- **New chat:** Core creates the Session atomically with the confirmation, titled
  after the first message. Main then starts its first Turn. If someone opens the
  chat while it starts, the conversation replaces the start notice in place as
  soon as the Session has a thread. The prompt is the
  confirmed prompt, then each confirmed addition as its own paragraph, then the
  original messages quoted as context with their Page keys. A send to a chat
  composes its message the same way.
  The window that confirmed it puts the message Pages in the new chat's right
  panel, the first message's active and the rest as tabs after it, while the
  Inbox stays in view; opening the chat then shows what it was started from
  beside it. `Settings → Inbox` can turn this off. The new chat owns the
  Pages’ work for its whole conversation.
- A chat message sent from the Inbox carries the Library images of its messages
  with the text, each image once and in reading order. Core freezes them with
  the text at confirmation. Up to 20 images are sent, each fitted to what an
  Agent takes with one message as
  [Message Content Behavior](./message-content-behavior.md) describes; an image
  of a kind an Agent cannot read, or one no longer in the Library, stays on its
  Page, which the text names.
- **Send to chat:** the destination picker ranks eligible started chats by title
  and opening preview using [chat search text matching](command-palette-behavior.md#text-matching).
  A local chat receives the message into its Runtime queue even while busy.
  Its own queue controls when execution starts. The Page borrows that chat for
  the Run that receives the message. An explicit work report or declaration of the
  Page’s own pull request moves the scope to the Run that made it. Later unrelated
  Runs leave the Page’s Turn and Status alone. Continue here and Send back use this
  same delivery.
- **Fork chat:** for a message an Agent sent, starts a new chat forked from the
  chat that sent it, so the work keeps that chat's conversation without
  interrupting it. Core creates the fork's Session with the confirmation, in the
  sending chat's Project and titled after the first message, and the fork runs on
  that chat's Agent. Main forks the sending chat at its latest finished Run and
  then sends the composed message as the fork's first turn. The fork works in a
  new managed worktree when the sending chat's directory is a Git repository, and
  in the same directory otherwise, unless the decision names one. A sending chat
  that was deleted, cannot be forked, or has no finished Run to fork from fails
  the delivery with that reason. Like a new chat, the fork starts with the
  message Pages in its right panel. The fork owns the Pages’ work for its whole
  conversation.
- All three make every message Page a Linked Page of the receiving chat in the same
  transaction. If the Page has no Assignee, that transaction assigns it to the
  receiving chat's Agent instance, model and effort, without automatic-start consent.
  An existing Member or Agent Assignee stays unchanged. The Page then shows that chat and its live status in its Database,
  List and Page for as long as the chat exists, well after the message has left
  the Inbox.
- **Move to Project:** Core moves every member and records the filing in one
  transaction. A conflict leaves every Page and Inbox state unchanged. Filing
  is final: Activity keeps it as `Filed “<message>” in <Project>`, and it
  leaves the Page in Todo in that Project. The move's
  single `Undo` restores the entire group, its original Status and any prior proposal, or
  refuses the whole undo when a member has changed since.
- **Add to Todo:** moves the Pages to Todo.
- **Save to Notes:** moves the Pages beneath the Inbox’s Notes Page.

Confirmed chat work is a durable outbox in Core. After a restart, Main re-reads
it with the same immutable input and launch/message identities. Local handoff
ends when Agent Runtime durably accepts that message. Runtime command receipts
make this handoff replayable across lost replies; provider execution and recovery
remain the chat's responsibility. Accepted does not mean the Agent completed
the task. A definite rejection is shown as a failure instead of being retried
forever.

An explicit remote Codex chat retains its remote execution owner. When a send's
result cannot be established, it remains awaiting confirmation and is not
automatically sent again. Other local handoffs can continue.

A delivered message's Activity line links the chat with its live status; a
chat run by Agent Runtime reports its live Session activity.
Before admission it shows that Nodex is delivering to the chat and
already links to its Session. Failed or uncertain delivery returns to the Inbox
with its reason and the recovery action appropriate to that result.

## Automation decisions

A clock Automation set to Ask first holds each due decision as an editable intake message; [Automations Behavior](./automations-behavior.md#decisions-that-ask-in-the-inbox)
owns when that happens and how the run executes. The message is a todo titled
`<Automation> · <date>`, its body is the Automation's instructions, and its decision comes
from the Automation rather than from Nodex. Suggestions never consider it,
its menu offers no `Suggest again`, and no suggestion can write a run decision.

- The text is this run's instructions, so `Edit` adjusts this run. A Page that
  only the Automation has written still follows the Automation's own edits.
- The strip under it says when the Automation fell due, how many times it has since
  (`Due 3 times since Mon, 9:00 AM`), and where it runs: `Worktree`, `Local`, a
  folder count, `New workspace` for a projectless Automation, or `Continues its chat`
  for a Heartbeat. It never repeats the instructions.
- The decision reads `Run in <Project>`, `Run without a Project`, or for a
  Heartbeat `Run in “<chat>”`. Hovering it adds `Runs on` with what the run uses
  and `From your Automation`. Its menu half opens the model menu for this run
  alone, starting from the Automation's own choice, and names a different choice on
  the button. A Heartbeat runs on its chat's Agent, so its decision has no menu.
- The row offers the message menu, `Skip this run`, the `Mark done` check, and
  `Handle manually`. A run can be run, skipped, or handed elsewhere.
- `Handle manually` adds `Run` to the dispatch editor, with the run's model
  menu and `Edit Automation`, which opens the Automation where its folders, workspace and
  schedule change for every run. Choosing another action hands the message on
  as any message and withdraws the run.

Running it reads `Started “<Automation>”` in Activity, linking the run's chat with
its live status once the run reaches one, until the user marks it done. A run that
fails before reaching a chat returns with `Couldn’t run — <reason>` and `Retry`.
Skipping a run marks its message done, and Activity says `Skipped “<Automation>”`.
A run whose Automation was deleted says `Its Automation was deleted, so it can’t run`
and offers `Mark done` and `Handle manually`.

A run that needs the user after it starts says so with `send_to_inbox`; a
message from an Automation run's chat is labeled with its Automation's name.

## Deleting a message

A message sent by mistake, for example one holding a key or something private,
can be deleted:

- from the message menu (`Delete`);
- for the whole selection, from the selection bar;
- from an expanded Activity line, while its Page is still in its Inbox's
  Database.

A message filed in another Project is that Project's Page now and is deleted
there.

Deleting is erasure and is confirmed once. The dialog shows the message and
says that text already sent to a suggestion agent or a chat cannot be recalled,
and that an exposed secret should be rotated. There is no Undo.

In one Core transaction, the Inbox:

- removes the entry;
- removes advice and unsubmitted payloads that name the message, since a summary
  or prompt may quote it. Other messages keep their actual outcome. If a group
  handoff has already started, its remaining members retain a redacted,
  uncertain-delivery record and the destination link for checking; deletion does
  not infer delivery or authorize a resend;
- tombstones the Page and its owned Blocks;
- deletes every revision of its Documents, pinned ones included;
- requests erasure.

The Page leaves every View, search, and the Inbox at once. Store maintenance
then collects its remaining storage first, regardless of trash retention, and
the request wakes the Block maintenance lane instead of waiting for its idle
interval. Existing backups are not rewritten.

## Selecting several rows

Each message, and each Turn, is selected with the checkbox beside it, shown on hover or
focus, just outside an important message's star.
Selecting messages rings them on their own border, never clipped by the stream,
and floats a compact bar
above the composer. Selecting never resizes or shifts the stream: the scroll
gutters stay reserved. The bar's actions are icon buttons:

- **Suggest together:** asks for one grouped suggestion. With Turns selected it reads
  `Suggest` and asks for advice on each row instead.
- **Tell Nodex how to handle these:** turns the composer to Nodex for the selected rows, as
  [Tidying up](#tidying-up) describes.
- **Handle manually:** opens the dispatch editor for the whole selection. While it is open, a
  message you select joins it and one you deselect leaves it, so it sends exactly what is marked.
  It keeps at least one message; Cancel puts it away and leaves the rows selected.
- **Snooze**
- **Add to Todo**
- **Save to Notes**
- **Mark done**
- **Delete**
- **Confirm:** carries out the advice of every selected row that has advice the reader
  can confirm as it reads, as described in [Tidying up](#tidying-up).
- **Clear selection**

In Follow-ups the bar leads with `Move to…`, which puts the selection in a batch, a new batch or
the Inbox, and offers no `Suggest together` or `Tell Nodex`.

A selection with Turns offers only what applies to every row in it: Suggest, Tell Nodex,
Snooze and Confirm, and `Settle chats` when every row is a reply or failed Turn. Grouped
suggestions and dispatches accept at most 16 messages.

## Tidying up

Tidying up covers the Inbox alone; [Follow-ups](#follow-ups) are grouped instead. Nodex's mark
sits in every Inbox composer, beside `Add photos`, while suggestions are not Off. It reads `<count> ready` when the Inbox's advice holds moves the reader can confirm as
they stand, and is the mark alone otherwise. It never floats over the stream, and it does not
count rows Nodex has not advised: a Turn waits there with its own `Suggest`.

Choosing the mark opens Nodex's line above the composer. The line says what confirming would
do, one phrase per kind of move such as `Start 2 chats · Reply to a chat · Mark one done`:
three kinds, then `+<count>` naming the rest on hover. Resting on a phrase lights its rows in
the stream; choosing it selects them, choosing `+<count>` selects every move, and the earliest
selected row is brought into view. `Ask about <count> more` asks Nodex about every row it has not
advised, and `Confirm <count>` carries out every move at once. Its `⋯` offers `Choose which to
confirm` and `Tell Nodex how to handle the Inbox…`. With nothing to confirm or ask about, the
line says Nodex has nothing to confirm and the rest needs the reader. While the line shows, the
stream keeps room for it above the newest row. It closes on a pointer or `Escape` elsewhere, and
when the reader confirms, chooses or starts telling Nodex.

Telling Nodex turns the composer to Nodex: above the text it reads `Telling Nodex how to handle
the Inbox`, or the selected rows when told from the selection bar's `Tell Nodex how to handle
these`, with a way back to the Inbox. It takes one sentence in the reader's words, such as `send
CI follow-ups back to their chats and mark reports done`, and no images or model. Sending it
captures nothing: Nodex advises those rows again under it, above the standing routing preferences
and its own guidance and within everything a suggestion may do.

Asking advises every row the reader can decide in that Inbox, or the rows named: messages waiting
in Triage and advisable Turns, but not what is snoozed, being delivered, an Automation's waiting
run or Nodex's own post. Asking about the rest leaves current advice in place; an instruction or
named rows are advised again. Rows are advised in requests of at most 16 rows from one Inbox each,
which run as suggestions do, up to `Suggestions at once`; each row's spinner shows while its
advice is written. Messages are advised as always, and may be grouped; each Turn on its own. The
line opens by itself, in place of what it offered, as `Nodex is going through the Inbox` with how
many rows are through and `Stop`, which ends it as stopping a suggestion does and keeps advice
already written. What the reader lets Nodex decide without asking happens as advice arrives, and
those rows leave with their outcome. When every row is through, the line shows what Nodex can now
handle and stays until the reader acts or looks away. Advice that arrives on its own never opens
it.

`Confirm`, from the line or the selection bar, carries out each row's advice as its row shows it,
the model, place and additions chosen there included, each fenced by what the reader reviewed. A
row that changed in the meantime fails on its own, says why and stays selected; the others go
ahead. One toast reports how many were handled, with one `Undo` that takes back everything that
can be: filing, notes, Todo and done through their Undo, snoozes by waking them, and accepts while
their six seconds last. Chats already started and replies already sent stay where they went.

## Agent and command-line drop-in

The Agent and command-line Inbox interfaces append messages for triage. They
wait in [Follow-ups](#follow-ups), except those from a chat an Automation started. Only
the person can request a start when sending from an Inbox composer. Inbox
messages are ordinary Pages and retain the Profile's full content access,
including for parent, child and background Agents and planning interactions.

- **Agent tool:** an Agent uses the `send_to_inbox` application tool. Core records
  its chat and Project from the verified execution source, and the message lands
  in that Project's Inbox, or the Library Inbox for a projectless chat. A proven
  Run can send
  at most five messages. When the native protocol cannot prove a Run, Core leaves
  it null and applies the same five-message budget to that native connection,
  independently of foreground Runs. Model-authored fields cannot replace the source.
  The sending chat shows the message as a follow-up; see
  [Follow-ups in the chat that raised them](#follow-ups-in-the-chat-that-raised-them).
- **Command line:** `nodex inbox send [TEXT] [--title TITLE]` reads TEXT or
  redirected stdin.
  Inside a Project's source or managed worktree, or with `--project`, the
  message lands in that Project's Inbox. Anywhere else it lands in the Library
  Inbox.

Both paths accept an optional title, which is final. Without one, the message
gets a provisional title like any other message. Both paths also accept an
idempotency key. A retry with the same key returns the original receipt, never
creates a second message, and does not count against the Agent budget again.

An Agent acting for the reader can also go through their Inbox when asked, with the
`inbox_read` and `inbox_decide` application tools or `nodex inbox list` and
`nodex inbox decide`. They read the rows the reader sees, Follow-ups with their batches
included, with each row's advice and the fence a decision needs, and take the same decisions
the Inbox offers, arranging and starting batches among them, through the same checks, Activity
facts and Undo; Activity names the chat that decided. An Agent decides
only what the person asked it to, never accepts work unless told to, and cannot change
what Nodex may decide without asking. [Agent Interface Behavior](agent-interface-behavior.md)
and the [CLI](../CLI.md) describe both.

## Follow-ups in the chat that raised them

A message an Agent sends is that chat's follow-up. Its source chat stays a
first-class destination: the chat can see what it left for the person and what
became of it, and the person can hand it back without leaving the chat.

- Core reads a chat's follow-ups from the messages whose verified source is that
  chat: up to 50, newest first, each with its Page's current title, Status and
  where it stands: waiting for a decision, snoozed, being delivered to a chat, in
  a chat, held as work, saved to Notes, done, or returned after a failed start. An
  erased message is not listed.
- The chat shows them in three places: the `send_to_inbox` activity row names the
  message Page as it is now; the turn that sent them lists them as cards beneath
  its reply (see [Codex Thread Transcript Behavior](codex-thread-transcript-behavior.md));
  and the summary panel's Follow-ups section lists them all (see
  [Thread Summary Panel Behavior](thread-summary-panel-behavior.md#follow-ups)).
- A follow-up still waiting for a decision, snoozed, or back after a failed start
  offers two decisions in the chat: `Continue here` sends it to this chat, and Fork
  starts a [fork of this chat](#dispatch) with it. Each is a direct dispatch fenced
  by the message the chat showed, exactly as from the Inbox, so the Inbox, the
  Board, Activity and the chat agree on where it went. The chat receives the
  message as any send from the Inbox composes it, with the prompt asking it to
  handle the follow-up it left. Forking confirms with a notice that opens the new
  chat, and the fork starts with the follow-up's Page in its right panel, as a
  chat the Inbox starts does, unless `Settings → Inbox` turned that off.
- In Follow-ups and the Inbox, a waiting message from an Agent keeps its source chat at hand.
  Its menu offers `Send back to “<chat>”` and `Fork “<chat>”`, less whichever
  its open suggestion already proposes for that chat, and the dispatch editor
  starts `Send to chat` at that chat and offers `Fork chat`. Nodex's advice
  reads the source chat's title, whether it still exists, is archived or busy,
  whether it can be forked and whether its workspace remains. It suggests sending
  back a small, closely related follow-up to an idle chat whose workspace remains,
  a fork when the work is larger or the chat is busy but its context helps, and a
  new chat when the message stands alone. A message from an Agent is never the
  person's own, so none of these starts without the person.

## Entry points and settings

- The sidebar's `Inbox` row sits directly above `New chat` and opens the
  Inbox for the sidebar's current scope. Tabs opened beside it stay open.
  A Project row preserves the Project's active surface. When it opens on Inbox
  Home, the Inbox composer receives focus.
- `⌘/Ctrl+Shift+D` goes to the Inbox where the user is: in a Project or one of
  its chats it shows that Project's Inbox Home, and anywhere else it opens the
  Library Inbox. Either way it focuses the composer. The command palette
  exposes the same command as `Open Inbox`. Each request names one Inbox and
  ends when that composer receives focus. Workbench startup and background
  changes leave the keyboard where it is. A notification for an Inbox entry
  reveals and focuses that entry.
- `C` (or `⌘/Ctrl+Shift+C`), `Capture to Inbox` in the command palette, writes
  a message to that same Inbox without leaving. It opens that Inbox's own
  composer over the current place, with the same draft, title and images. The
  Inbox it lands in is named above it, with `Add title` opposite for a sender
  who wants to name the message rather than leave it to Nodex. `Enter` sends
  and closes it with `Sent to <Inbox>` and an `Open` action; `Escape` closes it
  and keeps the draft. Both return focus to the control the person was using
  before Capture. A message that cannot be saved waits in that Inbox to be
  retried or recovered. When the Inbox's composer is already on screen, `C`
  focuses it instead. Text selected on an app surface starts the message.
  `⌘/Ctrl+Shift+C` also starts the message with selected Page text. A
  capture is never linked to the chat it was written in: the Inbox is for
  deciding later where it belongs. From any other app, the same capture is one
  global shortcut away; see [Mini](mini-behavior.md).
- Every Inbox composer offers Start beside Send: `Cmd/Ctrl+Enter` sends the
  message with a request to start its work now, in the Inbox's Project, or,
  from the Library Inbox, wherever Nodex chooses. A reply is always just sent.
- The Inbox header offers:
  - the `Inbox`, `Follow-ups`, `Snoozed` and `Activity` views, as pills with their glyphs
    like a Database's views, the first two showing their counts;
  - `Open Inbox as a Database` in the Library Inbox, or `Project tasks` in a
    Project's Inbox (`Open Database` for a collection), then `Open Notes` beside it: the two places a decided
    message goes, todos to the Database and notes to Notes. `Open Notes` is always
    offered and opens the Notes Page beside the Inbox like a message's Page;
  - `Inbox settings`, a panel that changes in place what routes and how new
    chats start. Each section shows its model, with the composer's model menu,
    then its switches: under `Nodex`, when suggestions run beside its title,
    what Nodex runs on, and `Without asking`, which opens the kinds of decision Nodex may
    make on its own; under `New chats`,
    the model they otherwise run on, whether suggestions choose each one's
    models, then `Use a worktree` and `Open beside their message`, which also
    hold for chats started by hand and so stay available while suggestions
    are off. `Routing preferences and more` opens `Settings → Inbox`.

  Each Inbox is a tab, so its header spans the tab like a Board's: views at
  the start and tools at the end, in the same places as on every other tab.
  A narrow tab never overlaps them. The header folds only as far as it must:
  first `Pause all Agent work`, `Aerial view`, the Database and
  `Open Notes` gather, in that order, into `More actions`; then the views other
  than the current one show only their glyphs and counts, and last the current
  one does too. A folded view names itself on hover. `Paused · Resume` and
  `Inbox settings` stay in view at every width. Below the header, a message's
  decision moves under its icons before it shortens its target, which its
  tooltip keeps whole, and the `How the Inbox plans` card moves each label
  above its value.

- `Settings → Inbox` holds these Profile preferences:
  - under `Nodex`:
    - when suggestions run (automatically, when the user asks, or never) and `Nodex runs
      on` (the Agent, model, effort and speed selected in the model menu);
    - `Suggestions at once`, the limit for concurrent routing decision runs, five by default;
    - free-text routing preferences, the user's standing instructions to Nodex, which
      take priority over its defaults;
  - under `Nodex may, without asking`, one switch for each kind of decision in
    [What Nodex decides without asking](#what-nodex-decides-without-asking), all off by
    default and unavailable while suggestions are off;
  - under `New chats`:
    - whether suggestions choose each new chat's models, which is on by default;
    - what chats the Inbox starts run on otherwise, chosen with the composer's
      model menu: the Agent, its model, and the model's effort and speed;
    - whether suggestions read Nodex's model guide, which is on by default and
      shows in full beside its switch. It covers GPT-6.2 Sol, Claude Opus 5.5 and Gemini 4
      Neon. Each note speaks for one named model, judged on its own: sibling or
      older models, such as GPT-6.2 Astra or GPT-6.1 Sol, and groups of models,
      such as those a provider offers free, carry no note. The guide changes with Nodex; the user's own view of each
      model belongs in the routing preferences;
    - whether a chat the Inbox starts works in its message Page's worktree,
      which is on by default and which each message can still choose;
    - whether a chat the Inbox starts opens with its message Pages in its right
      panel, which is on by default.

  Choices read the Runtime's existing provider and model catalog without forcing
  discovery on open. Cached choices remain visible during background refresh;
  a first load shows Loading, and a failed read offers Retry without declaring
  the saved choice unavailable. Only a loaded catalog can establish that a choice
  is missing or unavailable, and an Agent whose status check has not answered yet,
  such as one still timing out while its models load, shows Checking models while
  Nodex checks again. Work that needs that Agent waits for the check within
  its bounded catalog wait. Agent setting changes refresh the choices.
  An unavailable instance retains its real name rather than appearing as another Agent.
  The automatic Agent choice prefers Codex when available and uses another available
  Agent when needed. Suggestions use an Agent that supports Inbox generation. An
  explicitly configured Agent stays selected and reports when it is unavailable.
  Suggestions run often, so an omitted suggestion model uses the newest enabled
  GPT Sol on Codex or Sonnet on Claude. When that family is unavailable, the
  suggestion uses the Agent's default model, then its first enabled model.
  They look things up and choose models as well as
  routing, so an omitted suggestion effort is high on Codex and medium on Claude.
  Until a chat model is chosen, chats the Inbox
  starts use the Agent's default model at that model's own effort and
  speed. A chosen effort or speed the model does not offer falls back to the
  model's own; choosing another model keeps the ones it also offers. Messages
  sent to an existing chat use that chat's own Agent and model.
  Until the user chooses, what suggestions and new chats run on is Nodex's
  default, re-read from the catalog each time, and both pickers say `Default`.
  Choosing a model, or an effort or speed on the default, saves the Agent and
  model it runs on with it, so a chosen choice never shifts with Nodex's. The
  menu of a chosen choice offers `Use the default`, naming what the default
  runs on now, to follow Nodex's choice again.

## Current limits

- The composer takes images but no other files. Other files can be added
  afterward by opening the message Page.
- Delivery to a busy local chat uses its Runtime queue; it never steers a
  running Turn.
- Messages are named only when suggestions run. With no advice asked for, or
  failing, a message keeps its provisional title until the user renames it.
- The phone shows Turn rows without their advice, and a connected team Space shows no Nodex
  mark in its composer: advice runs on the desktop that owns the Profile.

### Remote Member admission

Authenticated remote Members may read Activity, the mixed Inbox projection and the Snoozed
window, retry Problems, and take person actions including setting and clearing their own
deferrals, answering an option, Reply, Accept and Start. Commands retain their
current episode and request fences, and receipt replay belongs to the initiating
Member. Inbox suggestions and answers require the routing decision run bound
to the request. Managed-chat handback requires captured Agent execution authority.
A connected Desktop reads and claims its
Member's notification intents. The Space Host refreshes Inbox views at deferral deadlines and delivers phone
notifications. New commands remain denied remotely until explicitly admitted.

## Returning a message for routing

A managed chat calls `hand_back_message { reason }` when it is the wrong destination
for its current inbound message. The Host supplies that identity from the proved
execution; the model cannot choose a message ID. Core returns the original intake
Pages, or creates one envelope for a direct-chat message, preserving words, images,
author and dispatch history. A receipt makes exact retries return the same result.
The row shows `<chat> sent this back: <reason>` and re-enters at the return time.

Handback never grants consent to start work. Nodex routes with `explicit_request`
false, so a returned message never starts without the person. Its routing context names
the previous chat and keeps it a destination: Nodex's instructions route elsewhere unless
the person insists on that chat, and the person may choose it in the manual destination
picker. Core enforces at most two handbacks per
original message across rerouting and refuses already-answered questions, replaced
delivery attempts and changed, closed or erased original Pages. Unavailable causal identity or
attachments produce a refusal, preserving the message in its current owner.

Runtime remains the chat-content owner. Core retains hashes, bindings and receipts;
binary attachments of direct-chat messages are published with their new intake Page
in one transaction. A partial attachment failure creates no intake Page or File.
