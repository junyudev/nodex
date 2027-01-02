# Agent Instructions

Every Agent turn starts with instructions from several owners. The person can read them in one
place, **Customize → Instructions**, change the parts that belong to them, and start a chat with a
[system prompt](#system-prompts) that replaces or leaves out the rest.

## What an Agent receives

| Layer             | Owner                 | Where it is shown                               | Editable              |
| ----------------- | --------------------- | ----------------------------------------------- | --------------------- |
| Main prompt       | The Agent's maker     | Named in What <Agent> receives                  | A chat can replace it |
| Instruction files | The Agent's own home  | Instructions › Files your Agents read           | Yes, in place on disk |
| Nodex guidance    | Nodex                 | Instructions › From Nodex › Nodex guidance      | No                    |
| Chat context      | Nodex, per chat       | Named in What <Agent> receives; made per chat   | No                    |
| Your instructions | This Profile's person | Instructions › Your instructions                | Yes                   |
| Codex desktop app | Codex, per thread     | What Codex receives, as a representative thread | Through Codex         |

Instruction files are the files Agents read from their own homes and the Project's folders, such
as `~/.claude/CLAUDE.md` or a repository's `AGENTS.md`; [Instruction files](instruction-files.md)
says which Agent reads which. Nodex guidance covers the `nodex_app` tools, Automations and
heartbeats, and is attached to chats that have Nodex tools. Chat context covers runtime details,
the Nodex CLI, where the chat draws [its replies' views](codex-thread-transcript-behavior.md) and
the decision-run or managed-chat role; it depends on the chat, so Nodex describes it rather than
showing a fixed text. Codex desktop app instructions are the developer text Codex
app threads receive; Nodex shows a representative thread, because each thread's text depends on
its tools and workspace.

## Customize → Instructions

The rail's **Customize** entry opens on Instructions, above Skills and Plugins in Customize's
sidebar. Under those rows the sidebar lists **Your instructions**, each with its switch, so the
rail's hover preview turns one on or off without leaving the current place.

The Instructions page reads top to bottom:

- **Your instructions**: every instruction in the order Agents read them, each with its kind's
  glyph, its name, one line on what it does and its switch. A row whose target cannot take work
  says why in place of its line.
- **System prompts to start a chat with**: shown once there is one, each with its name and one line
  on what a chat started with it receives. The person's own come first, then the ones their Mods
  bring, each with its Mod's icon.
- **Files your Agents read**: the Agents' own files, then each Project folder's, each with the
  marks of the Agents that read it and its size. A file that does not exist yet, or that another
  file replaces while it exists, is dimmed.
- **From Nodex**: Nodex guidance, read only.

Every row opens its instruction, file or preview beside the page, as Customize opens every item
([Mods behavior](mods-behavior.md#customize-pages)): the next row replaces the preview until
the person works in it, and the row of the active tab is marked. **Add** offers a hand-off or an
independent review for any Agent that can run now, the person's own instruction, or a system
prompt, and opens it beside the page as a tab that stays. The header's Agent picker shows the page as one
Agent receives it in a chat it directs: instructions it would not receive dim and say why, files
it does not read dim, and a line counts what it receives and links to **What <Agent> receives**.
That page, which also opens beside the list, says whose main prompt the Agent starts from, then
lists the files it reads, Nodex guidance, the person's instructions exactly as Nodex writes them for
that Agent, its Mods and, for Codex, the representative Codex app thread. Its system prompt picker,
shown once there is one, shows the same for a chat started with that prompt: its words as the main
prompt, and each layer it leaves out.

Settings › Chats keeps one row, **Your instructions**, that opens this page.

## Your instructions

Your instructions are a Profile setting for chats, Automations and delegated tasks. Nodex sends
the parts that apply to the receiving Agent after its own guidance and chat context, so the
person's instructions take precedence where the two conflict. Every edit is saved as it is made
and applies from the next turn, in chats that have already started too. Claude Code takes an edit
when its process next starts, so a chat whose background work is still running gets it once that
work ends.

Instructions are an ordered list. Each has a switch and an audience, **All Agents** or the Agents
the person ticks, and the More menu moves, duplicates or deletes it; Undo restores a deleted one in
its place. Nodex sends the instructions that apply, in the person's order, and nothing when none do:
only what the person chose goes out under their name, never a default of Nodex's.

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

## System prompts

A system prompt decides what a chat's Agent is told from its first message on. The person keeps up
to 32, and their [Mods can bring more](#system-prompts-from-mods). Each has a name and four choices:

- **Main prompt**: **Yours**, up to 64,000 characters that stand in place of everything the Agent's
  maker wrote, or **The Agent's own**. Switching to the Agent's own keeps the person's words for
  later.
- **Nodex tools and guidance**: whether the chat has the `nodex_app` tools, Nodex guidance and chat
  context. They go together, because neither works without the other. Off, the chat can't work with
  Pages, delegate, keep a step list or manage Automations; hand-offs and reviews are left out with
  them. A heartbeat still reaches such a chat, and its whole reply shows as an ordinary reply.
- **Mods**: whether the chat has the skills, tools, commands and hooks of the person's Mods and
  Codex plugins. Plugins installed in Claude Code itself belong to Claude Code and stay.
- **Your instructions and files**: whether the chat receives Your instructions and files such as
  `CLAUDE.md` and `AGENTS.md`, along with the memory Claude Code keeps.

With a main prompt of the person's own and the other three off, nothing Nodex or the Agent's maker
wrote to guide the Agent remains. What the Agent needs to run stays in every chat: its environment,
permissions, tools and skills as it describes them, and the Plan mode rules while Plan is on. Codex
also reads the `AGENTS.md` in its own home in every chat and has no way to leave it out; the system
prompt's page and the preview say so.

**Choosing one.** A new chat starts with the standard prompt, the Agent's own with everything else
on, and its Composer says nothing about system prompts until one is chosen, even to someone who
keeps several. A prompt can be chosen once it is ready: one with a main prompt of the person's own
is when it has words. These all set the same choice:

- **System prompt** in the Composer's `+` menu lists the prompts with what each gives the chat, a way
  back to the standard prompt while one is chosen, and **New system prompt…**. The row is there once
  one is ready.
- `/` offers the same list in any new chat. While none is ready, choosing it starts one instead.
- `/` followed by a prompt's own name, or by the name of the Mod that brings it, finds that prompt
  itself.
- **New chat** on a system prompt's page opens a new chat with it chosen, and leaves what the person
  already typed there.

The chosen prompt shows by name in the Composer's footer, after Plan and Goal, and says in full what
the chat receives on hover. Like them it is there only while it is on, and a click removes it. Where
the Composer is too narrow for the name, its icon stays.

**For a Project.** **System prompt for new chats** in Edit project, shown once there is one to choose,
names what the person's new chats in that Project start with. Such a chat shows it in the Composer's
footer from the start, where a click removes it for that chat and the menus choose another. It gives
way to an Agent that can't use a system prompt, where one chosen for the chat itself is refused. It
also applies when the person starts a chat from a Page or an Automation's result. It is the person's
own setting on this computer: other members of a team Space don't get it, and neither a Mod nor an
Agent can set it.

**New system prompt…** opens one to write beside the chat, or in Customize from a Project's docked
Composer, and chooses it for the chat, which has it from its first words on. A prompt the person
left blank is offered again instead of adding another, here and under **Add**.

The choice belongs to that unstarted chat: it survives a change of Project, a restart and other
windows, and the next new chat starts as the Project's chats do. A prompt deleted, emptied or no
longer brought by a Mod before the chat starts leaves the Composer. A message sent before the
Composer learns of it is refused with the reason, and never starts a chat on other words than it
showed.

**A chat keeps the one it started with.** The chat stores the prompt's words and choices, not a link
to it, so later edits and deletion reach new chats only, and a team Space's host needs no copy of
the person's prompts. A started chat's system prompt cannot change; the
[summary panel](thread-summary-panel-behavior.md#system-prompt) shows it. Forks and side chats keep
the prompt of the chat they come from. Delegated tasks have the standard one, and so do the chats an
Agent starts, unless it [names one](agent-interface-behavior.md) for the chat.

**Which Agents can use one.** Claude Code and Codex, which accept a replacement for their main
prompt. OpenCode, Antigravity and ACP Agents always start from their own. While one of them is
selected, the list of prompts dims and says so. While a system prompt is chosen, and in a chat that
started with one, the model picker disables them with the reason. Nodex refuses such a chat rather
than answering it from the Agent's standard prompt.

### System prompts from Mods

A Mod can bring system prompts ([Mods behavior](mods-behavior.md#nodex-contributions)). They are
choices beside the person's own, in every list above, and nothing more: a Mod cannot put one on a
chat the person started, change the standard prompt or send a message.

- A list shows them after the person's own, with the Mod's icon and name, in chats of the Projects the
  Mod applies to.
- Its page shows the exact words and what else a chat receives, read only. **Duplicate to edit** makes
  a copy of the person's own.
- A chat on one always has the skills and tools of the Mod that brings it, even where it leaves the
  person's other Mods out.
- Turning the Mod off, removing it or updating it changes the lists. A chat that has started keeps its
  words. It loses that Mod's skills and tools with the Mod, like any other chat.

System prompts are stored in the Profile's `[[server.system_prompts]]` array of tables, and what the
person starts each Project's chats with in `[server.project_system_prompts]`.

## Boundaries

- Nodex guidance that Nodex parses, such as the heartbeat reply format, is not editable.
- Your instructions do not change what an Agent is allowed to do. Native approvals and
  permission modes keep applying.
- A system prompt changes what an Agent is told, never what it may do. Permissions, approvals and
  sandboxing are the same in every chat.
- The full text of a provider's built-in system prompt is owned by that provider. Nodex shows
  the instructions it sends and the files the Agent reads, not the provider's own preset. A system
  prompt replaces that preset whole; it cannot edit part of it.
