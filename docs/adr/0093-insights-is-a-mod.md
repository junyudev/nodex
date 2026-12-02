# ADR 0093: Usage history belongs to Nodex; Insights is a Mod that ships with it

- Status: Accepted
- Date: 2026-11-30
- Owners: Nodex maintainers
- Builds on: [ADR 0092](0092-nodex-mods.md)

## Context

Insights was a rail destination wired through the Workbench: its own route, IPC, shortcut and
renderer feature. Two things were tangled in it. One is **usage history**: Nodex reads
Claude Code and Codex transcripts, keeps only counts, prices them and adds the Library's
activity. That needs a Profile grant, runs in the Agent Runtime, and is private. The other is
a **page**: a projection of those numbers, two share cards and their export.

The page also existed twice. `npx nodex-card` drew the same cards from ccusage in its own page,
and the two projections had already started to disagree.

Mods (ADR 0092) can now add a rail view, but a view could not read Nodex data, copy an image,
save a file or keep a preference across restarts. It also loaded its sandbox shell from a
remote host, so the first view after start needed the network.

## Decision

### Usage history is a platform capability

- Usage history is Nodex's: the ledger in the Agent Runtime, Nodex's own turn records, list
  prices, and the Library's activity from Core.
- **Agent history access** is a Profile grant that only the person changes. Its home is
  Settings › General › Privacy. Withdrawing it forgets everything read through it.
- Nodex exposes usage history as one read-only Nodex tool, `get_usage_history`. Agents use it
  for questions about their person's usage. The same executor serves Mods.

### Mods read Nodex through Nodex tools they declare

- A Mod lists the Nodex tools its views may call in `mod.json` (`nodex`). The review shows each
  one, and Nodex refuses any tool the installed generation did not declare.
- A tool joins the Mod-callable set only once it has an executor that runs on the person's
  authority rather than an Agent turn. The set starts with `get_usage_history`.
- A view cannot change the grant itself. It may ask, and Nodex asks the person in its own
  dialog.

### Insights is a bundled Mod

- Insights is `insights@nodex-mods`, built from `packages/insights`. It is a rail view that is
  a package file, with no server process, and it declares `get_usage_history`.
- It ships with Nodex, is on by default, updates with the app, and is not reviewed, because it
  is part of the build.
- Like any Mod it can be turned off or uninstalled. Uninstalling is remembered across updates,
  and Mods › From Nodex adds it back. No bundled Mod is one Nodex cannot do without; anything that
  must always be there belongs to the platform, not a Mod.
- The same document is the page `nodex-card` serves. One source-neutral input feeds it:
  - Nodex fills it from usage history;
  - nodex-card fills it from ccusage;
  - a part a source cannot tell is absent, not zero.

### What this asks of Mod views

These are platform capabilities that any Mod can use:

- **Nodex's own sandbox.** Views using the MCP Apps profile render in it, offline and with no
  third-party code.
- **Package-file views.** A view can be an HTML file in the package, with no server process.
- **Host requests.** Copying an image, saving a file through the native dialog, and asking for
  a grant.
- **Durable storage.** Each Mod keeps its own storage across restarts.
- **Nodex's display language**, followed live.
- **Built-in rail parity.** Rail views get the same frame as built-in destinations and a
  `Go to …` palette command. They cannot register global shortcuts, so `G I` is gone.

## Consequences

- The Workbench no longer knows about Insights. Removing or replacing it is a registry change.
- Agents can answer "how much did I use this week" from the same numbers the page shows.
- Turning Insights off leaves usage history and its grant untouched; turning off the grant leaves
  Insights asking for it.
- The page and nodex-card cannot drift. A fix to the projection or the cards ships to both.
- Nodex's Mod view host now has a second, Nodex-owned shell. Views written against the
  `window.openai` profile keep the compatibility shell.

## Related decisions

- ADR 0092 defines Mods and the registry.
- ADR 0064 (native application MCP) and ADR 0074 (content access) keep their authority over
  Agent-facing tools.
- The [usage history specification](../product-specs/usage-history-behavior.md) defines what is
  counted and the grant.
- The [Insights specification](../product-specs/insights-behavior.md) defines the page.
