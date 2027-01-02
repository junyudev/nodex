# ADR 0102: One content panel per Scene

- Status: Accepted
- Date: 2027-01-02
- Owners: Nodex maintainers
- Supersedes: the right and bottom panel trees of
  [ADR 0034](0034-owner-scoped-workbench-scenes.md) and
  [ADR 0035](0035-project-focused-scenes-and-agent-dock.md)

## Context

A Scene held two panels, one at the right and one at the bottom. Both showed the same surfaces
and each had its own groups, selection, size and collapsed state, so every command, Agent tool and
saved layout had to say which one it meant. The bottom panel existed for the Terminal, while the
content panel could already stack groups with a split.

Two panels also cost the person something: a permanent titlebar button, a second place a tab could
be, and two shortcuts that each did half of what a Terminal needs. One showed the panel, and the
other found the Terminal.

## Decision

A Scene has one content panel: one layout tree, one size and one collapsed state. A group is
addressed by its group ID alone, in commands, focus targets, drags and Agent tools. Placing one
surface above another is a vertical split of that panel.

The Terminal is an ordinary surface, like a Browser. What it needs beyond a tab is a quick way
there and back, which one command owns. `toggleTerminal` puts the cursor in a Terminal from
anywhere in the Scene and, from inside it, restores what the Terminal covered. The Workbench
remembers that as the Terminal visit: the tab that was covered and whether the panel opened for
the Terminal. A visit belongs to the window while it is open and is never saved.

Layouts saved with two panels are read as one: the tabs of the bottom panel join the end of the
content panel's active group. The selected tab, and a collapsed panel, stay as they were.

## Consequences

- Nothing in a layout, command or Agent tool names a panel, and a tab can move to any group.
- A Terminal covers the tab beside the chat instead of shortening the whole window. Seeing both
  takes a split, which the Terminal then keeps.
- A new surface needs no decision about which panel it belongs in.
