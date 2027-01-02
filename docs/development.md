# Development

This document keeps contributor setup and local validation details out of the public README.

## Setup

Install the [Vite+ CLI](https://viteplus.dev/guide/install) once, then install
dependencies from the repository root:

```bash
vp install --frozen-lockfile
```

Nodex pins Node `24.22.1` in `.node-version` and pnpm `12.15.0` in
`package.json`. The catalog in `pnpm-workspace.yaml` pins Vite+ for every workspace
package and for the launcher GitHub Actions installs. On a development machine,
`vp --version` shows both the global launcher and project toolchain. Use
`vp upgrade` to refresh the global launcher used by package-manager commands.

To upgrade the workspace toolchain, change the catalog's Vite+ pin and match its
published Vite Core alias, Vitest, and Playwright provider. Review the versioned
patches, regenerate `pnpm-lock.yaml`, then run
`vp run ci:vite-plus-workflow-contracts`. CI checks the launcher and workspace
against the catalog and verifies that Vite+ and the browser provider share the
workspace Vitest installation. On macOS, run `vp run codex:schemas:generate`
and include any generated schema changes when the toolchain moves. The Effect
Codex schema generator uses the workspace formatter.

Dependency updates must satisfy pnpm's minimum release age (24 hours by default).
Do not add release-age exclusions to resolve peer conflicts. Run `vp install`,
`vp exec pnpm peers check`, and `vp pm audit` after changing the dependency graph.

### Retained dependency and peer decisions

- Vendored BlockNote packages share one version; keep the code-block peer
  declaration aligned with its workspace Core dependency.
- Base UI `1.9.0` queued popup focus must respect an already focused open descendant
  in the same floating tree. A closing popup must also leave the keyboard in a field
  the person pressed, although its `finalFocus` is a function: `true` from one stands
  for the default, not for a target of its own. The runtime patch covers both module
  formats; retain the controlled-frame menu regression and "closing menus" in
  `renderer-focus-and-shortcuts.browser.test.tsx` when updating the package.
- Sonner keeps a hovered notification's countdown paused when another notification
  leaves. Its patch resets the stack when it empties. Verify hover and expiry in
  `toast.test.tsx` when updating Sonner.
- `@vitest/browser` retains WebSocket close codes and reasons in its
  existing debug log. The patch changes diagnostics only; remove it when upstream
  provides equivalent disconnect attribution.
- `@pierre/diffs` supplies `@pierre/theme@2.0.0`. Trees `1.0.0-beta.6` pins
  theming `1.0.0`, so its dependency is overridden to `1.0.2`, which supports
  Theme 2 and preserves the color normalization API used by Trees.
- Excalidraw `0.18.1` still pins Radix Tabs `1.0.2`. Override only that dependency
  to `1.2.1` for a React 19-compatible Tabs closure; its Root, List, Trigger, and
  Content API supports Excalidraw's diagram dialog.
- TanStack Query's lint plugin brings typescript-eslint, whose JavaScript compiler
  API requires TypeScript `<6.1`. `packages/query-lint-runtime` supplies the
  plugin's isolated TypeScript `5.9.3` runtime, as Core protocol generation does.
  Load the rules through `@nodex/query-lint-runtime` and keep the root TypeScript 7
  checker and editor runtime independent; revisit the pin when updating the plugin
  or typescript-eslint.
- `minimatch` 11 and modern `glob` 14 carry the matching and cancellation fixes.
  ASAR 3, directory comparison and Redocly retain their public APIs through direct
  named-export callsite patches. Glob 7 retains callback/synchronous traversal but
  consumes the matcher's documented `pattern` and `testUnchecked` API instead of
  RegExp internals. Keep the archive, traversal, filter and schema-header
  regressions in `scripts/dependency-glob-runtime.test.ts` when upgrading these
  packages or removing their patches.
- electron-builder `26.18` hands the DMG format straight to `dmgbuild`, but its
  configuration schema rejects `ULMO`. The patch adds that value to the schema
  and option type. It also exposes the embedded NSIS payload extraction hook
  used by the [Windows installer](release-windows.md#build-an-installer).
- OpenCode's client declares an exact Effect peer. The workspace deliberately
  shares one Effect version with its protocol and schema packages; only that
  client version accepts it through `peerDependencyRules.allowedVersions`.

### Runtime and build tooling

Rust `1.99.1` is pinned in `rust-toolchain.toml` and the Cargo workspace's
`rust-version`. Rustup supplies the matching formatter and Clippy; CI reads the
same toolchain file. `vp run core:build:dev` prepares native helpers and stages
Core, CLI, and Browser Profile Helper executables under
`.generated/rust-dev-runtime` on the supported shared-build path. `vp run dev`
uses that preparation automatically. `vp run core:binaries:prepare:dev` runs
only the Rust binary preparation and staging step.

Search WASM regeneration uses `vp run search-kernel:wasm:generate`. It requires
the `wasm32-unknown-unknown` Rust target and `wasm-bindgen-cli 0.2.129`, matching
the search kernel crate and generator pin. Commit the regenerated bindings, binary,
and integrity digest in `crates/nodex-search-kernel/generated` together with changes
to the WASM build inputs. CI, `vp run verify:static`, and `vp run check:changed --full` verify
the digest without a Rust or WASM toolchain. It covers the local Rust sources and
manifests, the kernel's Cargo lock dependency graph, the pinned toolchain and build
recipe, and the generated files. The inherited workspace release version is excluded
from the digest. The renderer loads the binary asynchronously
before mounting. Electron Main and the standalone Agent Runtime load their bundled
copy from disk on first use, including inside the Runtime's indexing worker.

Keep the root `yaml` development dependency aligned with Agent Runtime's version.
It supplies Vite's optional peer so workspace test helpers and the root runner
resolve one Vitest instance.

The renderer uses the React plugin's native JSX and Fast Refresh transforms.
React Compiler runs through `@rolldown/plugin-babel` with `babel-plugin-react-compiler` referenced directly,
with first-party source filtering and a separate development transform cache.
Resolve the asynchronous Babel plugin before returning configuration to Electron Vite.
Keep Babel's mutable native hook filter attached when wrapping its transform.

The install lifecycle prepares pinned Electron, then runs `electron-builder install-app-deps`, which compiles
`node-pty` for Electron. This is its only build: `allowBuilds` keeps the package's own install script off,
because pnpm may run it before `node-gyp` has its patch. Do not run `vp rebuild` for it: that can replace the
Electron-compatible binary with a host-Node binary. SQLite and collaborative
Document authority are native Rust code and do not use a Node addon.

Root `package.json#dependencies` lists packages that emitted Electron Main or
preload JavaScript loads through Node package resolution. Keep the rest in
`devDependencies`, including libraries bundled into Main, preload, and the
renderer. Prepared builds check the emitted JavaScript against this contract.

- `node-pty` loads an Electron-compatible native addon and a platform helper
  from its package. The install lifecycle compiles it for Electron.
- `@sentry/electron` stays external because bundling its Main entry fails in
  the production linker. Its separate bundler entry points pull in build-only
  tooling, which is filtered from the application archive. Source-map upload
  still runs from the full build installation.

Third-party notices cover both dependency classes, including libraries compiled
into application bundles. The standalone Agent Runtime has its own verified
dependency payload. Its SDK and PTY addon are staged separately from Main.

Optional dependencies are installed for the current operating system and CPU.
Prepare additional architectures explicitly in a dedicated checkout by setting
`supportedArchitectures` before installation; this installs optional packages,
not cross-compiled native addons.

### Windows 11

Use a toolchain native to the host, x64 or arm64. Install Git, the pinned
Node version, [Rustup](https://rustup.rs/), and the
[Vite+ CLI](https://viteplus.dev/guide/install). Install Visual Studio 2022
Build Tools with **Desktop development with C++**, the Windows SDK, the MSVC
tools for the host architecture, and their **Spectre-mitigated libraries**, a
separate optional component:
`Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre` on x64, or
`Microsoft.VisualStudio.Component.VC.Tools.ARM64` and
`Microsoft.VisualStudio.Component.VC.Runtimes.ARM64.Spectre` on arm64.
`vp install` runs `electron-builder install-app-deps`; rebuilding node-pty's
winpty/conpty projects fails with **MSB8040** when the Spectre libraries are
missing. On arm64, also put LLVM's `clang.exe` on PATH: Rust's `ring`
dependency requires Clang there.

For an existing Build Tools installation, run the VS 2022 bootstrapper from an
administrator PowerShell, adjusting `--installPath` if needed. On an arm64 host,
`--add` the arm64 component IDs instead:

```powershell
.\vs_BuildTools.exe modify --installPath "${env:ProgramFiles(x86)}\Microsoft Visual Studio\2022\BuildTools" --add Microsoft.VisualStudio.Component.VC.Runtimes.x86.x64.Spectre --passive --wait --norestart
```

These IDs come from the [VS 2022 release component catalog](https://aka.ms/vs/17/release/channel).
Install Python 3 for node-gyp. Use a Developer PowerShell with these tools on
PATH when a native dependency needs rebuilding. `node -p process.arch` and
`rustc -vV` must match the host: `x64` and `x86_64-pc-windows-msvc`, or
`arm64` and `aarch64-pc-windows-msvc`.

From the worktree root, in PowerShell:

```powershell
vp install --frozen-lockfile
vp run core:binaries:prepare:dev
vp run build
vp run dev --home "$env:USERPROFILE/repo/nodex/runs.local/windows-build"
vp run package:win
```

Adjust the development home to the primary checkout's `runs.local` directory.
It must be absolute and belong to this worktree. The installed Profile defaults
to `%USERPROFILE%\.nodex`; development continues to use the launcher's isolated
`<home>/.nodex`. `package:win` uses the host architecture. Use
`package:win:x64` or `package:win:arm64` to specify it explicitly.

Development HTTP, HMR and renderer port checks use loopback only; no Windows
Firewall network-access permission is needed. The pinned Vite+ patch skips its
wildcard availability probes for strict ports: the requested loopback bind itself
is the availability check. Keep `strictPort` enabled when upgrading Vite+.
Packaged Agent Runtime and OAuth HTTP listeners also bind `127.0.0.1`; Core,
app-tools and conversation peers use local named pipes on Windows. The template
picker uses stdio, with no network listener.

The install lifecycle prepares Electron and runs `electron-builder install-app-deps`
for the native architecture. This owns Electron's `node-pty` dependency. The
standalone Agent Runtime compiles the same patched `node-pty` sources for its
own pinned Node `24.24.0`. Both builds allow late shell exits during Node
environment cleanup. The standalone Node
executable and license are bound by `resources/agent-runtime/node-runtime.lock.json`.
A real load under that Node and a PE-header inspection verify the private addon.

Package scripts use typed entrypoints for target selection and environment
variables. Vite+ interprets task commands through a shell; POSIX substitutions,
inline assignments and parameter defaults are not portable to Windows. Internal
launches use the pinned Vite+ executable or its Node entrypoint directly, avoiding
`.cmd` shims and shell quoting. `scripts/desktop-build-target.ts` owns the supported
native targets and their runtime sets.

Windows builds stage Codex, Node, Core, CLI, official Agent Skills and legal
notices. Browser and Computer Use ship when the target has a published Desktop
Tools closure. The Python workspace runtime, Sparkle and macOS native bridges
are macOS resources. Windows Core and CLI filenames end in `.exe`.
`stage:codex-runtime:cached` is the host-neutral development prerequisite;
`stage:native-runtime:win` stages the complete Windows release runtime.
Every PE executable, DLL and addon is checked for the target CPU during staging
and again after packaging. See [Windows release packaging](release-windows.md)
for installer verification and the unsigned release boundary.

### Worktrees

Follow [Worktrees and local artifacts](../AGENTS.md#worktrees-and-local-artifacts).
For example, create a `board-drag` task worktree from any working directory:

```bash
git -C "$HOME/repo/nodex" worktree add -b codex/board-drag "$HOME/repo/nodex/.agents/worktrees/board-drag"
```

### Machine-local artifact cache

Pinned Browser, Agent, Sparkle, and workspace dependency archives automatically
use the Git primary checkout's `cache.local/`, including when invoked from a linked
worktree. No worktree symlink is needed. Source directories outside a Git checkout
use their own `cache.local/`. Materializers that accept `--cache` use it as that
runtime family's cache directory.

Archives are addressed by their locked SHA-256. Verified extracted third-party
trees are also cached by content identity and extraction recipe, so equal inputs
across worktrees download and extract once. Cross-process locks, verification,
and atomic publication protect both cache layers. Corrupt entries are rebuilt;
different pinned versions can coexist. Downloads, including Electron's, ride out
about two minutes of dropped connections and gateway or rate-limit answers
(429, 502, 503, 504); any other status and every verification failure stop at
once.

Electron retains its upstream machine-wide ZIP cache and shares verified extracted
distributions through the same immutable cache. Set `NODEX_BUILD_CACHE_DIR` to an
absolute directory to isolate all Nodex runtime and native build cache families;
an explicit materializer `--cache` still selects that family's directory directly.

Materialization creates independent outputs under each worktree's `.generated/`.
Files use copy-on-write clones where the filesystem supports them, with regular
copies as a fallback. Editing, signing, or deleting a worktree's runtime cannot
change the shared cache or another worktree's files. Writable Core and native bridge builds,
`node_modules`, Rust `target`, Profiles, and other source-derived outputs remain
isolated per worktree.

For the shared cache location and task slug, follow
[Worktrees and local artifacts](../AGENTS.md#worktrees-and-local-artifacts).
The `*.local` ignore rule excludes the cache from Git. It contains no credentials
and may be deleted at any time; future materialization verifies or downloads the
required archives and regenerates extracted entries. Keep Profiles, logs,
source-derived builds, and release artifacts in their designated directories.

Start the desktop app from the task's worktree with an absolute home in the
primary checkout. For example, a `board-drag` task can use:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/board-drag" --seed board/dense
```

`vp run dev` is the single manual real-app launcher. It starts the HMR app by
default and accepts options directly, without an intermediate `--`. Other
option examples use an absolute task home:

```bash
task_home="$HOME/repo/nodex/runs.local/perf"
vp run dev --home "$task_home"
vp run dev --home "$task_home" --build
vp run dev --home "$HOME/repo/nodex/runs.local/perf-ephemeral" --delete
vp run dev --home "$task_home" --auth-json /path/to/auth.json
vp run dev --home "$task_home" --agent-config-toml /path/to/config.toml
vp run dev --home "$task_home" --claude-config-dir ~/.claude-nodex-dev
vp run dev --home "$task_home" --remote-debugging-port 9229
vp run dev --home "$task_home" --cdp 9229
vp run dev --home "$task_home" --enable runtime-metrics
vp run dev --home "$task_home" --enable database-page-reorder-menu
vp run dev --home "$task_home" --enable agentation
vp run dev --home "$task_home" --enable query-devtools
```

The production build checks its authored inputs before and after bundling.
TypeScript's generated `.tsbuildinfo` files are excluded from the input
fingerprint, so a concurrent typecheck can update them safely.

Development homes, including seeds and Profile snapshots, leave the user's
browser registration alone by default. To test Chrome control against your own
browser, launch with `vp run dev --home <absolute-task-home> --register-browser-host`.
A browser whose registration already points to a host with the trusted signature
keeps that registration, and the instance connects through it; other browsers get a
temporary registration. Browser Settings identifies the development registration.
Quit the development instance to give the registration back to the previous owner.
Only one development instance at a time can register against your own browser. If a development
Profile is deleted after an abrupt exit, the installed app repairs a dangling
registration at startup. Electron scenarios neither register with your browsers
nor connect to them, so what you have open can't change a test. The opt-in probe
`vp run desktop-tools:probe:chrome:disposable` exercises control of a real browser
in a disposable browser profile.

On Apple Silicon, launch with `vp run dev --home <absolute-task-home> --app-components`
to download Desktop Tools into the development Profile. This sets
`NODEX_DEV_APP_COMPONENTS=1`. Electron tests use `NODEX_TEST_APP_COMPONENTS=1`.
Both modes use the pinned archive and the same install and verification flow as
the packaged app, alongside the staged Codex app-server and standalone Node.

Set `NODEX_DEV_CODEX_ABSENT=1` for a development launch or `NODEX_TEST_CODEX_ABSENT=1`
for an Electron test to start with Codex unavailable while leaving the staged package intact.
In an isolated Electron test Profile, write `run/activate-codex` to request verification
and activation in that process. Packaged apps ignore both switches and the test trigger.

Unpackaged Desktop startup fails when `NODEX_HOME` is absent. Do not invoke the
underlying Electron or electron-vite entrypoints directly; the launcher owns
Profile isolation and supplies the required environment.

Set `NODEX_CHANGELOG_FEED_URL` to test What's new against a different endpoint in
an unpackaged Desktop process. The URL must use HTTPS or loopback HTTP and must
omit credentials. Packaged builds use `https://nodex.jyu.app/changelog.json`.

The launcher's no-argument default remains `<worktree>/runs.local/default`, and
relative `--home` paths resolve from the worktree root. Agent launches pass an
absolute `--home`, using the shared-directory convention for new environments
and the current path to reopen an existing one. Executables and source-derived
outputs still come from the task's worktree. Each environment has this layout:

```text
<home>/
├── dev-home.json
├── .nodex/                 # NODEX_HOME
│   └── agent/              # CODEX_HOME
├── workspace/              # NODEX_PROJECTS_DIR
└── artifacts/
```

Projects created without a folder and chats started without a Project get their
folders in `workspace/`, never in your own `~/Documents/Nodex`. An isolated run
that names no `NODEX_PROJECTS_DIR` keeps them in `<NODEX_HOME>/workspace`.

The manifest records a canonical environment UUID and the creating worktree's
real path. The launcher rejects a directory without that ownership manifest,
another worktree's environment, a symlinked root, a concurrent launcher lease,
or a Core socket path that exceeds the macOS Unix-domain socket budget. Central
storage does not permit writable Profile reuse across worktrees. Use a short
slug and a distinct home suffix for an independent instance or Profile snapshot.

Main logs to `<home>/.nodex/logs/backend-*.log`, and warnings also print in the
`vp run dev` terminal. A failed Inbox suggestion logs `Inbox suggestion failed`
with its `requestId`, `elapsedMs`, and the runtime's own `reason` (for example a
timeout or an unreadable answer); the `Inbox suggestion requested` line with the
same `requestId` names the model and input size. Captured text never enters
these lines, including anything a failing CLI echoed of it.

Instance diagnostics and debug exports belong in that home's `artifacts/`.
Review recordings, screenshots, and verification reports use the primary
checkout's review-artifact directory defined in `AGENTS.md`. These local
directories remain uncommitted. Automatic scenario tests continue to create and
clean up their own fresh temporary Profiles through the test harness. Each also
gets an empty Claude config directory, so no test sees your Claude login,
sessions or settings, and a downloads folder of its own, so no file from a test
page lands among yours.

`--auth-json` atomically installs only the named authentication file with mode
`0600`. `--agent-config-toml` passes the named file through the portable agent
config sanitizer and also installs it with mode `0600`. Omitted flags preserve
the environment's existing files.

Without further setup, the environment's default Claude Code instance uses your
existing Claude login and `~/.claude`, so its sessions, skills and settings are
shared with your own Claude Code. To keep them apart, sign in once to a dedicated
Claude config directory and pass it to each environment:

```bash
CLAUDE_CONFIG_DIR=~/.claude-nodex-dev claude auth login
vp run dev --home "$task_home" --claude-config-dir ~/.claude-nodex-dev
```

`--claude-config-dir` records only that directory as the default Claude
instance's config directory, enables the instance and keeps any other Claude
instances. Claude keeps the login itself (in the macOS keychain), so no
credential is copied; the app sets `CLAUDE_CONFIG_DIR` and never `HOME`, which
would hide that keychain login. The setting persists in the environment until
changed in Settings or by another `--claude-config-dir`.

`--enable` is repeatable and applies a Nodex feature only to the current
invocation. Unknown slugs fail and list the catalog. Agentation and TanStack
Query Devtools are hidden by default and loaded only when `--enable agentation`
or `--enable query-devtools` is passed, respectively. Enable both with
`vp run dev --home "$task_home" --enable agentation --enable query-devtools`. These overlays are
development-only and remain absent from built production renderers. Currently
`runtime-metrics` enables structured development runtime metrics, including numeric peer socket
frame, decode, pressure and pending-write snapshots for client and router connections.
Thread navigation timing is owned by the ordinary Codex Thread surface. It measures navigation
and render waits until ready content has painted, including an empty Thread or readable history
that appears before execution attachment finishes. Hidden windows resume paint measurement when
visible; Side Chat and provider override surfaces do not claim this measurement. It reports through
usage analytics and omits Thread identifiers.
With `runtime-metrics`, Runtime conversations also count their work at every process boundary,
keyed by one opaque work id per navigation, or per stream batch on that navigation's observation:
Main → Core reads, Main → Runtime requests, Runtime → Main replies and observation frames with
their exact JSON-line bytes (by method, event type and item type, or item patch), Main → window
deliveries per
subscription with an approximate payload size, and each window's own requests, snapshot installs,
applied events, notified transcript leaves and React commits. Tallies hold counts, bytes and rows,
never text, titles or identities. Main logs one `agent-runtime.work` metric per work after a
second of quiet; each window adds a `nodex.runtime.work` Performance mark. A Runtime conversation
navigation is measured from the click or key press that selected it, or from its route dispatch
when no input is being handled, through its control or snapshot read, projection install and
first committed content to paint, with a `cold`, `warm` or `cache` cohort and the outcome
`content_visible`, `empty_visible`, `navigation_away`, `superseded`, `reentered`,
`snapshot_failed` or `app_disposed`. It is recorded as one `nodex.runtime.navigation` Performance
measure carrying the window's work for it, without trace sampling, and reports no usage analytics.
See [Runtime conversation work](#runtime-conversation-work) for the corpora and gates built on it.
`runtime-metrics` also logs one `runtime.health` metric a minute: how late Main's timers ran
(p50, p90, p99, max and mean delay beyond the timer's resolution), Main's heap, CPU over the
minute and resident memory for `main`, `renderer`, `gpu`, `utility`, `core`, `agent-runtime` and
`work` (everything else Main and the Runtime start), Core's request, admission, read-connection wait and hold, writer-queue and
transaction activity during the minute, and restarts of Core, the Runtime and Electron helpers.
A Runtime stream burst (about 512 KiB or 200 frames within a second, at most once a minute) adds
a `trigger: "burst"` reading over the following second. Each visible window reports one
`renderer.frames` metric a minute with its long animation frames: count, total duration and
blocking time, and the longest frame's style and layout time and longest script by invoker, file
and function. Compare builds by their medians across the same scenario; nothing here records
content.
`database-page-reorder-menu` shows the position-only `Reorder` submenu in a
Database Page context menu; it does not gate `Move to`, drag ordering, keyboard
ordering, or bulk ordering. These features default off. Agent/app-server
features remain owned by `config.toml`. The launcher rejects the
names of retired gates.

`--build` builds optimized release Core, CLI, and Browser Profile Helper binaries plus the
Electron application before launching without HMR. The launcher uses those
release artifacts throughout the application runtime and uses the release Core
during seed initialization. Without it, the launcher prepares
development-profile native binaries and generated resources, then starts
electron-vite with HMR.

Both modes default to port `0`, which lets the operating system assign a
loopback DevTools port to each instance. After Electron prints
`DevTools listening on ws://127.0.0.1:…`, read the port from the first line of
`$task_home/.nodex/electron-session-data/DevToolsActivePort` and verify the endpoint
at `http://127.0.0.1:<port>/json/version`.

Use `--remote-debugging-port <port>` or its `--cdp <port>` alias with a port
from `1` through `65535` for a fixed endpoint. An explicit `0` also requests
an assigned port. The command-line option takes precedence over
`NODEX_REMOTE_DEBUGGING_PORT`, which accepts the same values.

`vp run dev` and `vp run test:e2e` can launch the desktop app directly from an Agent
terminal. Both launchers remove the inherited `ELECTRON_RUN_AS_NODE` setting from
their Electron app environment.

On both platforms, development preparation and `vp run build` stage
standalone Node with `stage:codex-runtime:cached`. Main verifies
`.generated/node-runtime/<platform>-<arch>` before Agent execution. The
macOS stage extracts the locked arm64 executable from the official Node
archive in the shared immutable cache. Windows stages the locked native
`node.exe` directly. Use `vp exec tsx scripts/desktop-build.ts stage-node`
to verify and stage just Node. Release packages copy the host target's
standalone runtime into Resources.

Unpackaged macOS launches and development probes use the verified Desktop
Tools closure in `.generated/codex-runtime/agent-runtime/browser-runtime`.
The macOS distribution gate instead pairs a temporary Profile Component
installation with the extracted app's Codex app-server. This checks the
same locked archive a person installs through Settings.

On macOS, every disposable Electron launch passes `-ApplePersistenceIgnoreState YES`:
both isolated development modes, the Electron E2E harness, and Electron integration
fixtures share one definition in `scripts/isolated-run/electron-arguments.ts`. This
process-only AppKit setting prevents an OS crash-restoration prompt, which follows any
killed instance of the same bundle, from blocking startup before Electron is ready. Nodex still restores its own
windows and sessions; installed application launches and global preferences are
unchanged. See Apple's [restorable-state debugging documentation](https://developer.apple.com/library/archive/releasenotes/AppKit/RN-AppKitOlderNotes/index.html).

Installation, development, builds, and Electron test preparation run the repository's
`electron:prepare` owner before a consumer can trigger Electron's lazy installer.
It verifies the exact package-pinned distribution and creates an independent local
`dist` from a shared extraction. Transient connection, DNS and transfer failures
receive up to three download attempts, with one- and two-second backoffs.
Checksum, TLS certificate, HTTP response and archive failures stop immediately; retries never
bypass verification or publish incomplete distributions.
For a standalone repair after `Error: Electron uninstall`,
run `vp run electron:prepare` from the worktree root. The upstream
`vp exec install-electron` remains an explicit bypass; normal preparation restores
the package-pinned host distribution. See
[Electron's binary download documentation](https://www.electronjs.org/docs/latest/tutorial/installation#binary-download-step).

Sandboxed preloads bundle their dependencies and use Web APIs for bytes, URLs,
and scheduling. Electron 45 provides only Electron modules through their
`require`; Node module shims, `Buffer`, and immediate-timer globals are unavailable.

The in-process native bridges reuse verified worktree-local outputs when their
source, build scripts, dependency lock, Electron/Node versions, architecture,
selected compiler/SDK, and build environment match. Each reuse checks the binary's
file type, executable mode, SHA-256, and architecture. Missing or damaged outputs
rebuild in a temporary directory before publication; custom compiler, header, or Gyp
overrides bypass reuse. These source-derived outputs stay under `.generated`.

Ordinary macOS arm64 development also shares an immutable Core, CLI, and Browser
Profile Helper bundle when all source inputs and the supported toolchain/build
context match. The key includes embedded non-Rust assets. Each worktree receives
independent executables and adjacent standalone dSYM bundles under
`.generated/rust-dev-runtime`; the launcher uses those paths consistently for
the application and seed operations. Writable Cargo targets remain local.
Full-debug or customized compiler contexts use Cargo's own local outputs.
Native tests, release builds, and WASM retain their Cargo preparation paths.
Source and toolchain changes create distinct shared bundles; entries persist
until explicitly removed.

`vp run cache:report` reads metadata for the current worktree's build directories
and known shared caches. Add `--all-worktrees` to include every registered checkout,
or `--json` for structured output. It excludes Profile directories and symlink
targets, reports incomplete reads, and never deletes files. Allocated-byte totals
deduplicate hard links within each directory; filesystem clones can still share
blocks across entries, so the report is not a reclaimable-space estimate.

The production build remains fail-closed. It hashes the Electron input closure,
build context, generated resources, and exact `out/` inventory. Codex keeps its
development layout at `.generated/codex-runtime/agent-runtime`. The prepared
macOS build records the Codex release lock SHA-256 for package provenance.
Packaging and installation verify the prepared build through the same module;
prepared-build reuse is not a manual launcher option.

Desktop process isolation is keyed by `.nodex`. Different homes get independent
Electron storage, process locks, Core sockets and capabilities, databases,
assets, backups, and logs. The launcher holds an exclusive environment lease,
keeps the application under a dedicated process group, and gracefully stops the
authenticated Core generation before releasing the lease. Interrupts use
bounded process-group termination; the detached Core is selected by identity,
not killed by a broad signal.

`--delete` removes the whole environment only after the process group exits,
the exact Core generation stops, the lease is released, and runtime evidence is
absent. Unsafe cleanup preserves the environment and exits nonzero.

### Seeded development environments

A new home without `--seed` starts empty and opens on [setup](product-specs/first-run-behavior.md),
which is how to review it. Electron scenarios start on New Chat in one ordinary Project unless they pass
`emptyProfile: true`, and their fake Codex is signed in unless they set
`NODEX_FAKE_CODEX_SIGNED_OUT=1`. That Project, a scenario's Project, and a convergence Project
created by `createConvergenceProject` show their Database as a Board, the layout most specs drive;
a Project created any other way opens on a List, so specs about the default List create their own.

Authoritative scenario recipes create current-schema product data through public
Core operations. `--seed <id>` applies a recipe only while initializing a new
environment and before Electron starts. `board/dense` creates a Project whose
Board has five populated workflow columns, ten Pages, and structured Block content,
with a List View beside it:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/board-dense" --seed board/dense
```

The manifest records the seed id and revision. Reopening the same home with the
same seed is a no-op and prints its provenance. A different seed, or a seed for
a home already initialized without one, fails. Later manual edits belong to the
environment and are not reset or compared with the original recipe.

Every development seed materializes an independent Git repository under
`<home>/workspace/<seed-slug>` before creating Projects or Automations.
Their source folders and working directories point there, never at the Nodex
checkout or another live repository. Each repository owns its `.git`, starts on
`main` with committed fixture content, and has no remotes. This Git boundary also
holds when the development home is nested inside a checkout: Git cannot discover
the developer's branch above the source folder. Agents can edit and commit in
the disposable repository freely; deleting the home removes it too.

Both `landing/*` seeds use `<home>/workspace/tinyboard`, copied from the committed
Tinyboard fixture with a working task list and its source tree. Other seeds get a
small repository named after the seed id, with `/` replaced by `-`. Projects in
one recipe share that repository. A recipe that runs Agents across Projects gives
each Project its own source directory inside it. Reopening preserves manual edits.
Seeded homes created before source
isolation, or whose source repository was removed or redirected, are refused;
create a fresh home instead.

Scenario recipes accept a source folder from their harness. Tests may explicitly
provide an isolated temporary repository (or a non-Git directory when that is the
contract under test); they must never supply a developer checkout. Development
seeding derives the source from the home and does not accept a source override.

A home keeps the Store it was created with. A branch may still be changing its own
unreleased Store revision, so a home created by an earlier build of the branch can
hold a Store this build cannot open. Before launching, the launcher asks
`nodex profile check` and refuses such a home with Core's reason, typically a
`physical schema fingerprint` mismatch, instead of opening a window that cannot
finish opening. Reopening it with the same seed does not repair it. Start a new
home with the seed. `--delete` removes the old home at once without launching it;
for a compatible home, the launcher deletes it after you quit the app.

`document-recovery-review` opens on three unsaved-edit drafts Core analyses like any
other: one it can merge, one it refuses, and one that adds nothing readable.

`landing/showcase` supplies three Tinyboard Pages with an unfinished brief.
`landing/shared-pages` supplies the complete brief, an empty Implementation notes
section, and one linked Chat without a Thread or fabricated transcript. Use a fresh
home for each take, and `--build` for optimized Core and renderer execution:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/shared-pages-take-01" --seed landing/shared-pages --build
```

The fixture leaves the brief's ‘Hide completed’ feature unimplemented and claims
no verification results. Perform real implementation and verification before asking
an Agent to document them. Built renderers do not imply that every unfinished product
control is hidden; inspect the intended composition before recording.

The catalog is shared by Core integration and Electron E2E tests. Deterministic
UI behavior belongs in a dedicated Playwright spec such as
`tests/e2e/page-search-reveal.spec.ts`; `vp run dev --seed ...` never starts
Playwright, focuses a Page, or performs assertions.

`library-import` seeds a personal Library with field notes and a completed Evernote import.
`<home>/scenario-manifest.json` records the absolute paths of the Obsidian vault, Notion `.zip` export and
Evernote `.enex` notebook under `<home>/workspace/library-import/import-sources/`.
The seed uses `zip` on macOS and Linux and `tar.exe` on Windows to create the Notion archive.

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/library-import" --seed library-import
```

`library/locations` seeds where content lives: Projects Atlas and Beacon each hold a card titled
Launch plan, Atlas's card holds a nested Page, and a Space Page hosts Research DB with one row. An
Atlas chat without a Thread lets those Pages open beside a Project chat.

`sidebar/chat-status` creates waiting, running, unread, and quiet chats in
Status Project, two Projects for comparing collapsed status priority, and a
Review Section with waiting and unread chats. Status Project also holds a chat
with a reminder an hour away and one whose reminder is already due, which the
Desktop host delivers as unread at startup; both sit behind Show more. Expand Status Project and leave
Collapsed Waiting and Collapsed Unread collapsed for review; Project disclosure
state is local to the renderer and is not seeded. Unread examples use threadless
Sessions so they remain unread without Agent authentication. No Agent is started:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/chat-status" --seed sidebar/chat-status
```

`sidebar/attention` seeds chats across Nodex, Core, Web, and the Library,
including snoozes that return in two hours, tomorrow morning, in four days and
in three weeks, one that waits to be woken, a woken chat, and a Release Section that By project shows. Core has a question and an intake message, and Web has a Page ready for
review. Turn on `Attention view` (`⌥⌘U`) to see the lanes, then expand
Snoozed and Settled to see their chats.

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/chat-lifecycle-attention" --seed sidebar/attention
```

`sidebar/pagination` lists Paged Project first among twelve Projects, with 23
threadless chats from Chat 01 down. Expand it to reveal its chats five rows at a
time with Show more and fold them back to the first page with Show less; the
Projects list pages the other Projects the same way:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/sidebar-pagination" --seed sidebar/pagination
```

`sidebar/settled-history` settles 64 chats across Nodex, Core, Web, and the
Library, one at a time so each has its own place, and leaves two open. That is
more than one window of Core's chat list and more than the Settled shelf
reveals: expand Settled and press Show more until it offers View all 64, then
scroll the Settled page to its end, search it, or show one Project:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/settled-history" --seed sidebar/settled-history
```

`window/titles` creates the Atlas and Beacon Projects, a threadless chat in each,
and the Q4 roadmap Page in Space, for reviewing native window titles across
several windows. `tests/e2e/window-titles.spec.ts` consumes it:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/window-titles" --seed window/titles
```

`automations/ask-in-inbox` creates five clock Automations, a Dependency policy runbook,
and Inbox messages for waiting, skipped, and failed runs. The dependency Automation has
fallen due three times while waiting; a projectless reading list waits in the
Library Inbox. A security task runs automatically and has no firing. Seeding
never starts an Agent:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/automations-ask-in-inbox" --seed automations/ask-in-inbox
```

`nodex-coordination` shows Page Turns, including a chat that needs a reply, an
Inbox answer, a three-card plan, and a request Nodex started. The handled request
links to its routing decision in Activity. The Nodex Project includes a queued chat
on its own checkout, a paused card, a card with an open pull request, and plan
steps waiting for Prerequisites. Seeded checkouts and pull requests are Core
records. The Project Inbox also shows a Page that is ready to start.

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/work-router-scenario" --seed nodex-coordination
```

The recipe uses public Core operations. Page starts admit managed work, and Agent
commands record reports under their persisted execution identities. Inbox advice
and answers use request-bound decision runs. The recipe settles launches and
records execution evidence without calling a live Agent. Native chat status uses
the same seed adapter as `sidebar/chat-status`. The bootstrap Project is archived,
leaving one active Project.

`tests/e2e/nodex-coordination.spec.ts` exercises the Inbox, Activity, Board, Page
Agent row and reply composer in light theme. Screenshots go to Playwright's
output by default.

`inbox/suggestion-spend` seeds the Library Inbox with a current New chat suggestion,
an outdated suggestion after a Page edit, a message with no advice requested, a
suggestion grouping two related messages, a suggestion that failed, and a message
that opens with a Library image before its text. It uses Core operations without starting
an Agent: `vp run dev --home "$HOME/repo/nodex/runs.local/inbox-suggestion-spend" --seed inbox/suggestion-spend`.

`inbox/follow-ups` seeds Follow-ups with two batches that several chats' messages share, one
message that is fixed already, one that repeats another and some in no batch. Its Inbox holds one
message of the person's own and the results of a chat that finished a batch: three Pages ready
for review and one that is blocked.
`tests/e2e` does not drive it; use it to review the view, the results card and dragging:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/inbox-follow-ups" --seed inbox/follow-ups
```

`agents/fleet` starts a live fleet for [Aerial view](product-specs/aerial-view-behavior.md).
Use a fresh development home.

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/aerial-fleet-seed" --seed agents/fleet
```

Open **Aerial view** from the Library Inbox to see all three Projects and a chat
without a Project. The launcher connects to the verified development window over
Playwright and starts the seeded chats through the Session launch command.
Scripted Claude Code and Codex peers run locally without credentials or model calls.
The checkout audit has 25 subagents, the release chat runs two workflows in the
background, and the reconnect investigation delegates two levels deep. The webhook
investigation starts two more chats with automatic work limited to one at a time,
so the second waits in the queue. Four completed chats appear in Recent. Several chats and
subagents keep to-do lists, narrate after their opening, think under a named heading or leave
a command running, so selecting them shows each state of the selection's command bar.

The peers leave live work open for inspection. Stop work in Nodex or quit the
instance. Reopening keeps the history and does not start the fleet again.
Repeat the command with a new home such as `"$HOME/repo/nodex/runs.local/aerial-fleet-seed-02"`
to start another fleet.

`agent/cross-provider-delegation` creates the fictional `lumen-web` Project with
two empty chats and credential-free Claude Code, Codex, and OpenCode peers:

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/cross-harness" --seed agent/cross-provider-delegation
```

Expand `lumen-web`, open **Passkey sign-in** (Claude Opus 5.5, High), and send
“Build passkey sign-in for Lumen.” Any first prompt starts the same script.
Claude delegates WebAuthn routes to GPT-6.1 Sol / Extra High, a credentials
migration and sign-in tests to GPT-6.1 Sol / High, and passkey documentation to
OpenCode's GLM-5.3-Flash Free. Open a running child from Subagents, then return
to the parent to watch its reports arrive. Children settle about 6 seconds
(migration), 8 seconds (tests fail), 12 seconds (routes), and 20 seconds (docs)
after their native Runs start. When the migration report arrives, Claude asks
the same subagent for a standalone down migration. That follow-up settles
about 5 seconds after its Run starts. **Release notes** receives a message sent
by the Claude chat. These native peers exercise production delegation, delivery,
and projection with illustrative workspace edits. The seed runs without model
calls or credentials.

The seed receipt in `dev-home.json` opts this home into scripted execution.
The launcher for scripted seeds sets `NODEX_DEV_AGENT_RUNTIME_PROJECT_ROOT`
and `NODEX_DEV_AGENT_RUNTIME_NODE_EXECUTABLE`; Main admits them only when
unpackaged. Ordinary homes and packaged applications retain verified runtimes.
The peers and their isolated configuration live in `<home>/scripted-agent-runtime`.
Reopening preserves both the chat history and the script's state. Use a fresh
home for a new take. `scenario-manifest.json` in that directory exposes
`entityIdsByKey.parentSession` and `releaseNotesSession`; the first prompt
adds `parentThread` from the public Session read. Initial chat settings use
the same persisted Composer choice store as the app, without creating a
Thread or transcript during seeding.

The scripted Agent peers in `scripts/scenarios/runtime/` stand in for provider
executables in seeds and Electron specs. Install one with
`installScriptedAgentPeer`, or pass its module to
`prepareScenarioCodexAppServerRuntimeSync` for a Codex runtime. Either way the
peer runs where it lives and reports the release named in
`scripted-agent-versions.mjs`. Claude Code's follows the model manifest's
compatibility policy and current models, so raising the floor moves the peers
with it, and `scripted-claude-code.mjs` holds what that release does that the
Agent SDK and Nodex rely on, such as confirming the launch fields it read from
initialize. `scripted-agent-peers.test.ts` rates every peer with Nodex's own
compatibility policy and runs the Claude peers through the Agent SDK Nodex
ships, so a raised floor or a stricter SDK fails there, not as a manual spec
that stops at an empty model picker or a prompt that never arrives.

`tests/e2e/agent-cross-provider-delegation.spec.ts` consumes this same seed
with `runtimeClock: "manual"`. Files under `scripted-agent-runtime/gates/`
(`webauthn`, `credentials`, `credentials-down`, `tests`, `docs`) release the
corresponding native Runs, so assertions do not depend on those development delays:

```bash
vp run test:e2e tests/e2e/agent-cross-provider-delegation.spec.ts
```

`agent/claude-workflow-run` creates the fictional `lumen-web` Project with two
Claude Code chats. Both start on Claude Opus 5.5 with High effort and run
without credentials or model calls. Launch them in a fresh development home.

```bash
vp run dev --home "$HOME/repo/nodex/runs.local/workflow-run-seed" --seed agent/claude-workflow-run
```

Expand `lumen-web` and send any first message in **Release readiness**. Open
**Release readiness audit** from its transcript row to see all four phases.
Over about 82 seconds, Survey maps the release, Verify runs seven checks with
one retry and one media-check failure, Fix updates the checklist and handoff,
and Report gives the staging verdict. Open any member to read its conversation,
then go back to the run. Use **Stop** in the run header to end it where it is.
For a settled run in about five seconds, send any first message in **Docs refresh**.
Reopen the home to review the resulting chat history, or start a new home to
repeat either run.

The focused Electron spec advances its manual clock through gates under
`scripted-agent-runtime/gates/`.

```bash
vp run test:e2e tests/e2e/agent-claude-workflow-run.spec.ts
```

`page/file-provenance` creates `lumen-web` with two Pages. Dashboard cold start has
a linked Codex chat whose Agent attached `profile/report.html`,
`profile/flamegraph.png` and `profile/trace.json` through a credential Core issued
for that chat. Settings dark mode mixes a brief you attached, a mockup attached by a
Claude chat's Agent, and an image used only in its body. No Agent is started:
`vp run dev --home "$HOME/repo/nodex/runs.local/page-file-provenance" --seed page/file-provenance`.

### Real Profile snapshots

Some defects and performance cliffs only appear with real document shapes,
long histories, managed assets, or a production-sized Store. For that evidence,
clone a published backup and the current conversations into a dedicated
environment in the primary checkout's shared run directory:

```bash
nodex backup create --label "before local validation"
vp run dev --home "$HOME/repo/nodex/runs.local/real-profile" --from-profile ~/.nodex
```

`--from-profile` never starts Core against the source Profile and never copies a
live SQLite/WAL pair. The native Core validates the latest assets-inclusive
published backup, copies its database and managed assets into a private sibling
staging directory, preserves the imported Store epoch, remints instance
secrets, verifies the database and deterministic asset-tree digests recorded
after backup integrity validation, performs clone-specific semantic checks, and
only then publishes `<home>/.nodex` atomically. Same-volume macOS copies prefer
APFS copy-on-write. Preserving the imported lineage and reusing published
integrity evidence avoid replaying LocalCommit history or rescanning every
SQLite page during provisioning. Existing dangling asset references are
preserved as part of the real production state and reported by count instead of
being silently repaired or replaced with synthetic files. A diagnostic clone also
preserves unattached Documents and their source bytes so ownership defects can be
reproduced locally. Cloning does not certify those Documents for restore or grant
them editing authority; restore and normal reads retain their strict validation.
Select a specific backup with `--backup <backup-id>` when reproducibility matters.
An exact supported predecessor retains its Store revision through provisioning
and upgrades on first open. Create a fresh backup when existing backups lack
recorded integrity evidence or Store identity.

When the source has an execution store, provisioning also copies its current
conversations from one consistent online read snapshot, plus their attachments and
execution identity. The source Nodex may be open and its Agents busy; nothing is paused,
locked or notified, and no Agent home is read. On first open the clone's Agent Runtime
moves Profile-managed paths to the new home, detaches every native Agent conversation, and
lets Main reconcile Sessions with the copied conversations. Transcripts read normally; the
next message in a copied chat starts a fresh native conversation in the clone's own Agent
directory and receives the earlier history through a context handoff. The clone
never continues or writes the source's native conversations.

Before Core accepts work on first open, it pauses copied heartbeats, clock and
GitHub Automations, disables GitHub Sources and automatic Inbox starts, and
pauses Agent-assigned Page work. It cancels copied Automation decisions and
retries, pending Inbox routing and dispatch, Automation assessments, Page work
launches, and incoming and outgoing GitHub deliveries. Copied chats become
unmanaged. The clone also clears reminder deliveries and phone
notification registrations, and retires unfinished checkout preparation and
cleanup. Calendar recurrences remain on the calendar. Resume standing work in
the clone or review and submit a fresh dispatch when you want it to run.
The Runtime cancels copied running and queued replies before admitting new ones.
Core retains copied native Codex follow-ups as paused messages.

The receipt dates the selected Store backup and the conversation copy separately.
`--backup` selects the Store version; it does not rewind conversations to that
backup's timestamp. Historical workspace/file paths are preserved, so external
repositories and files remain external dependencies.
This command is development provisioning, not a historical full-Profile restore.

The environment uses its own `${NODEX_HOME}/agent` directory. Add `--auth-json`,
`--agent-config-toml` or `--claude-config-dir` explicitly only when validation
requires Agent authentication or configuration.
Remote observability is disabled for a `--from-profile` launch so user content
remains local by default.

Add `--app <Nodex.app>` to open any development home, snapshot or not, with a packaged macOS app
instead of building this checkout. The package runs its own binaries with updates, browser
registration and the move to Applications left out, which makes it the closest local check of
what will be installed. Starting the package directly stops at the prompt to move it.

The snapshot is a detached local fork, not a branch that can be merged back.
Its Store epoch and historical coordinates intentionally match the imported
backup; new local history may diverge at the same coordinates and must never be
replayed, synchronized, or exported into the source Profile.

`dev-home.json` and `.nodex/profile-snapshot.json` record immutable backup and
Store provenance plus execution capture evidence. Reopen the environment with the same
command or omit `--from-profile`; later edits are preserved. Use another `--home`, or
delete the old environment after a clean stop, to test a newer backup. Environments
created by an earlier provisioning format must be recreated; launching them fails with a
recovery instruction.

The composed clone regression uses a fresh authoritative Core scenario and keeps writing
the source execution store while it clones:

```bash
vp run test:core-client src/main/core-client/profile-clone.node.test.ts
```

Profile snapshots are local exploratory and production-shape evidence. They
must not run in CI, be committed, or produce uploaded screenshots, traces,
databases, assets, or logs containing user content. Convert any durable finding
into the smallest deterministic scenario or focused regression test that proves
the behavior without private data.

Build the app:

```bash
vp run build
```

Production JavaScript builds minify Electron Main, Preload, Renderer, Agent Runtime,
the remote worktree worker and the application MCP server while preserving function
and class names. They emit separate hidden source maps for offline diagnostics;
Electron maps retain the existing Sentry upload path when credentials are configured.
The distribution workflow retains remaining maps and their prepared-build manifest
in a separate CI artifact. Source maps are excluded from installers. Development HMR
output stays unminified; the launcher builds Agent Runtime with
`build:agent-runtime --development` for the same readable output. The standalone
`build:agent-runtime` command defaults to production.

Both modes reuse a verified local Agent Runtime bundle when authored sources,
bundled dependencies, resolver inputs, tools, mode, copied SDK resources, and
notices match. Output corruption triggers a rebuild. Compilation happens in a
temporary sibling tree and publishes only a complete bundle, preserving the
previous output if a rebuild fails.

The Claude Agent SDK dependency supplies its matching platform runtime. The
standalone bundle includes the SDK and its native executable package, allowing
managed Nodex Claude execution without a user-installed CLI. Both enter the
build identity and output verification. Update
the root and Agent Runtime manifests together; installation and bundling derive
the runtime version and build receipt from that SDK closure. Compare the published
SDK declarations (including `sdk-tools`) and platform package layout on upgrades;
keep current-version build and provider fixtures aligned, while preserving recorded
transcripts as history. Verify the packaged SDK can launch its bundled executable.
Scripted ACP peers
use the SDK's `/unstable` v1 entrypoint to retain the negotiated lifecycle and
callback features covered by the Runtime's v1/v2 wire compatibility tests.

ACP terminal sign-in uses a separate `node-pty` build for the verified staged Node.
The production build prepares that pinned runtime from the verified cache first.
`build:agent-runtime` materializes it under
`.generated/agent-runtime-native/<platform>-<arch>/` from a private source copy and
packages its JavaScript, native addon and helpers inside
`out/agent-runtime/node_modules/node-pty/`. A dedicated `extraResources` file set
copies the dependency tree to `Resources/agent-runtime/node_modules`
(`resources/agent-runtime/node_modules` on Windows) and preserves its package
metadata. The Agent Runtime ships without source maps, and app-tools ships as a
single bundle at `Resources/app-tools/server.mjs`. Both stock-Node programs live
outside ASAR and its unpacked companion. Development uses the corresponding
paths under `out/`. The after-pack inventory checks dependency bytes and executable
bits before signing. Its receipt records the source, dependency, Node ABI, toolchain
and artifact identities. Electron Main uses its separately rebuilt addon. macOS
packaging reseals the Agent Runtime native manifest after signing.

After staging the runtime and building the bundle, verify terminal sign-in through
its public management protocol with a disposable home:

```bash
vp exec tsx scripts/testing/probe-acp-runtime.ts --target-platform darwin --target-arch arm64 --home "$HOME/repo/nodex/runs.local/acp-terminal-probe" --report "$HOME/repo/nodex/notes.local/artifacts/acp-terminal-probe/report.json"
```

Use `--pty-only` to verify the native Adapter before management integration. Both
modes require a matching host and staged Node; missing binaries or failed checks
exit unsuccessfully. The full probe covers input, resize, EOF, credential recheck,
cancellation and descendant cleanup. A successful terminal exit alone does not
establish authentication. macOS arm64 is the verified release target; Linux and
Windows require the same probe on their actual hosts before terminal sign-in support is claimed.

Package local macOS installers:

```bash
vp run package
```

### Install a local macOS build

`vp run install:local:mac` installs to `/Applications/Nodex Dev.app` with updates disabled.
Add `--destination /Applications/Nodex.app --allow-production-destination` to replace the
production app. Nodex must be closed while its bundle is replaced, so the command refuses to
start while any copy runs. Two options separate the slow, safe part from the quit:

- `--build-only` packages and verifies this checkout and prints the app's path. Nodex stays open.
- `--after-quit` packages and verifies now, or takes `--app-path <Nodex.app>`, and installs once
  Nodex quits. An Agent in Nodex uses this, because quitting Nodex also ends the Agent.

To try a build on a copy of your own data and then install that exact package, from a clean
checkout and without leaving Nodex:

```bash
git fetch origin main
production=(--destination /Applications/Nodex.app --allow-production-destination)
vp run install:local:mac --build-only "${production[@]}"
vp run dev --home "$HOME/repo/nodex/runs.local/<slug>" --from-profile ~/.nodex --app <Nodex.app>
vp run install:local:mac --after-quit --app-path <Nodex.app> "${production[@]}"
```

Then quit with Command-Q. launchd runs the install, so it outlives Nodex: it lets an update that
Nodex had already downloaded finish installing, replaces the app, reopens it and shows a
notification. If the install fails, the previous app is restored and the package is kept.
**Restart to update** reopens Nodex before the install can begin; the job then waits for the next
quit. Asking again replaces the install that is still waiting. The command prints its log path and
how to cancel it. Quitting stops running chats, terminals and downloads, so an Agent leaves the
moment to the person.

Production installs use the [official build number and update feeds](release.md#build-identity-and-release-identity).
The checkout needs full Git history, a commit on the first-parent history of
`origin/main`, and the Nodex Developer ID signing identity. Settings control
automatic checks and the Stable or Nightly channel. Only a newer published
build on that channel can replace the local build.

Pass `--disable-updates` to install a development build at the production path,
including work with local changes. With `--app-path`, the supplied package must
already match the selected update policy. The installer verifies the signed
update configuration before replacing the app.

macOS notification authorization uses an in-process native bridge. It reads the
running Electron bundle's permission, which may differ from the installed Nodex app
even when both use equivalent Profiles. The Electron notification API requires a
correctly signed app bundle for delivery; a development permission or signing failure
must not be diagnosed through browser permissions.

Only an installed Nodex claims `nodex://` links. A development instance would take them away from
it, and macOS knows that instance only as Electron, so it could then open the links in any other
application that contains Electron. Links followed inside a development instance open in it as usual.

macOS asks about the location only for an app whose bundle says what it uses it for. The
development Electron app's does not, so a web page that asks for the location there is
refused, and the log says why. Only a signed Nodex app can show macOS's question.

`vp run native-bridges:build` builds every in-process native bridge that
`src/shared/native-bridges.mjs` lists, and development, build and package
preparation include it. Packaging, signing, provenance and the packaged checks go by
the same list. Preparation verifies the actual Mach-O architecture and deployment
target before publishing or reusing an output. See the
[application release contract](release.md) for the build configuration and
packaged verification requirements.

## Validation

### UI development and verification

Start integrated UI work in a seeded development home owned by the current
worktree. Extend the nearest authoritative scenario when a new state depends on
Project, Page, Database, Document, or Window Session authority; the recipe
remains shared with Core and Electron consumers. The launcher provides the
persistent HMR environment, while a dedicated Electron E2E spec owns repeatable
navigation and assertions.

Choose evidence by the behavior under test:

| Behavior                                                                              | Verification boundary                                                                    |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Real pages, composition, and cross-runtime workflows                                  | Seeded app review; corresponding Electron scenario/E2E for automated assertions          |
| Component interaction, transient state, input boundaries, and accessibility           | Focused renderer/jsdom tests using production components and injected runtime boundaries |
| Real layout, selection, pointer, observer, computed-style, or native browser behavior | Chromium browser tests                                                                   |
| Pure state transitions and domain rules                                               | Owning helper/domain tests                                                               |
| Large-data, scale, and convergence behavior                                           | Owning pressure fixtures and tests, paired with a smaller authoritative operation path   |

Scenario consumers follow the boundary under test: `withCoreScenario` for
current-schema Project, Page, and Database correctness that does not need
Electron; `withElectronScenario` or `ElectronScenarioHarness` for production
Electron, preload, Main, and Core workflows, window lifecycle, restart, and
native gestures. A seeded scenario's dedicated Electron E2E spec owns its
deterministic UI assertions.

A fresh scenario Profile still accepts an operation identity without an issue window, which every
Profile older than a week refuses. Pass `pastLegacyIdentityWindow: true` to `withCoreScenario`
when a test proves that a Host owner's writes keep working on a long-lived Profile, as the Inbox
real-Core tests do.

Reuse these mechanisms for UI verification. Keep fixture data with its test or
subsystem owner instead of introducing a separate component gallery or parallel
display state model. Fixture classes and runtime commands are detailed below.

### Screenshots

Take every screenshot of the desktop app with `vp run capture`, so captures share one size and
scale: a 1440 × 900 CSS-pixel window at 2×, saved as PNG. Start a seeded development instance,
open what you want to show, and pass the same absolute home to the command. Review screenshots are
evidence and may show edge and failure states; save them under the task's
`notes.local/artifacts/<slug>/`.

```bash
task_home="$HOME/repo/nodex/runs.local/<slug>"
vp run dev --home "$task_home" --seed release/capture

vp run capture -- --home "$task_home" --out "$HOME/repo/nodex/notes.local/artifacts/<slug>/inbox.png"
vp run capture -- --home "$task_home" --hero changes/changed/YYYY-MM-DD-slug.md --selector '[role=dialog]' --padding 0 --caption "What the picture shows"
```

`--selector` frames one element, with `--padding` CSS pixels around it; `--padding 0` captures the
element alone, with what lies behind its rounded corners transparent. `--theme` and `--locale`
choose an appearance and display language, and the app returns to its own afterwards.

A hero shot is the picture a change file carries to the changelog and the release post; see
[Show the change](../changes/README.md#show-the-change). `--hero` captures light and dark and
attaches both. Show the finished state with realistic data, frame the feature, and fix unrelated
banners in the scenario rather than in the picture. The `release/capture` seed has Pages, chats
and Inbox activity, a signed-in Codex and no failing GitHub check.

### Choosing checks

Run `vp run check:changed` for fast local feedback. It checks changed-file
formatting and lint warnings, validates i18n for changes under `src/`, runs
incremental TypeScript checks, and compiles changed renderer files with the
React Compiler. The lint and compiler ratchets flag new and stale counts in
changed files and stale counts for deleted files. For changes under `src/` it also
checks the contracts that read the whole source tree in seconds: Agent driver, Effect, host,
icon, renderer UI and renderer command boundaries, module reachability, TypeScript project
ownership, product identity, the semantic theme, class utilities, and version surfaces. For Rust
changes it runs `cargo check` for the touched crates and checks that the search kernel's
committed WASM digest is still current.

The fast tier reads the test result store before starting Vitest. It selects
files that recorded a changed input, as well as changed, new, and sibling
tests. It counts and skips default tests known to have unobservable inputs.
A nightly suite runs when its file, same-named source, or same-named default
test changes in the same directory. Cross-cutting nightly matrices run in
Nightly CI and release certification. Chromium runs changed, new, and sibling
browser tests through the ordinary runner. The full default Chromium suite
runs in CI and with `--full`.

Selected Node, jsdom, and Electron tests go through the result cache. Tests
requiring a native executable use a current build prepared by the test runner
in this worktree. The fast tier builds missing executables when the change
touches their Rust inputs or selects a nightly test that needs them. It reports
other native tests with missing executables as left to CI.

Use `vp run check:changed --full` for a complete local run when CI is
unavailable or for macOS-specific changes. It checks all default Vitest suites,
the full semantic gate, and the static and Rust gates selected by the change
classifier. Both tiers start with a frozen install and keep running independent
checks after a failure.

On a branch, the check uses whichever of local `main` and `origin/main` gives
the closest merge base, preferring `origin/main` on ties. On `main` it compares
with `origin/main`. Keep the remote-tracking ref current. Pass a ref explicitly
with `vp run check:changed <ref>`. Staged, unstaged, and untracked paths count.

The summary shows outcomes, running and queue times, cache hits, and the main
reasons tests ran. Failed or timed-out steps print their full output. The running
limit is one hour per Vitest suite and 20 minutes per other step. Override it
with `--timeout <seconds>` or `CHECK_CHANGED_TIMEOUT`. Queue time does not count.
Each run appends a record to `cache.local/check-changed/runs.jsonl` in the
primary checkout.

Changes land on `main` after the fast check: rebase onto `origin/main` and push,
or use a pull request when the change should be recorded or verified before it
merges (the root `AGENTS.md` describes when). Main CI then runs the complete gate
on pushes to `main`, and Nightly builds only commits whose Main CI passed, so the
complete check happens after merge without holding up the next change.
Both tiers use authenticated `gh` to flag a failure in the latest completed Main CI
run on `origin/main` when the lookup finishes before the summary.

Run focused checks while iterating and add runtime checks when the change
requires them. Use `vp run verify:source` for the full uncached source test gate,
including Rust, stress, browser, and static contracts.

Vite+ is the repository engineering control plane. `check:semantic`, `typecheck`,
and `lint` all run tsc-rs followed by the lint warning ratchet. tsc-rs owns TypeScript
and Effect diagnostics; Oxlint owns type-aware lint. They share the same task-result cache. `check` composes
`vp fmt --check` with that same semantic command. CI uses the same entrypoint and
policy. To measure actual analysis, use `vp run --no-cache check:semantic`; the
run option must precede the task name.
`@effect/tsgo` supplies the editor runtime. Its version does not change the
Effect diagnostics embedded by tsc-rs; review both diagnostic generations when
upgrading either tool.
`effect-tsgo patch` prepares the TypeScript editor runtime; it does not add a
second compiler or an Effect pass to Oxlint. `config/tsconfig.effect.json` owns the
Effect rule severities, control-plane scope, and platform exceptions for both
the compiler and the editor.
`correctness`, `suspicious`, and `perf` retain warning severity. The semantic gate
ratchets per-file/rule counts, including unused suppression comments, against
`scripts/ci/lint-warning-baseline.json`. New warnings fail; fixed warnings require
`vp run lint:baseline`. Errors always fail and print in full. See
[Lint Governance](LINTING.md) for inline exceptions, rename handling, full
diagnostics, and the explicit new-rule baseline switch.
`vp run check`, `vp run check:semantic`, `vp run typecheck`, `vp run lint`, and `vp run fmt:check` are
deterministic root tasks with no restorable output.
The semantic tasks claim the machine budget, so they list their inputs (every workspace file
outside dependency, build, cache and local directories) instead of using automatic input
tracking: the tracker injects itself into child processes, and macOS system tools abort under
it, which would hide performance cores and memory pressure from the budget. `fmt:check` keeps
automatic tracking. They cache successful local validation without enabling cache replay for the
repository's side-effectful package scripts. `vp run typecheck` follows the same
integrated semantic path without formatting; it is deliberately not a
lint-bypassing type-only authority.

CI's typed static matrix runs `vp run check` in the `types` lane and routes the
remaining selected lanes through `verify-static.ts`. `vp run verify:static` is
the local composition of the same integrated check and repository contracts.

Tooling contract probes report each command's name and elapsed time. On a CI runner, each
fixture child has a two-minute deadline and the static runner gives each complete check ten
minutes. Local runs are unbounded, because load from other checkouts on the same computer can
slow a healthy probe past any fixed deadline.
On timeout, the runner stops the command's process tree (including detached child groups),
escalates from SIGTERM to SIGKILL when needed, and reports the command, working directory,
and the last 8,192 characters from each output stream. Static checks stream output while they run;
fixture probes capture it for contract assertions. These deadlines leave room to report
failures before Main CI's 20-minute static job limit.

The complete severity rationale, scoped overrides, remediation paths, and
upgrade review process live in [Lint governance](LINTING.md).

### Sharing the computer between checkouts

Several Agents usually run checks in different worktrees at once. Left alone they overload the
computer together: tests time out for reasons unrelated to the change under test, and a few
compilers side by side push it into swap. Heavy commands therefore claim cores and memory from
one computer-wide budget before they start, and wait in line while either is full:

| Command                                                                              | Cores                                                               | Memory                                                                                                                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Semantic gate (`typecheck`, `lint`, `check:semantic`, `check`) when it actually runs | 4                                                                   | 11 GiB                                                                                                                                          |
| A Vitest suite, through `vp run test*` or a direct `vp test run --config ...`        | one per worker it can start; stress runs at least half the computer | 0.5 GiB per Node worker, 1 GiB per jsdom fork, 1.5 GiB per worker in a jsdom VM run, 2 GiB per Chromium worker, plus one more for Vitest itself |
| `vp run test:e2e*`, including its builds                                             | 3                                                                   | 8 GiB                                                                                                                                           |
| `vp run test:e2e:performance`                                                        | all                                                                 | all                                                                                                                                             |
| `core:test:*`, budgeted Rust gates, and native test executable builds                | 4                                                                   | 6 GiB                                                                                                                                           |

The budget defaults to the performance cores and half the installed memory; the rest stays with
the desktop, editors, running apps and the Agents themselves. Memory figures are sampled peaks
of each command's process tree, so they are estimates, and other programs use memory too.
While macOS reports memory pressure, a claim therefore does not start beside one that is already
running, whatever the arithmetic says.

Claims are served strictly in arrival order, so a small run never overtakes a waiting exclusive
one, and a claim ends when its process exits, however it exits. A waiting command prints who
holds the computer, for example `[machine-budget] semantic check is waiting 40s for 4 cores and
11 GiB: 4/10 cores and 11/18 GiB in use by ...`. Waiting happens before the command's work starts
and never counts against a test timeout; let it wait, in the background if the command is long,
instead of cancelling and retrying. A semantic gate answered from its cache claims nothing.

A queue can also hold a check far longer than the check itself takes, while every claim ahead
runs. After about 15 minutes the waiting line says so: a broad check such as `check:changed`
need not wait. Push the branch as a pull request so CI runs the broad checks, run locally only
the focused tests the change needs, and stop the queued broad run, which frees its place for the
next checkout rather than retrying. Merge once `required` passes, unless the task says not to
merge yet. CI cannot stand in for Electron E2E, visual review in a development instance, or a
local run whose output the task itself needs; those keep their place in line.

The state lives in the primary checkout's `cache.local/machine-budget/`. CI does not use it.
`NODEX_MACHINE_BUDGET=off` opts one command out; `NODEX_MACHINE_BUDGET=<cores>` and
`NODEX_MACHINE_BUDGET_MEMORY_GB=<GiB>` change the capacity that command assumes. To put another
heavy command under the budget, start it through
`tsx scripts/tooling/with-machine-budget.ts <cores> <GiB> <label> -- <command line>`. Application
builds outside E2E and the development app do not claim a share yet.

### Working on Effect Main modules

The repository-installed Effect version is the API authority. Before changing
an Effect application Module:

1. Read [ADR 0048](adr/0048-effect-main-application-kernel.md) and the nearest
   production capability and semantic tests. Nodex's authority and dependency
   boundaries take precedence over a generic library example.
2. Read `node_modules/effect/AGENTS.md` completely, plus the `AGENTS.md` of any
   installed companion package being used, such as
   `node_modules/@effect/vitest/AGENTS.md`.
3. Search `node_modules/effect/ai-docs/src` for the relevant service, resource,
   concurrency, Stream, Schedule, or testing topic, then verify the exact API
   and semantics in `node_modules/effect/src` or the companion package's
   installed `src` directory. Context7, web documentation, and Effect `main`
   are secondary references and must not override the installed version.

Effect behavior tests use `@effect/vitest`. Prefer `it.effect` so the managed
test runtime supplies Scope and test services; use `layer(...)` or nested
`it.layer(...)` when the public capability requires a Layer and its acquisition
and release are part of the contract. A shared `layer(...)` block intentionally
shares its service instance between tests; use it for safe shared fixtures, reset
mutable test state explicitly, or provide a per-test Layer when isolation is the
contract. Import `TestClock` from `effect/testing` for
deadlines, retries, schedules, and sleeps: fork the waiting Effect, advance the
virtual clock, and observe its semantic result. Reserve `it.live` for an
intentional real-runtime integration boundary.

Do not construct a manual Effect runtime or Scope in an application unit test,
and do not replace lifecycle behavior with real sleeps or Promise-shaped test
facades. Test the final capability's admission, interruption, generation fence,
and release semantics. Run the nearest runtime-specific test command while
iterating, then the normal typecheck and Effect-boundary gate for changed Main
source.

`config/test-suites.ts` owns runtime, tier, file selection, and native
prerequisites. The thin `scripts/testing/run-tests.ts` entrypoint consumes that
catalog for aggregate, focused, related, and standalone execution. These runs
and CI execute tests uncached. The standard aggregate runs unit, effect-codex,
Agent Runtime, core-client, Main, renderer, and integration serially; Chromium remains an explicit browser gate.
Main and integration run Vitest under Electron so native addons use its ABI.
Workspace text-search process tests use the locked `@vscode/ripgrep` development
dependency for the test host. They require no staged desktop bundle or `rg` on
the user's PATH; keep platform optional dependencies enabled during installation.
Electron and packaged-runtime checks exercise the application's bundled search tool.
Renderer uses up to four workers in CI, and locally on machines with at least
8 available CPUs and 24 GiB total memory; smaller local machines use up to two.
The budget never exceeds available CPUs. Stress stays at one worker, file
isolation stays enabled, and suites do not compete through aggregate parallelism.

Before execution, the aggregate prepares its union of declared native artifacts
once. Standalone and focused suites prepare their own requirements. Tests that
inspect production artifacts must declare them in `config/test-suites.ts`;
fixture-only tests create their own temporary outputs instead of reading a
pre-existing application build. Run artifact-dependent files through their
suite command; direct `vp test` invocations bypass preparation.
On macOS, the unit runner builds the Swift dictation helper before starting its pipe-protocol test. The static PiP addon check
stages the locked production Agent runtime, including Browser, through the
verified `cache.local` materializers. It never loads the addon or opens native
windows, and requires no Electron application build. Unrelated focused unit
selections and non-macOS unit runs do not stage that runtime.
Cargo checks freshness and returns the executable paths, including when
`CARGO_TARGET_DIR` is customized.
Ordinary suites use development builds; stress suites use optimized release
builds so performance evidence measures the shipped native execution profile.
The real-history stress gate declares that same Agent runtime prerequisite.
The complete stress tier runs on macOS, matching that runtime package;
Nightly and release certification use the same macOS runner and test launcher.
Bridge tests run the prepared executable directly; test bodies never invoke
Cargo. Reuse binaries, but always create fresh writable Profiles and stores.
Cancellation terminates only this command's descendants, including detached Core
authorities; it does not manage other app instances or working trees.

Contributors and automation use the installed `vp` command. GitHub Actions
acquire the package.json-pinned version through `setup-vite-plus` and execute
`vp install`, `vp run`, and `vp exec` directly.

Owned package scripts compose other scripts through `vp run` and resolve local
binaries through Vite Task’s workspace PATH. Direct shell invocations use
`vp exec`; neither path calls `pnpm` directly.
This keeps nested work visible to the same Vite Task graph without changing the
deliberately uncached policy for side-effectful package scripts. `vp run
tooling:verify` enforces that manifest boundary.

The test commands follow production boundaries:

- `vp run test` runs the ordinary deterministic test tier across the Node, main,
  renderer, and integration runtimes.
- `vp run test:unit` runs shared, script, configuration, and renderer helper
  logic in Node. Under `src/renderer`, ordinary `.test.ts` files run in Node by
  default; use `.node.test.tsx` when a pure test needs TSX syntax.
- `vp run test:core-client` builds the development Core binary, then runs the
  host Node `src/main/**/*.node.test.ts` contracts and the Yjs/Yrs bridge. This is
  also the owner for new Main application directories. Stateful tests seed
  disposable Stores only through public Core APIs.
- `vp run test:effect-codex` runs the companion app-server package contracts.
- `vp run test:agent-runtime` runs the execution package contracts in host Node,
  including persistence, native adapters, delegation, process recovery, and all
  deterministic vendor package tests. Vendor tests have the same inventory and
  collection requirements as other owned tests.
- `OPENCODE2_BIN=/absolute/path/to/opencode vp run test:live` runs the separately
  registered `.live.test.ts` contracts outside the deterministic and stress
  gates. The vendor OpenCode contracts require a real OpenCode 2 binary; the
  client also calls the remote `opencode/big-pickle` model and requires available
  provider quota. Vendor live selections fail explicitly without the binary.
  Orchestrator fixtures additionally use the opt-ins and authentication documented
  in their test files.
- `vp run test:main` runs Electron main-process adapter and host tests.
- `vp run test:renderer` runs ordinary `.test.tsx` React behavior and explicit
  `.jsdom.test.ts` DOM behavior in jsdom. On hosts with at least 24 GiB of RAM,
  ordinary files run in fresh realms on up to two reusable `vmForks` workers.
  Workers retain the loaded jsdom package and compiled code, and recycle after
  crossing a 384 MiB heap threshold. Tests that exercise native MessagePort RPC
  stay in isolated forks because the
  native ports deliver objects with Node's prototypes. Register these contracts
  in `rendererNativePortTests` in `config/test-suites.ts`. Lower-memory hosts
  and the renderer stress tier use isolated forks for every file. Use explicit
  `.jsdom.test.ts` for non-TSX tests that need browser globals.
- `vp run test:browser` runs browser-sensitive renderer contracts in Chromium.
  The shared runner reclaims detached Chromium realms between isolated files
  on every platform, so local and CI runs share the same browser lifecycle.
  Each invocation rebuilds its optimized dependency graph before testing; a
  cache populated by a focused run must not trigger reloads during a later
  full run. Keep lazily loaded runtimes that cause late dependency discovery
  in `config/vitest.browser.config.ts`'s `optimizeDeps.include`. Enable browser failure
  traces with `NODEX_BROWSER_TRACE=1` locally or rerun a GitHub job with debug
  logging enabled. Traces are retained under `.vitest-attachments/browser-traces/`
  and uploaded by CI. Normal runs avoid trace overhead; CI always records
  Chromium process diagnostics.
  Assert immediate state transitions in renderer tests and native pointer,
  layout, and animation behavior in browser tests. Do not measure remote
  Playwright command latency as a UI response-time contract. After changing
  `scrollTop`, await the native scroll event before testing an idle interval;
  a synthetic scroll event does not consume the browser's queued event.
  Chromium's built-in `toHaveTextContent` checks the complete normalized text;
  use `toMatchTextContent` for a substring or regular expression.
- `vp run test:integration` runs integration tests in Electron's Node runtime.
- Rust development and test profiles retain file/line backtraces with
  `debug = "line-tables-only"`, incremental compilation, and separate debug
  artifacts (`split-debuginfo = "unpacked"`). For variable/type debugging, set
  `CARGO_PROFILE_DEV_DEBUG=full CARGO_PROFILE_TEST_DEBUG=full` on the command;
  Cargo rebuilds the affected profile and ordinary dev bypasses shared native
  reuse. Core hashes its executable during startup, so keep debug data outside
  that executable admission input.
- `vp run test:nightly` runs the deep `nightly` tier (`*.nightly.*`) using
  development native binaries for exhaustive multi-provider matrices, heavy
  multi-process scenarios, and slow replay fixtures. It runs on Linux in
  Nightly CI and release certification; PR/Main CI and local `check:changed`
  run only the nightly suites a change touches.
- `vp run test:stress` runs every catalogued stress owner, including core-client,
  one worker at a time, independently of the ordinary suite.
- `vp run verify:test-inventory` compares independent repository enumeration with
  Vitest discovery in each actual runtime across all four tiers (`default`,
  `nightly`, `stress`, `live`). Duplicates, unowned files, omitted
  collection, and wrong tiers fail the gate. Nightly and release certification
  validate their full suite lists against the same catalog.
- `vp run test:complete` runs both ordinary and stress tiers without the
  full Electron end-to-end suite.
- `vp run test:performance` runs Core runtime and scale gates below Electron.
  Run it manually on a stable machine; the same lower-level contracts run in
  weekly Performance CI.
- `vp run core:fmt`, `vp run core:clippy`, and the Core test tiers validate
  the native authority. `vp run core:test:pr` is the fast CI tier (nextest
  plus doctests); `vp run core:test:full` runs the workspace suite once
  (covering `infrastructure::` migration tests without running them twice;
  `vp run core:test:migration` remains available for focused local runs), and
  `vp run core:test:nightly` runs every explicitly named ignored scale,
  performance, and reliability gate. `vp run core:test`
  remains the complete local/source-verification alias.
- `vp run core:protocol:verify` and `vp run core:module-boundaries` verify generated contracts and the Rust-only production boundary.
  New specialized Core routes require an ownership review and explicit registration
  in `scripts/audit-rust-core-boundaries.ts` and the behavioral OpenAPI surface test
  in `crates/nodex-core-protocol/src/lib.rs`. After regenerating contracts, run
  both verification commands above and the behavioral test with
  `cargo test -p nodex-core-protocol --lib openapi_surface_is_limited_to_infrastructure_and_module_pairs`.
  Protocol verification compares generated artifacts; it does not run that test.
- Core protocol generation runs `openapi-typescript` inside `packages/core-protocol-codegen`, where its officially supported TypeScript 5 compiler runtime is pinned. TypeScript 7 does not expose the JavaScript `factory` API that this generator uses. That package is a generator implementation detail; tsc-rs remains the repository source checker inside the shared semantic gate.
- `vp run tooling:verify` also proves that Vite+ can load the complete workspace metadata graph while keeping third-party packages outside root task execution. Keep dependencies imported by workspace-local Vite configs resolvable even when those packages are not selected by `vp run`.
- `vp run verify:effect-boundaries` keeps Effect inside the Main/script control plane, generated/shared/renderer contracts Effect-free, unstable APIs inside app-owned adapters, and runtime execution at approved composition/facade seams. Lifecycle tests use fake capabilities or `@effect/vitest` TestClock instead of real retry or escalation sleeps.
- `vp run test:e2e` rebuilds the native Core plus Electron application, then
  exercises the complete Electron/preload/IPC/Core chain. Do not invoke the
  Playwright config directly after changing Rust authority code; that can run
  against a stale `target/debug/nodex-core` binary.
  `vp run test:e2e:nightly` runs the curated deterministic set used by Nightly CI
  on a standard `macos-26` runner. The build stages the locked Agent runtime for
  scripted loopback-model tests; Nightly fixes one worker to isolate native
  window interactions. A case that passes only on retry fails
  the Nightly gate and retains its first-attempt diagnostics.
  Tag individual cases with `@automatic` when
  they protect a distinct cross-process behavior that cheaper tests cannot cover.
  Each case must set up its own disposable Profile and pass independently. Aim
  for 3–5 minutes of Playwright execution for the set. Consult the
  [E2E triage table](../tests/e2e/TRIAGE.md) before changing untagged cases.
  Paid-agent and `@performance` tests stay excluded. PR, Main, Performance, and
  release certification do not run Electron E2E; the full suite remains available
  for deliberate local/agent diagnostics.
  All Electron test launches, including standalone integration and clipboard
  fixtures, use `launchTestElectron` from `scripts/testing/launch-electron.ts`.
  Its windows run in the background: transparent, click-through, non-focusable,
  and without a Dock icon, including windows that request immediate display in
  their constructor. Playwright still paints, captures and drives every page, and
  on macOS such an app does not hear where your own pointer goes, which would
  otherwise end a drag that a test is making.
  A spec that asserts real window focus or native window chrome passes
  `windows: "foreground"` to the launcher or scenario harness;
  set `NODEX_E2E_WINDOWS=foreground` to watch a whole run. Restricted imports
  prevent specs from bypassing this launcher with Playwright's `_electron`.
  In front or in the background, a test app reaches nothing outside itself: it
  opens no link, file or folder in another application, shows no notification,
  takes no global shortcut and asks macOS for no permission. A spec about one of
  these replaces that Electron function, which refuses otherwise and says so.
  On macOS each test app also has a clipboard of its own, which Electron,
  Chromium and Nodex's native module use in place of the shared one. A run
  replaces nothing you have copied, and apps running side by side do not copy
  over each other. On Windows a test app shares the clipboard with everything
  else in the session.
- Real subscription-backed Agent canaries use the dedicated, single-case
  [`agent:smoke:paid` runner](paid-agent-smoke.md). The explicit command is the
  quota authorization; it fixes one worker, disables retries, copies only auth
  into a disposable Profile, and records sanitized evidence.
  Ordinary Electron E2E remains deterministic and never consumes Agent quota.

Seeded fixtures have four distinct evidence classes:

- An authoritative scenario recipe uses public Core operations and proves the normal create, mutate, and read path.
  Use it for seeded development homes, product-path Electron E2E, and Core integration correctness.
- A materialized current-schema snapshot, when profiling justifies one, is an immutable cache generated from an authoritative recipe and copied into a fresh writable Profile per test.
  It proves read/startup behavior, not creation.
- A historical or corrupt storage fixture deliberately represents an old or invalid Store for migration, repair, rollback, or corruption tests.
  Direct storage construction is valid only because that storage shape is under test.
- A pressure fixture may use controlled synthetic materialization for scale or convergence evidence.
  Pair it with a small authoritative operation-path test and do not register it as an ordinary UI scenario.

Never share a writable seeded Store between tests.
Add a snapshot cache only after measurement shows live authoritative materialization is a meaningful bottleneck; `board/dense` remains live-seeded in the initial implementation.

### Test result cache

`vp run check:changed --full` checks every file in the default Vitest suites against
its last passing inputs. Node, jsdom, and Electron-as-Node reuse passes per
isolated file. Chromium observes inputs and reuses passes at suite scope.
Run one suite with `vp run test:cached <suite>` on macOS. Pre-merge and Main CI
use the same engine on hosted Linux. Other hosts and `NODEX_TEST_CACHE=off`
execute the tests directly. Discovery and execution use invocation-local Vite
and Vitest caches, including when a suite falls back to the ordinary runner.

A pass is reusable if all its tests passed without skips or retries and all
recorded inputs still match. Vitest and Vite supply the loaded modules and
resolution evidence. The runtime recorder adds files read, path probes, and
directory listings. Chromium records browser requests, Vite inputs, and
optimizer sources. Install and runtime identity are shared across the units in
a suite, including the executable's bytes. Electron keys also cover the
rebuilt native addon. Failed native lookups can be reused when the recorder
can recheck every candidate that could satisfy the lookup. Negative package
lookups that search outside the workspace retain their checkout binding.

The recorder follows direct launches of the suite's Node executable and
merges their evidence when they exit successfully. Custom loaders, inherited
stdio, nested launches, and child network connections require execution.
System subprocesses, workspace-built native executables, and ambient
filesystem inputs also require execution. The recorder stops collecting new
inputs once a file has an unobservable operation. Missing or unstable evidence
requires execution.

Each eligible pass retains checkout-relative evidence under
`cache.local/test-results/` in the primary checkout. `NODEX_BUILD_CACHE_DIR`
overrides the root. Worktrees and branch switches reuse recent passes with
matching inputs. Lookups reuse digests for stable file stamps and identify
Chromium by Playwright's installed revision and its executable. Linux also
binds the hosted image and the Electron or Chromium distribution contents.
The runner audits one file hit per file-based suite or CI shard and samples
Chromium at one in 64 hits. If the audited file fails, the check fails as for
any test failure. If it passes but records different inputs, or a record is
corrupted, the runner invalidates the suite's saved passes, logs which inputs
differed, and records the suite again, so test results alone decide the check.

### Runtime conversation work

Runtime conversation work is gated by deterministic counts on fixed corpora, never by elapsed time.
The corpora in `scripts/scenarios/runtime/corpora/` rebuild byte for byte from a seed; their
manifests record counts and a content hash, so a content change is a new revision with new
baselines. They seed Agent Runtime history, which `--seed` cannot materialize, so they are used from
tests:

| Corpus             | Content                                                                         | Gate                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `runtime-short`    | Three settled Turns                                                             | Requests at each boundary to open and to switch back; round trips before first content                                                           |
| `runtime-500-turn` | Five hundred settled Turns                                                      | Opening does the same work as `runtime-short`; the snapshot stays bounded                                                                        |
| `stream-steady`    | A 128 KiB reasoning item, then a 32 KiB reply, at about 1 KiB/s, paragraph mode | A transcript receives each streamed byte once plus a bounded patch envelope; frames and bytes per phase for transcript and whole-event observers |
| `dual-window`      | `runtime-short` and a three-paragraph reply, observed by two windows            | Upstream observations per Thread and Runtime → Main bytes per window                                                                             |

```bash
vp run test:agent-runtime packages/agent-runtime/src/orchestration-v2/testkit/StreamSteadyWork.integration.test.ts
NODEX_TEST_TIER=nightly vp run test:core-client src/main/agent-runtime/AgentRuntimeConversationWork.nightly.node.test.ts
vp run test:core-client:stress src/main/agent-runtime/AgentRuntimeConversationWork.stress.node.test.ts
```

`stream-steady` replays a scripted Codex app-server through the real Adapter, text coalescer and
paragraph streaming on a test clock, then delivers each stored event as a transcript observer and
as a whole-event observer do, and counts every frame through Main's frame decoder. The other
corpora run the real renderer conversation owner through Main's Runtime IPC handlers and Session
Interface against a real Core and Agent Runtime process, with the scripted app-server as Codex. Each test logs its measured numbers. A gate fails
when work grows; when a change removes work, lower the recorded baseline in the same change.
Before trusting a new gate, add one request or delivery on purpose and watch it fail.

### Measuring engineering feedback

Use one complete semantic entrypoint after editing; `typecheck`, `lint`, and
`check:semantic` share both implementation and task-result cache. During iteration,
choose a focused or related suite with direct additional arguments:

```bash
vp run test:core-client src/shared/block-documents/yjs-yrs-conformance.test.ts
vp run test:renderer src/renderer/components/board/canvas-view.test.tsx
vp run test:renderer:related src/renderer/components/board/canvas-view.tsx
vp run test:integration src/main/rust-data-authority.integration.ts
```

`tooling:benchmark` writes machine/tool/source identity, dependency-lock fingerprint, load, exit status,
per-file diagnostics and monotonic command timings beneath
`notes.local/tooling-performance/`. POSIX benchmark commands also sample this
command's descendant RSS every second; this is a sampled sum, not an exact
allocation peak. Sampling is asynchronous, non-overlapping, and bounded to one
second; unavailable samples never delay command output or completion. Suite
phases are cumulative across workers and cannot be added
to obtain wall time. The comparison includes removed/added cases and duplicate
executions so coverage changes stay visible next to the observed timing ratio.
Different dependency locks suppress the ratio; a missing fingerprint in legacy
evidence is reported as unknown and requires checking the recorded source revisions.

```bash
vp run tooling:benchmark --scenario static-cache-hit --label after --samples 3
vp run tooling:benchmark --scenario semantic-execute --label after --samples 3
vp run tooling:benchmark --scenario renderer-cohort --workers 2 --label workers-2 --samples 3
vp run tooling:benchmark --scenario renderer-cohort --workers 4 --label workers-4 --samples 3
vp run tooling:benchmark --scenario tests-warm --label after --samples 3
vp run tooling:benchmark --scenario tests-cold-native --label cold --samples 1
vp run tooling:benchmark --compare <before-directory> <after-directory>
```

`static-cache-hit` primes the successful task outside its measured samples.
`semantic-execute` bypasses task replay. Test scenarios always execute tests;
`tests-cold-native` allocates a fresh, recorded `CARGO_TARGET_DIR` under
`.generated/` without clearing global caches. Native preparation is reported
separately and Cargo retains responsibility for freshness. Keep before/after
samples sequential, record competing load, and report three samples as a range
and median, not p95.

The experimental Vitest filesystem module cache remains disabled: the measured
cohort benefit was below the 10% adoption threshold. It caches transforms only,
not isolated module instances, environments or test results.

Set `NODEX_TEST_TIMINGS=<directory>` on a focused suite to record diagnostics.
For an import investigation, add Vitest 4's
`--experimental.importDurations.limit=20`; omit profiling from timing comparisons.
Application and stress CI jobs upload the same per-file/native/suite records on
success or failure, and static jobs upload command timings. Reusable workflows
record the checked-out source SHA, including an explicit source override. Every
test run rejects React `act` warnings even if its individual tests passed,
including local runs without timing collection. When enabled, the diagnostics
also retain those warnings. Fix missing awaited interaction/subscription
boundaries instead of accepting or silencing them. Compare trends only
within the same runner/toolchain/scope; ordinary CI does not run repeated full
benchmarks or enforce a noisy universal wall-time threshold.

### Observe test-file inputs

Set `NODEX_TEST_OBSERVATIONS` to a fresh, absolute output directory to record Node
I/O separately for each test file, including main and integration under Electron.
Use the ordinary suite runner so its runtime, native prerequisites, and machine
budget remain in effect.

```sh
NODEX_TEST_OBSERVATIONS="$PWD/node_modules/.cache/test-observations-unit" vp run test:unit
```

Each JSON record identifies its file and worker and contains paths of content reads,
path probes, directory listing digests, and reasons the recorder could not
account for an operation. The first setup file starts attribution and the run
hook closes it after test hooks and snapshots. Node preloads the hooks so VM
contexts and dependencies capture the instrumented builtins. Records are local
diagnostics and may contain absolute paths and executable names.

The recorder covers the hooked Node calls during the file, under the suite's
temp-directory and loopback conventions. Memoization also needs a complete
pass, validated module-resolution evidence, and accounting for other ambient
inputs. Treat missing or duplicate records as incomplete. Observation mode
writes diagnostic records only.

### Collaborative editor dependency updates

Keep Tiptap versions aligned across the root, vendored BlockNote manifests, and
menu overrides. Keep the ProseMirror overrides aligned with direct declarations.
The Yjs patch extends surface-local UndoManager replay/discard and preserves GC
keeps across retained surface histories; an upstream version bump must port all
source, bundle, and declaration hunks unless behavioral evidence replaces them.
Run the editor history and retention tests plus
`vp run test:core-client src/shared/block-documents/yjs-yrs-conformance.test.ts`
after changing Yjs or its bindings. Persisted Yjs/Yrs document encoding must remain
compatible. The maintained BlockNote contracts and package test commands are in
[`third_party/blocknote/ORIGIN.md`](../third_party/blocknote/ORIGIN.md).

The ProseMirror view patch backports upstream's unreleased `dispatchKey` fix:
ProseMirror must not run synthetic Enter or Backspace key handlers during IME
composition, or more than once for one key press. Since 1.42.7, ProseMirror
reports a deletion inside marked text as Backspace, and any key handler that
dispatches then redraws the composing text and cuts off the input method. Drop
the key handler change once the IME composition browser suite passes against a
release containing the upstream fix.

The same patch lets ProseMirror process pending DOM changes before a native
paste reaches its handlers. Chromium can deliver paste before the selection
change from a click. The cross-window image cut and paste case in
`tests/e2e/electron-smoke.spec.ts` checks the subsequent paste at the new caret
and both undo steps. Run it when updating the patch.

### Block drag-and-drop smoke

The Electron tests tagged `@dnd-smoke` exercise real drag handles and the browser
drag pipeline in every direction: a Block into a Board or List, a Board card or
List row into a Page, a Subpage back onto a Board, and a card within and between
the groups of a Board. Run them after building the development Core and Electron
bundle:

```bash
vp run core:build:dev
vp run build
vp exec playwright test --config config/playwright.e2e.config.ts --grep "@dnd-smoke"
```

The gestures live in `tests/e2e/support/drag-block-with-mouse.ts`,
`drag-database-page-with-mouse.ts` and `drag-list-row-with-mouse.ts`. Each presses
the real handle, moves about 12 pixels to activate native dragging, travels to the
target in many steps, moves twice more inside it, and releases; a Block's handle
appears on hover, so that helper first waits for it. The final extra move is
required because the first target move may emit only `dragenter`; pages that
accept a drop in `dragover` need a subsequent move.

`locator.drop` creates a target-side synthetic `DataTransfer` and is useful for
external-payload contracts, but it does not prove the native source gesture.
Likewise, cross-tab high-pressure tests that call `blocks:transfer` directly
prove the Core transaction and renderer convergence, not the drag handle or
browser event pipeline.

When this smoke fails, follow the first missing boundary: no `dragstart` means
inspect handle visibility, remounts, activation distance, draggable state, and
overlays; `dragstart` without Nodex MIME means inspect the source callback; MIME
without `dragover` means inspect the stepped path and hit target; a completed
drop without UI convergence means inspect Core, LocalCommit, and projection
delivery. After changing either the helper or DnD runtime, require ten clean
isolated runs without gesture retries:

```bash
vp exec playwright test --config config/playwright.e2e.config.ts \
  --grep "@dnd-smoke" --repeat-each=10
```

Use the `.nightly.` filename segment for exhaustive multi-provider matrices,
heavy multi-process scenarios, or slow replay fixtures that should run nightly
on Linux and during release certification rather than on every PR/Main push:

```text
feature.nightly.test.ts
feature.nightly.node.test.ts
feature.nightly.integration.test.ts
feature.nightly.browser.test.tsx
```

Use the `.stress.` filename segment for a test that intentionally exercises
high volume, repeated lifecycle work, concurrent calls, or resource pressure:

```text
feature.stress.test.tsx
feature.stress.node.test.ts
feature.stress.integration.ts
feature.stress.browser.test.tsx
```

Keep a test in the ordinary tier when a single oversized input validates a
product boundary cheaply and deterministically. Move a case into the stress
tier when its scale or concurrency is the behavior under test. Keep
hardware-dependent timing and memory thresholds in explicit benchmark or
performance commands instead of either Vitest tier.

The native Core has the same separation. `cargo test -p nodex-core` excludes
tests marked as explicit scale or exhaustive compatibility gates. Repository
Cargo configuration defaults the I/O-heavy SQLite suite to two test threads;
an explicit libtest argument can override that default when profiling:

```bash
cargo test -p nodex-core -- --test-threads=2
```

Ordinary semantic tests clone an isolated current-schema Store template. Fresh
Store creation, exact-schema validation, upgrades, recovery, and profile-secret
generation retain dedicated tests against the real startup path.

Run `vp run core:test:nightly` when changing Canvas incremental storage,
large-data reliability, relation projection, or manual-order boundaries. The focused
`vp run core:test:manual-order-scale` gate exercises 4,096-Page Forward/Undo/Redo
at 10k and 100k Source sizes; run it without competing workloads. Ordinary tests
retain the 1- and 64-Page bounded-work matrix. Store preparation
and supported-baseline migration changes belong in `core:test:migration` and
the ordinary workspace suite. `vp run core:test` includes both the full and
nightly tiers for final source verification.

Use the matching runtime when running one test file:

```bash
# Pure Node/shared logic
vp test run --config config/vitest.node.config.ts <test-file>

# Core client and adapter behavior
vp run test:core-client <test-file>

# Renderer/jsdom behavior
vp test run --config config/vitest.renderer.config.ts <test-file>

# Electron main process, local store, and native addons
vp run test:main <test-file>

# Electron integration behavior
vp run test:integration <test-file>

# A specific stress test in its owning runtime
NODEX_TEST_TIER=stress vp run test:renderer <stress-test-file>
```

Do not run `config/vitest.main.config.ts` or `config/vitest.integration.config.ts` directly.
Those configs fail fast outside Electron so that host Node cannot reach an
Electron-built native addon.

During implementation, run the narrow ordinary or stress test file affected by
the change. Run `verify:source` once after a broad final edit set is stable; it
includes the stress tier and browser suite, but not the opt-in Electron E2E
diagnostic. On macOS, release/runtime changes additionally run:

```bash
vp run verify:runtime:mac
```

This gate includes `test:acp-runtime-conformance` on macOS arm64. It builds the
standalone Agent Runtime and runs the real Node PTY and public ACP management
protocol through terminal input, resize, authentication, cancellation, descendant
cleanup, and shutdown. The probe verifies the staged Node manifest and bundled
native dependency closure; it does not certify an installed `.app` or signing.
Each execution creates a fresh owned home under the primary checkout's
`runs.local/acp-runtime-*` and writes a passed or failed report under
`notes.local/artifacts/acp-runtime-*/runtime.json`, including the exact Runtime
directory digest. Other platforms fail this release gate instead of skipping it.
For a probe against an already built Runtime without rebuilding, run
`vp exec tsx scripts/testing/probe-acp-runtime.ts --gate --target-platform darwin --target-arch arm64`.
Manual `--home` and `--report` paths must be absolute and unused; `--pty-only`
is a narrower dependency check and cannot satisfy the release gate.

For local Browser artifact checks, `vp run browser-runtime:probe` performs only
static inspection. Run `vp exec tsx scripts/probe-browser-runtime.ts --conformance --browser-only`
for the live Browser client against the probe's owned mock socket; its closed
Node REPL environment pins that socket and excludes Computer Use. Unqualified
Browser conformance includes desktop application discovery and must run on a
disposable CI host or under the current task's explicit Computer Use permission.
The Browser-only result is narrower evidence and does not replace the complete
`verify:runtime:mac` release gate.

`vp run test:all` remains a compatibility alias for `verify:source`; neither
command proves Apple signing or notarization. Use the
production-like `Distribution Rehearsal` described in `release.md` for
that boundary.

## Native Addon ABI Errors

Electron and the host Node executable can report the same Node version while
using different native module ABIs. `node-pty` therefore must be loaded by the
runtime it was rebuilt for. An error containing
`compiled against a different Node.js version` or mismatched
`NODE_MODULE_VERSION` values usually means the wrong runtime launched the code;
it does not necessarily mean dependencies are stale.

First, rerun the operation through the repository command that owns its runtime.
For a main/store test, use `vp run test:main <test-file>`; for an integration
test, use `vp run test:integration <test-file>`. Reinstalling is unnecessary
when the failing command invoked either Electron Vitest config directly.

If a host-Node rebuild already replaced the native binaries, restore the
repository's Electron target from the repository root:

```bash
vp exec electron-builder install-app-deps
```

To diagnose an unfamiliar environment, compare the runtime-reported ABIs:

```bash
node -p "process.versions.modules"
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron -p "process.versions.modules"
```

Different values are expected. Do not try to make one `node-pty` binary serve
both runtimes. Keep the root addon on Electron-owned test and application
paths; the execution runtime builds its independent copy as described above. Rust Core tests and binaries are independent of this Node ABI boundary.

## Related Technical Docs

- [Architecture](ARCHITECTURE.md)
- [Lint governance](LINTING.md)
- [Engineering learnings](ENGINEERING_LEARNINGS.md)
- [Product specification](product-specs/nodex-product-spec.md)
- [Cross-feature frontend engineering conventions](FRONTEND.md)
- [Reliability model](RELIABILITY.md)
- [Security model](SECURITY.md)
- [Application release CI](release.md)
- [Nodex Mobile development](../packages/mobile/README.md)
- [Landing site operations](landing-site.md)
- [CI architecture and tier ownership](CI.md)

## Usage analytics in development

Development builds send no usage analytics and hold no analytics state. To exercise the pipeline, set
`NODEX_TELEMETRY_ENABLED=true`, which reports to the Statsig `development` tier, or
use `NODEX_TELEMETRY_ENDPOINT=<url>` alone to send to a local receiver with the preference in charge. A new event belongs in
`src/shared/product-analytics/catalog.ts`, which Main enforces, and in
[Product Analytics Behavior](product-specs/product-analytics-behavior.md). A chart belongs in
`scripts/analytics/product-dashboard.ts`.
