# ADR 0103: A Mod can run in the background and take part in messages

- Status: Accepted
- Date: 2027-01-02
- Owners: Nodex maintainers
- Builds on: [ADR 0098](0098-nodex-mods.md), [ADR 0100](0100-mods-describe-views-nodex-draws-them.md)
  and [ADR 0101](0101-mods-offer-system-prompts-people-choose-them.md)

## Context

A Mod's own code runs in two places today. Its MCP server is a program that can do everything the
person can do on the computer. Its views run only while they are open. Three needs fall between them:

- A command that tidies some text needs a server, so the person has to trust a local program for a few
  lines of code.
- A Mod cannot notice that something happened in Nodex.
- People want to change what reaches their Agents: write in one language and have the Agent read
  another, add the same note every time, keep keys and addresses out.

The last one is the most useful and the most delicate. ADR 0101 lets a system prompt reach a chat only
when the person chooses it, because otherwise nobody could tell why an Agent behaves as it does. A
message changed out of sight would break that in the same way.

## Decision

### One background module and one table of places

`"main": "./main.ts"` in `mod.json` names a module. Nodex compiles it from the installed generation, as
it does a native view.

```ts
export default defineMod({
  commands: {
    tidy: ({ page }) => ({ text: tidy(page.markdown) }),
  },
  message: {
    guard: (part) => part.hide(/\bsk-[\w-]{20,}\b/g, "API key"),
    rewrite: async ({ text }, { write }) => ({
      text: await write(`Translate into English:\n${text}`),
    }),
  },
});
```

A command names a function of the module or, as before, a tool on the Mod's server. The person runs it.
Everywhere else a module takes part in something Nodex does, in one of three ways:

- **Watch**: it is told afterwards and changes nothing.
- **Rewrite**: it proposes a change beforehand. The original is kept and the change can be seen.
- **Guard**: it hides a part or stops the whole. It can only take away. It never adds words and never
  allows anything.

| Place                          | Watch | Rewrite                  | Guard            |
| ------------------------------ | ----- | ------------------------ | ---------------- |
| A message on its way to Agents | no    | yes                      | yes              |
| An Agent's finished reply      | later | later, only how it shows | no               |
| A request for permission       | later | no                       | later, to refuse |
| A chat starts, waits or ends   | yes   | no                       | no               |
| A Page changes                 | yes   | no                       | no               |

One table in the code defines the places. It types the author's module, checks what the module returns
and writes the reference in the authoring guide. The manifest names each place a Mod takes part in and
how. The review says it in words, such as "Changes the messages you send to Agents", and Nodex ignores
a handler the manifest does not name.

A module has no clock, and a watcher cannot start a chat or send a message. Work that should start at a
time or after an event belongs to Automations, which already have an owner, a history and a switch.
What happened while Nodex was closed is not replayed. A module hears one event at a time, and may ask
the small model 30 times an hour for work that nobody started, because that uses the person's plan.

### The module runs in an engine of its own, without Electron

Each Mod gets its own QuickJS instance, compiled to WebAssembly, with its own memory. All of them share
two threads of the Host: one for guards, because somebody waits to send, and one for everything else.
The instance has the language and nothing else: no files, network, processes or timers. Everything more
is a function Nodex passes in: the Mod's storage, the Nodex tools its manifest declares, and its own
servers. The small model is one of those tools, `write_text`, and follows the person's choice of who
writes titles.

A guard runs in a second instance of its own. It has what the Mod stored, to read, and no function to
ask for anything, so what it is given has no way out. A module could still keep it in a variable, so a
trial gets a fresh instance that ends with it.

The instance is the boundary, and Nodex's own part of the code inside it is not: a module can change
that too. The engine therefore reads what an instance sends outside of it, and only for the runs it gave
that instance. It also holds the values the Mod stored, with each write from the moment a function makes
it. A function that waited therefore sees what a view stored meanwhile, and does not put an old copy back.

A thread starts when a module is first needed and ends when it has been idle. A call may use 32 MB
and one second of its own running time; waiting for a model does not count. If the engine does not stop
in time, Nodex ends the thread. Guards of other Mods run again at once. Other work that was under way
fails and says so, because running it again could do something twice. A Mod that ends a thread twice is
not run again until it changes or Nodex restarts. An engine without Electron works with every window
closed, and lets the headless host, which runs no Mods yet, use the same one.

Measured with a sample Mod that translates and redacts, on an Apple silicon computer with other work
running, in Node 24.22 and Electron 45. The model in the sample was a stand-in.

| What                                          | Result                                        |
| --------------------------------------------- | --------------------------------------------- |
| Open the thread                               | 30 to 90 ms                                   |
| Start a Mod                                   | 2 ms; about 20 ms for the first               |
| Memory for each thread, in Electron           | 16 MB, and 40 MB more once the engine is warm |
| Memory for each further Mod                   | 0.5 MB                                        |
| Search a message for secrets                  | under 0.5 ms for 2 KB, 12 to 33 ms for 100 KB |
| An unchanged message through every step       | 0.2 ms                                        |
| Speed beside V8                               | 4 to 10 times slower                          |
| Endless loops, runaway patterns, memory bombs | all 19 stopped at the limit                   |
| End the thread from outside                   | under 0.1 s                                   |

The build matters. A second build of the same engine ran past its limit inside built-in functions, such
as a search through an array that claims to be endless, and could be stopped only with its thread.

### Guards run when words enter a chat, rewrites when their turn comes

1. **Guards** check everything the person sends before Nodex stores any of it: the words, long
   pasted text that travels as a file, answers to an Agent's questions, feedback on a permission
   request, and context such as a selection. Main checks what is sent through it before it hands over
   a file or names a chat; the Runtime checks what begins there, such as an Agent's message to another
   chat. Guards run on a thread's own time and never wait, so sending stays instant. An edit of a
   queued message is checked as a new one.
2. **Rewrites** change the words, or attach a note that reaches the Agent as a context record under the
   Mod's name. They run when the message's turn comes, before Nodex prepares a workspace or an Agent
   for it, so a queued message can be edited until then and no one waits for a model to press Send.
   Each one receives what the one before it wrote. A rewrite that loses a mention, a Page link or a
   skill counts as failed.
3. **Guards** check what each rewrite wrote. If one objects, that rewrite is left out and the words it
   was given go on.

Guards come first because a rewrite can send the words to a model, and because what is never stored
cannot leak from a history, a title or a search later. They come again because a rewrite can bring
something back. The result is stored before the Agent is told, and a retry, a restart or a resumed chat
uses it. History that was sent never changes.

A guard answers with the parts to hide and a label for each, and Nodex does the cutting. The Agent reads
`[API key hidden]`. The labels are in the reviewed manifest, so a guard cannot use one to speak to the
Agent. Several guards run over the same words, by name, and the person hears about all that object.

**Whose messages.** The person's own, from every Device and every place they can write. Messages from
Automations and from other Agents take part only if the manifest asks for them. Who sent a message is
established when it is admitted, and that decides, never the text. Nodex's own notices and the
continuation of a chat take no part. A slash command, an answer and the request that Nodex writes when a
Page's work starts are guarded and not rewritten. An answer that is a password goes past guards, because hiding it would defeat the question.

**When a step fails.** Without its rewrite a message still says what the person wrote, so it goes, and
its line says what is missing. Without its guard it may say what the person meant to keep back, so it
does not go. A guard whose package or stored values cannot be read has failed too, and so has one whose
manifest a later edit broke: the registry remembers that it checks messages. A Mod's skills and servers
still never hold up a reply.

**A held message** is a message that was not sent. It stays with the person, in the place a failed send
already has, with the reason and **Send without** that Mod. Nothing about it has entered the chat, so
there is no second kind of waiting to explain. An Agent whose message is held hears only which Mod held
it. Sending without a Mod, once or for a whole chat, is one list on the message. Agents' tools do not
offer it, so only a person can leave a guard out.

### The person sees what the Agent got

- The bubble keeps the person's own words where a rewrite changed them. A line below names what
  changed, such as "API key hidden by Keep Out", and opens the exact words the Agent received.
  Everyone can always see that something was hidden. What was hidden is shown to nobody afterwards,
  because Nodex did not keep it.
- The composer shows which Mods will take part, with a switch for this chat and a preview that runs the
  steps without sending or keeping anything. A preview is asked for, because a model can cost the
  person usage.
- While a model rewrites, the chat says so and offers to send without it.

A stored message's `text` is what the Agent reads, as it always was. When a rewrite changed it, the
person's own words are beside it under a name of their own, `written`. Every reader that was never
told about Mods, a title, a branch name, a hand-off, a summary or another Agent's tool, therefore gets
the safe words. The few that show a message to its author, the bubble, editing, copying and search, ask
for `written`.

### What a guard does not promise

A guard covers what the person sends. It does not cover what an Agent reads by itself from files or a
terminal, attached files and images other than pasted text, words typed into an Agent's own terminal,
speech, or a chat that runs in Codex itself rather than in the Runtime. The review says this, and the
composer says it where a guard cannot work.

### Nodex's own small features

A new small feature first asks whether it can be a Mod that ships with Nodex. It should be one when all
three hold:

- Nodex is whole without it;
- what Mods can do is enough for it, or what is missing would help other Mods too;
- Nodex has less special code afterwards.

Existing features do not move for the sake of uniformity. Starting Nodex, signing in and the person's
data never depend on a Mod.

## Alternatives

- **The hidden page that runs native views.** The same boundary, but about 20 MB for each Mod, and it
  needs Electron. The headless host could never process messages.
- **A plain thread or Node's own contexts.** The fastest, but code in them can reach files and the
  network. They are not a boundary.
- **A native V8 isolate addon.** Near V8's speed, for a 21 MB package with a binary for each platform
  and runtime version. Messages do not need the speed. Not measured.
- **The Mod's own server.** It asks the person to trust a program with their whole account in order to
  hide a key.
- **Rewrite the message when it is sent.** The composer would wait, locked, for a model, and an edit of
  a queued message would be rewritten twice.
- **Guard the message when it is handed over.** The chat's history would keep what the guard hides, and
  each of its readers would have to know which copy is safe.
- **Two names and no plain `text`.** Every reader would have to choose, which makes forgetting a compile
  error, but the many readers that want the Agent's words would all change for a default they already
  have. A safe default protects readers nobody has written yet.
- **Ask before every change.** A translation Mod would become a dialog for each message. The line below
  the bubble and the preview give the same knowledge without the interruption.

## Consequences

- A reply can start later by the time a model takes to rewrite the message.
- What a guard hides is gone. The person who needs it again has to type it again.
- A Mod's storage moved from its views' sandbox to the Host, so that its module and views share it.
- The headless host has no Mods of its own yet, so messages sent to a chat that runs there go as they
  are. The engine is ready for it.
- The Host gains a 0.7 MB engine from a small project. Nodex pins it, keeps it behind one module of its
  own, and uses only evaluation, limits and host functions, so another engine can take its place.
- The places are a public format. Adding one is free. Changing what one means is not.
- A system prompt is still only ever chosen by the person, as ADR 0101 decides.

## What comes later

Replies and requests for permission join the table once the first places have shown what people do with
them.
