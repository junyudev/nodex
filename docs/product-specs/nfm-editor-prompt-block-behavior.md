# Page Editor Prompt Block Behavior

Status: Active
Last updated: 2026-12-14

## Purpose

A Prompt is a Page Block whose content is meant for a chat. Writing a draft in a
Page beside its chat and sending it is one gesture: the caret inside a Prompt and
`⌘↵`. The Prompt stays in the Page as the record of what was asked, where it went
and how that chat is doing, so a Page can hold a running series of prompts or a
prompt someone reuses.

Storage, Nodex Markdown syntax and send-time projection are defined in
[Nodex Markdown](../references/nodex-markdown.md) and
[Page Prompt Image Inputs](nfm-page-prompt-image-inputs.md).

## Anatomy

A Prompt is an enclosed container: a rich first line followed by any child
Blocks, inside one hairline-bounded surface.

- A leading Nodex mark identifies it, the same mark an action that asks Nodex for
  something uses. When the Prompt has children, the mark becomes a disclosure under
  the pointer: it folds the children away or shows them again. A folded Prompt
  always shows the disclosure.
- The empty first line reads `Write a prompt to send to a chat`.
- The send button uses the Composer's send glyph. It sits right after the last
  line of the Prompt's text, so a short Prompt never stretches across the Page.
  When that line has no room for it, the button takes a row of its own beneath the
  text. It appears while the pointer is over the Prompt or the caret is inside it,
  and stays visible while a send is in flight. An empty Prompt has no send button.
- After a send, a status chip sits at the Prompt's trailing edge. It says `Sending…`
  until the send is delivered, then follows the Turn that this Prompt's message
  started, or was delivered into, and nothing else the chat does: `Queued`,
  `Working…`, `Needs you`, `Answered`, `Failed` or `Stopped`. A send record without a
  known message only says `Sent 5m ago`, as does one whose Turn this window has not
  learned while Agent execution is stopped: looking at a Page never starts execution.

Read-only previews and lightweight renderers show the marker, first line and
children without the send button.

## Reply

Activating the status chip opens a panel under it. It says when the Prompt went and
to which chat, then shows the reply once the Turn is answered, rendered as Page
content, or else a sentence about the Turn's state. The reply is read when the
pointer rests on the chip while execution runs, so it is usually there when the
panel opens; opening the panel reads it otherwise, starting execution if needed, and
says `Reading the reply…` meanwhile. `Open in chat` opens that chat
at the Prompt's message and briefly highlights it. `Insert reply` puts the reply
into the Page as a `Reply` toggle right after the Prompt, outside the Prompt so that
sending it again never carries the reply; it is offered only where the Page is
editable.

## Sending

The send button, `⌘/Ctrl+Enter` with the caret anywhere inside the Prompt (including
its children), and the editable `Send to chat` command (default
`⌘/Ctrl+Shift+Enter`) with a bare caret inside it all send the Prompt. The button's
tooltip formats the fixed `Modify current block` shortcut for the current platform.

- Beside a chat — the Page is shown in that chat's Scene — the Prompt goes to
  that chat. The button's tooltip names it.
- Elsewhere the Prompt starts a new chat in the Page's Project, the same
  destination as `New chat` in Send to chat.
- To send a Prompt somewhere else, select it and use Send to chat; that picker
  sends it as a Prompt as well.

The chat receives the Prompt's content — the first line as a paragraph followed by
its children — never the Prompt wrapper or its send record. Images and Agent
config behave as in any Page send. A Prompt with Agent config always starts a new
Turn; otherwise a chat in a Turn receives it according to the Composer's Queue or
Steer default. While the chat beside the Page is in a Turn, the send button's
tooltip adds which of the two will happen. Like any Page send, it hands the Page
to that chat, so a Page still in Triage or Todo attempts its guarded move to In Progress.

The moment the chat takes the Prompt — its message appears there at once, as any
Page send's does — Nodex records the receiving Session, the message ID and the send
time on the Block and folds a Prompt that has children. Sending again replaces the
record. Activating a Prompt again while its send is still on its way sends nothing
more. A send that cannot start reports its reason and leaves the Prompt unchanged; a
delivery that fails afterwards reports its reason and puts back the record it
replaced.
The record is history: it never sends anything by itself, stays editable and
copyable when that chat is later archived or deleted, and Agents must not write
one.

## Turn anchors

A Prompt's last send identifies one accepted message, rather than the chat's newest
work. The renderer exposes `usePromptTurn({ sessionId, messageId })`, returning
`{ phase, runId, replyItemId }`, and `usePromptReply` with the same target for the
reply's text. `phase` is `queued`, `working`, `waiting`, `done`, `failed`,
`interrupted`, or `unknown`. Preparation and startup count as working; provider
cancellation counts as interrupted. Rolled-back work is unknown.

A new or queued message follows its own Run. A steered message follows the Run
that receives it and shares that Run's final answer. Promoting a queued message
to steer changes its receiving Run. Later unrelated Runs never change an earlier
Prompt's phase. A finished Run does not follow background wake Runs or a later
retry with a different message ID.

The reply is the complete final assistant Markdown of the receiving Run's current
attempt, available after the Run completes successfully; commentary, streaming partials, superseded
attempts and delegated child replies are excluded. A done Turn without a final
assistant message has no reply; failed or interrupted Runs never have one. Missing
message IDs, unavailable or archived/deleted chats, and messages removed from
retained history resolve to unknown.

One read owner serves every Page in a window. The Prompts that need reading coalesce
into one request of at most 100 messages across any number of chats; each chat costs
one addressed metadata read of its root Thread and never hydrates history, opens the
chat or creates a transcript owner. A reply's text is read only when asked for, once
per answer, and both settled Turns and replies stay remembered for the window. A
chat's Prompts are read again only when something can have moved them: the chat's
live activity starts, changes state or settles, this window sends to it or changes
its queue, or execution starts. Passive reads never start execution and observe no
chat; a read that fails is retried with backoff.

`useOpenChatAtMessage()` supplies an `openChatAtMessage({ sessionId, messageId })`
command. It opens the chat in its own Project, makes history through that exact
user message resident, scrolls the real transcript row into view and briefly
highlights it. Missing messages leave the chat open without a highlight; a missing
chat cannot be opened. Navigation uses the transcript's existing history owner,
virtualized list and reduced-motion policy.

## Creating

- `/prompt` inserts a Prompt.
- `Turn into → Prompt` converts selected Blocks, and the text selection menu's
  block type list includes Prompt.
- `@Nodex` in the `@` menu turns the block holding the caret into a Prompt, keeping
  its text and children. The menu offers it first for an empty query and for a
  query that starts `nodex` or `agent`, so `@no` finds it.

## Verification

Pure model tests own status labels, Turn descriptions, send labels and caret resolution. The
Electron send-to-chat scenario owns slash insertion, `⌘↵` delivery and the
recorded status.
