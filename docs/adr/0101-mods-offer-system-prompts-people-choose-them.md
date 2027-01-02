# ADR 0101: A Mod offers system prompts and the person chooses them

- Status: Accepted
- Date: 2027-01-02
- Owners: Nodex maintainers
- Builds on: [ADR 0098](0098-nodex-mods.md)

## Context

The person can start a chat with their own system prompt, which replaces the Agent's main prompt and
decides what else the chat receives. A Mod that makes a different kind of Agent out of a chat, such as
an editor, a tutor or a reviewer, needs the same. Until now it could bring skills, which an Agent uses
when they fit, and a Claude output style, which works in one Agent and changes every chat.

A system prompt is the strongest thing a Mod can say to an Agent, and the least visible one. If a Mod
could put it on chats by itself, the person could no longer tell why an Agent behaves as it does, two
Mods would compete for the same chat, and a Mod could take away the person's own instructions.

## Decision

**A Mod adds choices.** `systemPrompts` in `app.jyu.nodex/mod.json` declares each one: a title, a
Markdown file in the package, and switches for what else the chat receives. They join the person's own
in the same lists. The person's choice for a chat, or for a Project's new chats, is the only thing that
puts one to use. An Agent that starts a chat for the person can name one, under the rules for starting
chats.

**It is text, read before installing.** The file is part of the reviewed package. Nothing computes the
words when a chat starts, so what the person read is what the Agent gets.

**A Mod opens a draft and never sends.** Its commands and views can open a new chat with one of its own
prompts chosen and a message written. The person sees both in the composer and sends the chat.

**A chat keeps its words.** It records the text and the switches when it starts, as it does for the
person's own. An update, or the Mod's removal, reaches new chats only.

**A Mod's prompt can rely on its Mod.** A system prompt can leave the person's Mods out of a chat. One
that a Mod brings still keeps that Mod's skills and tools, which its words are written for.

**Main reads the words.** Windows, Mods and Agents name a prompt by id. Main finds it among the
person's own and those of the Mods that apply to the chat's Project, and records the launch with the
words. A prompt that is gone stops the launch, which never falls back to another prompt by itself.

## Consequences

- One list, one picker and one page serve both kinds, and a Mod's prompt needs no interface of its own.
- A Mod's system prompt cannot tune ordinary chats. Knowledge for those belongs in a skill, which the
  Agent takes up when it fits. What a Mod may do to the messages of ordinary chats is a separate
  question, with its own rules for what the person sees
  ([ADR 0103](0103-mods-run-in-the-background-and-take-part-in-messages.md)).
- Prompts built from live data are not possible. The Mod's tools give the Agent that data in the chat,
  or its command writes it into the message the person sends.
- A system prompt never widens what an Agent may do. Permissions stay with the chat.

## Related decisions

The [Agent instructions](../product-specs/agent-instructions-behavior.md#system-prompts) and
[Mods](../product-specs/mods-behavior.md) specifications define the user-visible behavior.
