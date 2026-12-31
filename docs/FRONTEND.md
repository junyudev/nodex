# Frontend Engineering Conventions

This document defines stable, cross-feature construction rules for Nodex's
sandboxed React renderer. It answers three questions:

1. Which frontend owner should hold a piece of state or behavior?
2. Which boundary should a renderer feature use to read or mutate product data?
3. Which shared composition, editor, UI, and verification conventions should new
   frontend work follow?

It is an engineering guide and routing layer, not a product specification,
component inventory, visual snapshot, reliability protocol, or regression
ledger. Follow the links below for feature behavior and subsystem contracts.

## Admission rule

A rule belongs here only when all of these are true:

1. It changes how code is constructed across multiple independent frontend
   features.
2. It is expected to survive ordinary product, dependency, and visual changes.
3. It is not already authoritative in a product spec, ADR, reliability document,
   code contract, or test.
4. A type, helper, lint rule, component API, local comment, or focused test
   cannot make the rule sufficiently obvious by itself.

Prefer the narrowest enforceable seam. Route information as follows:

| Information                                                               | Source of truth                                                                   |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| User-visible feature behavior, labels, action order, and acceptance rules | [Product specifications](product-specs/index.md)                                  |
| Runtime ownership, dependency direction, and cross-runtime flows          | [Architecture](ARCHITECTURE.md) and ADRs                                          |
| Projection delivery, collaborative sync, recovery, and durability         | [Reliability](RELIABILITY.md)                                                     |
| Detailed renderer state inventory and migration decisions                 | [Renderer view-state ownership](product-specs/renderer-view-state-ownership.md)   |
| Reusable visual direction for agent-built UI                              | [General design guidelines](../.agents/skills/general-design-guidelines/SKILL.md) |
| Exact dimensions, classes, timings, layer values, and component states    | Shared code, focused tests, and the nearest visual surface                        |
| Test runtime selection and handoff commands                               | [AGENTS.md](../AGENTS.md) and [Development](development.md)                       |
| A local dependency or lifecycle caveat                                    | The owning Adapter/component plus its behavioral test                             |

When a convention changes, replace the old statement. Do not append a historical
layer; git history already preserves it.

## Renderer boundary

The renderer is sandboxed presentation. Durable product operations enter an
owning renderer Module through a semantic Interface, then cross a named typed
query, control, or command Adapter and the typed preload/Main boundary. Shared
operations may expose a narrow facade from
[`src/renderer/lib/api.ts`](../src/renderer/lib/api.ts), but the renderer has no
general channel-invocation facade. Renderer modules do not open Core sockets,
access SQLite, use arbitrary filesystem paths, or call Electron channels
directly. The one socket is a personal-Space window's granted Agent Runtime
reader: chat reads and transcript observation cross it through the typed
Adapter in [`agent-runtime-reader.ts`](../src/renderer/lib/agent-runtime-reader.ts),
behind the same Session transport as every other chat operation.

Keep the dependency direction simple:

```text
component -> owning feature Module -> typed renderer Adapter -> preload/Main Adapter
pure renderer helper -> transport-neutral shared contract
```

Each renderer document binds one immutable Space before application Modules load.
Switching flushes its local owners and opens a new renderer document; a delayed
callback cannot retarget an existing command to the newly selected Space. Preload
places the bound `spaceId` around every content/execution request and Main rejects
missing, unknown or mismatched coordinates. Scene and surface references, routes,
history and return routes remain relative inside one Space's Workbench aggregate;
references leaving that aggregate, caches and leases carry the Space coordinate.
Central Query keys start with the Space, and the production Query client also
includes it in hashing. Board stores, durable atom transport, viewport state and
Document journals use Space-qualified identities. Core owns Member View preferences,
collapse state, unread state, routing consent, notification claims and recovery
drafts across devices. Viewport positions, layouts and unsent-edit journals stay
on the device, qualified by Space and Member. Navigation revokes the
previous renderer's projection audiences. Team editors retain their text-history
journals on the device and never request process-owned Core history leases.
Personal notification and reminder routes carry their Space across a switch;
notification replies use a window-local handoff rather than entering the
next Space's command port.

- Put feature workflows and deep feature-owned state under
  `src/renderer/features/`.
- Put reusable surface composition and UI primitives under
  `src/renderer/components/`; common facades belong in `components/ui/`.
- Put pure renderer helpers, query definitions, stores, and transport facades
  under `src/renderer/lib/`.
- Put transport-neutral contracts and validation in `src/shared/`. Shared code
  must not import Electron Main or renderer presentation.
- Keep protocol-facing Codex shapes sourced from
  `packages/codex-app-server-protocol`; derive view models rather than writing a
  parallel raw protocol model.

A window that is hidden, minimized or covered is background-throttled once it has
activated: animation frames stop and timers fire at most once a second, and at
most once a minute after five minutes. Renderer work therefore catches up when
the window is shown. Anything that must happen on time while nobody looks at
the window, such as delivery, persistence or scheduling, belongs in Main or the
Agent Runtime, not in a renderer timer. A renderer timer that reports state to
Main must tolerate minute-long gaps. Main keeps a window unthrottled while it
waits for that window to answer a request, so request handlers may wait for a
frame.

The environment is the current inventory. Read the relevant directory,
`package.json`, and nearby tests instead of adding dependency versions or file
lists here.

## State ownership

### Interactive search latency

Cross-content search uses Find. Its first response contains quick matches. A
complete response adds indexed evidence and gives a trailing coverage status
when needed. Accept only results that answer the live query and place. Empty
state is valid after that query settles. Place narrows what the person sees
within their authorized Space.

One state has one writable owner. Caches, descriptors, and projections may
mirror an authority for presentation, but they must not become a second place
that decides truth.

| Owner                                   | Use it for                                                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| React component                         | One mounted interaction: disclosure, hover, menu state, gesture geometry, upload progress, or confirmation UI                             |
| Maitai App/Thread/Route/Composer atom   | Renderer-local presentation shared for that exact semantic scope                                                                          |
| Maitai persisted atom                   | Authored drafts or preferences that require restart persistence and have a versioned codec plus synchronization policy                    |
| TanStack Query                          | Bounded, low-frequency Main/Core read models and mutation cache coordination                                                              |
| Focused feature store or runtime Module | High-frequency, optimistic, streaming, or lifecycle-bearing state such as conversations, Board projections, Browser guests, and Terminals |
| Document or Canvas session              | Collaborative content, sync, presence, and mounted surface lifecycle                                                                      |
| Window Session aggregate                | Owner-scoped Scenes, surface descriptors, panel trees, navigation, and settled layout state                                               |

The exhaustive inventory lives in
[Renderer view-state ownership](product-specs/renderer-view-state-ownership.md). Apply these
rules when choosing among the owners:

- Keep disposable interaction state component-local. Promote it only when its
  semantic lifetime outlives that mounted subtree or another independent
  surface must consume it.
- Store intent when the rendered value can be derived from current inputs. Do
  not synchronize derivable highlights, selections, filtered options, or
  presentation mirrors through Effects.
- Keep live objects with their runtime Module. Atoms and Window Session
  snapshots may retain stable identities and serializable descriptors, not DOM
  nodes, refs, editors, Y.Docs, Promises, Query observers, Browser guests, PTYs,
  or native handles.
- Keep continuous pointer, resize, scroll, and observer samples outside broad
  React owners. Project only guarded semantic changes such as a breakpoint,
  settled size, or selected target into application state.
- Treat component lifetime as presentation lifetime. Browser guests, Terminals,
  conversation streams, Document sessions, and other resources follow their
  explicit owner lifecycle rather than assuming React unmount is a durable
  close operation.

An ordinary dialog stays with its mounted interaction. A modal that must
survive its trigger row or route subtree uses the renderer-window application
modal registry and root host. The registry stores component/props presentation
descriptors rather than domain or runtime authority; the feature still owns the
action and product semantics.

## Data, projections, and mutations

- Queries use named typed query Adapters; subscription bookkeeping uses typed
  control Adapters; writes enter the Module that owns presentation, ordering,
  retry, and settlement. React presentation modules (`.tsx`, regardless of
  directory) do not import renderer transport capabilities or the preload
  bridge; they call semantic owner Interfaces exposed by non-visual Adapter
  modules. Centralize query keys, query options, and IPC subscriptions in
  `src/renderer/lib/` so features do not invent transport or invalidation paths
  in components.
- Every transport-crossing write has a semantic command definition naming its
  authority, owning Module, and visibility protocol. The endpoint contract
  constrains acknowledgement evidence; it does not replace the owner's local
  presentation or materialization rules.
- Treat Main/Core reads as bounded projections. Preserve pagination and group
  scope; do not hydrate complete Documents or unbounded collections to render a
  list, picker, sidebar, Board, or search result.
- A successful durable mutation response is authoritative. Admit its committed
  effect through the shared projection path immediately; the later event stream
  is recovery and fanout, not a second completion condition. Exact sequencing
  and repair rules live in [Reliability](RELIABILITY.md).
- An acknowledged optimistic transform remains composed over canonical base
  until the affected projection actually materializes it. Promise fulfillment
  or an unrelated cursor floor alone is not proof that a bounded view contains
  the result. Installing canonical data in an external-store cache is also not
  a render acknowledgement: keep the overlay until the subscribed React owner
  has committed props that contain the result, and fence settlement by operation
  identity so an older completion cannot clear newer intent.
- Present a local edit in the frame that admits it. When a bounded projection
  cannot prove where Core will place the result, as with filters, sorts,
  grouping, or unloaded rows, present it provisionally rather than withholding
  it, and let the first canonical read covering the receipt replace it; reserve
  identity proof for transforms whose post-image cannot move rows. Surface a
  pending status only for acknowledged intent the presentation could not show.
  Keep a control enabled while its own edit is pending and chain the next edit
  from the owner's acknowledged revisions; Core's revision fence still rejects
  edits built over someone else's write.
- Submit Database writes through the window's edit ledger
  (`src/renderer/lib/local-database-edits.ts`) and show them by attaching to it.
  Never add a pending flag, an `await` before the visible change, or a
  surface-local overlay for one: other open surfaces would keep the old content.
- Draw rows with the settings they were read with. Filters, sorts, and grouping
  belong to Core's read, so a newly chosen arrangement applies when its rows
  arrive (`src/renderer/lib/database-view-arrangement.ts`); looks apply at once.
- For a gesture on an item of a list read, such as a chat, Section, Inbox row or
  Automation, keep what the person asked for as a local intent
  (`src/renderer/lib/local-intents.ts`) beside the Query cache instead of writing the
  cache or adding a pending flag to the component. Every list presents the intents over
  what it read until it reads through the commit Core answered with, so a read that began
  earlier cannot bring the old state back and a refused gesture needs no rollback copy.
- When history owns submission, presentation observes the admitted command handle
  through exact-attempt recovery. An initial unknown result is not terminal.
  Source and target projections maintain independent receipt/render fences via
  observed journal entries; observing never submits another command or acquires
  a transport lane. Detachment revokes presentation without claiming the durable
  action failed.
- Update a narrow Query cache when a mutation returns its complete next value;
  otherwise invalidate the exact affected projection. Preserve unaffected
  sibling/detail caches and let each projection owner decide canonical repair.
- Use typed mutation outcomes for expected domain branches such as conflict,
  missing identity, or validation failure. Reserve thrown exceptions for
  transport and programming failures. The desktop preload passes typed results
  through unchanged and exposes the reason for a rejected call as `Error.message`.
  Main records the channel with the original failure for diagnostics.
- Validate external data at transport, persistence, and protocol boundaries.
  Keep normalized renderer state strongly typed rather than repeatedly parsing
  it inside leaf components.
- Search and picker acceptance must be query-fresh at the action seam. Rendering
  a stale batch while a new request loads is acceptable; executing an item that
  is no longer valid is not. Never implement product search by scraping rendered
  DOM text.

## Projection and component composition

Start from semantics, not JSX.

- Derive renderer-facing models in pure projectors, normalizers, bucketizers,
  or controllers before rendering. These models own ordering, grouping,
  visibility, stable identity, and action eligibility.
- Keep leaf renderers declarative. They consume already-derived labels, states,
  lane membership, and actions instead of rescanning protocol or domain data.
- Give each semantic role one canonical projection and one render lane. Avoid
  rendering the same request, final content, diff, activity, or pending action
  through several condition trees.
- Use discriminated unions for closed surface, request, activity, and policy
  families. Make unsupported variants explicit instead of falling through to a
  generic UI that accidentally acquires new semantics.
- Keep genuinely distinct transcript or system concepts in dedicated leaf
  components. Reuse shared chrome around them without erasing their domain
  identity.
- Use stable semantic keys. Presentation state such as “currently trailing,”
  “selected,” or “action target” may join the key only when that state change
  intentionally resets the mounted interaction.
- Keep high-frequency updates behind focused subscriptions and selectors. A
  broad shell, Context provider, or route owner should not rerender for every
  stream delta, pointer sample, terminal chunk, or editor transaction.

A surface that loads or fails on its own mounts in `ApplicationSurface`, or `lazySurface` when it
also loads on demand. Its `resetKey` names what it shows, such as the chat or Page, so a failure on
one never follows the person to the next; pass `null` only when a new mount shows each thing. Inside
a surface, wrap a part people can do without in `RenderBoundary` with a fallback its own size.
Boundaries only present a failure. The window's React root records it, so do not log it again.

Forms with structural validation, coercion, or multi-field constraints use
TanStack Form with a colocated Zod schema. A simple single-field interaction
uses local state and a submit-time guard.

The shared renderer Vite pipeline compiles first-party components and hooks
with React Compiler. Apply its source boundary before invoking Babel so shared
modules, dependencies, and fixtures retain the native transform path. This boundary
must not narrow Fast Refresh coverage or omit the compiler runtime from dependency
prebundling. Keep render pure: resources and committed identities
belong to their owners and effects; refs carry imperative event or effect
state, not render-time state. Derive display values directly, and let React
state represent a render that must remember a previous input. Do not add
manual memoization or opt-out directives to hide ownership problems.

Remove existing `useMemo` or `useCallback` only when the containing function
actually compiles. Compiler limitations such as `try/finally`, `try` without
`catch`, `throw` inside `try`, and `??=` belong in plain helpers outside component
and hook bodies, including their nested callbacks; release pending state through
`runWithCleanup` or `runSyncWithCleanup` in `src/renderer/lib/run-with-cleanup.ts`. The compiler coverage ratchet
(`vp run react-compiler:check`) rejects new or increased per-file counts of
uncompiled functions; after fixing bailouts, `vp run react-compiler:baseline`
records the lower counts. Oxlint's compiler rules alone do not cover these bailouts.

All callbacks a component or hook creates in one render share that render's scope, whether React
Compiler or `useCallback` keeps them. A callback that outlives its render therefore keeps every
value and callback of it in memory. When two callbacks that others call change at different times,
each new one holds the render the other came from, and old renders pile up for as long as the
component stays mounted. In a component that lives as long as the window, such as the sidebar, look
up data that changes on its own through a function outside the component and pass the data in.

Consume the value returned by `useSyncExternalStore`. Subscribing only to
force a render and then reading an unrelated mutable registry is not a
reactive dependency. If an owner intentionally exposes a revision rather
than a value snapshot, its addressed query must take and validate that
revision. Keep the revision in the query's actual inputs so both React and
compiled projections read the same observation.

Compilation coverage is generated under `.generated/react-compiler/` and
records the public compiler's success and diagnostic events with source
identities. Development servers reuse unchanged compiler output from a worktree-local
cache, including its coverage events. Source, owning compiler configuration, dependency
lockfile, and Node changes invalidate that output; production builds always compile
from source. The cache does not replace Vite's native JSX, Fast Refresh, or import
analysis. A successful build does not mean every function was optimized.
Review skipped critical components and verify behavior in the production
client pipeline. Chromium and Electron exercise that pipeline. The installed
React plugin excludes the compiler when it receives an SSR transform; use the
recorded client/SSR metadata to establish a test's actual conversion rather
than inferring it from its DOM environment.

## Commands, overlays, and gestures

The Windows shell owns `--app-shell-application-menu-height`; workspace sizing and
fixed headers include that offset. Workspace chrome never independently reserves
caption-button widths. Viewport portals outside shell CSS zoom convert the same
logical offset using `--codex-window-zoom`; full-window preview actions use the
measured vertical caption clearance. See [Windows host behavior](product-specs/windows-host-behavior.md#window-chrome).

- Listen for application keyboard actions through `listenForAppShortcuts`. Editors,
  inputs, dialogs, menus, terminals, and other local scopes get first ownership of the
  event. A surface whose engine takes chords it has no use for gives them up with
  `registerShortcutYield`. Never stop every key at a nested control or editor: that turns
  off the app's shortcuts while it has focus, so use `keepActivationKeys` or
  `keepNestedEditorKeys`. Shared menu popups yield typeahead and
  navigation to embedded text controls; unhandled Escape still dismisses the menu.
  Picker acceptance and navigation must ignore IME composition, including key code 229.
- Make a menu searchable through `NodexDropdownMenu`'s `search`, never with a text field
  among its rows: the menu then filters, highlights and accepts from the field however it was
  opened. The first row is highlighted from the start, so list the current choice first.
- Resolve the active surface capability before executing an app action. Call
  `preventDefault()` only after the command accepts the event, and respect
  composition, repeat, editable ownership, and local keyboard scopes.
- A contextual surface registers one narrow capability/execution port for its
  mounted lifetime and updates the reactive target behind that port. It does not
  install a second global shortcut listener.
- Treat imperative focus as a one-shot interaction intent. Roving active or
  selected state may determine the next tab stop, but data/projection refreshes
  must not replay an already handled focus request. Async focus that waits for
  mounting, virtualization, or a portal target carries request identity and is
  consumed only after the target receives focus.
- Workbench navigation goes through its window-owned focus policy. Explicit
  chat and Inbox arrivals request the destination composer. Back and Forward
  restore a stable target on the corresponding history entry. Startup,
  background, and Agent navigation leave focus alone. Capture the focus intent
  before asynchronous work so the destination yields to a later interaction
  and lets a closing menu or dialog release focus first. Use addressed
  targets for Scene and panel handoffs, including when Settings remounts a
  Scene.
- Model drag and drop with one semantic target policy and one owning controller
  per gesture family. Nested providers or parallel native/synthetic paths must
  not split registration and dispatch authority.
- A press keeps its moves and release in the renderer document it began in,
  even across Browser pages and other embedded guests, which take pointer input
  in their own process: `src/renderer/lib/guest-pointer-boundary.ts` takes
  guests out of hit testing while such a press is held. Gestures and libraries
  can rely on seeing their release; do not add per-gesture guest workarounds.
- `src/renderer/lib/embedded-page-input.ts` counts what a person does in an
  embedded guest as done in this document: every press there arrives as an ordinary
  `pointerdown` and `click`, and every shortcut the guest leaves unused as a
  `keydown`, on the element the guest shows in. Listen for them as anywhere else; do
  not add guest listeners per feature. A Browser page floats above the layout, so ask
  `placeInLayout` in `browser-page-place.ts` what surrounds it.
- An embedded guest takes and leaves the keyboard like any other element. `focus()` and
  `blur()` on its `webview` work from anywhere, another guest included, and raise
  `focusin` and `focusout`. Chromium itself hands the keyboard to a guest's main document
  and nowhere else; `src/renderer/lib/embedded-page-keyboard.ts` and
  `src/main/guests/guest-keyboard.ts` take it on to the frame and field that had it. Return
  focus to a guest as to any element; do not remember its frames or fields per feature.
- A gesture that follows a pressed pointer across the window (resize handles,
  sashes, splitters) starts through `usePointerDrag` in
  `src/renderer/lib/pointer-drag.ts`, never hand-written `pointerup` listeners.
- Portalled interactive surfaces keep their normal body portal unless a real
  local clipping or ownership boundary requires otherwise. Fix pointer/focus
  ownership at the responsible DOM layer; do not mask it with arbitrary z-index
  escalation or full-surface pointer overlays.
- A surface that has to live outside the pane that owns it, such as pane chrome
  in the window titlebar or a Browser page on `document.body`, follows an anchor
  the pane keeps in its place. `src/renderer/lib/anchored-surface.ts` gives it
  the anchor's box, clipping and opacity on the frame they change, so it closes,
  resizes and fades with its pane; do not thread motion values to it or measure
  its bounds alone.
- React bubbles events along the component tree, through portals. A handler on
  a container that infers where the person is working (activating a group,
  pinning a preview, claiming keyboard navigation, submitting, touching an
  activation budget) acts only on input inside its own DOM, checked with
  `isEventWithinCurrentTarget`. Menus move real focus on every hovered row, so
  an unguarded focus capture runs once per row.
- Shared dialogs own the named modal layer above editor chrome and establish a
  `NodexFloatingLayerProvider` for their content. Their portalled Dropdown,
  Popover, ContextMenu, HoverCard, and Tooltip descendants derive the next
  layer from that owner; feature dialogs and editor extensions do not compete
  with the modal using one-off z-index values.
- A floating owner above the ordinary app-shell floating layer establishes a
  `NodexFloatingLayerProvider`. Shared Dropdown and Popover primitives derive
  each portalled descendant's next layer through React context, including
  recursively nested surfaces. Feature callers do not assign child-menu
  z-indexes or move them into clipping ancestors.
- A surface that closes when the pointer leaves, such as a hover card or the
  peeking sidebar, wraps its content in `NodexFloatingLayerHost` and stays while
  it is held. Every open layer holds the surface it grew from through the same
  provider, so features never report their open menus upward. A native menu, or
  a mode that must not lose its surface, calls `useNodexFloatingLayerHold`.
- Content-owned context menus are constructed only through the deep module in
  `src/renderer/components/ui/context-menu.tsx`; feature code does not compose
  third-party context-menu parts directly. That module owns immediate pointer
  activation, same-level submenu coordination, pointer grace, lazy content
  mounting, collision geometry, and the sole visual surface. Feature bodies
  supply lightweight semantic rows and `renderContent` thunks, not eager editor trees.
  Repeated data surfaces mount one menu host around the surface and resolve the
  target from the context-menu event; they do not mount a complete Root and
  binding tree per row or card. Content or SubContent owns overflow, ring,
  radius, and shadow, so feature content never nests a second fixed-width
  dropdown Surface inside it. OS-integrated app-shell menus instead define one
  typed declarative action model and pass it through the shared native menu
  bridge. Existing app-owned overflow menus remain browser fallbacks instead of
  being deleted. Renderer features never import Electron APIs directly, and row
  context-click plus overflow triggers must share the same action builder and
  execution path.
- Use the named layer constants in `src/renderer/lib/app-shell-layers.ts` and
  shared portal primitives. Exact layer values are executable code, not prose.
- Named layers are compared in one stacking context, the document root. Browser
  pages mount on `document.body`, so the workbench root and the ancestors of a
  layered shell surface never create a stacking context (`isolate`, `z-index`,
  `transform`, `opacity`, `contain`); doing so drops that chrome beneath web
  content. A surface that must cover the shell takes a named layer. Browser UI
  drawn over a page mounts through `BrowserPageOverlay` or a shared portal
  primitive; an element positioned inside the panel paints beneath the page.
- Base UI is the interaction engine behind Nodex-owned buttons, menus, dialogs,
  popovers, tooltips, tabs, collapsibles, scroll areas, and sliders. Feature code
  imports the app-owned modules under `src/renderer/components/ui/`, not
  `@base-ui/react`; those modules translate library events and state into stable
  Nodex props, `data-slot` hooks, CSS variables, focus rules, and layer ownership.
- Floating UI is a geometry dependency, not a second component system. Direct
  imports are limited to the small set of editor positioning controllers and UI
  adapters audited by `verify:renderer-ui-boundaries`. A feature that only needs
  a menu, popover, tooltip, or hover surface uses the Nodex primitive instead.
- A surface that stays until the person answers it, such as a tip beside a control,
  uses `NodexCoachmark`, never a popover or tooltip. Dialogs, the command palette and
  the Composer hand Escape to any open popover or tooltip, so a lasting one would take
  Escape from the whole window.
- A modal presentation that must preserve a mounted native document uses
  `NodexRetainedModalFocusBoundary`. Its existing content root encloses the
  focus guards, while the app-owned adapter traps focus, restores the trigger,
  and counts background inert claims across nested presentations. Background
  controls remain inert even when their branch contains live announcements;
  closing one presentation cannot release another active claim.
- First-party and vendored editor source must not depend on Radix or its DOM/CSS
  implementation tokens. The remaining Radix lockfile graph is an explicit
  Excalidraw transitive exception and is not an app UI seam.

## Editors and collaborative surfaces

- A mounted primary Page/Card/Canvas surface renders from its owned Document
  session. Metadata summaries and read-model caches never seed or overwrite the
  collaborative title, body, or scene authority.
- Key shared Document sessions and durable client queues by the Core-authored
  `libraryId + routingContext + documentId` identity, together with Store epoch,
  Document generation and schema. Routing context names presentation, not resource
  permission. Renderer-local scope IDs
  and arbitrary routable Projects are presentation or navigation state, never
  substitutes for content authority.
- Write and rewrite messages in `ComposerPromptEditor`, never in a text area: it owns formatting,
  copying, pasting and what a draft says, as
  [Message Content Behavior](product-specs/message-content-behavior.md#composers) specifies. Pass
  `chatComposer={false}` where the text is not a chat's draft, and send `trimDraftEnd(text)`.
- Keep each editor source explicit and discriminated. Legacy serialized content,
  collaborative Documents, templates, and read-only projections have different
  hydration, replacement, and save rules.
- Keep schemas, extensions, parsing, and serialization composed in focused
  editor modules. Preserve Nodex Markdown round trips when changing any parser, serializer,
  clipboard, mention, or adapter path.
- Treat ProseMirror/Tiptap view objects as mounted APIs. Attach browser-managed
  editable DOM behavior through the owning editor lifecycle, and keep callback
  refs stable when they write registration state.
- Separate content authority from surface-local interaction. Editors that share
  one Document may still own independent selection, caret, camera, tool,
  and presence contributions.
- Bind collaborative history through the registered typed editor capability,
  before any view exists. Page and Database participants join their window's
  one content interaction history for the Library. Feature commands use that owner,
  never a plugin-key scan or a second keyboard-priority stack. A surface that shows
  undoable content announces it with `usePresentedContent`, so an Undo elsewhere
  knows whether the person saw what it changed. Structural
  gestures enter that owner before asynchronous preparation; retain its
  cleanup until committed results and their inverse tokens have been handed off.
- Preserve semantic inverse evidence when Core rebuilds collaborative addresses.
  Subscribe through the canonical Document fence seam, not DOM inspection, and
  use guarded Core history replay. Feature code must not mutate Yjs private
  items/delete sets or clear another surface's retained history.
- Flush a mounted Document through its typed mutation barrier before a
  structural command consumes collaborative shape. The durability contract is
  defined in [Reliability](RELIABILITY.md), not reconstructed in renderer code.
- An image in content displays through `@/lib/content-image`, inside the
  `ContentImageScope` of the content around it, which says what host, folder and
  owner its sources belong to. An authored image source is never a DOM URL: a path,
  Library File or managed asset becomes one only through that Module's resolvers.
- Large text or diff sources use bounded or virtualized viewers. CSS clipping
  and scroll containers do not reduce mounted DOM, parsing, or accessibility
  work.
- Virtualization bounds DOM, not syntax work: Pierre tokenizes a whole file
  before it paints. Source viewers/editors use `@/lib/source-highlight-pool`;
  read-only Review, chat and conflict diffs use `ReadOnlyFileDiff`. The shared
  pool lifecycle in `@/lib/highlight-pool` retains one renderer-lifetime pool
  per render profile: source/line-only comparisons and word-level diffs. Pool
  options own the palette, word-diff policy and token transformer; select the
  matching profile instead of changing a live pool's options.
- Highlight cache keys cover content, language and source identity; diff keys
  additionally cover both texts, line boundaries, hunk layout and partial/full
  hydration state. Keep keys independent of mounts and request generations.
  Each pool bounds retained ASTs by text size as well as entry count. Read-only
  diffs prime the cache so in-flight work survives a row unmount.
- An editor starts its edit session only from its pool's finished highlight,
  because Pierre highlights active edit sessions on the window thread. Do not
  give a pooled source surface `disableWorkerPool`. Wherever a pool is not
  working, or a surface uses another palette, pass the language through
  `mainThreadSourceLanguage` so text above 64 KiB stays plain; count both sides
  and all hydrated context for diffs.
- A line diff computed in the renderer is bounded by text size and time, as
  `compareWorkspaceFileContents` does with jsdiff's `timeout`; past either
  limit the surface shows the plain text and says so, rather than diffing
  without a bound.

Feature-specific editor behavior belongs in the focused specifications listed
in [Product specifications](product-specs/index.md). Rich-editor performance
work follows [Page Stage rich-editor performance](product-specs/card-stage-rich-editor-performance.md).

## Shared UI system

- Prefer Tailwind utilities and existing semantic token families. Keep global
  CSS for theme sources, reset/base behavior, third-party integration, and
  selectors that utilities cannot express.
- Consume shared buttons, inputs, dialogs, dropdowns, popovers, tooltips,
  toasts, floating surfaces, settings rows, and related controls through
  `src/renderer/components/ui/`. Extend the facade or add a shared preset when a
  shape recurs; do not grow feature-local clones.
- Keep app-owned icons in the shared icon modules. Choose icons by product
  meaning and normalize geometry at that boundary instead of scattering inline
  SVG paths or compensating classes through features. Search the other shared
  icon modules first; `generic-icons` and Lucide fallback icons are last resorts.
- Give each reusable glyph one geometry owner. Distinct product meanings may
  keep semantic wrappers, but those wrappers share the glyph instead of copying
  SVG paths. Cross-runtime consumers share transport-neutral geometry data and
  keep runtime-specific render adapters.
- Draw shared outline masters as filled `currentColor` paths through `IconGlyph`.
  Use the 16px master for compact controls and the 20px master for controls
  sized at 20px or above when the family has both. Semantic components preserve
  their intrinsic width and height, and consumer size classes can override them.
- Keep diagrams, data marks, favicons, brand artwork, and rendering fixtures at
  their owning boundary. Treat them as reviewed exceptions rather than forcing
  them into the app-icon API.
- Give visual roles an explicit semantic class or data attribute at their owning
  module. Do not style controls through localized accessibility copy such as
  `aria-label`, or through interaction mechanics such as `draggable`.
- Grow a text field with `[field-sizing:content]` and its min and max heights.
  Measuring `scrollHeight` in JavaScript resets the field on each render and
  repeats what the browser already does.
- Let shared primitives own ordinary radius, padding, focus treatment,
  collision behavior, motion, and overlay chrome. A feature should provide
  content and semantic variants, not a second visual system.
- Keep hidden action chrome keyboard-reachable only when its controls are
  revealed by hover, focus-within, open state, or another explicit accessible
  state. Visual opacity alone must not leave concealed controls in sequential
  focus order.
- Honor reduced motion at the shared motion boundary. Animate semantic presence,
  disclosure, and geometry continuity; avoid animation that creates a second
  state owner or delays authoritative text updates.
- Run an ambient loop that starts when its element mounts, such as flowing
  dashes, as a CSS animation rather than a Motion `animate`. Motion skips the
  first animation of every component beneath a child that an
  `AnimatePresence initial={false}` held at its first render, including
  components mounted there later, so such a loop never starts. A CSS loop also
  runs no script per frame.
- Do not animate a `blur()` filter's radius. Each new radius costs the GPU a
  fresh blur pass, and a few such frames in a row stall rendering for 100 ms or
  more while the main thread sits idle. Fade, scale or translate instead; they
  stay on the compositor.
- Treat rendered CSS and browser behavior as the evidence. Put reusable numeric
  or state rules in helpers with boundary tests, and preserve visual contracts
  through seeded real-app review or browser behavior tests rather than long
  class-string assertions.

### Theme token ownership

Typography follows the [Typography behavior](product-specs/typography-behavior.md)
contract. Components choose UI, content, or code family and the owning size
token. The shared typography preference projector supplies root and body at
startup and on changes; feature components must not reconstruct its scale or
consume host font variables. Computed-style tests cover the effective cascade
after preferences apply, not static fallbacks alone.

Renderer color and motion vocabulary has three layers. Choose the highest layer
that accurately describes the UI role:

1. Semantic roles are the component-facing contract for shared task and
   conversation UI. Use `text-info`, `text-danger`, `text-tertiary`,
   `text-secondary`, `border-default`, `bg-text/10`, and `bg-text-info` to
   express lifecycle status and hierarchy. Icons inherit the same role through
   `currentColor`.
2. Product compatibility aliases (`--color-token-*` and their Tailwind
   utilities) support established or feature-native surfaces. They are an
   adapter during surface-level migration, not the default vocabulary for new
   agent-task UI.
3. Host/editor variables (`--vscode-*`) are theme inputs. Components must not
   consume them directly; generated contracts and product adapters translate
   them into stable roles.

A role is a theme value in `theme-token-bridge.css`, which is what lets
`hover:`, `placeholder:` and `/50` work on its name. A plain CSS class answers
only its exact name, and Tailwind drops a class it cannot generate without a
word: the control keeps its inherited color or size and nothing fails. Two
checks in `vp run verify:class-utilities` cover both silent losses. Every
utility in the renderer must generate a style, and `cn` must know each theme
font size, since it takes an unknown `text-*` for a color and lets the next
color replace it.

Do not mix layers to express one role inside a component—for example, a failure
row must not combine a semantic error utility, a host variable, and a legacy
token for its icon and label. Migrate by coherent surface, validate light/dark
and lifecycle states in the seeded real app or focused browser tests, and leave
feature-native Database, Board, Canvas, and editor semantics alone unless the
roles are truly shared.

The build-time owner is `scripts/semantic-theme/`. Generated artifacts are
committed, deterministic inputs to the renderer build; ordinary builds do not
need the temporary extraction source. `vp run semantic-theme:verify` checks
artifact provenance, per-window/per-scheme transitive dependency closure,
cycles, collision ownership, required utilities, and migration ratchets. A
conditional declaration is not a global fallback, and a host variable is not a
provider outside the targets where the host actually supplies it. Product
foundation values such as radius scale remain product-owned. Never hand-edit a
generated theme artifact.

The resolved default palette is owned by
`src/renderer/lib/codex-theme-variant.ts`, which supplies the startup shell and
writes the runtime palette, with independent light and dark accents, into one
document stylesheet before React mounts and whenever appearance preferences
change. A role that differs by appearance is one `light-dark()` color, and each
`data-theme` scope sets its CSS color scheme, so a nested scope such as a
tooltip's dark content paints every alias in its own appearance, even an alias
declared only at the root. Write a product color that differs by appearance the
same way, as one `light-dark()` declaration rather than a root value with a
`.dark` override, which a nested scope would not see. Read a role through what it
paints, such as a probe's computed `color`, rather than its custom-property string.
That stylesheet sits in the `theme` cascade layer, so product CSS must not
redeclare a property the palette publishes; an unlayered alias would silently
replace the runtime value. Static palette fallbacks do not determine the
effective preset. Review computed styles with the runtime theme applied,
including shared legacy content aliases and conversation accent roles.
Browser product-surface tests use `src/renderer/test/renderer-theme.ts` to initialize
and reset this document state. Switch appearance through that fixture and compare
paint with the active semantic role; a local `.dark` class cannot replace the
runtime palette projection.

The semantic `--color-accent` is the active accent hue. The shared editor's
`bg-accent` utility uses its neutral interaction fill. Switch thumbs consume
`--switch-thumb-color` and `--switch-thumb-color-checked`. The Electron Page
frame uses `--app-shell-page-window-fill` for its backdrop, with a separate
docked sidebar overlay. Shared Dropdown, Context Menu and Popover surfaces
consume the translucent `--menu-background-color` role. A window that floats
over other apps, such as Mini, makes that role opaque: a backdrop blur cannot
reach behind its own window, so a translucent popup there would show the app
beneath it sharp. A popup that can open in such a window paints this role, not
a translucent fill of its own.

Shared activity primitives require an explicit semantic lifecycle status. The
primitive owns the status color for its icon and summary; feature call sites
translate their protocol/view state into `pending`, `running`, `completed`,
`skipped`, or `failed` instead of relying on a default. Validate foundation and
surface contracts with computed-style browser tests: source presence alone
cannot prove that a `var(...)` chain resolves after Tailwind and cascade.

For new or substantially redesigned surfaces, also follow the
[general design guidelines](../.agents/skills/general-design-guidelines/SKILL.md).

## Feature routing

Load the narrow contract only for the branch being changed:

| Feature branch                                                              | Read first                                                                         |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Workbench Scenes, sidebar, panels, tabs, navigation, and shell presentation | [Workbench shell](product-specs/workbench-shell.md) and the Scene ADRs             |
| Database Views, Page creation, Page Stage, and Properties                   | [Database, Pages, and Views](product-specs/database-pages-and-views-behavior.md)   |
| Canvas inline and Stage presentation                                        | [Canvas](product-specs/canvas-behavior.md)                                         |
| Chat lifecycle, workspaces, worktrees, forks, and runtime integrations      | [Codex workspace](product-specs/codex-workspace-behavior.md)                       |
| Renderer scope and persistence ownership                                    | [Renderer view-state ownership](product-specs/renderer-view-state-ownership.md)    |
| Codex transcript, requests, tools, composer, and turn/activity projection   | [Codex transcript behavior](product-specs/codex-thread-transcript-behavior.md)     |
| Codex owner/follower publication and recovery                               | [Owner/follower streaming](product-specs/codex-thread-owner-follower-streaming.md) |
| Thread Summary sections, rows, artifacts, Git actions, Browser, and PiP     | [Thread Summary panel](product-specs/thread-summary-panel-behavior.md)             |
| Automations sidebar, route, and editor                                      | [Automations](product-specs/automations-behavior.md)                               |
| Settings navigation, catalog, search, page composition, and deep links      | [Settings route](product-specs/settings-route-behavior.md)                         |
| Review and Git diff presentation                                            | [Review right panel](product-specs/review-right-panel-behavior.md)                 |
| Command palette ranking and execution                                       | [Command palette](product-specs/command-palette-behavior.md)                       |
| Board and cross-surface drag behavior                                       | [Board drag and drop](product-specs/board-drag-and-drop-behavior.md)               |
| Page editor interactions                                                    | The matching `nfm-*` document in [Product specifications](product-specs/index.md)  |

These documents own feature behavior. Keep this file limited to conventions
that remain useful when those features change.

## Seeded runs and frontend tests

Testing commands, runtime selection, and handoff gates are authoritative in
[AGENTS.md](../AGENTS.md) and [Development](development.md). Frontend work adds
evidence at the seam that owns the behavior:

- Follow [AGENTS.md](../AGENTS.md)'s seeded-first UI evidence boundary. Use or
  extend an authoritative scenario for integrated product states; reuse the
  existing test runtimes for isolated behavior and pressure evidence.
- Use an authoritative isolated scenario when the behavior depends on an integrated Project, Database projection, Page lifecycle, document authority, preload/Main transport, or Window Session.
  The same domain recipe should serve Core integration and Electron/UI consumers through runtime-specific adapters; keep DOM navigation and observation in the optional UI projection.
- Use `vp run dev --home <absolute-task-home> --seed <scenario-id>` for a persistent,
  mutable real-app environment with HMR. The catalog initializes a new home but
  does not constrain later manual edits. Deterministic UI facts and navigation
  belong in the scenario's dedicated Electron E2E spec.
  Scenario manifests map stable logical keys to canonical IDs, so UI tests must
  not find authority by title when an identity is available.
- Put component interactions, transient states, input boundaries, and
  accessibility contracts in focused renderer tests. Use Chromium for real
  layout, selection, pointer, observer, and computed-style contracts. Inject
  runtime boundaries into production components rather than maintaining a
  parallel presentation model.
- Keep large-data and pressure fixtures at their owning test or subsystem
  boundary, named for the behavior they exercise. Pair scale or convergence
  evidence with a smaller authoritative operation path. UI verification uses
  these existing mechanisms without a separate component gallery.
- Assert visible structure, accessibility, and behavior. Raw class checks,
  serialized markup, test IDs, and source inspection are fallback tools only
  when those representations are the real contract.
- Resolve Testing Library `findBy*` and `waitFor` queries before entering a
  manual async `act` interaction. Their async wrapper manages the React act
  environment; nesting it inside `act` can invalidate that boundary.
- `settleAsyncRender` from `test/dom.tsx` also lets lazy surfaces finish
  loading: it commits the triggering render, then waits for the imports its
  children started. A fixed sleep or waiting inside the triggering `act` does
  not establish that order.
- Keep pure renderer logic in ordinary `.test.ts` files so it runs in Node.
  Name non-TSX tests that require browser globals `.jsdom.test.ts`; ordinary
  `.test.tsx` remains the React/jsdom path, while pure TSX uses
  `.node.test.tsx` explicitly.
- Renderer DOM tests and their testkits import the owning
  `shared/block-documents/*` module directly. Importing its aggregate entry
  point pulls unrelated schemas and editors into every isolated test file.
- Keep `test/dom.tsx` independent of feature Providers. Use
  `test/app-maitai.tsx` for application atoms and `test/thread-maitai.tsx` only
  when thread/route owners are part of the behavior. Both create a fresh Store
  and dispose it on unmount; a generic DOM helper must not import the workbench
  scope graph on behalf of every component test.
- Renderer behavior tests make Motion timelines instant by default without
  impersonating a user's accessibility preference, so transition timers and
  exit trees do not distort settled-state assertions. Tests that own full-
  motion or reduced-motion contracts set that state explicitly through the
  shared adapter and restore it during cleanup.
- Parent composition tests may replace an independently covered heavy child
  surface with a type-checked adapter that preserves the child's semantic
  ports. Keep the child's own interaction and rendering behavior in its focused
  suite rather than paying for the full subtree in every parent case.

Before adding prose here, confirm that every affected feature branch needs the
same convention and that the nearest executable seam cannot carry it. That is
the completion condition for keeping this document compact.
