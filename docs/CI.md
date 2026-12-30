# Continuous integration

Nodex separates merge feedback, deterministic reliability coverage, scale
signals, and release certification. A test belongs to the cheapest layer that
can prove its contract; a curated Electron Playwright set covers core product
workflows in Nightly CI, with the full suite available for local diagnostics.

## Workflow tiers

- `.github/workflows/ci-main.yml` verifies landed changes after the fast local
  check. It selects static groups, application suites, affected Rust crates,
  protocol contracts, and native Windows x64 coverage from
  the newest green Main CI ancestor to the tested `main` commit. One push run
  stays active while GitHub keeps the newest push pending. Comparing against
  the last green commit covers intervening changes even when a pending run is
  replaced. Main CI runs the full plan when it cannot find a trusted green
  ancestor. Manual runs have independent concurrency groups.
- `.github/workflows/ci.yml` offers the same selected gates on optional pull
  requests and merge groups, with `required` as their aggregate result.
  Pull requests compare against their PR base. Merge groups compare
  `base_sha` and `head_sha` to cover combined changes. New PR updates supersede
  earlier runs for that PR. Each merge group has its own concurrency key.
  Drafts without `ci:full` select only relevant source-ownership and CI
  contracts. The run summary marks the reduced plan. Marking the PR ready or
  adding `ci:full` reruns classification with the ordinary selection.
- `.github/workflows/ci-nightly.yml` runs every deterministic static and Rust
  gate, all default application suites including browser on Linux and
  standard `macos-26`, and the deep `nightly` tier (`vp run test:nightly`) on
  Linux. Two macOS application suites can run at once, leaving
  three macOS slots for stress, runtime contracts, and curated Electron E2E.
  The `nightly complete` aggregate requires all of these jobs. Paid-agent and
  UI performance tests remain excluded.
- `.github/workflows/codeql.yml` scans GitHub Actions, JavaScript/TypeScript and
  Rust weekly and on manual dispatch, so security scanning never competes with
  verification for runner slots. CodeQL default setup stays off; GitHub rejects
  this workflow's uploads while it is on.
- `.github/workflows/performance.yml` is the weekly owner for Core runtime
  benchmarks and explicitly ignored scale contracts. Performance regressions
  are diagnosed below Electron rather than through UI timings.
- `_certify-release-source.yml` runs the full deterministic source and runtime
  gates for an exact release SHA without signing secrets. Its `release-source`
  environment and shared protected-main guard dominate every reusable consumer
  before the SHA is checked out or executed. It issues a SHA-and-tree-bound
  certificate. Nightly and Rehearsal distributions refuse to
  build unless that certificate matches the checked out Git tree.
- `_macos-distribution.yml` owns signing, notarization, packaged CLI/Core
  probes, application startup, architecture bundles, and certificate
  propagation. The packaged startup probe requires a valid Core descriptor;
  merely keeping an Electron process alive is not sufficient.
- `_windows-distribution.yml` owns both native Windows installer builds and the
  installed-app startup/upgrade/uninstall probes. Official callers require the
  same source certificate and identity as macOS. All three architectures must
  succeed before protected signing, Bundle assembly, and promotion.

Nightly certification supplies exhaustive exact-SHA evidence. Stable promotion
verifies the published Nightly and reuses its build outputs. Main CI checks that
source version surfaces agree and that `CHANGELOG.md` and the change files under
`changes/` are well formed.

Every aggregate gate fails closed: a selected job must succeed; skipped,
cancelled, missing, and failed results are rejected. Manual PR/Main dispatch
can request full deterministic source coverage, but still cannot select
Electron E2E, stress, performance, or macOS runtime in the merge loop.

**Retry Runner Shortages** reruns failed jobs in the original Main CI, Nightly
Reliability CI, Nightly Release, Release, or Distribution Rehearsal run on
`main` when GitHub confirms that a hosted runner was never assigned and any other
failures came from downstream aggregate checks. The retry preserves completed
work and retained artifacts. It leaves a Nightly Release to a later run of that
workflow, which resolves the newest verified candidate. The decision is recorded
in the retry job summary, and automatic retries stop at eight total
attempts, enough for a macOS shortage of about two hours.

## Main CI verdict

The `main complete` summary and the `main-ci-verdict` artifact carry the same
JSON. Version 1 contains `runId`, `runAttempt`, `status` (`success` or `failure`),
`range`, `commits` (oldest first, each with `sha`, `subject`, and Git `author`), `failingGates`
(each with `id` and `result`), and `failingJobs` (each with `name`, `result`,
`url`, `failedSteps`, and `failedTests`). Read the named artifact from the
current run attempt. It is replaced on reruns.

A `range` has `baseSha`, `headSha` and `basis`. Use `last-green` for complete
range attribution. When GitHub history cannot identify a trusted base,
`push-before` records the available push range, or `head-only` records just
the tested commit. Both fallbacks trigger full verification. Use the range
basis before routing failures automatically. A null `failingJobs` or
`failedTests` means GitHub evidence could not be read. An empty list means
that no matching job or named test failure was found. Test names come from
recognized Vitest, Cargo and nextest failure lines.

### Red-main issue

When verification fails on a push to `main`, the aggregate job opens a
`main-ci-red` issue with the verdict and run link, creating the label as needed.
Further red runs add their verdicts to the open issue. A green push comments
with the verified commit and run, then closes the issue. Cancelled runs and
manual dispatches leave the issue alone. A new issue starts Nodex's fix-forward
automation. Only the aggregate job has issue-write permission.

## Windows tier

For Main CI, optional PRs, and merge groups, the classifier selects one x64 job for
changes to native Rust, Windows platform boundaries, process, path or shell
handling, packaged runtime and installer inputs, or the Windows workflows.
The job checks the native platform library, packaged runtime staging,
installer maintenance and Core named pipes, and Windows Desktop Tools under
Electron.

`.github/workflows/windows.yml` runs the Rust workspace and application unit,
Core-client, Main, renderer and integration suites. The schedule and
`codex/windows-**` pushes run on `windows-latest` (x64). Manual dispatch defaults to
`arch=x64` and accepts `arch=arm64` to run all suites on `windows-11-arm`.
The workflow also builds, silently installs, and probes the unsigned NSIS installer
on the selected native runner, then uploads it as a workflow artifact with updates
disabled. Set `installer_run_id` and the matching `arch` to re-probe an installer
without rebuilding.
These jobs use no signing credentials and publish neither a Release nor an
update feed.

`.github/workflows/windows-update-canary.yml` runs daily, or on dispatch with a
`from` Nightly tag, on `windows-latest`. It takes the path a person takes against
published builds: it installs the newest older Nightly whose Component pins
differ from the update the live Nightly feed serves, starts it from its
installation directory as the Start menu shortcut does, with the runner's default
Profile, installs every Component, and chooses the Nightly channel. After a restart the app's own check downloads
the update and prepares the changed Components; the canary requires them in the
Component store and named in `next.json` before Restart to update. The updated
app must relaunch once and install them with their download sources unreachable.
Desktop Tools must register the browser extension's native host for Chrome and
Edge, withdraw it when turned off, and register it again when turned back on.

The updated app then runs Computer Use without a model account: Codex signs in
with an API key for a scripted local model whose turn asks the JavaScript session
to type into Notepad. The chat uses Ask for approval, so Codex's Windows sandbox
is set up first. The chat must ask "Allow Nodex to use Notepad?"; once approved,
the helper's keystrokes must change Notepad's text. The browser extension's own
connection needs a signed-in ChatGPT extension and stays a manual check. The job
uploads its result, the approval screenshot and the Profile's logs.

The packaged probe requires the exact Electron host's ready isolated-run claim,
a compatible Core descriptor with a named-pipe endpoint, the installed Core's
artifact digest, a successful authenticated Core handshake, and a completed Agent
Runtime execution handshake using verified standalone Node. The isolated probe
explicitly starts the otherwise lazy execution process without provider credentials.
Its bounded readiness record binds the exact host PID and isolated run ID and contains
only execution identity and Node provenance. Electron process
liveness alone cannot pass. It shuts down the owned Core generation, silently
uninstalls, and rejects remaining installation files, protocol registration or
shortcuts. Startup diagnostics remain a separate artifact from the installer.
See [the Windows release runbook](release-windows.md).

Test ownership, discovery and prerequisites live together in `config/test-suites.ts`.
The typed suite planner selects Rust setup; each suite prepares its own native
artifacts before execution. Main and integration use Electron's Node ABI on both
Windows CPUs and the runners' interactive desktop; Xvfb is Linux-only.

The native Rust setup verifies the MSVC host CPU and caches Cargo dependency
sources by runner architecture, toolchain and lockfile. Writable Cargo targets
remain independent per job; a dependency cache hit never substitutes for a build
or test. Application installs use the shared Vite+ dependency cache.

## Affected test selection

`CiGatePlan` owns both suite selection and one of three test modes:

- `none`: no application test suite is selected.
- `related`: source ownership selects suites related to safe, repository-relative
  changed paths. Renderer work normally selects `unit`, `renderer`, and `browser`;
  Main/Core/Shared paths select their runtime consumers. A nightly suite runs
  when its file, same-named source, or same-named default test changes in the
  same directory.
- `full`: dependency, configuration, deleted-path, unknown, and explicit-full
  changes run every selected suite's default tier. Deleted source paths fail
  closed because they cannot participate in Vitest's import graph.

Pre-merge and Main CI use the classifier to choose suites, then validate every
default file and each related nightly file in the selected suites through the
test result cache. A file with missing, changed, or unobservable inputs
executes. Browser shards execute their assigned files and cache per shard.
Nightly CI and release certification run the complete default and `nightly`
tiers independently, including cross-cutting nightly matrices.

Linux CI splits browser into three dedicated shards and splits unit, renderer,
Core-client, and Agent Runtime into two shards each by repository-relative file
path. Adding a test does not move existing files. Non-browser shards and shorter
suites share jobs to stay within budget on every plan. Each selected shard must
succeed independently of cache reuse.

The reusable application matrix owns `unit`, `effect-codex`, `agent-runtime`,
`core-client`, `main`, `renderer`, `integration`, and `browser`. Browser is a
Vitest suite with a managed Chromium prerequisite. Main and integration
continue to run through Electron's Node ABI so native addons are exercised by
the correct runtime. Application cells do not regenerate third-party notices or
other build resources; the generated static contract and real build/package
flows own those artifacts.

Browser contracts use Playwright's locked full Chromium through the `chromium`
channel in both headed and headless runs. The browser revision remains tied to
the lockfile; the system Chrome installation is not a prerequisite.

The Linux CI browser runner collects retired isolated test realms after each
completed file. Chromium can retain their shared-memory objects in anonymous
`memfd` storage, which the upstream `/tmp` free-space guard cannot observe.
The versioned Vitest patch makes `VITEST_CHROMIUM_GC_FORCE` bypass that disk guard;
the typed suite runner enables it only for Linux browser contracts. Collection
uses the existing CDP cleanup and remains best effort, with success or failure
visible in `vitest:browser:gc` diagnostics. Other suites and local browser
commands keep their normal environment.
When upgrading Vitest, preserve this cleanup contract or replace it with verified
upstream behavior, and inspect the uploaded live resource evidence.

Linux Chromium setup bounds system dependency installation to eight minutes.
Before a timed-out install may retry browser-only, its owned process groups,
including root-owned package-manager descendants, must stop. Cleanup uses
noninteractive `sudo` only for that installer and fails closed if ownership or
termination cannot be verified; cancellation errors never permit a fallback.
The browser suite still validates the installed Chromium and host libraries.

Browser CI records Playwright process and Vitest browser transport/provider
diagnostics, dependency optimization, and HMR through
`DEBUG=pw:browser,vitest:browser*,vite:deps,vite:hmr`. Passive CI listeners record
outer-page navigation, page/context closure, browser disconnection, and HTTP
server errors or closure. Session identity and page/browser state distinguish
these events from normal per-file iframe replacement; browser API disconnect
logs retain the WebSocket close code and reason. Failed Linux browser jobs also print
runner memory, filesystem space and inodes, and process RSS after failure.
Available cgroup counters also retain OOM events, peak memory and the memory limit.
The Linux browser job's existing one-second process sampler retains live shared
memory, mapped-region counts and kernel limits, and process-resource evidence in the uploaded timing artifact's
`*-browser-resources.jsonl` file.

CI implementation changes are routed by the same ownership rule. Ordinary
workflow orchestration runs CI contracts only; changing
`_app-tests.yml`, `_rust-checks.yml`, or `_static-checks.yml` additionally runs
the complete reusable owner it can affect. Changes confined to `scripts/ci`
run types, source ownership, CI contracts, and the Node unit suite. Unknown paths
still fail closed to every deterministic source gate.

Every TypeScript source or project configuration change selects the lightweight
`source-ownership` static group. It compares the actual compiler graphs with the
owned source inventory, so independently routed Landing changes
cannot introduce files outside their checker projects. Landing source changes
retain their own build and test owners alongside this check. The same group runs
`verify:module-reachability`, which fails when a module in `src/` is reached only
by tests or by nothing at all.

Documentation paths do not widen an accompanying executable change. A source,
dependency, or workflow edit with its owning documentation therefore receives
the same plan as the executable edit alone; docs-only and landing-plus-docs
remain explicit narrow plans.

A test file's repository naming convention determines its owning suite. The
`stress` tier (`*.stress.*`) runs in Nightly CI and release certification.
Vitest configuration, TypeScript project configuration, lockfiles, CI
orchestration, and deleted source files promote selection to `full`.

## Static jobs

The reusable workflow schedules types, UI contracts, startup bundles, repository
contracts, and tooling contracts (`vp run tooling:verify`, selected only for
tooling, lint, workflow, config, and dependency changes) in separate Linux jobs.
The `startup-bundles` group bundles all of the application's own JavaScript, the
Agent Runtime and the other Node programs included, and runs every check that
follows a production build (`vp run startup-bundles:verify`): the renderer
bootstrap and startup closure budgets, and that what stays loaded is ASCII. Any
change to application or package source, bundler configuration, or JavaScript
dependencies selects it, so a budget overrun or a dependency that breaks the
build fails before it lands rather than in a later local or Nightly build.
The local fast check leaves it to CI, because the production build replaces the
checkout's `out/` that a running development app serves. Selected
source ownership, CI contracts, dependency security, generated resources, and
landing checks share one job and one dependency install. Each group still
reports its own command timing, and the shared job fails if any selected check
fails.

## Dependency security

The `dependency-security` static group checks production, development, optional,
and transitive JavaScript dependencies through the pinned package manager.
Workspace manifest, lockfile, `pnpm-workspace.yaml`, and `.npmrc` changes select
the audit, including when they accompany application edits.

- **Introduced scope** applies to PR and Main CI with a comparison base and to
  the fast `vp run check:changed`. The audit fails on unaccepted advisories
  affecting package versions added to the lockfile since the base. It skips the
  registry when the change adds no package versions. When it queries the
  registry, it reports findings on unchanged versions without failing the
  change and adds warning annotations in GitHub Actions.
- **Complete scope** applies to Nightly Reliability CI, release-source
  certification, full CI plans without a comparison base, and local
  `vp run verify:static` and `vp run verify:source`. A selected audit under
  `vp run check:changed --full` also uses complete scope. The complete audit
  fails on any unaccepted finding and catches new advisories in unchanged
  dependency versions.

Both scopes honor the [accepted advisory policy](SECURITY.md#dependency-maintenance).
Registry queries use current advisory data, are uncached, and fail closed.

## Rust lanes

`_rust-checks.yml` runs formatting, Clippy, nextest/Rustdoc, and protocol
verification as independent jobs. Formatting remains workspace-wide, and
nextest covers the Store migration tests inside `nodex-core` without running
them a second time. For ordinary crate changes, Clippy and tests resolve the
directly changed workspace package plus every transitive reverse dependent
from `cargo metadata`. Root manifests, lockfiles, toolchains, unknown crate
paths, dependencies, explicit-full runs, nightly, and release certification
fail closed to the whole workspace.

Canonical local commands remain in `package.json`:

- `vp run core:test:pr`: workspace nextest plus Rustdoc contracts.
- `vp run core:test:migration`: focused local runner for `nodex-core` `infrastructure::` migration tests.
- `vp run core:test:scale`: explicitly named ignored scale contracts.
- `vp run core:test`: complete local Rust verification.

Every ignored Rust test is listed in `.config/ci/ignored-rust-tests.json` and
must have a direct package-script owner. `vp run
ci:verify-ignored-rust-tests` prevents silent drift.

## Electron E2E

`vp run test:e2e:nightly` rebuilds and runs individual cases tagged `@automatic`
in Nightly CI and locally. It uses one worker and excludes paid Agent and
performance cases. The job stages the locked runtime for scripted Agent tests,
retains failure traces and error contexts in `test-results/`, and uploads failure
diagnostics and command timings. See [development documentation](development.md)
for admission criteria and the [E2E triage table](../tests/e2e/TRIAGE.md) for other cases.

`vp run test:e2e` and `vp run test:e2e:performance` remain local diagnostics for
the production Electron/preload/Main/Core composition. PR, Main, Performance,
and release certification do not run Electron E2E.

The native PTY integration contract runs under Electron with a test-owned shell
home and startup file. It registers its observation before process creation,
checks a controlled startup gate, and waits for shell readiness before writing
commands. Output and exit are acknowledged by live events with bounded failure
diagnostics; personal shell configuration, sleep polling, and consumer scheduling
are not test prerequisites. Effect test clocks remain reserved for application
timing contracts; native process readiness uses the live clock.

Each scenario owns a disposable Profile with isolated Nodex/Core/Electron
state. The local-only [`agent:smoke:paid`](paid-agent-smoke.md) runner is the
only subscription-backed Agent E2E entry point; invoking it with one explicit
case is the user approval. CI must never invoke it.
Native DnD tests must continue to use the realistic mouse helper described in
`AGENTS.md`; direct typed-transfer tests remain the scalable convergence owner.

## Caches and timing evidence

Rust-bearing jobs use sccache through `.github/actions/setup-rust-ci`, the only
place that enables it. The cache only saves time: when sccache cannot be
downloaded after a retry, the job builds uncached with a warning. Browser
Vitest jobs use `.github/actions/setup-playwright`, keyed from the lockfile and
package manifest. Mutable Stores and Cargo target directories are not treated
as correctness caches.

Application CI archives only passing-input records and audit history.
The cache key includes suite, shard, runner image, and runtime versions. GitHub
looks on the current ref before falling back to the base or default branch.
PR runs publish to their merge ref, and Main pushes publish to `main`.
Archives are capped at 8 MiB compressed per shard and refreshed when there
is new passing evidence or an audit invalidates the prior archive. An
invalidated shard runs every file again and warns instead of failing. Set the
`NODEX_TEST_CACHE` Actions variable to `off` to execute every file in the same
matrix. Each shard logs its hit and execution counts and raw and compressed sizes.

Wrap meaningful commands with `scripts/ci/run-timed.ts`. Historical workflow
evidence is available through:

```bash
vp run ci:report-timings -- \
  --workflow CI \
  --limit 20 \
  --output notes.local/ci-timings.json
```

Compare repeated successful first attempts before changing tiers, workers,
runner sizes, or artifact topology; keep failure and cancellation rates visible
alongside p50/p90 timing.
