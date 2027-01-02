# Mods behavior

Customize manages **Mods**: plugin packages that Nodex installs into its own Mod registry, from
a folder, a Git repository, or a folder an Agent is still writing. A Mod gives every Agent its
skills and the MCP servers Nodex can run, and it can change Nodex itself through Nodex
contributions (see [Nodex contributions](#nodex-contributions)). Plugins that Codex installed
itself, for example from the ChatGPT directory, appear beside the Mods with origin Codex and stay
managed by Codex. Customize works without Codex; only the ChatGPT directory, Codex
marketplaces, connected apps and MCP sign-in need it.
The local skill inventory also covers Claude Profiles and Project source folders. Native Agent
directories and configuration remain the authority for skill files and availability.

## Customize pages

The rail's Customize entry opens on Instructions ([Agent Instructions](agent-instructions-behavior.md)).
Its sidebar has a search over installed Mods, the Instructions, Skills and Mods pages, the
person's instructions, and the installed Mods, each with a More actions menu (Try now, Manage,
Update from folder or Check for updates by where the Mod came from, Uninstall). The gear on every
Customize page opens Settings › Mods.

Customize is a Scene whose Home is the page its sidebar chose: Instructions, Skills or the Mods
directory. Every item those pages and the sidebar list, a skill, a Mod, an instruction or an
instruction file, opens beside the Home: as a preview in the group to the Home's right, which the
first item creates. The next item replaces the preview until the person works in it or pins it,
so one can be edited while another is chosen from the list. The list and the sidebar mark the
item whose tab is active, and Up and Down on a list row move to the next row and open it in
place of the preview. Closing the last tab beside the Home returns it to full width. A skill,
instruction or instruction file opened from a chat opens beside that chat instead.

- **Mod page.** Any Mod row opens it beside its list; its tab names the Mod, and the
  directory keeps its tab, category and search beside it. The header shows the logo,
  name, origin badge and "By {developer} • {summary}". Its primary action follows the
  Mod's state: Install Mod, Installing, Enable, Try now, Uninstalling, the reason an
  administrator disabled it, or Unavailable. More actions holds Uninstall, or the reason it
  cannot run (Installed by admin, Required by ChatGPT). A starter prompt starts a chat that
  mentions the Mod, installing or enabling it first when needed. A long description folds
  after fifteen lines. Included apps (grouped by category when there are several), MCP
  servers, skills and hooks follow; a list longer than five folds behind "See A, B, and N
  more". An MCP server that needs a sign-in is marked Codex only. An installed Mod then shows
  Installation: the folder it was added from, if any, the Projects it applies to, and the Agents
  that can use it. Installed local skills open their skill pages. Uninstalled and remote skills can
  preview their instructions. The Information table always lists Website, showing Unavailable
  without one. A plugin with apps ends with the notice of how connected apps may use chat
  data, worded for one or several apps and extended for Google apps.
- **Connecting apps after install.** When a plugin that connects its apps on install still
  needs accounts for them, installing it offers to connect each app. Connect opens the app's
  connection page; the row waits, then reads Connected once the account link appears when
  Nodex regains focus, and the dialog closes when every app is connected. View details and
  Try {plugin} now (with the starter prompt the install began from) close it; connecting is
  always optional.
- **Skills page.** Skills are grouped by the folder that holds them, including empty writable
  folders. Folder marks name the Agents that read it. Marks beside a skill switch it on or
  off for that Agent when its settings can be changed. Search matches names and descriptions.
  Command-F focuses search, arrow keys move the highlight, and Enter opens the selected skill.
  Create a blank skill in a writable folder or preview a recommendation before installing it.
- **Skill pages.** Open a skill to read its instructions and supporting files. Edits save
  directly to `SKILL.md` and preserve surrounding text. Use Source for raw Markdown or HTML.
  Open pages follow disk changes and offer to keep your edits or use the file when both changed.
  Edit the title to rename the skill. Use Copy to or Move to to put it in a different folder.
  Built-in and plugin skills are read-only and offer Duplicate to edit when a personal folder
  is available.
- **Settings › Mods.** Counted Plugins, Apps, MCPs, Skills and Marketplace tabs share one
  search. MCPs is always offered; another tab is hidden while it has nothing in it, and an
  emptied tab falls through to the next one that has something. Every installed plugin and
  personal skill has a switch. A plugin row opens its settings. An installed local skill row
  opens its page in Customize. The skills listed are personal skills that aren't recommended ones.
  Browse directory returns to the Customize page for the selected tab. Add offers Create
  plugin and Record a skill when available, Add a marketplace, and Add MCP server.
- **Apps.** The apps you have connected each have a switch; one controlled by an administrator
  or another configuration layer stays locked and says why. A row opens the app's tools, split
  into tools that change things and tools that only read, with the app's switch and Try now,
  which starts a chat that mentions the app. App rows on a plugin's page open the same tools.
- **MCPs.** Your servers each have settings and a switch; servers that plugins provide are
  listed separately and only sign in. A server that needs a sign-in offers Authenticate,
  with a choice of how its OAuth client registers. Adding or editing a server replaces the
  lists with its form: a new server's name and type (a command, or a streamable HTTP URL),
  then its arguments, environment, working directory, or headers. Fields the form doesn't
  show, such as timeouts and tool filters, are kept. An edited server can be uninstalled.
  MCP Apps › Clear all app data clears the site data and caches every interactive MCP app has
  saved in this session, without asking first.
- **Marketplace.** The marketplaces you added show how many plugins each offers and where it
  lives. Git marketplaces can be upgraded. Removing one first lists its installed plugins,
  then uninstalls them one at a time, marking each, before removing it; a failure names the
  plugin it stopped at and Retry resumes there. Marketplaces that failed to load are listed
  above the others with a Retry.
- **Plugin settings.** Manage, wherever it appears for an installed plugin, opens its settings
  under Settings › Mods: each of its skills with a switch and its instructions, and what is
  known about it (when it was connected, developer, version, website, privacy policy, terms).
  View details returns to the plugin's page; Uninstall removes it and returns to the list.

## Mods in every Agent

- **Adding a Mod.** Customize › **Add** offers **Add Mod from folder** and **Add Mod from
  GitHub** (a repository URL with an optional branch or tag and folder inside it). Nodex copies
  the folder or checks out the repository, then shows what the copy contains before anything is
  installed: its name, version and developer; what it adds to Nodex (views and where they open,
  commands, system prompts with their full text, themes); what it does to
  [messages](#mods-in-your-messages) and [in the background](#the-background-module); which Nodex
  tools it uses; what it gives Agents (skills, the command or address each MCP server runs,
  hooks) and which Agents can use it; and that its servers run as code on this computer.
  Install installs exactly the reviewed copy; closing the dialog discards it. A folder that is
  not a Mod lists why. Installing a Mod whose name is already installed replaces it.
- **Updating.** A Mod from a folder offers **Update from folder**; a Mod from GitHub offers
  **Check for updates**, which fetches its branch or tag. An update whose content changed shows
  the review again before it installs. A source folder that changes during review needs a new
  review. Chats keep the copy they received while an update installs, and pick up the new one
  at their next refresh.
- **Developing Mods.** An Agent can load a folder as a Developing Mod for the person (see
  [Writing Mods](#writing-mods)). It is marked Developing, is read in place, and picks up each
  change within a second. What Nodex left out is shown on the Mod's page and returned to the
  Agent. **Keep** turns it into a Mod installed from that folder.
- **Approving a Developing Mod.** In a chat without Full access, the first load of a folder opens
  the Mod review in every Nodex window. It names the chat that asks and says that later changes
  load without asking, and the Agent's call waits for the answer. **Load Mod** loads the folder;
  **Don't load**, or closing the review, tells the Agent the person declined. The review closes
  by itself when the Agent stops waiting. The approval covers one Mod name in one folder: later
  changes there load without asking, and the same name from another folder, or another name from
  that folder, asks again. Removing the Mod ends the approval. With Full access an Agent loads a
  folder without asking. A delegated task answers for its own permission mode.
- **Projects.** An installed, enabled Mod applies to every Project and to chats without a
  Project. Installation › Projects can limit it to chosen Projects; the last chosen Project
  stays chosen, and All projects removes the limit. A Codex chat picks up a change when it next
  starts or resumes; other Agents pick it up before their next turn. Nodex contributions follow
  the same scope.
- **Mods for Nodex only.** A Mod without skills, servers, hooks or apps gives Agents nothing. Its
  page and review leave out Agents, and it offers no Try now.
- **Agents.** Codex installs every enabled Mod from the `nodex-mods` marketplace when Codex is
  available, and uses every part of it. Claude Code receives a Mod in the Claude layout whole,
  so its commands, agents and hooks work as they do in Claude Code; other Mods reach it as
  skills. Claude Code, Antigravity and the other ACP Agents receive skills and the MCP servers
  Nodex can run itself: local command servers and servers that need no sign-in. A skill arrives
  with the rest of its Mod's files, so the scripts, references and assets it names by a path
  relative to its package work as they do in Codex. Local command servers receive their declared
  environment and package paths. On Windows, they also receive the system root. Servers that
  need a sign-in, connected apps and Codex-layout hooks stay in Codex; Installation › Agents
  names them. Desktop Tools deliver the Browser and Computer Use skills to local Agents.
  OpenCode does not receive Mods yet. Disabling or uninstalling a Mod, or narrowing its
  Projects, cuts off its servers for other Agents as soon as Nodex reads the change; a call
  already running finishes, and its result is not returned.
- **Codex-native plugins.** With Codex available, Customize also lists the plugins Codex
  installed itself and the Codex marketplaces and ChatGPT directory to install more. Their
  actions go to Codex. Without Codex, these sections say Codex is needed and offer to install it.
- **Skills and servers never hold up a reply.** Nodex keeps the Mods it last read for each Project and
  rereads them in the background whenever they may have changed. A Claude Code, Antigravity or
  ACP reply waits at most five seconds for a reread in progress, then starts with the Mods Nodex
  last read, or without Mods before Nodex has read any. A reply can also start without Mods if a
  newer catalog finishes loading during preparation. Claude Code and ACP chats that support
  reactivation pick up the available Mods on a later reply. Claude Code waits for any background
  work to finish before adding Mods to a chat that opened without them. Chats with the same Mods
  share one prepared copy of them, so opening several chats at once copies nothing again. A
  Mod's skills or servers that cannot be prepared are left out of the reply, and the rest still
  reach it. A Codex chat waits for its plugins instead, because Codex needs them to start.

## Nodex contributions

A Mod declares what it adds to Nodex in `app.jyu.nodex/mod.json` inside its package. Nodex reads
it part by part. A contribution with a mistake, or with an id an earlier one of its kind uses, is
left out, and the others work. Kinds, fields, placements and Nodex tools this Nodex does not know are ignored.
The Mod's page lists both, separately. A file that is not valid JSON, or that declares another
manifest version, adds nothing; for a newer version, Nodex says it needs to be updated. The one
exception is a Mod that [checks messages](#mods-in-your-messages): it keeps holding them until Nodex can
read it again. The Mod's skills and servers work in every case, and the tool of a command Nodex left out stays hidden from
Agents.

- **Views** have one of three sources. A [native view](#native-views) (`ui`) is a component Nodex
  draws with its own components. An HTML page in the package (`resource`) draws itself. Neither runs
  a program on this computer unless a native view names one of the Mod's servers. An MCP App is
  drawn by a tool on one of those servers. A view can open:
  - in the rail, after the built-in destinations for the current Project. It opens in the same
    frame as a built-in destination, beside the Home sidebar. The titlebar shows the Mod name, and
    the view title when they differ. The command palette offers **Go to <view>**;
  - beside a chat, as one of the [tools in a New tab](workbench-shell.md#ui-contract);
    follow-up messages and model context belong to that chat. A Mod's view has a tile there until
    the person arranges their tools;
  - beside a Page, from the Page menu under **Apps**; the view receives the Page's id, title
    and saved Markdown. A native view follows the Page as it is edited, by anyone; other views keep
    what they received when they opened. Which Mods a Page offers follows the Project of the Page's
    location in the Space, also when another Project or chat shows that Page;
  - as **Open with <Mod>** in Workspace Files for the file extensions it names, in a separate
    tab that can read that file;
  - as a [section of Home](#sections-in-home), for native views only.

  Chats and Pages without a Project show only views of Mods that apply to all Projects.
  A server view whose tool declares no MCP App resource is not offered. Codex-native plugins keep
  declaring their views through their tools' app metadata.

  How Nodex draws a view:
  - **Its own sandbox.** Views using the MCP Apps profile render in Nodex's own sandbox: they
    work offline and load no third-party code. A view reaches the network only through the
    domains its resource declares; a page in the package declares none.
  - **Storage.** What a Mod stores stays on this computer across restarts and updates, and is
    removed with the Mod. Its native views and its [background module](#the-background-module) share
    up to 1 MB in each Space and follow each other's changes at once. A change Nodex cannot store is
    undone in the view and appears among the Mod's problems. HTML views keep web storage of their own.
  - **Damaged storage.** When Nodex cannot read what a Mod stored, it does not pretend that nothing was
    stored: the Mod's check of messages, its rewrites and what it watches fail and say so, also after a
    restart. Its views and commands start without values. What the Mod stores there next starts its
    storage over, and the damaged file stays beside the new one.
  - **Updates.** An open view starts again by itself when its Mod updates or, while it is being
    developed, changes. One that keeps failing stops and offers **Retry**.
  - **Appearance and language.** Views follow Nodex's appearance, fonts and display language,
    and update when they change.
  - **Icon.** A Mod's `glyph`, a one-color SVG, draws its rail entry and palette commands the way
    Nodex draws its own icons; its `icon` stays the colored logo.

- **Nodex tools.** A Mod lists the Nodex tools its views and its background module may call under
  `nodex`. Its page and review show them under **Gets from Nodex**, and Nodex refuses any tool the
  installed version did not declare.
  - `get_usage_history` reads counts of what the person's Agents did.
  - `write_text` asks a small model to write a text. It uses the person's plan through the Agent
    chosen under Settings › Agents › Writing model, the one that writes titles. Without one that can
    write, the call says so. What the person did not start may ask 30 times an hour: an event the Mod
    watches, a native view unless the person just did something in it, and an HTML view, where Nodex
    cannot tell.

  A view can also ask Nodex to:
  - copy an image or text;
  - save a file through the system save dialog;
  - show a short notification, which carries the Mod's icon;
  - open a new chat with one of the Mod's own system prompts chosen, a message written, or both;
  - allow Agent history access, which Nodex confirms with the person in its own dialog
    ([usage history](usage-history-behavior.md#agent-history-access)).

- **Commands** appear in the command palette under **Mods** as "<Command> · <Mod>", with the Mod's
  icon. A command runs a function of the Mod's [background module](#the-background-module), or a tool
  on one of its servers. It receives the context it declares, and only that: the current Page (id,
  title and Markdown), the current chat, or the current Project. The result's text appears as a
  notification, and a command can open one of its Mod's views: beside the current Page or file
  when that view has such a placement, else beside the chat, else in the rail. Failures and
  timeouts name the Mod. A command's tool is for Nodex only; Agents never see it.
- **Messages.** A Mod can hide parts of what the person sends to Agents, and rewrite it
  ([Mods in your messages](#mods-in-your-messages)).
- **Watching.** A Mod can be told when a chat starts to work, waits for the person, finishes or
  fails, and when a Page is created, changes or is removed
  ([The background module](#the-background-module)).
- **New chats.** In place of a view, a command can open a new chat with one of the Mod's own system
  prompts chosen, a message written, or both; a view can ask for the same. The chat is a draft in the
  Project the command or view belongs to. The message follows anything the person already typed
  there, and only the person sends it.
- **System prompts** are choices for starting a chat with Claude Code or Codex
  ([System prompts from Mods](agent-instructions-behavior.md#system-prompts-from-mods)). Each is a
  title, a Markdown file in the package that stands in for the Agent's main prompt, or none to keep
  the Agent's own, and switches that leave out Nodex's tools and guidance, other Mods, or the
  person's instructions. The Mod's page lists them with **New chat**. One whose file is missing,
  empty, too long or outside the package is left out and reported.
- **Themes** add accent colors to Settings › Appearance, under the Mod's name. A chosen Mod
  theme follows the Mod's updates and returns to the default accent when the Mod is removed. The
  accent belongs to the whole app, so a Mod limited to chosen Projects offers no themes.
- **Languages.** `localizations` translates a Mod's name, description and the titles of its views,
  commands, system prompts and themes, keyed by language tag. Nodex shows the strings for its display language,
  trying the exact tag, then the bare language, then the first tag with the same language, then
  the default strings. Every place that shows them follows a change of display language. A
  string with a mistake, or one for a contribution the Mod does not declare, is left out and
  reported at its field; the other strings work.
- Disabling or removing a Mod, or changing which Projects it applies to, removes its
  contributions wherever it no longer applies. An open view shows an unavailable state with
  **Retry** and **Open in Mods**.

### Native views

A native view looks and behaves like the rest of Nodex because Nodex draws it: the same controls,
menus, lists, type and colors, in light and dark, with the same keyboard and screen reader support.
The Mod describes what is in the view and reacts to what the person does. Its code never appears on
screen and has no network.

- Typing, switches and checkboxes respond at once, even while the Mod is busy.
- A view's own actions stand at the end of the line its title or tabs are on, or at the top right
  without one. In a Home section they join the section's heading.
- A link shows its address on hover and opens only when the person chooses it.
- A view sends a message to its chat, opens a new chat, or asks to open an address, only right after
  the person did something in it. Opening a view or a timer in it never does.
- When a view cannot start, it says so with the file, line and message, and offers **Retry** and
  **Open in Mods**. Something Nodex cannot use, such as an unknown icon, is left out and the rest
  of the view works. Both appear among the [Mod's problems](#problems-while-a-mod-runs).

### Sections in Home

A native view in `sidebar` is a section at the top of Home, named after the Mod, or the Mod and the
view when the Mod has several. It follows the Project scope of its Mod.

- A section runs only while it is open. Folding it stops it, and opening it continues with what
  the Mod stored.
- The heading's menu offers **Open in Mods** and **Hide section**, whose notification has **Undo**.
  The view's row on the Mod's page has the same switch, **Show in Home**.

## The background module

`"main"` in `mod.json` names one TypeScript or JavaScript file that runs inside Nodex without a
window. It holds a Mod's commands, what it does to messages, and what it does when something happens.

- **What it can reach.** Nothing but what Nodex gives it: what the Mod stored, the Nodex tools the Mod
  declares, and the Mod's own servers. It has no files, no network, no programs and no timers. The
  review says **Runs in the background inside Nodex** and **No access to your files or the network**;
  for a Mod with servers it lists those as before.
- **When it runs.** When the person runs one of its commands, when a message passes through it, and
  when something it watches happens. In between it does not run. Work that should start at a time, or
  start a chat after an event, belongs to [Automations](automations-behavior.md); a module can only
  prepare a new chat for the person to send.
- **Watching chats and Pages.** A Mod that watches is told afterwards and changes nothing by it. The
  review says **Is told when chats start, wait or finish** and **Is told when Pages change**. An event
  names the chat or Page with its title and Project, and never carries what is in it. One event covers
  a while of typing. Events arrive one at a time and in order; when more than 100 wait, the oldest are
  dropped. What happened while Nodex was closed is not told later. Only the
  personal Space is watched, and only the Projects the Mod applies to. A change to a Page's Properties
  alone is not an event.
- **Limits.** A Mod may use 32 MB and run for one second at a time, not counting what it waits for.
  Nodex answers four requests of one function at a time; further ones wait for their turn. A Mod that
  exceeds a limit stops, and its page says why. Other Mods go on. Only code that Nodex cannot interrupt
  takes more with it: what other Mods were doing at that moment fails and says so, and a check of a
  message runs again by itself. Nodex does not run a Mod that did this twice until it changes or Nodex
  restarts. Checks of messages run apart from everything else, so no command, view or event holds them
  up.
- **Trying.** An Agent can try a function of a Developing Mod, and the person can preview a message. A
  try has memory of its own, so it neither sees nor changes what the module holds while it works. It
  keeps nothing and returns what the function logged, up to 200 lines. Nobody reads logs otherwise.

### Problems while a Mod runs

What goes wrong in a Mod's views or its background module appears on the Mod's page under **Problems
since Nodex started**, with the file and line: up to 20 different ones, until the Mod changes or Nodex
closes. Those of a Developing Mod also reach the Agent that writes it; those of an installed one do not,
because they can quote what the person was working on. A check of messages that throws an error says
only where, never what the error said, which could repeat the message. Trying it with a sample message
shows all of it.

## Mods in your messages

A Mod can take part in the messages a person sends to Agents, in two ways. The review says each in
words.

- **Hide** (`message.guard`). **Hides from Agents: API key, email.** The Mod finds parts of a message
  and names each with one of the labels its manifest lists. Nodex cuts them out, and the Agent reads
  `[API key hidden]` there. The Mod can also hold the message back, with a reason.
- **Rewrite** (`message.rewrite`). **Changes the messages you send to Agents.** The Mod writes other
  words for the Agent, or adds a note beside them.

Messages from the person count from every Device and every place they write one: a chat, a Page, a
Canvas, the Inbox and the quick composer. Mods take part in messages from Automations and from other
Agents only when the manifest asks for it, and the review then adds **Also Automations' messages** or
**Also other Agents' messages**. Nodex's own notices are left alone.

### What the person sees

- **Under the message.** The chat shows the person's own words. A line below says what reached the
  Agent instead, such as **API key hidden by Keep Out · Rewritten by In English**. It opens **What the
  Agent reads**: the exact words, and each Mod's note under its name. Editing, copying and search use
  the person's own words; titles, hand-offs, summaries and other Agents use what the Agent read.
- **In the composer.** When Mods take part in a chat, the composer shows a Mods control. It lists each
  with what it does and a switch for this chat, and **Preview** shows what the Agent would read
  without sending or keeping anything.
- **While a Mod rewrites.** Sending is instant. A rewrite happens when the message's turn comes, so a
  queued message can still be edited. The line then says **In English is rewriting…** and offers
  **Send without it**. Only later messages of the same chat wait for it: Stop, approvals and other chats
  go on.

### Hiding

- Nodex checks a message before it stores any of it. What was hidden is kept nowhere, also not in the
  chat's title, the prompts the composer recalls or a reply sent from the Inbox, and nobody can show it
  again, also not the person. Until a message is sent, its words and the file of a long pasted text
  stay in the person's own draft on this computer. What was written on a Page stays on that Page.
- The check covers the words, long pasted text that travels as a file, answers to an Agent's
  questions, feedback on a permission request, and context such as a selection. Editing a queued
  message checks it again.
- It checks again after every rewrite. If the rewrite brought back something to hide, Nodex leaves out
  that rewrite.
- It does not cover what Agents read by themselves, attached files and images, words typed in an
  Agent's own terminal, speech, answers an Agent asked for as a secret, and chats that run in Codex
  itself. The review says **Does not cover files Agents read themselves**.

### A message that is held

A held message was not sent. It stays where a failed send stays, with the reason, such as **Not sent ·
Keep Out: There is a private key file in it**, **Edit** and **Send without Keep Out**. Nothing of it is
in the chat.

- A Mod holds a message when it says so, and also when it cannot check it: it failed, took too long, or
  its package cannot be read. For Nodex it is better that a message waits than that a key slips by.
- When several Mods hold a message, all are named, and **Send without them** leaves out all of them.
- An answer to an Agent's question, or an edit of a queued or sent message, that a Mod objects to is not
  saved. It stays where it was written, with the reason.
- When a Mod holds the request that starts a Page's work, the work does not start and the Page shows the
  reason.
- **Send without** counts for that one message. Editing it later checks it again with every Mod that is
  on in the chat.
- Turning the Mod off, in this chat or in Customize, lets messages pass.
- An Agent whose message is held learns which Mod held it and not why. Only a person can send without
  a Mod.

### When a rewrite does not work

The message goes as the person wrote it, still without the parts that were hidden. The line says
**Sent without In English** and why. This happens when the Mod fails or takes longer than 90 seconds,
when a check objects to what it wrote, and when it lost a mention, a Page link or a skill. Slash
commands, answers to an Agent's questions and the request that starts a Page's work are checked and not
rewritten. A message sent again, or a chat that resumes after a restart, uses the words that were
stored the first time.

Several Mods take part. Every check reads the same words, so what one hides cannot keep another from
recognizing a longer part around it. Parts that overlap become one. The rewrites follow in the order of
the Mods' names, each receiving what the one before it wrote.

## Mods that ship with Nodex

Some Mods are part of Nodex, starting with [Insights](insights-behavior.md).

- **Installed by default.** Customize marks them **Ships with Nodex**. They are installed and on
  by default, update with Nodex, and need no review.
- **Turn off or uninstall.** They offer **Turn off** and **Turn on**, and **Uninstall** in More
  actions.
  - Uninstalling removes the Mod and what it stored, and Nodex remembers the choice: restarts and
    updates do not bring it back.
  - The confirmation offers **Undo**.
- **Adding it back.** The Mods page lists removed ones under **From Nodex**, where **Add** brings
  one back on, without a review.
- **New bundled Mods.** A Mod that ships in a later version is installed by default unless the
  person removed it before.
- **Same name.** A Mod the person installs under the same name takes the bundled Mod's place, and
  removing it brings the bundled one back, unless the person had removed that too.
- **Codex.** Codex receives a bundled Mod only when it gives Agents something.

## Writing Mods

Any Agent can write a Mod. The `mods` application tool returns the
[authoring guide](../../src/main/mods/authoring-guide.ts) and lists installed Mods and their
diagnostics. An Agent can load or reload a folder in place as a Developing Mod, check what
Nodex read, preview its native views, and remove the Mod while keeping its source folder. A Mod's
servers run as code on this computer, outside the chat's sandbox, so an Agent without Full access
waits for the person to approve the folder first.

**Preview** shows an Agent the native view it is writing, without opening anything on the person's
screen:

- It runs one view of a Developing Mod for a chosen place, theme and language and returns a picture,
  an outline of the elements, and the problems the view ran into.
- The Agent can give sample stored values, a sample Page or file, and steps to take, such as typing
  in a field or choosing a button. A step that is not possible stops the preview and says what is.
- It starts with nothing stored and keeps nothing. The Mod's own server runs as it does in the open
  view. Messages, new chats, toasts, copies, saved files and links are listed instead of done, the person's
  Nodex data is refused, and a request for more access is answered as declined.
- An installed or bundled Mod cannot be previewed.

**Try** runs a Developing Mod's background module once for the Agent: one command, one message or one
event, with sample context and stored values. It returns what the module answered, what a message would
become, what it stored and logged, and its problems. Nothing is sent or kept.

## Context and capabilities

Every operation identifies a host and a nullable Project. The initial host is `local`.
Main resolves the Project's active, ordered filesystem sources, removes duplicate roots,
and fences observations against its binding revision. A null Project requests native-home
inventory without explicit working directories. Missing, inactive and changed Projects
reject stale work. Local paths are never forwarded to another host.

Resolved context contains the host generation, account epoch, Project binding revision
and ordered roots. Main resolves it for every request and rejects a reply whose context
changed while it was produced, so renderers keep replies by host and Project alone and never
wait for a context round trip before asking for data. Resolving native context is
independent of ChatGPT directory availability, so a failed directory feed does not prevent
installed inventory or standalone skills from loading.

Public home, categories, personal feeds, shared feeds and remote enablement require resolved
ChatGPT service capabilities. API-key and signed-out accounts do not issue these HTTP
requests. Read-only access probes resolve denied or absent endpoints as unavailable
capabilities. An enabled feed's network, authorization or decoding failure is an error,
never an empty result. Workspace-created and shared feeds are considered only for workspace
accounts. Requests freeze the account and user; an account switch discards stale responses
and cannot retarget a pending remote mutation.

Native search requires ChatGPT or API-key authentication and app-server version `0.0.0`
or at least `0.147.0-alpha.6`. Other configurations filter native inventory locally.

## Inventory and identity

A row retains the native `PluginSummary`, native ID, stable identity, exact marketplace
identity, and an explicit local or remote selector. Stable identity prefers the remote
plugin ID, then the shared remote ID, then the native ID. A local selector uses the
marketplace file and plugin name. A remote selector uses the marketplace name and opaque
remote plugin ID. Exactly one marketplace selector is permitted. Detail route targets
round-trip these selectors without inferring a filesystem path from an ID.

Directory metadata and installed state have separate authorities. Listing metadata wins
for presentation; installed inventory supplies installation, enabled state, local version
and installation policy. Installed checkouts take precedence over duplicate remote copies.
Disabled and administrator-disabled installations remain in inventory. Sidebar ordering is
stable: newest installation first, with administrator-disabled rows last.

Renderer image URLs are authorized app assets or HTTPS catalog URLs. Raw local logo paths
are not image URLs. Detail includes skills, apps, hook summaries, MCP server names and the
plugin's published information fields. MCP names are not executable declarations. Detail app connection projections distinguish connected, authentication required, unavailable,
administrator-disabled and unknown states. A failed connector read makes no claim about authentication.
Scheduled-task templates retain the native protocol shape.

Detail skills expose an authorized `iconUrl` and `installedSkill` containing the local
`path`, `name` and `enabled` state. Uninstalled plugins and unmatched local skills return
`installedSkill: null`; this means unavailable, regardless of the manifest's enabled flag.
Matching prefers the exact path, then the exact name (qualified with the plugin name for
pathless, unqualified skills), then a unique comparable name. Comparable names lowercase
each colon-delimited segment and remove whitespace, underscores and hyphens. Duplicate
observations of the same path across roots do not make a match ambiguous. Local small icons
use the same asset authorization as plugin logos, with an HTTPS small-icon fallback.
Switches address the installed skill by name when it contains a colon, otherwise by path.
`skillsError` distinguishes a failed inventory read from a complete inventory with no match.

Each Profile's Browser and Computer Use plugins are managed desktop tools. Browser Settings
controls access to existing browser profiles. Local inventory omits foreign desktop copies,
retains unrelated same-name plugins, and presents installed managed tools as effectively
enabled. Managed IDs, alternate identities,
contained skills and their source marketplace cannot bypass protection through direct
commands. Required installations cannot be uninstalled; administrator-disabled plugins
cannot be toggled. Hidden desktop copies also protect their source marketplaces from page
commands. Desktop-tool settings retain ownership of managed configuration.

## Directory composition

Public service sections preserve server section order, plugin order, titles and slugs.
Repeated section IDs merge using the first title and latest non-null slug. Sections contain
at most nine distinct rows. Without the Public capability, the local fallback builds
Featured from native featured IDs and categories from plugin metadata. It creates no
popularity or recency sections and uses no remote category slugs. Sections without plugins are
not shown; with none left, Public says there are no plugins to browse and, for the local
fallback, offers to add a marketplace.

Category pages retain server metadata and opaque cursors. The first page places local
category supplements after the first fourteen service rows, then deduplicates by stable
identity. Category search and native search use fifty-row pages. Local search normalizes
ASCII alphanumeric words and punctuation; it matches display name, plugin name and keywords,
without treating descriptions as default search keys. Native ranked results are not
filtered a second time.

Personal combines local created plugins, remote Created by you, Shared with you, and imported
marketplace groups. Local created plugins come from the home directory's
`.agents/plugins/marketplace.json`. Checkouts win over remote shared copies. Duplicate
marketplace labels use the shortest disambiguating path suffix. Created previews request
nine rows from each eligible source. See all requests fifty rows per source and retains
independent user and workspace-created cursors; an exhausted source is skipped on later
pages. Shared pages retain their own cursor.

Card action precedence is pending operation, installed menu, administrator-disabled,
unavailable, unknown installation state, then install. Installed, enabled and connector
connected states remain distinct. Auth policies and apps requiring authentication are
returned by installation for the caller's setup workflow.

## Skills

A skill is a directory containing `SKILL.md`. Its location determines which Agents read it.
Each Agent's definition declares the folders it reads, in its own order of precedence,
relative to its own home, to the home its process sees as `~`, or to each Project source folder:

| Agent       | Own home                                            | `~`                                | Project                                                |
| ----------- | --------------------------------------------------- | ---------------------------------- | ------------------------------------------------------ |
| Codex       | `skills`                                            | `.agents/skills`                   | `.agents/skills`, `.codex/skills`                      |
| Claude Code | `skills`                                            |                                    | `.claude/skills`                                       |
| Antigravity | `antigravity-cli/skills`, `skills`, `config/skills` | `.agents/skills`                   | `.agents/skills`                                       |
| OpenCode    | `skills`                                            | `.agents/skills`, `.claude/skills` | `.opencode/skills`, `.agents/skills`, `.claude/skills` |

`~/.agents/skills` and a Project's `.agents/skills` are the shared Agent Skills folders, read
by every Agent here except Claude Code. A local OpenCode profile's `~` is its own profile
folder. OpenCode reads Claude's folders while its Claude compatibility is on. Model connections
that run on an Agent, such as API keys, read through that Agent and are not listed separately.
Personal locations are available without a Project. A folder that holds no skill appears only
where its Agent offers it for new skills: the shared `.agents/skills` folders for Codex and
Antigravity, Claude Code's own folders, and OpenCode's own folder and a Project's
`.agents/skills`; an absent one is offered when its parent folder is writable. Other folders
appear once they hold a skill.
A shared physical directory has one location with all its readers. Same-name skills in
different directories have separate entries. A skill named like one in a folder the same Agent
reads with higher precedence is shadowed for that Agent; Codex keeps same-name skills apart.
Agents follow links, and so does the inventory: a skill folder linked into a location, such as
`~/.claude/skills/<name>` leading to `~/.agents/skills/<name>`, is the skill it leads to. It is
listed under that location marked as a link, shares the skill's identity and availability with
every Agent that reaches it, and edits change the skill's real folder. A linked location reads
its real directory under the path the Agent reads. Moving or deleting happens where the skill
lives; deleting a skill other folders link to says which folders lose it, and moving it is
unavailable while links lead to it.
Nodex uses the Agents' existing discovery rules and leaves cross-location copies and moves
to the user.

Codex plugin, bundled and administrator skills with local files appear as read-only entries.
Claude plugin and enterprise skill directories are outside the current inventory. The inventory
can show a broken manifest for repair and retains filesystem entries when native availability
is unknown. Codex availability comes from native skill inventory. Claude availability reflects
effective `skillOverrides`; a toggle is unavailable when the name is ambiguous or the
effective settings layer cannot be safely edited. Personal Claude toggles use the Profile's
settings and Project toggles use Project-local settings.

Creating a skill writes an empty body with valid frontmatter. The document read returns the
exact Markdown, included files, and a disk revision. A save checks that revision, replaces
`SKILL.md` atomically, preserves its mode, and returns the current document on conflict. A
deleted file is unavailable to a pending save. An external writer can still race the final
filesystem check, so an open document reconciles after a disk change.

Renaming updates the directory and the frontmatter name while preserving the remaining text
and supporting files. Copy and move publish the complete skill into an explicit location
without overwriting an existing name. A move trashes its source after the copy is published
and verified. If source removal fails or the source changes, the result reports that both
copies remain. Availability follows the destination's native configuration. Deleting a
writable skill sends it to the operating system's trash.

Plugin detail previews use the existing native authorization. Local contents must match current skill inventory or an exact
absolute SKILL.md path returned by a completed plugin detail query, including disabled and
uninstalled plugins. Detail path grants are scoped by host generation, account identity and
epoch, Project bindings and ordered roots. The original native plugin selector is re-read
before accessing the file; removed paths lose authorization. Account changes and reconnects
revoke grants. Preview authorization does not depend on rediscovering the plugin in installed
or catalog inventory, and never grants sibling files or directories. Filesystem reads retain
the skill directory's canonical containment checks.

Skill contents return `SkillContentsResult`: `status: "success"` with `contents` and `files`,
or `status: "failed"` with a typed `error`, null contents and no files. Unknown local paths
return `error.code: "not_found"` through IPC instead of rejecting the preview query. Remote
plugin contents continue to use the named native `plugin/skill/read` operation. No arbitrary
file-read or skill deletion operation is exposed without inventory authorization.

Recommended standalone skills come from the curated and experimental directories in
`openai/skills`, checked out sparsely under the native home's `vendor_imports/skills`.
The catalog refreshes after ten minutes; each Git command has a thirty-second timeout.
A bundled repository is used when present and no checkout exists. Failed refreshes retain
the cached catalog and expose a separate error. User installations go into `<codexHome>/skills/<id>`;
Project installations go into the selected active source's `.agents/skills/<id>`.
Installation stages the complete skill and refuses to overwrite an existing name.
Standalone uninstall sends an authorized standalone user or Project skill to the system trash. Symbolic-link escapes and
managed directories are protected. Local contents include the original SKILL.md and the
contained file list; remote skill reads expose only SKILL.md because the native protocol
has no remote included-files operation.
Recommended previews use `useSkillContents(context, {recommendedSkillId})` before installation.
The catalog owner resolves the ID to its validated curated/experimental directory and reads
SKILL.md plus its contained file list under the same catalog lane as refresh/install. Unknown
IDs return the typed not-found result. Traversal and escaping symlinks are refused. The catalog's
`RecommendedSkill.iconUrl` authorizes an existing contained small icon from skill interface
metadata, including `agents/openai.yaml`; missing or unsafe icons are null.

## Mutations and refresh

Commands return `success`, `success-with-refresh-warning`, `protected`, `policy_denied`, or
`failed` with a safe structured failure. Installation retains its attempt ID and native
auth result. Local plugin toggles read configuration layers and write against the observed
user-layer version. A version conflict does not overwrite external changes. Higher-priority configuration overrides
return a policy denial. Remote plugin
toggles use the ChatGPT service only for remote sources.

A committed plugin change forces skill reload for every observed host/root set, including
other Projects and composer inventories, and refreshes plugin, app, hook and MCP
observations. Refresh failures remain warnings on a successful mutation. An unknown delivery
outcome triggers verification and cache invalidation, never a generic mutation retry or a
claim that the native write rolled back. Upgrade errors retain their structured marketplace
failures and are not reported as complete success.

Marketplace removal uninstalls installed plugins sequentially, stops at the first failure,
and removes the marketplace only after a fresh inventory proves no installations remain.
Progress records an operation ID, completed prefix and remaining IDs. Retrying the operation
revalidates context and protection and resumes the remaining prefix. A reinstalled completed
plugin or a newly protected installation blocks continuation. Removal progress is owned by
Main for the running application lifetime and is broadcast to every window.

The composer and `uninstall_plugin` application tool share the native removal owner.
Application-tool name resolution retains exact-ID precedence, ambiguity candidates,
current-invocation checks and post-removal verification.

## Renderer cache contract

TanStack Query owns bounded observations, keyed by host and Project. Installed inventory is
fresh for one minute; skills for five minutes; native directory for six hours; HTTP home for one
hour; categories and search for one minute. The surfaces Plugins opens on (Public home,
installed inventory, Personal, marketplaces, skills, apps, hooks and MCP servers) stay cached
for the window's lifetime, and lookups by plugin, search term or page for an hour after they
close, so reopening a Customize page paints the last reply at once and revalidates it in
place. Customize opens over the active Project; until that Project's first Public home,
installed inventory or Personal reply arrives, the newest one another Project holds on the same
host stands in.
Commands always carry the current Project. Pointing at or focusing Customize in the app rail
loads Customize and warms the Public home and installed inventory. HTTP feeds do not retry
automatically. Search debounces for two hundred milliseconds and retains previous results only
within the same host and Project. An empty category search is the category itself.

Install, uninstall and enablement patch affected cached rows and restore snapshots on a
known rejection. Successful installation immediately updates installed inventory even when
refresh returns a warning. One subscription owner, held for the window's lifetime, handles
host-qualified plugin, skill, app, account and connection events and marketplace progress.
Main publishes a connection change only when a replacement Codex session follows one that
served a reply; renderers then revalidate what they hold while showing it. Main publishes an
account change, and advances the account epoch, when Codex reports an account update or a
replacement session signs in as a different account; renderers then discard every held reply
for the host, reload what is on screen, and prevent late mutation settlement from restoring
old account data. Progress from an operation of an earlier account, and OAuth completions from
a replaced session, are not published. Project source, lifecycle and creation changes
revalidate held replies. Plugin mutations also invalidate composer plugin/skill and MCP
observations.

Connector account flows, recommendations, sharing, archive uploads, teams, workspace
management and other Agent Backend exports are separate capabilities outside this contract.

## Settings inventory

Marketplace inventory joins native catalogs with effective layered configuration, including
configured sources that failed to load. Rows retain name/path identity, display name, local
or Git source, source string/ref, built-in and user ownership, plugin count, and load errors.
Built-in catalogs cannot be removed. Only configured Git sources can be upgraded; upgrading
all targets each eligible configured source individually. Removal previews retain display
rows and matching marketplace errors, and retries preserve previously completed removals.

Apps use the committed `app/installed` runtime snapshot and `app/read` metadata in batches
of at most one hundred IDs. Only an unsupported-method response falls back to paginated
`app/list`. Effective enabled and callable state remain separate from connection state.
App rows and detail apps expose `editable` and `editRestriction` for switches. Editability
uses current effective config origins and a writable base user layer; administrator,
managed, Project, session and active-profile restrictions cannot be bypassed with connector
aliases. Missing config fails closed. `setAppEnabled` writes only the quoted
`apps.<id>.enabled` leaf through the versioned native config owner and reloads native app
state. It preserves unrelated fields and returns policy denial for an overriding layer.
App enablement invalidates app views, installed/plugin detail and composer observations.
`usePluginAppTools(context, appId)` reads native `app/read` with tool summaries. Rows retain
native `name`, `title`, `description`, `isEnabled`, `disabledReason` and `isReadOnly`, plus
`editable`/`editRestriction`. `setAppToolEnabled` validates a unique tool name against fresh
metadata, then writes only its quoted `apps.<id>.tools.<name>.enabled` leaf through the same
versioned config owner. Disabled parent apps and non-user tool policies prevent editing.
App, tool and MCP changes invalidate the app tools view as well as affected app/detail views.
The pinned app metadata does not expose destructive hints or events: `destructiveHint` is
null, `events` is empty and `eventsAvailable` is false. A missing native tool catalog returns
`available: false` with a typed error instead of inferring tools from unrelated MCP names.
Detail app rows retain their manifest fields and expose `logoUrl`, `logoDarkUrl`,
`accessible`, `enabled`, `callable`, `connectionState` and `canDisconnect`. Unknown native
flags are null; the legacy inventory supplies accessibility when available. `installUrl`
is a validated HTTPS browser destination. `usePluginDetail` can opt into
`refreshAppConnectionsOnFocus`; `usePluginApps` can opt into `refreshOnFocus`. Both force
native app reconciliation and blocking account-link refresh when refetched after focus,
including when the existing query is fresh.
ChatGPT-authenticated reads join accessible account links with connector metadata. An active,
visible, usable link wins over a blocked link for the same connector. Implicit and hidden
links do not establish an account connection. Disconnect targets either every account for
an app or a verified individual link, under the captured account identity.

Connector connection initiation is unavailable until a backend-approved Nodex redirect and
correlated native callback receiver are verified. The known desktop contract returns a
Codex-specific `://connector/oauth_callback` URL and posts the full redirect to the connector
callback endpoint. Nodex does not claim to own that callback, create pending OAuth installs,
or uninstall plugins for a connection it did not start.

MCP inventory joins paginated native status with configured declarations. Status exposes the HTTP
origin of the effective endpoint. Plugin-provided
servers and declarations owned by another configuration layer are read-only. Adds, edits,
renames, removal and enablement use the observed writable user-layer version through the
native config writer. Unrelated declarations and unknown native config fields are retained.
Plugin declarations remain read-only; the detail page can change only their enabled override.
`mcpServerStates` accompanies the native `mcpServers` names and contains `name`, `configKey`,
`enabled`, `installed` and `canSetEnabled`. Installation reflects the plugin's installed
state. Keys resolve from current configuration by exact name or a unique comparable key or
declaration name. Ambiguous keys and servers owned by another plugin cannot be toggled.
`setPluginMcpServerEnabled` revalidates the selector and resolved key, then writes only
`mcp_servers.<quoted-key>.enabled` through native `config/value/write` against the observed
user-layer version. `mcpServerError` reports unavailable configuration or status inventory.
MCP OAuth returns a validated HTTP(S) authorization URL for the UI's browser action;
native completion notifications refresh MCP observations. The login response retains its
native login ID so the UI can correlate completion. This flow is independent of
ChatGPT connector authentication.

MCP app data clearing is a local, Profile-wide sandbox capability. The renderer reads
`useMcpAppDataCapabilities(context).data.available` and invokes
`usePluginManagement(context).clearMcpAppData()` without confirmation. A dedicated typed
sandbox IPC owner keeps this operation available without a native agent connection or
ChatGPT authentication. Remote hosts report unavailable.

MCP App widgets in conversations share a pooled in-memory session with other views
of the same sandbox. Same-origin views share cookies and web storage. Pending
attachments keep the session alive until they attach, are cancelled, or expire.
When the last view or pending attachment closes, Nodex blocks requests, closes
the guests and their connections, removes the protocol handler, and clears the
session before reusing it. A new view starts with empty storage even while the
old session is being cleaned. A session whose cleanup failed is excluded from reuse.
Every new lease installs the full sandbox policy.

HTML views of Mods use persistent web storage isolated per installed Mod. Standard
Mod views load through Nodex's local shell, and a Mod view that selects Skybridge
keeps the same per-Mod storage boundary. Storage survives closing all views and
restarting Nodex. Removing the Mod clears it.

What native views store is not web storage. Nodex keeps it in the Profile, apart for
each Mod and Space, so clearing MCP App data leaves it in place.

Clearing MCP App data covers active sandbox sessions and all stored Mod partitions,
including Mods whose views have yet to open after a restart. It waits for sessions
being retired and retries clearing quarantined sessions. Idle pooled sessions have
already been cleared. The operation clears cookies, site storage, service workers,
and caches associated with the sandbox. The ordinary desktop and Browser sessions
are outside its scope. Open apps may recreate data afterwards. Clear requests
serialize, attempt every relevant session and cache even after a failure, and
report partial failures.

Hook event summaries include the native before-model-request and after-model-response events.
Plugin hook inventory filters native hook metadata by the exact owning plugin ID and counts
untrusted or modified hooks as needing review. Rootless contexts explicitly mark hook inventory unavailable; their zero scanned review count
does not establish that the plugin is trusted. Hook summaries and Rules remain available directly on native detail.
Detail exposes `hooksNeedingReviewCount`, `hooksAvailable` and `hooksError`.
`trustAllPluginHooks` reloads current metadata and writes each unmanaged, untrusted or
modified hook's current hash to its quoted `hooks.state.<key>.trusted_hash` entry. It cannot
trust another plugin's hooks, caller-supplied hashes or a rootless inventory. A subsequent
hook content change still requires review. Trust changes refresh hook observations and
detail without invalidating unrelated app or skill catalogs.

## Creation and detail extras

Creation capabilities resolve official Plugin Creator and Record and Replay catalog entries.
When necessary, ChatGPT connector metadata resolves the canonical Plugin Creator plugin.
Preparation installs or enables the chosen helper, preserves the caller's installation
attempt ID, re-reads native installation state and verifies required apps are enabled and
callable. It returns a native plugin ID and an unsent mention draft; failed preparation
returns no draft. Required app authentication remains a typed setup failure when connector
connection initiation is unavailable. Same-name third-party plugins cannot become official
creation helpers.

Native detail exposes app templates, onboarding skills and scheduled-task templates without
redefining their protocol fields. The optional Works with projection comes from the
account service's disclosed provider dependencies, retaining categories, availability,
installation/enablement observations and validated navigation. Provider installed badges use
complete native installed inventory for the selected home; incomplete inventory leaves them unknown. It is distinct from native
skill tool dependencies. Missing access or missing dependency data is explicit and does not
fabricate an empty supported feature. Connector read failures remain visible separately
from the plugin's native detail.

## Settings observation updates

The local skill inventory watches registered locations and open skill directories. A missing
location is observed through its existing ancestors. Opening Skills uses the current native
inventory and shares its initial discovery with watch setup. Explicit refresh and observed
changes rescan the inventory. Open documents reconcile with disk once their watches are ready.
Skill mutations invalidate both Agents' composer observations. Native Codex skill changes also invalidate recommendations, previews and
affected plugin detail. App changes invalidate app-dependent plugin projections and MCP catalogs.
MCP changes invalidate MCP/app status and detail without refetching unrelated skill or
marketplace catalogs. Account and host changes remove old scoped and composer observations;
late results cannot repopulate them. MCP OAuth completion carries host generation and account
epoch. Removal progress additionally retains its originating Project context and display rows,
with uninstalling, removing, complete and failed phases.

Skills browse suppresses recommendations matching any installed skill's normalized name,
directory or display-name keys. A recommendation installed during the current flow remains
visible and carries its installed skill, while the duplicate installed row is suppressed.
Without search, recommendation order is Imagegen, Sora, PDF, Doc, Spreadsheet and Playwright;
search considers the full catalog. Standalone settings user skills wait for recommendations
to load and exclude recommendation matches. System standalone skills remain in browse.

Inventory rows for local and installed plugins resolve their declared apps before projecting
connection states; catalog summaries alone do not establish app ownership or callability.
Dependency reads and icon URLs do not bypass account fencing or local-file authorization.
Recommended-skill Git commands discard inherited Git directory/config overrides and pin the
owned checkout, preventing another repository from becoming the refresh target.
