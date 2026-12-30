# Lint Governance

Nodex treats lint output as two different products:

- **Errors are merge gates.** They represent compiler failures, high-confidence
  correctness contracts, or a precise Nodex-owned invariant with a documented
  replacement.
- **Warnings are ratcheted.** The `correctness`, `suspicious`, and `perf`
  categories retain warning severity. Existing per-file/rule counts are allowed;
  new warnings fail without requiring unrelated cleanup.

`scripts/ci/lint-warning-baseline.json` records sorted file/rule counts, including
unused disable directives under `oxlint/unused-disable-directive`. Lower counts
also fail until `vp run lint:baseline` locks in the improvement. Fix new warnings
or use `oxlint-disable-next-line <rule> -- <reason>` for a deliberate exception;
never raise the baseline to admit new warnings. Do not add `--max-warnings 0` or
`--deny-warnings` to the canonical commands.

React Compiler coverage has a separate only-shrinks gate. Oxlint's compiler rules
are errors, but do not report every unsupported compiler construct. The coverage
checker runs the production renderer's client Babel hook with its shared compiler
options, preset filters, and source boundary, excluding tests and fixtures. It
does not use the development transform cache or infer coverage from lint success.
`scripts/ci/react-compiler-baseline.json` stores each file's `uncompiled` function
count. Multiple `CompileError` or `PipelineError` events for one function count
once; a successful compiler retry does not count as a bailout. Regressions print
source locations, function names, categories, and the compiler's reasons.

## Canonical commands

```bash
# Format plus the complete semantic gate
vp run check

# Equivalent names for tsc-rs, typed Oxlint, and Effect diagnostics
vp run check:semantic
vp run typecheck
vp run lint

# Actually execute the semantic task, bypassing the task-result cache
vp run --no-cache check:semantic

# Verify every owned TypeScript file has an actual compiler project owner
vp run verify:source-type-ownership

# Verify every module in src/ is reached from an entry point, script or package
vp run verify:module-reachability

# Lock in fixed warnings; refuses increases and leaves the baseline intact on errors
vp run lint:baseline

# Check renderer compiler coverage (also runs in CI's ui-contracts static group)
vp run react-compiler:check

# Lock in compiler coverage improvements; refuses baseline increases
vp run react-compiler:baseline

# Show every current compiler bailout, including those already baselined
vp run react-compiler:check --all

# Show every diagnostic through the ratchet
vp exec tsx scripts/ci/lint-warning-ratchet.ts --all

# Compact diagnostics for a focused investigation
vp lint --format agent
```

The three semantic names execute exactly the same command and share Vite Task's
command/input/environment cache. `check` runs `vp fmt --check` followed by that
same semantic command, so formatting does not force another semantic analysis.
Run options such as `--no-cache` precede the task name; arguments after the name
are forwarded to its command. The canonical command is
`tsc-rs --build --noEmit && tsx scripts/ci/lint-warning-ratchet.ts`;
`vp lint` alone is a focused lint investigation. The wrapper runs Oxlint once,
prints errors and warning regressions in full, and otherwise prints one warning
summary. The wrapper, shared ratchet core, and baseline are explicit semantic-task cache inputs.
A cached success and compiler incremental analysis are different measurements.

Compiler coverage runs separately because compiling the full renderer materially
adds to semantic-check time. Its Vite Task caches success by renderer source,
compiler configuration, checker, shared ratchet core, baseline, and toolchain
inputs. The CI `ui-contracts` group includes it; renderer and compiler/ratchet
input changes select that group without adding compilation to the semantic aliases.

`check:changed` runs the lint warning and React Compiler ratchets with
`--files <file>...` for changed files. File-scoped checks follow baseline
renames and fail on new or lower counts in scope, as well as baseline counts
for deleted files. The full checks also cover untouched files and lint
configuration diagnostics. Baseline updates apply to the whole repository.

Both ratchets and their updaters share baseline validation, sorted writes,
comparison, and stale-count policy. Lower counts fail until the corresponding
baseline command records them. They follow Git renames against the merge-base with `main`
(or `origin/main`) and staged or unstaged moves, including untracked destinations,
using a temporary index that leaves the contributor's index unchanged. When no
main reference is available, local moves are still detected against `HEAD`.
For the exceptional case of enabling a new rule, maintainers can explicitly run
`vp run lint:baseline --allow-baseline-growth`; it prints a warning and makes
every added count visible for review. The compiler updater uses the same exceptional
flag: `vp run react-compiler:baseline --allow-baseline-growth`. Ordinary updates
only lower counts; failed checks and rejected growth leave the baseline intact.

tsc-rs is the sole TypeScript and Effect diagnostic owner for semantic checks.
`@effect/tsgo` independently prepares the TypeScript editor runtime through
`effect-tsgo patch`. Oxlint keeps `lint.options.typeAware` enabled and
`lint.options.typeCheck` disabled so compiler diagnostics run once. No Effect
plugin is installed into Oxlint.
`reportUnusedDisableDirectives: "warn"` applies uniformly to all entrypoints.
`tooling:verify` tests actual task reuse and invalidation as well as a small typed
Program using the real policy. Its typed fixtures prove compiler errors,
type-aware rules, Effect scope, and suppressions. Ratchet fixtures prove accepted,
new, and stale warning counts; lowering and refused growth; explicit new-rule
baselines; rename carry-over; error output; and baseline/wrapper cache invalidation.
Compiler fixtures exercise actual compilation, unsupported `try/finally`, source
exclusions, new and increased function counts, stale baselines, lowering and
refused growth, rename carry-over, and task input invalidation.
Separate syntax fixtures outside the project graph still use fixture mode.

Root lint and formatting exclude `.agents/worktrees/**` and `.codex/worktrees/**`.
Each nested checkout owns its source and checks; running the primary checkout's
gate must never analyze or format another worktree. `tooling:verify` proves this
with invalid sources in isolated temporary worktrees, rejects the same invalid
syntax in owned source, and removes the exclusions to confirm both tools reach
the counterexamples.

`config/tsconfig.tooling.json` owns configuration modules, Vitest and Playwright configuration,
benchmark and test runners, and every owned script test. Production script entrypoints
belong to the Node project, including `.mts` and `.cts`. JavaScript entrypoints
retain their runtime contracts; successful Vitest transformation does not replace
a compiler project owner. Host shared tests
remain in the Node project rather than becoming Web root files; imported
transport-neutral dependencies may still legitimately appear in both graphs.
Application projects inherit shared JSX and alias settings from
`tsconfig.base.json`; settings on the solution root do not configure its children.
Landing owns its source, tests, and configuration. Every BlockNote
workspace has an independent complete checker project and a `tsconfig.build.json`
for declaration output, both executed by tsc-rs. `verify:source-type-ownership`
compares the compiler's actual file graphs with tracked and untracked source files.
CI selects this independent check for every TypeScript source or project configuration
change, including Landing. `tooling:verify` also exercises its negative
fixtures for unowned files, extension shadowing, and runnable test fixtures.
Only the raw fixtures
under `scripts/fixtures/tooling`, `scripts/fixtures/effect-boundaries`, and
`scripts/fixtures/renderer-command-boundaries` remain outside the production
solution; runnable test fixtures retain a compiler owner.

Workspace build tasks produce dependency outputs first. Per-package declaration
emission uses no incremental compiler state; Vite's task cache restores each
package's `types` and `dist`, while dependency declarations and CSS remain
fingerprinted inputs.

The compiler checks the complete owned project references and their imported
contracts, and stores checker incremental state under `.cache/typescript`. A direct
`tsc-rs --build --noEmit` run is useful to isolate compiler failures, but it does
not provide the typed lint and suppression policy of the complete gate.
Use focused tests while editing and the shared complete semantic task for handoff.

Keep IPC argument tuples and acknowledgement categories derived from their
owning tables. Registered command invocation infers the channel, with a finite
authority/protocol proof; repeating dependent generic constraints through every
async forwarding layer made native type relation checking the dominant cost.
Preserve the nominal definition and exact input/output checks when evolving
that boundary.

Unused disable directives are ratcheted warnings. Remove them when encountered
and run `vp run lint:baseline`. A real exception may use a narrow inline disable
with a concrete reason; broad file or
directory suppressions require a scoped config override and an invariant-based
rationale here.

## Agent driver boundaries

`vp run agent-drivers:verify` checks product TypeScript for driver literals outside Agent
definitions and driver-owned modules. Shared behavior uses Agent definition capabilities or
properties reported by the Runtime. The baseline records remaining literals by file
and their purpose. Run `vp run agent-drivers:verify --update` after removing literals.
The update refuses increases.

## Test timing

The warning ratchet covers `*.test.ts`, `*.test.tsx`, `*.spec.ts`, and JS/TS
helpers in `tests/e2e/`, `tests/fixtures/`, and `src/renderer/test/`. Third-party
and vendored Agent Runtime sources are excluded.

| Rule                               | Use                                                                                                                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nodex/no-explicit-test-timeout`   | Inherit [shared timeouts](../config/test-timeouts.ts) for test registrations, hooks, Testing Library queries and waits, Vitest waits and polls, and Playwright waits and retrying assertions. Pass shared budgets to Effect's `timeout`, `timeoutOption`, and `timeoutOrElse`. |
| `nodex/no-real-time-wait-in-tests` | Await a signal or observable state. Drive a test clock for timer behavior.                                                                                                                                                                                                     |
| `nodex/no-polling-loop-in-tests`   | Await a completion signal or use the runner's retrying assertions.                                                                                                                                                                                                             |
| `nodex/no-wall-clock-in-tests`     | Assert on outcomes. Keep elapsed-time budgets in stress test files and dedicated E2E `*-performance.spec.ts` or `*-benchmark.spec.ts` files.                                                                                                                                   |
| `nodex/no-test-retries`            | Keep whole-test retries in runner configuration.                                                                                                                                                                                                                               |
| `nodex/require-test-skip-reason`   | Explain skips, TODOs, and fixmes in an adjacent comment or the Playwright reason argument.                                                                                                                                                                                     |

Put a narrow disable immediately above the reported call and explain why
the exception matters. For example, a short timeout can exercise a timeout
failure or bound one attempt inside a retrying `toPass`.

```ts
// oxlint-disable-next-line nodex/no-explicit-test-timeout -- Exercise the timeout error on a condition that stays false.
const pending = vi.waitUntil(() => false, 100);
await expect(pending).rejects.toThrow(/timed out/i);
```

## Category and override matrix

The root policy is:

| Source                          | Default severity | Purpose                                                                  |
| ------------------------------- | ---------------- | ------------------------------------------------------------------------ |
| `correctness`                   | warning          | Likely defects that still need repository-specific signal review         |
| `suspicious`                    | warning          | Potentially wrong or confusing constructs                                |
| `perf`                          | warning          | Improvement opportunities whose cost depends on the runtime and hot path |
| TypeScript compiler diagnostics | error            | The program must remain type-correct                                     |
| Explicit Nodex contracts        | error            | Stable, low-false-positive project invariants                            |

Individual rules override their category. Scoped overrides override the root
rule only in the named runtime or boundary.

### Explicitly disabled heuristics

These rules are disabled because their current signal conflicts with an
accepted Nodex pattern or creates mechanical churn without a stable invariant.
The underlying risk can still be enforced later by a narrower project rule.

| Rules                                                                                    | Why they are off                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eslint/no-await-in-loop`                                                                | Core, process, migration, and test workflows often require ordered backpressure; parallelization is a semantic decision rather than a generic lint fix.                                                                     |
| `eslint/no-shadow`, `eslint/no-underscore-dangle`                                        | Decoder callbacks, reducers, generated-adjacent adapters, and test probes use local names or marked internal fields intentionally; renaming them does not improve correctness.                                              |
| `eslint/no-control-regex`, `eslint/no-empty-pattern`, `eslint/no-useless-escape`         | Protocol parsing, callback signatures, and deliberately explicit regular expressions make the generic syntax heuristic unreliable.                                                                                          |
| `eslint/no-unused-private-class-members`                                                 | It misses members that `Effect.gen({ self: this }, function* () { … })` uses. The compiler's `noUnusedLocals` in `tsconfig.base.json` reports unused private members, imports and locals exactly.                           |
| `oxc/no-map-spread`, `oxc/no-accumulating-spread`                                        | Immutable projection updates are the normal renderer/shared pattern. Syntax-only spread rules also report fixed two- or three-entry adapters; genuinely unbounded hot paths must be optimized from measured local evidence. |
| `react/no-children-prop`                                                                 | Programmatic composition and app-owned slot adapters can pass `children` explicitly; the JSX preference is not a correctness boundary.                                                                                      |
| `react/no-array-index-key`                                                               | Static SVG nodes, parser segments, and shimmers intentionally use positional identity. Editable/reorderable domain rows must carry stable ids in their model instead of relying on this syntax-only heuristic.              |
| `react/react-in-jsx-scope`                                                               | Nodex uses the modern JSX transform and does not require a runtime `React` binding.                                                                                                                                         |
| `typescript/await-thenable`                                                              | Effect-compatible and adapter-owned awaitable boundaries produce too many non-actionable diagnostics for a repository-wide contract.                                                                                        |
| `typescript/consistent-return`                                                           | Visitors, callbacks, and state transitions intentionally combine value and early-void branches; TypeScript contracts own the return shape.                                                                                  |
| `typescript/no-base-to-string`, `typescript/restrict-template-expressions`               | Diagnostics, identifiers, and view-model logging intentionally stringify typed values; boundary-specific serializers are enforced where wire stability matters.                                                             |
| `typescript/no-duplicate-type-constituents`, `typescript/no-redundant-type-constituents` | Generated/protocol projections and conditional aliases can look redundant after expansion while preserving a useful source contract.                                                                                        |
| `typescript/no-meaningless-void-operator`                                                | Explicit `void` is the accepted marker for intentionally detached or discarded results; `no-floating-promises` still guards unsafe Promise loss.                                                                            |
| `typescript/no-unnecessary-boolean-literal-compare`                                      | Explicit boolean comparisons are sometimes clearer at nullable, decoded, or policy boundaries and are not a defect.                                                                                                         |
| `typescript/no-unnecessary-type-assertion`, `typescript/no-unnecessary-type-conversion`  | Boundary adapters and test setup retain explicit intent that can disappear after type expansion; removing it mechanically is low value.                                                                                     |
| `typescript/no-unnecessary-type-parameters`, `typescript/no-unsafe-type-assertion`       | Transport helpers, schema adapters, and canonical projections use generics and narrowing assertions to express API intent; safety belongs at the runtime validation boundary.                                               |
| `typescript/no-unsafe-class-instance-assignment`                                         | It reports what Electron's own factories return, narrowed editor values, and every fake. TypeScript already checks their shape, and no Nodex contract depends on which constructor made a value.                            |
| `typescript/unbound-method`                                                              | Nodex commonly passes `this`-free capability and mock methods as values; the generic rule cannot prove those app-owned contracts.                                                                                           |
| `unicorn/consistent-function-scoping`                                                    | Keeping a helper next to the workflow that owns it is preferable to repository-wide hoisting churn.                                                                                                                         |
| `unicorn/no-array-sort`, `unicorn/no-array-reverse`                                      | In-place ordering is sometimes intentional, and many call sites already clone first; `typescript/require-array-sort-compare` separately enforces explicit sort semantics.                                                   |
| `unicorn/no-array-fill-with-reference-type`                                              | The syntax-only heuristic also reports unrelated app-owned methods named `fill`, so it cannot express the actual shared-reference risk.                                                                                     |
| `unicorn/no-new-array`                                                                   | Typed array construction and dynamic-size allocation are legitimate; literal syntax is only a style preference.                                                                                                             |
| `unicorn/no-useless-fallback-in-spread`, `unicorn/no-useless-spread`                     | Explicit fallback/spread shapes often document normalization and ownership boundaries even when a local type expansion makes them appear redundant.                                                                         |
| `unicorn/prefer-array-find`                                                              | It reports last-segment and last-match pipelines such as `filter(...).at(-1)`, where `find` is not semantically equivalent.                                                                                                 |
| `unicorn/prefer-set-has`                                                                 | Current membership catalogs are tiny fixed unions, short status-code strings, or one-shot model arrays. Allocating a Set is not a stable performance win; repeated large lookups should build a measured local index.       |

The following related heuristics retain warning severity rather than being
disabled: `typescript/no-implied-eval`, React default-prop rules, and the
remaining performance rules. Their current output is bounded and points to
potentially meaningful improvements.

`unicorn/prefer-add-event-listener` remains advisory for shared DOM targets. It
is disabled only in the named FileReader, IndexedDB, Animation, and MessagePort
adapters that exclusively own a fresh target's one handler slot and explicitly
replace or clear it. Test-only constructor/nominal class fixtures disable
`typescript/no-extraneous-class`; `src/renderer/env.d.ts` disables
`unicorn/require-module-specifiers` because `export {}` is its required module
marker. One-shot test Provider fixtures also disable
`react/jsx-no-constructed-context-values`; production providers retain the
referential-identity gate.

`unicorn/require-post-message-target-origin` also remains advisory for real
`Window.postMessage` calls, but is disabled in the Git worker, worktree worker,
and MCP App MessagePort adapters. Those APIs use Worker/MessagePort transfer-list
overloads and do not accept a target origin.

## Error contracts

Every explicit error must identify an owning invariant and an actionable
replacement. If a legitimate pattern cannot satisfy the rule, first narrow the
rule scope or add an app-owned boundary; use an inline disable only for an
isolated exception and state why.

| Rules                                                                                                                                                                                                                                                                        | Scope and invariant                                   | Remediation                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eslint/no-extra-boolean-cast`, `eslint/no-unreachable`, `eslint/no-unsafe-finally`, `eslint/no-unsafe-optional-chaining`, `oxc/const-comparisons`, `typescript/no-misused-spread`, `typescript/no-unsafe-enum-comparison`                                                   | Repository-wide high-confidence correctness failures  | Rewrite the control flow or operation so its runtime and type behavior are explicit. Tests may opt out of the two unsafe rules when probing nullable/failure behavior.                                                                                                                                                                                                                                |
| `eslint/no-extend-native`, `eslint/no-unmodified-loop-condition`, `eslint/require-yield`, `typescript/no-non-null-asserted-optional-chain`                                                                                                                                   | Repository-wide control-flow and global-state honesty | Never patch built-in prototypes; tests that deliberately pollute one use `Reflect.defineProperty` and restore it in `finally`. Change a loop's condition inside the loop or exit explicitly. Use `Effect.sync` or a plain function when a generator never yields. Narrow or assert before using an optional chain's result.                                                                           |
| `eslint/no-unused-vars`, `eslint/no-useless-rename`, `typescript/no-generated-empty-object-type`, `typescript/no-unnecessary-template-expression`, `typescript/no-unnecessary-type-arguments`, `unicorn/prefer-string-starts-ends-with`, `unicorn/require-module-specifiers` | Repository-wide dead and redundant code               | Delete the unused binding, import, default type argument or redundant syntax. A binding a signature or rest projection requires starts with `_`; an empty object type is `Record<string, never>`.                                                                                                                                                                                                     |
| `eslint/preserve-caught-error`                                                                                                                                                                                                                                               | Repository-wide causal error chains                   | Wrap failures with `{ cause: error }`; use `AggregateError` when primary and cleanup failures must both remain inspectable.                                                                                                                                                                                                                                                                           |
| `typescript/no-floating-promises`                                                                                                                                                                                                                                            | Repository-wide async ownership                       | Await the Promise, return it, attach an intentional rejection handler, or use explicit `void` only when the lifecycle is intentionally detached.                                                                                                                                                                                                                                                      |
| `typescript/require-array-sort-compare`                                                                                                                                                                                                                                      | Repository-wide deterministic ordering                | Supply a comparator that expresses numeric, lexical, timestamp, rank, or domain order.                                                                                                                                                                                                                                                                                                                |
| `nodex/no-manual-effect-runtime-in-tests`                                                                                                                                                                                                                                    | Effect tests                                          | Use `@effect/vitest` and its managed test runtime instead of `Effect.runPromise` or `ManagedRuntime.make`.                                                                                                                                                                                                                                                                                            |
| `nodex/no-ambient-profile-authority`                                                                                                                                                                                                                                         | Main Profile settings modules                         | Consume the immutable settings path and environment snapshot from `MainConfig`; never rediscover them from the OS home, current directory, or mutable process globals.                                                                                                                                                                                                                                |
| `nodex/no-native-title-tooltip`                                                                                                                                                                                                                                              | Intrinsic JSX elements                                | Use `NodexTooltip` or an app-owned primitive with a `tooltip` prop; native `title` timing and styling are not product UI.                                                                                                                                                                                                                                                                             |
| `nodex/no-bare-rename`                                                                                                                                                                                                                                                       | Main and Agent Runtime source                         | Rename Node paths with `renamePath` or `renamePathSync` from `windows-file-holds`, which outlast a Windows scanner or exiting process briefly holding the file. Effect `FileSystem.rename` already does through the platform `NodeServices`.                                                                                                                                                          |
| `nodex/no-direct-file-panel`                                                                                                                                                                                                                                                 | Main source                                           | Ask with `chooseFiles` or `chooseDestination` of `ElectronDesktop`. macOS puts a file panel away with its window, and Electron then answers as if someone had pressed the panel's button.                                                                                                                                                                                                             |
| `@tanstack/query/*` rules in `tanstackQueryRules`                                                                                                                                                                                                                            | TanStack Query consumers                              | Use stable clients/dependencies, preserve option ordering, avoid rest destructuring, and return a real query value.                                                                                                                                                                                                                                                                                   |
| `no-restricted-imports`                                                                                                                                                                                                                                                      | Renderer and renderer tests                           | Import app-owned context menus/icons, and import the owning block-document module directly in tests. The app-owned implementation modules are the scoped escape boundary.                                                                                                                                                                                                                             |
| `react/exhaustive-deps`, `react/rules-of-hooks`                                                                                                                                                                                                                              | Renderer                                              | Preserve Hook call order and declare every reactive dependency; move non-reactive work behind the appropriate event or owner boundary.                                                                                                                                                                                                                                                                |
| `reactCompilerRules` in `vite.config.ts` (`react/refs`, `react/set-state-in-effect`, `react/exhaustive-effect-dependencies`, `react/purity`, `react/static-components` and the other React Compiler diagnostics)                                                             | Renderer components and hooks stay compilable         | React Compiler skips any component that breaks these, so the rule is an optimization contract. Follow the render-purity rules in [FRONTEND.md](FRONTEND.md): derive values or adjust state from changed inputs during render, read latest values through Effect Events, keep refs out of render and move impure calls to owners. Never use `"use no memo"`, a disable comment or a fake read to pass. |
| `react/iframe-missing-sandbox`                                                                                                                                                                                                                                               | Renderer embedded documents                           | Add the narrowest functional iframe sandbox and verify the embedded document in Electron; never grant capabilities merely to silence the rule.                                                                                                                                                                                                                                                        |
| `react/jsx-no-constructed-context-values`                                                                                                                                                                                                                                    | Renderer Context providers                            | Reuse a static value or memoize the provider contract from its primitive dependencies so consumers do not observe false identity changes.                                                                                                                                                                                                                                                             |
| `react/no-unstable-nested-components`                                                                                                                                                                                                                                        | Renderer reconciliation identity                      | Never create a component type during another component's render. Data-bearing render-prop callbacks are allowed because their receiving owner controls lazy invocation.                                                                                                                                                                                                                               |
| `react/only-export-components`                                                                                                                                                                                                                                               | Workbench Fast Refresh boundaries                     | Keep component exports separate from non-component values, or move shared values to an owning helper module.                                                                                                                                                                                                                                                                                          |
| `better-tailwindcss/no-conflicting-classes`, `better-tailwindcss/no-unknown-classes`                                                                                                                                                                                         | Opt-in Tailwind repair command                        | Resolve conflicting utilities or use the documented app-owned class namespace. The plugin remains opt-in because its complete analysis is materially heavier.                                                                                                                                                                                                                                         |

`config/tsconfig.effect.json` scopes the Effect recommended and native diagnostics to
all Main modules, the companion package, and explicit process entries. Generated
companion contracts retain their exclusion. Rules outside that scope
are disabled explicitly; renderer and shared contracts retain their own
execution model. Its error rules guard invalid Effect types and control flow:
`class-self-mismatch`, `effect-fn-implicit-any`, `floating-effect`,
`floating-effect-in-vitest`, `missing-effect-context`, `missing-effect-error`,
`missing-layer-context`, `missing-return-yield-star`,
`missing-star-in-yield-effect-gen`, `non-object-effect-service-type`,
`overridden-schema-constructor`, `schema-literal-non-finite`, and
`schema-opaque-instance-member`. Compiler configuration and
`@effect-diagnostics` directives use the corresponding camelCase names.
Follow the rule's Effect-aware diagnostic;
Node/platform access belongs in `src/main/platform`, the companion protocol package's internal
platform seam, or an explicitly allowlisted process entry. Only those frontiers disable the two
intentional warnings (`global-random` and `node-builtin-import`).

API stability diagnostics remain enabled. `allowedUnstableApis` names the
admitted Node platform and test bindings, filesystem/path/stdio/platform-error
primitives, the scoped LayerMap family, and the process Adapter APIs. This
removes repeated notices for accepted dependencies; the Effect boundary gate
still decides where those imports and runtime operations may appear. New area
APIs require an explicit review instead of a blanket stability suppression.
Pure synchronous Schema helpers retain ordinary TypeScript execution, so
`schemaSync` is disabled. `schemaSyncInEffect` remains advisory where a decoder
must compose failure inside an Effect workflow.

`preferEffectArray`, `preferEffectRecord`, and `preferEffectString` are disabled:
ordinary native collection and string operations remain valid pure computation
inside Main Modules. Other new editor diagnostics remain advisory within the
control-plane scope.

## Maintenance

After upgrading Vite+, Oxlint, tsc-rs, TypeScript, or `@effect/tsgo`:

1. Run `vp lint --format json` and group new
   warnings by rule and runtime.
2. Keep a new warning when samples are actionable and the output remains
   bounded. Do not promote it merely because it is new.
3. Disable a heuristic only after representative samples show an accepted Nodex
   pattern or consistently non-actionable output, and record the reason above.
4. Promote a rule to error only after fixing existing violations and documenting
   its invariant, scope, remediation, and escape boundary.
5. Add a focused `tooling:verify` fixture for every Nodex-owned rule or gate
   behavior. Lock in warning fixes with `vp run lint:baseline`; baseline growth
   requires the explicit new-rule review described above.
6. Review the Effect editor and compiler diagnostic generations separately:
   `@effect/tsgo` upgrades the editor runtime, while tsc-rs embeds its own port.
   Review new upstream rules against `config/tsconfig.effect.json`; preserve the explicit
   outside-scope defaults and the platform exceptions.
