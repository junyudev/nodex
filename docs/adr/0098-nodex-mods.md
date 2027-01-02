# ADR 0098: Nodex installs Mods, and Mods can change Nodex

- Status: Accepted
- Date: 2026-11-29
- Owners: Nodex maintainers
- Supersedes: [ADR 0087](0087-codex-installs-plugins-nodex-extends-them.md)

## Context

ADR 0087 made Codex's plugin system the only installation authority, so that one plugin
system sat behind one Plugins page. That left three costs. People who use only Claude Code
had to install Codex before they could add anything. A plugin could not change Nodex itself,
apart from three app entry points read from OpenAI tool metadata. And Nodex could not offer
the loop where an Agent writes an extension and the person sees it reload, because Codex
installs by copying a reviewed package into its cache.

The two technical reasons ADR 0087 replaced the Nodex registry of ADR 0086 were per-Project
Codex app-server processes and an experimental capability-root field. Neither is needed when
Codex installs from a marketplace Nodex publishes in the Codex home, and Project scope keeps
using per-thread plugin overrides.

## Decision

### Mods

A **Mod** is a plugin package that Nodex installs. The package keeps an open layout (the
portable Agent Plugins layout, the Codex layout or the Claude layout), so its skills and MCP
servers work in other clients unchanged. What a Mod adds to Nodex is declared in
`app.jyu.nodex/mod.json`, a directory named by Nodex's namespace, which other clients ignore.
A Codex or Claude plugin installed through Nodex is a Mod that only gives Agents abilities.

### One installation authority: the Mod registry

Nodex installs Mods into a registry in the Profile on this host. A Mod's identity is
`name@nodex-mods`. Its source is a reviewed copy of a folder, a reviewed checkout of a Git
repository at a ref, or a **developing** folder read in place. The registry keeps each reviewed
copy as an immutable generation, so a Session that holds one keeps reading it while a newer
generation installs.

Installing from a folder or Git shows the person what the package contains and what it adds
to Nodex, and installs exactly the reviewed content; the approval is bound to its digest. An
update whose content changes is reviewed again, except for a developing Mod, which the person
approved as a folder that changes. Loading a folder starts its servers outside any chat's
sandbox, so an Agent loads one on its own authority only with Full access. Otherwise the Host
holds the Agent's call until the person answers the same review. The Host decides this behind the
tool, because every backend pre-approves Nodex's own tools. The approval is the registry record
itself: one name read from one folder.

Plugins that Codex installed natively, for example from the ChatGPT directory, stay owned by
Codex. Customize lists them with the Mods and routes their actions to Codex. Everything that
depends on the OpenAI account (directory feeds, remote plugins, connected apps) stays with
Codex and appears only when Codex is available.

### Delivery

- **Codex** reads the registry as a local marketplace. When Codex is available, Nodex
  reconciles it: Codex installs each Mod at its current generation through its own installer,
  uninstalls removed ones, and mirrors enabled state. Codex threads receive out-of-scope Mods
  as disabled through thread config, as before.
- **Claude Code** receives each Claude-layout Mod as its own plugin from the shared immutable
  copy, so its commands, agents, hooks and output styles are available natively. Other layouts
  reach it as projected skills. MCP servers stay brokered by Nodex in both cases.
- **ACP Agents** receive skills and brokered MCP servers as before.

When the resolved Session plugin set changes, Nodex revokes its leases and each backend
refreshes at its next safe point.

### What a Mod can add to Nodex

A Mod's runtime is its own MCP server, run by the Nodex broker with revocable leases, or none at
all when its views are pages in its package. It adds:

- **Views** that open in the rail, beside a chat, beside a Page (which they receive as context),
  or as a viewer for file extensions. A view is an MCP App or a page in the package, shown in
  Nodex's own sandbox, or a description Nodex draws with its own components, which can also be a
  section of Home ([ADR 0100](0100-mods-describe-views-nodex-draws-them.md)). Views work offline and
  without third-party code; each Mod keeps its own storage across restarts.
- **Commands**: command palette entries that call a tool on the Mod's server with the context
  they declare (the current Page, chat or Project), only when the person runs them. These tools
  are for Nodex only and are hidden from Agents.
- **System prompts** the person can start a chat with
  ([ADR 0101](0101-mods-offer-system-prompts-people-choose-them.md)).
- **Themes**: accent colors for light and dark appearances.

The manifest is read part by part, because it is a public format that will grow. A part with a
mistake costs only itself, and a part an older Nodex does not know is ignored, so a Mod can use a
new kind of contribution and still work there. `version` changes only when a known part changes
its meaning; a Nodex that does not know the version uses none of the file and says it needs to be
updated.

A Mod reads Nodex through **Nodex tools** it declares, approved when the person reviews it. A
tool qualifies once it can run on the person's authority rather than an Agent turn; the first is
`get_usage_history` ([ADR 0099](0099-insights-is-a-mod.md)). Page slash actions, a generic Page
embed block and more Nodex tools are later contributions. Code that runs in the background, events
and messages are proposed in
[ADR 0103](0103-mods-run-in-the-background-and-take-part-in-messages.md). A Mod never adds a
persisted Block type: Pages stay readable when a Mod is removed.

Nodex ships some Mods itself. A bundled Mod is read in place from the app, is on by default and
updates with Nodex. The person can turn it off or remove it, and add a removed one back.

### Writing Mods

Any Agent can write a Mod. A Nodex app tool loads a folder as a developing Mod for the person,
reports what Nodex could not read, and reloads on each change. The same tool returns the guide
that teaches the format.

## Consequences

- Customize works without Codex. Installing Codex later installs the registry into Codex.
- There is one list and one detail page; origin distinguishes Mods from Codex-native plugins.
- A Claude-layout Mod's hooks execute in Claude Code Sessions, so the review lists them.
- A Mod's server is local code running as the person. Nodex's grants govern what it can do in
  Nodex, not what the operating system allows; the review says so.
- Codex sees Mods under the `nodex-mods` marketplace outside Nodex too, as with ADR 0087.

## Related decisions

ADR 0064 (native application MCP), ADR 0068 (Agent Runtime execution authority), ADR 0074
(content access and native execution permissions) and ADR 0048 (scoped Host resource
lifetimes) keep their authority. The [Mods behavior specification](../product-specs/mods-behavior.md)
defines the user-visible behavior.
