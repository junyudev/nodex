# Message Content Behavior

## Scope

This document owns what a message is wherever someone writes to Nodex: the
Inbox Composer, the thread Composer, and the message bubbles that show what was
written. Image ingress and submission for the thread Composer remain owned by
[Composer Image Attachments Behavior](./composer-image-attachments-behavior.md);
Inbox capture, triage, and dispatch remain owned by
[Inbox Behavior](./inbox-behavior.md). How Markdown is read and written is
specified in [Nodex Markdown](../references/nodex-markdown.md); clipboard sources and HTML conversion live in [Markdown Interchange](../references/markdown-interchange.md).

## One language

A message is written as Nodex Markdown: GitHub Flavored Markdown plus Nodex directives, read the same way in the Composer, in the bubble, in the Page it
becomes, in what an Agent receives, in Core, and on GitHub. An Agent's reply
beside it renders by the same Markdown rules.

- Markdown is structure: `**bold**`, `_italic_`, `~~struck~~`, `- item`,
  `1. item`, `- [ ] task`, `> quote`, `> [!NOTE]` alerts, fenced and indented
  code, `|` tables, `$$` math, and links.
- A single newline is a line break, and a blank line starts the next Block.
- A line keeps the spaces and tabs it is indented with, except inside a list or
  quote, where indentation is nesting.
- A bare URL is a link.
- Text that forms no markup stays literal: `a < b`, `[draft`, `price is $5`, and
  `snake_case` read as written.

There is no second message format. Every surface that accepts written input
reads it as message text, and every surface that shows it renders the result.

## Opening links and files

User-message file links use the actual primary native destination. Assistant
file references use a Files preview; citations and double-click retain the tab.
Local `.html` and `.htm` files without a line location or explicit native target
open in Nodex's Browser when available, independently of URL preferences.
Remote paths keep their execution host. Web links in either message use the
shared destination settings, modifiers and conversation Browser context described
in [Workbench shell](workbench-shell.md#link-opening). Page, View and chat links
and mentions are [Nodex references](workbench-shell.md#nodex-references): they
show their target's current name and open beside the chat. Detailed file
gestures and menus belong to
[Transcript behavior](codex-thread-transcript-behavior.md).

## Composers

One editor writes every message: a chat's, the Inbox's, and the rewrite of a sent chat message or
of a message waiting in the Inbox. It is a light rich text editor over Markdown. What it shows
while someone writes is what they send, and the draft itself stays message text, so saved drafts,
queued messages, search and the Agent all hold the same Markdown.

Images sit in one attachment row above the text, with the same thumbnails in every Composer, and
enter by paste, drop, or the picker. Mentions are indivisible atoms in the text.

### Mentions

- A mention shows the same icon where it is chosen and in the text: a subagent's avatar, the
  picture a plugin, app or skill brings, or else the icon of its kind. One is always there, also
  after a draft is restored or when a picture cannot be fetched.
- A folder's path ends in a slash, so the sent message links to a folder that can be opened.

### Formatting

- A Composer draws bold, italic, strikethrough, inline code, links, bulleted, numbered and task
  lists at any depth, quotes, and code blocks, as the sent message does.
- Everything else in the language, such as headings, tables, math, alerts, toggles and
  `_underscored_` emphasis, stays as the source someone typed and takes effect in the message.
  `__init__.py` is therefore always a name while it is written.
- Typing Markdown that is complete turns it into its formatting: `- ` or `1. ` at the start of a
  line, `**bold**`, `` `code` ``, or an opening fence and a new line. One undo brings back the
  characters that were typed. There is no toolbar; the keys are listed in
  [Keyboard Shortcuts](../KEYBOARD_SHORTCUTS.md#message-editor).
- `Enter` sends from anywhere, following the chat's Enter preference. `Shift+Enter` starts the
  next line, item or line of code, and on an empty item leaves the list. `Tab` and `Shift+Tab`
  move an item in and out. Typing the closing fence leaves a code block.
- An item, quote or code block opened at the end and left empty is not part of the message, as a
  trailing blank line is not. A Composer that holds nothing else has nothing to send.

Two rules hold for every draft. Reading the text a Composer writes shows exactly what the Composer
showed. And what nobody edited keeps the characters it was written with, whatever changed around
it. Typed characters that would otherwise become formatting are written with a backslash, and only
those; an Agent sees them.

### Copying and pasting

Copying from a Composer carries the message three ways: exactly, for another Composer, with its
indentation, blank lines and mentions; as rich text, for apps that show formatting; and as
Markdown, for apps that take only text.

Pasting keeps the formatting of what was copied, and every line it shows and no other. Rich text
from another app and Blocks from a Page keep emphasis, lists, checklists, links and code, and a run
of lines, as Notes and mail write them, stays a run of lines. Plain text reads as Markdown, and
Markdown a source provides stays as written. Several lines copied from a code editor become a code
block, and inside code everything goes in as its characters. An address pasted over selected words
links them. An image copied from Nodex, such as a Page image, is a Library File, so it joins the
attachment row as the image itself, however the copy writes its path. Other images in rich text are
left out of the text; image files on the clipboard become attachments. When the Markdown would lose
words the copy's plain text has, the plain text is pasted instead.

A message copied outside a Composer uses portable Markdown. A Page sent to an Agent uses exact text
with image placeholders and typed image and Agent-config sidecars.

### Pasted text

Pasted text of 5,000 characters or more joins a message as a file instead of
filling the Composer. A card in the attachment row stands for it, titled with the
text's first line with words and showing how long it is. The sent message and its
editor show the same card, and a queued message without words of its own is listed
by that line. The card opens the text beside the chat, or in a dialog in a window
that cannot open the file. A message's attachments open read-only wherever they are
reached from, so what was sent stays what the message shows.

In a draft, a card for up to 25,000 characters also offers `Show in text field`,
which puts the text back at the cursor. Attaching, removing and putting back are each
one step of the editor's undo history, so undo returns the card or the words as
they were. The file is saved as soon as the text is pasted. When that fails, the
card says so, offers another try and holds the message back rather than sending
it without the text.

An Agent receives each pasted text as a line naming its file, with its first line
and length, and reads the file itself, so a long log never crowds out the
conversation. The line says whether the message has words of its own; when it has
none, the pasted text holds the request. The chat keeps its own copy with the
message, for every later turn, hand-off and edit, and the file the draft saved is
removed once the chat has taken the message. Editing a sent or queued
message can remove its pasted text, and keeps what is left.

### Unsent drafts

A chat's unsent draft is one record that comes back whole after switching chats,
reloading, or quitting and reopening Nodex: its text, the transcript text added
to it with its comments, its code-review comments, its images, files and pasted
text, and Goal mode. Words are kept as written; images, files and pasted text are
kept by where they are already saved, never by their bytes, and come back shown
and sent from there. A comment still being written beside the transcript is kept as written,
and its editor stays closed when the draft comes back. Every part shares one
draft identity, which survives the first message attaching the chat's
conversation. Sending removes the draft; a send that fails keeps it. The copies a
draft saved of its pictures and pasted text go once the chat has stored its own.

What belongs to a live surface keeps that surface's lifetime instead: Browser
notes stay with their Browser tab, Page references with the Page shown beside
the chat, app context with its app, captured app windows with the window, and
anything still being saved, uploaded or captured with the window that started
it.

When two windows show the same chat, each saves only the parts its person
changed there, so a quiet window never overwrites the other's newer edit.

## Projections

One written message has exactly two projections.

- **Into a Page.** An Inbox message becomes its Page body: the text Blocks in
  order, then one Block per attachment.
- **Into Agent input.** Text, mentions, and images are projected to an Agent by
  the same rules everywhere, whether the source is a Composer, an edited
  message, or a Page sent to a chat. A Page's content is written as exact Nodex
  Markdown, mentions retain stable Page and Session references, and images
  travel as images, each marked in the text by a numbered placeholder:
  `[Image #2]`, with its caption and, for a file on disk, the path the Agent
  can act on. Every image whose picture Nodex holds travels: a Library File,
  read with the access of its Page, or of the Library for written text; a file
  on disk; and an image carried in its source. A Composer's attached images
  count first. A web image stays a link in the text, since Nodex never fetches
  the web for an Agent. Text without images reaches the Agent exactly as
  written.

Editing a sent message sends the images its attachment row holds, in order: the
ones it kept, then the ones added. Images written into the edited text follow
them in occurrence order, and their placeholders continue that numbering. Each
placeholder keeps naming the image it named: removing an image takes the
placeholders that name it out of the text, with their details, and moves later
numbers up. Library File images are read before dispatch; a file path names a
file on the conversation's execution host.

Nodex takes any PNG, JPEG, GIF or WebP of up to 64 MB, whichever way it came: a
Composer, a Library File sent from a phone, Mini or a Space Member, an Inbox
handoff, or a message an Agent sends. It refuses an image for its size only as it
is added, never at Send, and a refusal names the image and the bound rather than a
field or a byte count.

An image's original stays where it is when it is the person's own file: one
dropped or picked from disk is named by its real path and never copied as the
original. An image with no file of the person's, pasted, captured, taken from the
Browser or sent as a Library File, is kept by the chat. Each chat also stores the
image an Agent can take inline: the image itself, or, over its share, a copy
fitted for reading. One message carries at most 20 images; each may use 5 MB or an
equal share of 20 MB, whichever is smaller. A fitted copy is the image turned
upright, reduced to its first frame if it is animated, with its longest edge
stepped down from 2048px, staying PNG while that fits, so screenshots stay sharp,
and otherwise becoming JPEG, with transparency on white.

Each Agent receives an image the way it handles images itself. Codex is handed the
original's path and fits the picture for its model. Claude Code is sent the
original's pixels, fits them for its model, and its text names the original's
path. Any other Agent is sent the stored image, and its text names the original's
path and, when it sees a fitted copy, says the copy's size and that the file is the
full-resolution original.

A sent message's thumbnails show the stored image. Opening one in the viewer shows
it at once and the original as soon as that has loaded; saving, copying, editing,
rewriting and forwarding take the original. When a person's file has since moved
or changed, the chat keeps showing and offering its stored image. A forwarded
image is fitted again for the message it joins.

## Message bubbles

Every bubble that shows written content, in the Inbox and in a chat, renders it
with one read-only message renderer in chat typography: lines of a paragraph sit
together, paragraphs and headings are a short step apart, and images, file
chips, links and mentions render in place. The images attached to a message, a
run of plain images at its start, show as thumbnails above the text, as in the
Composer, and open in the image viewer. A message that ends with such a run
instead, as messages did before images came first, shows it below the text,
where the Page keeps it.
Images are read with the access of the Page the message belongs to. An Inbox
message shows before it has that Page, so while it stays on screen after it is
sent, its images read with the Library's access, as in its Composer. Text
written to an Agent, such as a chat message, belongs to no Page and reads its
Library images with the Library's access, as the Agent does. A file path shows
the file from where the message lives: this computer, or in a chat the chat's
host, as the Agent's replies do; a relative path reads from the chat's working
folder. An image between paragraphs shows in place, no taller than an image in
an Agent's reply, and opens in the image viewer. An image that cannot be read
says so.

A sent chat message shows each placeholder the Agent read as the image it
names, small, in the text: it opens in the message's one image viewer, which
holds the message's attached images in order, and right-clicking it offers the
actions an Agent's images have. A placeholder numbered beyond the images the
message carries, as when an image could not be sent, stays a plain reference. An Inbox bubble shows its Page as it is now,
including anything later added in the Page; the stream shows a bounded part of
a long body, and the full message stays one action away. The reader's own long
messages collapse after the same number of lines as a chat message; a message
someone else sent reads as a [brief](./inbox-behavior.md#briefs), its opening
three lines beneath its title.

An Agent's reply is not a written message; it streams as conversation Markdown,
read by the same Markdown rules.

## Inbox message shape

A message written in a Composer has image Blocks of Library Files followed by
its text Blocks: the Composer imports each image as it is added and writes them
before the text as `![](nodex://files/…)`, so its Page opens with the images
the bubble shows first.

Every stored body can be edited in the Composer, which shows it as it shows any draft.
Ordinary Library File images at the start of the body, or at its end in a
message written before images came first, reopen in the attachment row; saving
writes them first. A body with other image state, such as a caption, width or
image between paragraphs, reopens as complete Markdown source so its content
stays exact. Underlining, toggles and
other directives show as their source and do not require a separate Page-editing fallback. Editing a
truncated stream item loads its complete body first. Concurrent changes remain
protected by the message rewrite boundary.
