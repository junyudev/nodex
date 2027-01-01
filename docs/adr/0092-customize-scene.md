# ADR 0092: Customize Scene

- Status: Accepted
- Date: 2026-11-29
- Owners: Nodex maintainers
- Extends: the Home and peek placement of [ADR 0069](0069-library-and-inbox-scenes.md) and
  [ADR 0072](0072-inbox-page-peek-and-primary-inbox-database.md) to Customize

## Context

Customize was a full-width route. Opening an instruction, an instruction file, a skill or a
plugin replaced the list it was chosen from, so tuning several of them meant going back and
forth, and two could never be compared side by side. A skill was already a panel surface that
opened beside a chat; instructions and their files were not, so an Agent's `AGENTS.md` could not
be read beside the chat that was changing it.

## Decision

`customize` is a window-local singleton Scene owner, like `inbox`. Its Home is a `customize`
surface naming the Customize page it shows: Instructions, Skills or the plugin directory with its
browse state. Customize's sidebar changes what the Home shows; the Home obeys the Inbox Home
invariants: it is the first, non-closable tab of the full-width right stack and never moves to the
bottom panel. The Scene owns no Agent Dock and no floating composer.

Every item a Customize page lists is a panel surface of its own: `instruction`, `system_prompt`,
`instruction_file`, `skill`, `plugin`, and `agent_instructions` for what one Agent receives. A
Home opens its items beside itself, as a preview in the group to its right, created when the
Home's group is alone. The next item replaces the preview until the person works in it or pins
it; closing the last tab beside the Home returns it to full width. The Home's list marks the item
of the active tab beside it.

These surfaces are resources, not routes: each has one identity per Scene, and opening it again
focuses the existing tab. Back and Forward record the Home's pages, never the Scene's tabs, so
history never takes away an item the person kept open. `instruction`, `system_prompt`, `instruction_file` and `skill` also open beside a chat in
a Session Scene. Customize's former detail paths remain addresses: opening one shows its list as
the Home and opens the item beside it. Customize has one detail presentation, the panel surface.

The location of a window showing Customize is the Customize Scene. Customize stays a desktop
destination, so a team Space window has no Customize Scene.

## Consequences

- An item can be edited while another is chosen from the list, and several stay open as tabs.
- Customize items open beside chats through the same surfaces and Scene references Agents use.
- Customize detail pages lose their breadcrumbs; the tab names the item and the Home is beside it.
