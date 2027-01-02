# ADR 0100: A Mod describes a view and Nodex draws it

- Status: Accepted
- Date: 2027-01-02
- Owners: Nodex maintainers
- Builds on: [ADR 0098](0098-nodex-mods.md) and [ADR 0099](0099-insights-is-a-mod.md)

## Context

Every Mod view was an HTML document in a frame. That suits Insights, which draws its own page.
It suits a small tool badly:

- an Agent writes styles, dark mode, focus states and menus again for each view, and the result
  still does not look like Nodex;
- a view needs a build step, or one file with everything inlined, before it can use a component
  library;
- a frame is the wrong shape for the places people look at most. A section of Home has to line up
  with the rows around it, grow with its content and share their hover, menus and keyboard.

Letting a Mod's code draw in Nodex's own window would solve the looks and give up the boundary: that
window can reach the Library, every chat and the person's accounts.

## Decision

### The Mod sends a description, and Nodex draws it

A view can name a source file (`"ui": "./ui/today.tsx"`) whose default export is a React component.
Its elements come from `@nodex/mod-ui`: layout, text, values, controls and lists. They say what
something is, never how it looks. There is no HTML, class or style.

- The Mod's code runs in the same sandbox as an HTML view, in a guest that is never shown and
  cannot take focus. It sends a tree of elements as data.
- Nodex checks the tree and draws it with its own components. Everything a person sees and touches
  in a native view is Nodex's.
- What the person does goes back as numbered events. The view answers with the last number it
  handled, so a field keeps what was typed until the Mod has seen it. Typing never waits for the Mod.
- One table defines the elements. It types the author's JSX, checks what a view sends and writes the
  reference in the authoring guide, so the three cannot disagree.

A mistake costs the element or prop it is in, as it does in the manifest. A tree that is too large
is refused and the view keeps what it last showed.

### Nodex compiles the source

Nodex bundles the file from the installed generation when the view opens. There is no build step
and nothing to install, so an Agent edits a file and the person sees the change. Imports are limited
to React, `@nodex/mod-ui` and files of the package. An open view starts again when its package
changes. Mistakes in the code, while it runs and in its elements reach the Mod's author with the
file and line.

### No network, by construction

A native view cannot make a request. The guest's policy allows no connection, and its description
cannot name a remote resource: an image is data from the package, and Markdown shows a remote image
as its name. A link opens only when the person chooses it, and shows its address first. What a view
knows reaches the outside only through its own server or Nodex tool, which the review listed.

### Home sections

A native view can be a section of Home, which HTML views cannot. Mods' sections stand above the
person's own lists in both arrangements. A section runs its Mod's code only while it is open. The
person hides it from its heading, and its switch on the Mod's page shows it again. That page is the
one place that answers "what does this Mod add", so no other list of hidden sections exists.

### Its author can see it

Most Mods are written by an Agent, which has no window to look at. Because a view is a description,
Nodex can run it out of sight, take steps in it and give its author the same drawing a person would
see, with an outline of the elements. The run has no data of the person's and no effects, so an
Agent checks its work without controlling the screen and without asking.

### One storage for a Mod's native views

A Mod's native views in one Space share their storage, so a section and a rail view of the same Mod
show the same data, live. Nodex keeps that data itself and gives a view its own Mod's values, so it
does not depend on any one view's sandbox. HTML views keep an origin and web storage of their own.

## Alternatives

- **Share Nodex's stylesheet with HTML views.** Views would look right until Nodex changes its
  markup, and every class name would become a public contract. Sections would still be frames.
- **A JSON manifest instead of code.** Enough for a static list. The first conditional, timer or
  calculation needs an expression language, and Agents already write React well.
- **Run the code in a worker.** The guest's process, content policy and permission gates already
  exist, and a worker would need all three again.

## Consequences

- The elements are a public format. Adding one is free. Changing what one means is not, so the set
  starts small, and a canvas, chart or unusual layout stays an HTML view.
- A redesign of Nodex restyles every native view with it.
- An open native view costs a guest process. Closing a section or leaving a view ends it.
- Later places, such as a band above the composer or an item in the titlebar, can take a native view
  without a new security decision. A Mod still never adds a persisted Block type.
