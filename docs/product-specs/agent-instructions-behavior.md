# Agent Instructions

Every Agent turn starts with instructions from several owners. The person can read all of them in
one place, **Customize → Instructions**, and change the parts that belong to them.

## What an Agent receives

| Layer             | Owner                 | Where it is shown                               | Editable              |
| ----------------- | --------------------- | ----------------------------------------------- | --------------------- |
| Instruction files | The Agent's own home  | Instructions › Files your Agents read           | Yes, in place on disk |
| Nodex guidance    | Nodex                 | Instructions › From Nodex › Nodex guidance      | No                    |
| Chat context      | Nodex, per chat       | Named in What <Agent> receives; made per chat   | No                    |
| Your instructions | This Profile's person | Instructions › Your instructions                | Yes                   |
| Codex desktop app | Codex, per thread     | What Codex receives, as a representative thread | Through Codex         |

Instruction files are the files Agents read from their own homes and the Project's folders, such
as `~/.claude/CLAUDE.md` or a repository's `AGENTS.md`; [Instruction files](instruction-files.md)
says which Agent reads which. Nodex guidance covers the `nodex_app` tools, Automations and
heartbeats, and is attached to chats that have Nodex tools. Chat context covers runtime details,
the Nodex CLI and the decision-run or managed-chat role; it depends on the chat, so Nodex describes
it rather than showing a fixed text. Codex desktop app instructions are the developer text Codex
app threads receive; Nodex shows a representative thread, because each thread's text depends on
its tools and workspace.

## Customize → Instructions

The rail's **Customize** entry opens on Instructions, above Skills and Plugins in Customize's
sidebar. Under those rows the sidebar lists **Your instructions**, each with its switch, so the
rail's hover preview turns one on or off without leaving the current place.

The Instructions page reads top to bottom:

- **Your instructions**: every instruction in the order Agents read them, each with its kind's
  glyph, its name, one line on what it does and its switch, then **Open results beside the
  chat**. A row whose target cannot take work says why in place of its line.
- **Files your Agents read**: the Agents' own files, then each Project folder's, each with the
  marks of the Agents that read it and its size. A file that does not exist yet, or that another
  file replaces while it exists, is dimmed.
- **From Nodex**: Nodex guidance, read only.

Every row opens its instruction, file or preview beside the page, as Customize opens every item
([Plugins behavior](plugins-behavior.md#customize-pages)): the next row replaces the preview until
the person works in it, and the row of the active tab is marked. **Add** offers a hand-off or an
independent review for any Agent that can run now, or the person's own instruction, and opens the
new instruction beside the page as a tab that stays. The header's Agent picker shows the page as one
Agent receives it in a chat it directs: instructions it would not receive dim and say why, files
it does not read dim, and a line counts what it receives and links to **What <Agent> receives**.
That page, which also opens beside the list, lists the files it reads, Nodex guidance, the person's instructions exactly as
Nodex writes them for that Agent and, for Codex, the representative Codex app thread.

Settings › Chats keeps one row, **Your instructions**, that opens this page.

A Page Ask adds request-specific context for its Discussion. Nodex guides the
Agent to reply there, cite evidence for a Check, and use Suggested edits for
changes outside its pending block or the requester's previous Ask output.
A Commenter's Agent suggests every Page change. The bundled Nodex Skill
describes how to reply and replace a pending block.
See [Ask Nodex from a Page](page-ask-behavior.md).

## Your instructions

Your instructions are a Profile setting for chats, Automations and delegated tasks. Nodex sends
the parts that apply to the receiving Agent after its own guidance and chat context, so the
person's instructions take precedence where the two conflict. Every edit is saved as it is made
and applies from the next turn.

- **Open results beside the chat** is a preference Nodex turns into one sentence of guidance:
  - **When helpful** (default): open an artifact beside the chat when showing it would help.
  - **Ask first**: ask before opening anything beside the chat.
  - **Never**: only say where an artifact is.
- **Instructions** are an ordered list. Each has a switch and an audience, **All Agents** or the
  Agents the person ticks, and the More menu moves, duplicates or deletes it; Undo restores a
  deleted one in its place. Nodex sends the instructions that apply, in the person's order.
  - **Hand off work to <Agent>** names the Agent and model that takes work, with that model's own
    options such as reasoning effort; an option left unset follows the model's default. It says
    how much to hand off (**Early and often**, which overrides an Agent's lean toward doing the
    work itself, or **When it clearly helps**), splits kinds of work into **Hands off** and
    **Keeps** (clicking a kind moves it to the other lane), and takes a note in the person's own
    words.
  - **Independent review by <Agent>** asks the Agent directing work to have another Agent review
    a change, without its own conclusions, before reporting it finished.
  - **Your own instruction** is a title and up to 8,000 characters of the person's own guidance.

A hand-off or review page ends with **What Agents receive**: the text Nodex writes from its
settings, updated as they change. **Edit wording** replaces it with the person's own text, which
is then sent instead; the Agent it names and its audience still apply, and **Use Nodex's wording**
returns to the written text.

Hand-offs and reviews go to Agents directing work, including Automation-started chats. Nodex skips
them in delegated tasks and side chats, for the Agent they name, and while their target cannot take
work: its Agent is not set up, is off or is not installed, or its chosen model is no longer offered or is
off under [model policy](model-policy-behavior.md). The page then says so, with a way to Agent
settings. The person's own instructions go to every turn of the Agents in their audience,
including delegated tasks and side chats. A new Profile offers **Hand off work to Codex** and
**Independent review by Codex**, both switched off.

Nodex does not enforce any of this. Each instruction is guidance the Agent follows, the same as
the rest of its prompt. Permissions and data access stay in
[Agent Permissions](agent-permissions-behavior.md), and `delegate_task` still checks every
delegation it is asked for.

Your instructions are stored in the Profile's `[server.agent_instructions]` table, each instruction
an entry in its `instructions` array of tables. An omitted target `model` selects the Agent's
default model; an omitted `customText` uses the text Nodex writes.

## Boundaries

- Nodex guidance that Nodex parses, such as the heartbeat reply format, is not editable.
- Your instructions do not change what an Agent is allowed to do. Native approvals and
  permission modes keep applying.
- The full text of a provider's built-in system prompt is owned by that provider. Nodex shows
  the instructions it sends and the files the Agent reads, not the provider's own preset.
