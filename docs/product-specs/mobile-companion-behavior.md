# Nodex Mobile Behavior

## Intent and authority

Nodex Mobile is the iOS and Android companion for personal and team Spaces:
capture to the Inbox, follow chats and answer the Turns that belong to you.

A phone is a Device of a Member in each enrolled Space. Rust Core owns content,
Actors, attention and answer entitlement; the execution host owns Runs and
history. The host phone façade projects bounded views under that Member's
Core-issued invocation proof. Main embeds it for a personal Space and
`nodex serve` embeds it for a hosted Space. The phone holds device credentials,
unsent captures, drafts and cached views; it owns no canonical Nodex data.

## Getting the app

- Every desktop release ships Nodex Mobile with the same version, and the download page offers
  it. On iPhone it is a public TestFlight beta, which keeps it up to date. On Android it is an APK:
  installing a newer one over the last keeps the phone's linked Spaces, drafts and unsent captures.
- Every Android release is signed with the same key, which a future store listing keeps, so an
  installed copy can always update.

## Remote access and linking a Device

- A personal Space's Remote access uses its Core-owned pinned-TLS listener.
  Core remembers whether it is enabled and its chosen bind address and port
  across restarts; Desktop settings and the native CLI share that configuration.
  Core restores enabled access at startup with the same port and certificate. If the port is occupied,
  it chooses an available port and reports that the routes changed; show a fresh
  Device link to restore reachability. Disabling remains disabled after restart.
- In the Space's Devices settings, `Link a device` creates a QR code and copyable
  link. The phone scans or pastes it. A link opened from outside the app names
  the Space and asks before connecting.
- Settings links to the app's listings on the download page, for a phone that doesn't have it yet:
  beside the empty device list and beside the code while it shows.
- The versioned link carries Space identity and name, reachable routes, the full
  leaf-certificate fingerprint, one-time code and five-minute expiry. It enrolls
  another Device of the same Member and never creates a different Member.
  A lost enrollment response needs a fresh link.
- The native transport verifies the pin before sending the code or credentials.
  The pin alone admits the host, so its own self-signed certificate works at
  every address a link carries, on iPhone and Android alike: a LAN or tailnet
  (100.64.0.0/10) IP address, a `.local` or unqualified name, or a DNS name. A
  phone tries local addresses first, then tailnet addresses, then the rest. A
  pin mismatch is shown rather than bypassed.
- Each enrollment stores a separate device-only SecureStore credential. Sessions
  renew at the same Core frontier as desktop sessions. Existing phone credentials
  must be enrolled again; there is no compatibility decoder or credential migration.
- Each connection’s hello supplies Core’s personal or team Space kind. The phone
  saves it with the linked Space and refreshes it on every connection; enabling
  personal Remote access does not make a Space a team.
- The menu and Settings both list the linked Spaces. Switching selects that Space
  and Member's cached views, drafts, outbox and chosen Inbox, and its lists open
  whole: a search or filter does not follow from the last Space. Removing a Space
  locally stops its connection and removes its local state. Remote Device
  revocation remains a separate action. A capture is never sent through another
  Member's enrollment.

## Reaching a Space

- The phone connects directly to each Space host over LAN, a tailnet or an
  operator-provided reachable route. It uses one authenticated WebSocket on the
  same Core listener as desktops. There is no personal-desktop relay.
- A personal Space is available while its desktop runs. A team Space served by
  `nodex serve` remains available while that host runs, even with a joined laptop
  closed. Stopping or sleeping the authority makes it unavailable.
- Connection recovery renews sessions and replaces bounded list and chat
  snapshots. Turn, Work, Automation, Problem and Member attention changes invalidate
  the same lists. Chat activity and open transcript updates follow the execution
  owner. A chat opened while its Run works shows what the Run has done so far and
  then follows it live; if the execution owner stops delivering to a watch, the
  host reads the chat again and attaches a new one.
- A connection notice floats above the Composer and keeps cached content readable.
  `Reconnecting` offers Retry; withdrawn access offers Link again. When the phone and
  host versions cannot talk, it offers `Update`, which opens TestFlight on iPhone or the
  download page on Android. A host without the required capability returns typed
  unavailable state with the reason.
  Unsupported execution never falls back to personal accounts or files.
- Removing the Device or Member closes the live stream and shows `Access revoked`.
  When the host closes the stream for renewal, the phone renews at once, and the
  first address whose host refuses the Device decides; it does not wait out other
  addresses or show `Reconnecting` first. That enrollment stops reconnecting; a fresh
  Device link is required. An open chat stays readable as it was last seen, with
  nothing shown as running and no Composer, Stop or answers. Withdrawal from one
  Space does not affect another Space's enrollment or unsent captures.
- Downloaded content is not remotely erased. Direct reachability, host uptime and
  certificate trust remain prerequisites; no Internet relay carries content. Only
  sealed notifications travel through the push relay described below.

## One screen, one Composer

The app stays in portrait. Home is a stream or a list and one Composer. `Inbox` and `Chats` switch by a tap or a
swipe, and the Composer follows: it drops into the Inbox, or starts a chat. Drafts stay with their
Composer until sent.

Content fills the screen and passes beneath floating bars, so no bar keeps space to itself. On a system
with Liquid Glass the bars and the Composer are glass and content blurs away under the top bar. Elsewhere
they are the platform's nearest material, and Android keeps a solid top bar. At rest the Composer is one
line whose placeholder names where a message goes. In use it opens to show its pickers.

A control in a top bar does only what it says. Where the system sends a list to its top when the
bar is tapped, the status bar still does and the bar's controls do not.

### The menu

Home rests on a menu of where the phone is looking: the current Space with its connection, each
Inbox that Space has, the other linked Spaces, and Settings. What is left of the accounts the
Space's computer works with stays at its foot.

- The Space's avatar at the top left opens it from either pane. So does a swipe to the right across
  the Inbox; from Chats the same swipe returns to the Inbox first. Opening puts the keyboard away and
  keeps the draft.
- The whole app slides aside as a card that follows the finger. Releasing past halfway, or a flick,
  decides where it rests. Tapping the card, dragging it back, or Android's back closes the menu.
- `Inbox` lists the Library's and every Project's, each with how many messages wait, and marks the
  one being shown. Choosing one shows it and returns to the app.
- `Other Spaces` appears when more than one is linked. Choosing one switches to it.
- The menu belongs to Home. Opening Settings, usage, a chat or a message closes it.

### Usage

- The menu's foot shows one ring per account the desktop's rail meters, in the rail's order from its
  foot up: Nodex credits, Codex, other subscriptions, then API keys. A ring means what it means
  [on the rail](workbench-shell.md): the same arcs, levels, colors, dimming and amber
  dot. An account whose meter is turned off in the desktop's settings, one billed by use, and one
  not signed in have none; without any ring the foot is gone.
- Tapping the rings opens a sheet with every account behind them: its plan and address, each window
  or balance with what is left and when it resets, and when the computer read it.
- The phone shows what the computer last read and never asks for more. The computer sends its
  readings when the phone connects and again whenever one changes, so a phone costs the services
  behind the accounts no request, and opening the sheet reads nothing. The rail's own schedule
  decides how fresh a reading is.
- The last readings stay with the Space while its computer is out of reach, and age there as they
  do on the rail: a window that has reset since is unknown rather than full, and a reading older
  than 30 minutes is dimmed.
- Accounts belong to the computer's owner. Only that Member's own phones receive them: another
  Member's phone in a shared Space does not, and a Space hosted by `nodex serve` has none to send.

### Inbox

- The stream shows the chosen Inbox, the Library's or a Project's, newest at the bottom, rendered as
  the desktop renders it. Library Home reads across all Projects; capture there has no Project. A
  phone chooses explicitly, as a desktop window does: from the menu, or from the Composer's chip
  without leaving the words being written. Each Space keeps its own choice while the app runs and
  starts at its Library. The resting Composer names a Project it would capture to.
- Capture never waits for the network. A sent message is durable on the phone first, shows as waiting,
  and is delivered in order once the desktop is reachable, across app restarts. Retrying can never
  create a second message. A message the desktop refuses stays visible with the reason, `Retry` and
  `Discard`. A delivered message is timed by its arrival on the desktop. A send whose answer never came is
  checked on the desktop first, so one that landed is simply done.
- Messages may carry photos from the camera or library. They are resized for delivery and become
  ordinary Library Files in the message, as on the desktop. One capture or chat message
  accepts at most 16 MiB of photos in total; an oversized batch is refused before upload.
  Retrying an upload keeps the same File reference. An upload never changes an existing File: if that File has since been edited or removed
  on the desktop, the photo becomes a new one.
- Nodex is a destination when another app shares text, a link, a web page or up to six photos:
  as `Nodex` among the apps and as `Add to Nodex Inbox` among the actions on iPhone, and as
  `Nodex` in Android's share sheet. Sharing opens Nodex with the content in the current Space's
  Inbox Composer: words and links after anything already written there, photos beside them.
  Nothing is sent until the person sends it, so they can add a note or choose another Inbox first.
  Sharing before a Space is linked keeps the content for the first one linked. Documents, video
  and audio are not offered Nodex, because an Inbox message carries only text and photos.
- An intake row with routing advice offers one decision labeled by what it does, such as `Start chat`.
  Accepting authorizes the suggestion the phone is showing; a suggestion that changed since then is
  refused rather than applied. A suggestion to set a message aside shows its return time or
  `Someday`. If that time has passed, the phone offers a new choice. A suggestion whose message was
  edited since offers `Suggest again` in place of its decision, and gives way to the new advice while
  that is written. See [Inbox Behavior](./inbox-behavior.md).
- Tapping a suggestion opens all of it in a sheet, with the same decision: what accepting will do, the
  prompt a chat would receive, what the suggestion adds of its own, why it was made, who wrote it, and
  the Agent it chose. Plans include every Page, its Project and prerequisites.
  Opening the message lays out the same content in place.
- Opening intake shows its whole message, with `Start chat`, `Mark done`, `Keep`, `Snooze`,
  `Important`, `Ask for a suggestion` and `Delete`. Its chat starts in the message's own Project,
  or for a message without one in the phone's New chat Project. Choosing another Project there
  applies to that message alone and takes the message along. `Snooze` offers the
  [snooze options](./inbox-behavior.md#snooze-options) kept on the desktop, or their defaults until
  it has read them, and `Until I wake it` for a Turn with a chat. Decisions that can be undone offer `Undo` for a few seconds.
  At the end of the Inbox or a chat, the newest message and its actions stay above the Undo prompt.
  On a team Space, its host starts the chat with your authority, even while your laptop is closed.
- The pencil on an open message rewrites it while it still waits, under the desktop's
  [rules for editing](./inbox-behavior.md#editing-a-message): its words become editable in place, its
  photos can be removed and new ones added, and the check saves. Leaving with changes asks before
  discarding them. Saving needs the Space, unlike capture, because it replaces what the Space holds:
  a save that fails says why and keeps what was written, and saving again never applies it twice. If
  the message changed or was handled elsewhere meanwhile, the editor says so, shows the current text
  and does not save over it. A message that no longer has the message shape keeps a dimmed pencil,
  which says to edit its Page on the desktop.
- A chat started from a message opens once its host has started it. Until then the message shows
  it starting. If it cannot start, the message keeps its reason in the Inbox, on every Device:
  `Retry` appears only when its Space would accept it, such as a host that could not run it; a
  refused decision needs a new one, and a delivery that may have arrived is opened to check, never
  sent again from the phone. A chat opened before its host starts it says so and follows the Run
  once it starts.
- The history control switches between the Inbox, `Follow-ups`, `Snoozed` and handled messages. It
  shows how many follow-ups wait and how many of the Member's message and Turn rows are set aside
  in the chosen Inbox. Handled
  shows intake Pages whose messages no longer wait for routing or recovery. `Snoozed` shows each return time,
  soonest first. Open a message there to return it, change the time, keep it, mark it done
  or dispatch it. A message that returns shows when it was set aside. A Later suggestion
  includes a time. When that time has passed, the Member can confirm with a new one.
- `Follow-ups` shows [what Agents noticed](./inbox-behavior.md#follow-ups) by batch. A batch's
  heading names it, says why its messages belong together and starts all of them in one chat. When
  its messages changed since the phone read them, the start is refused and the phone shows the batch
  as it stands. A message there opens and is decided like any other. Arranging batches stays on the
  desktop.

The stream contains four distinct row kinds: intake, Turn, answer and Problem.
Only intake offers Keep, Later, Delete, Important, advice and reviewed routing.
Turns say whose move it is in the desktop's words, such as `Needs your answer` or
`Ready for your review`. Questions
have option buttons and Reply to the active chat; review offers Accept and
ready-to-start offers Start. A Turn linked to a connected native chat shows reply
as unavailable and directs you to that chat’s desktop; Accept remains available
when Core offers it. Every action carries the exact episode and its retry
identity. Approvals open the chat's existing approval card. Answers link their
subject chat. Problems use the Problem id and its one fix; Reconnect and Open
Page visibly require the desktop on this channel. Work, Automations, Sources and
Member attention changes invalidate the same Core-projected stream.

A finished or failed Turn with an Active chat offers `Settle`, even when only the desktop can
reply. It acts on the episode shown. The Turn leaves this Member’s Inbox and count until the chat
reopens. A reply Turn also offers `Mark done` under More to finish the Page. Questions, approvals,
reviews and blocked reports still need their own decision. See [Settle](./inbox-behavior.md#settle).

### Chats

- Chats always opens on the Member’s open chats. History beside Search opens `Settled` or `Archived`
  over the list, each with its own search. Back returns to the same place in Chats. Settled shows
  the Member’s most recently settled chats first, with the time they were set aside. Each opens for
  reading without reopening it. Choose `Reopen` to return one to Chats. Archived chats appear only
  in Archived.
- The list covers every Project. Chats asking for something come first under `Needs you` with the
  question itself, then `Working`, then `Recent`. An empty section has no heading, and a list with
  only recent chats has none at all. A new chat open on a desktop joins the list once its first
  message starts it.
- Live status updates in place without reordering; order changes on the next read.
- A quiet chat shows a failure when its latest Run failed. A completed, interrupted, or
  cancelled Run leaves the chat idle. Live work or a request for attention takes over the
  indicator when it begins.
- A row previews its chat by the opening message of the chat's current history: after an edit
  rewinds past that message, the row shows the message written in its place.
- Press and hold an open chat to settle it, or a settled chat to reopen it. The same actions are
  available in the chat header without leaving the reading position. Settling offers `Undo` to reopen
  the chat. Work under way goes on, and the chat comes back when it
  [needs you](../../CONTEXT.md#needs-the-person). It changes only your attention to the chat, even in a
  shared Space.
- Pressing and holding a chat you may manage also offers `Archive`: in a team Space, a chat you started or
  any chat when you own the Space, as Core tells the phone. See
  [Team Space Behavior](./team-space-behavior.md).
- Archived lists the Space’s archived chats newest first, without sections. Each opens to read, and `Restore`
  appears beside those you may manage, as Archived chats in a desktop's Settings lists them.
- Starting a chat chooses a Project, a location (the checkout or a new worktree, offered as soon as
  a Project that can use one is chosen) and an Agent, and remembers them per Space and Member. An Agent that cannot run says why rather than disappearing. An
  Agent is a model and, where the model offers a choice, its reasoning effort: the Composer's chip
  names both, and its sheet lists the efforts of the chosen model above the models. A model chosen
  without an effort reasons at its own default, and an effort chosen earlier follows to another
  model that offers it. With nothing chosen a chat runs on the Inbox's chat Agent, at its effort. A chat
  needs a live connection to start; it is not queued offline. Permission mode comes from the
  host Profile's setting for new chats. On a team Space its host starts the chat with your
  authority, as a team desktop's New chat does, and it is yours: in the host's tasks directory
  without a Project, or where the host runs the Project. If the Space or Project is paused,
  the phone asks you to resume work before starting the chat. Retrying an accepted start opens
  the same chat.

### A chat

- A chat opens at its newest message and loads older history on the way up. It follows new content
  only while the reader is at the end; reading further up holds still while the end grows. Once away
  from the end, a control returns to the newest, and sending always does. The Inbox stream behaves the
  same way.
- A message reads as its desktop shows it: formatted the same way, with a Page or chat it mentions
  shown by name rather than as a link's address. A file on the computer, which a phone cannot open,
  shows its name and lines as text instead of a link. The marks an Agent writes to tell the app what
  it did are not shown.
- A message you send appears in the chat at once and stays there until it is delivered. A brief
  gap in the connection is waited out. If the message could not be sent, or the phone could not
  confirm that it was, the message says so with the reason and offers Retry and Delete. Retry
  sends the same message again and never delivers it twice. Unsent messages are kept while the
  app stays open.
- An answer to a request that someone already answered refreshes the chat, so the request goes
  away.
- If the desktop restarts during a Run, the phone reconnects on its own and the chat shows that the
  turn resumed, followed by what the Agent writes from there.
- The transcript follows the Run live. Tool steps and reasoning collapse to one line per stretch of
  work. The line names the step in progress, the only step there was, or what the stretch did in the
  desktop's words, such as `Edited files, ran commands`, with how many steps failed. Several steps
  unfold beneath their line; an only step opens at a tap.
- Every step says what it did, by the rules the desktop names it with: the command it ran, the files
  it read, searched or edited with the lines each edit added and removed, what it looked up on the
  web, the Page or chat a Nodex tool acted on by the name it has now, or the integration it called. A command that only read
  or searched reads as that. Paths read from the chat's folder. A plan reads as how much of it is
  done and never as work under way, a proposed plan reads as a reply, and calls another row already
  accounts for are left out. A thought reads by its latest heading or the start of its words, without
  Markdown marks.
- An opened step shows how it ended and how long it took, then what it was given and what came back,
  laid out for its kind: a command and its output, each edited file's diff, the pages a search
  found, a plan's checklist, a subagent's task and result, or a tool's arguments and answer. A
  command, its output and a tool's answer can be copied. A very large diff shows its first lines and
  offers the rest, and one too large for the phone keeps its counts. A command still running shows
  the end of what it has written so far and keeps following it while open until it ends.
- Approvals and questions are pinned above the Composer, so they cannot scroll out of reach. An
  approval shows exactly what is being approved and the choices that Run offers; a long one scrolls
  and can be opened further. Answering from a
  phone is the same as answering from the desktop, and whichever answers first wins.
- While a Run is active, sending redirects it now, as a desktop does by default, and pressing and
  holding send queues the message behind it instead; the Composer says so. Compaction, sign-out and
  goal commands wait for their own Turn. A message sent as its Run ends starts the next one.
  An empty Composer's button stops the active foreground Run when you may stop it. If that Turn
  ends first, the stop succeeds without affecting the next Run. In a team
  Space, Core lets the Member who asked for the Run, the chat's owner and the Space Owners. Anyone
  else sees Stop unavailable, and tapping it says why.
- A chat's Composer names the model and the reasoning effort its next message runs on, and each can
  be changed from there. The model's chip lists every Agent's models, and another Agent continues
  the same chat, as on the desktop. Where the model offers a choice of effort, the effort's chip
  opens into it in place, without leaving the words.
- A model or effort chosen on the phone applies from the chat's next message on. It stays chosen
  until the chat runs on it, and one changed on the desktop shows here as well. The effort in force
  follows to another model of the same Agent that offers it, as do the options and speed the model
  also offers. Another Agent starts at its model's own effort, and the transcript says where the
  chat continued on it.
- A message that waits behind a Run brings its model and effort when its own Run starts. One that
  redirects a Run continues that Run on the chosen model, or changes its effort where its Agent can,
  which restarts its thinking; otherwise the effort changes from the next Run.
- Models the chat cannot move to now stay listed and say why, by the same rules as the desktop's
  model menu. See [Changing Agent in a chat](./agent-runtime-behavior.md#changing-agent-in-a-chat).
  A message whose model its host refuses is not sent and gives the reason. Retry then uses the model
  chosen since.
- A chat you may manage offers `Archive` in its header and `Undo` afterwards. An archived chat says
  “Restore this chat to continue it.” in place of the Composer, with `Restore` for those who may.
- A connected conversation only its desktop owner can continue is readable, and says so in place of
  the Composer. A question that asks for a secret is answered on the desktop, and the chat says so.
- Every picture the desktop shows in a chat shows on the phone too, up to eight per step, including
  photos in messages, pictures in replies and pictures Agents view, generate or receive from tools. An inspection
  step shows a photo icon and names the image the Agent viewed. A generation step reads
  `Generating image`, `Generated image` or `Couldn't generate image`.
  An interactive HTML view in a reply shows as a picture of it in light appearance at a phone's
  width, which the chat's desktop draws when the phone first shows it. A tall view's picture ends
  after about three phone screens. Where the host cannot draw, such as a headless one, the reply
  names the view instead.
  Other tool steps keep their own titles and show the pictures they returned.
- A collapsed stretch of work shows its first three available pictures in the header and a count
  of any more. Tapping a picture opens it full screen, where a swipe moves through the pictures the
  stretch shows, up to four per step. When the group opens, its pictures appear beneath their
  steps, up to four per step. Opening a step shows up to eight of its pictures.
- An unavailable picture is named with the reason on its step or beneath its reply. An imported
  conversation's replies show their pictures from the copies kept at import. A reply's pictures
  sit in its text, whole and at their own shape:
  one on a line of its own spans the reply's width, no taller than keeps the reply around it in view,
  and holds its place until it loads so the reply moves only once. A message's photos and a step's
  pictures are thumbnails that download only once shown. A thumbnail in a message or on a step
  opens the chat's pictures full screen at that one, oldest first, where a swipe moves through the rest.
  In the viewer, a pinch zooms about the fingers and a double tap zooms in where it lands or back
  out, the same on iPhone and Android; a zoomed picture pans to its edges instead of moving to the
  next. A picture never travels inside a step's output, and one on the web that a step's text
  names shows as a link, so opening a step never loads it.
- A chat's photos, files and pictures download from its host the way a team desktop reads them, as
  the reader's own Member. A Device or Member withdrawn partway through a download reads no more of
  it.
- A connected conversation's pictures show too: those in its messages, the pictures it viewed or
  generated and those its tools returned. Its desktop reads each from the conversation or from the
  file it names on the machine that ran it, and only a picture ever leaves the desktop. A picture
  on the web loads from there. One the desktop cannot read, such as a picture Codex keeps with its
  provider or a file that is gone, appears in its place with the reason.

## Notifications

- On iOS, a linked phone can be told while Nodex Mobile is away or closed. Each Space sends its own
  notifications while its host runs: the personal desktop with Nodex open, or `nodex serve`. The
  phone needs no direct network path to the host for them.
- The phone hears about exactly what the desktop considers worth telling, decided once for both: a
  chat finishing, failing or stopping, asking for an approval or an answer, a chat snooze
  ending, a chat Nodex could not wake when its wait ended, and a Page Turn becoming yours for a
  question, approval, review, block, failure or reply. Stalled and ready-to-start Turns stay quiet.
  Queued follow-ups, delegated work and waits that will wake the chat keep it active. Child and background work absent from the chat list stays
  quiet, and a side chat's reply stays beside its source chat, which the phone does not show as
  unread for it. A managed chat's notifications
  come from its Page Turn. A newer notification for the same chat replaces the one waiting
  for you.
- A notification reaches only the Member it concerns, by the same rule that decides who may answer:
  a question goes to whoever asked for that Run, an approval to the Page Owner, each falling back to
  the other, a finished, failed or stopped Run to whoever asked for it, a reminder to whoever set
  it, a chat Nodex could not wake to whoever last asked it for work, and a Page Turn to the Member
  whose move it is. In a team Space one Member's phone never hears about another's question or
  Turn. A personal Space's only Member hears about all of its chats.
- The phone is for when you are away from the computer. Something that happens while you are at it
  is left to the desktop, which shows it in the window or as its own notification. The phone is told
  at once when the screen of every computer you use with that Space is locked or nobody has used it
  for five minutes. Otherwise it is told only if you leave without touching one again: once its
  screen locks or five minutes pass with no input. For a personal Space that computer is its
  desktop; for a team Space it is each desktop you have joined it from, which tells the Space while
  you use it. A Member with no such desktop in use is told at once. Answering the request, opening
  the chat in a focused window or on one of your phones, the Page Turn moving on, or a newer
  notification for you in the same chat withdraws one that is still waiting.
- Nothing is sent about a chat open on one of the Member's phones with a live connection, and
  nothing is sent to a Device with a live connection to that Space; the app shows it live instead.
  Another of the Member's phones still is told. Opening a chat on the phone also withdraws its
  desktop notifications and keeps it read on the desktop of a personal Space.
- An approval or question says what is being asked, a reminder says you asked to come back, and a
  chat Nodex could not wake says so. A Page Turn shows its Inbox title and the opening of its
  message, or what it waits for when it has none.
  These are attention notifications and are time-sensitive. A request for a secret says to answer on
  the desktop and never includes the question. A finished Run sends the start of its last assistant
  reply, or “Finished” (“Stopped” for a stopped Run) when there is none. A failed Run says “Run
  failed”.
- Settings on the phone has separate switches for when a chat needs you and when it finishes, and a
  running chat offers them once. Chat snooze notifications follow the first. The Space's Devices settings mark a
  phone with notifications on, and never show where they are sent.
- The phone registers again on every connection to a Space, which also tells a Space about switches
  changed while connected elsewhere; turning both off withdraws from each Space as the phone next
  connects to it. A phone that cannot register says why in Settings and offers a retry.
- Tapping a notification switches to the Space and Member that sent it and opens its chat; a Page
  Turn opens the chat it waits on, or its Inbox message when it waits on none. Opening a chat clears
  its notifications, and one chat's or Page's notifications group together. A notification from a
  Space removed from the phone opens nothing.
- When the app connects to a Space, and whenever that Space's chats or Inbox change while it is
  connected, it clears the notifications that Space sent you and no longer stands behind: a chat
  that is no longer unread for you there, including one read on a desktop, archived or gone from the
  chat list, and a Page Turn that has moved on or is no longer yours. A Turn's notification follows
  its Turn, even when the Turn waits on a chat. Each Space judges only its own notifications, by
  your own state there; one that cannot answer leaves them in place. A closed app cannot withdraw
  anything, so a notification for a chat read on a desktop stays until the app next opens.
- Restarting a host does not replay notifications: Page Turns already current when it starts stay
  quiet, and each Turn is told once whether or not a desktop already showed it. Delivery is best
  effort, with a short bounded
  retry for temporary relay failures. A phone address the relay reports gone is forgotten.
- Notification text is encrypted for each phone before it leaves the host. The push relay routes it
  to Apple's notification service; it cannot read the chat title, message, chat identity or the
  enrollment it is for. A host holds only an opaque handle, never the phone's push address. Revoking
  the Device or removing the Member drops its registration. Removing a
  Space on the phone while connected to it stops that Space's notifications; one removed while
  disconnected stops when its Device is revoked. If the phone cannot open a notification, it shows a
  generic alert instead of losing it. Android notifications are not supported yet.

## Limits

- The selected Space host must be running and reachable. A personal desktop that
  sleeps is unreachable; a team host can remain available independently.
- Notifications currently require iOS. A Space host that is asleep or stopped cannot send them.
- The app does not browse the Library or edit Pages.

Intake offers Save to Notes and Add to Todo. A note leads with Save to Notes
and other messages lead with Add to Todo. Saved notes appear in the Inbox’s
Handled view. Return to Inbox restores the note to its original Database in Triage.
