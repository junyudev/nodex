# Paid Agent smoke tests

Paid Agent smoke tests are local, explicit canaries for the boundary between a
Agent using a live provider and Nodex's production Electron composition.
They run on macOS using the staged Agent runtime. They are not part of CI, release
certification, or the ordinary deterministic E2E suite. See [Agent runtime testing](./agent-runtime-testing.md) for how this
paid boundary fits with deterministic model and app-server fixtures.

## Running one case

The word `paid` in the command is the quota authorization. No additional
environment-variable gate is required. Every invocation must select exactly
one case:

```bash
vp run agent:smoke:paid --case file
vp run agent:smoke:paid --case browser
vp run agent:smoke:paid --case subagent
vp run agent:smoke:paid --case inbox-image
vp run agent:smoke:paid --case browser-discovery --provider codex
vp run agent:smoke:paid --case browser-discovery --provider deepseek --api-key-file "$HOME/.config/nodex/deepseek.key"
vp run agent:smoke:paid --case browser-discovery --provider custom --base-url https://gateway.example --model <model-id> --api-key-file <owner-only key file>
```

The runner rejects unknown arguments before staging or building anything. It
also refuses CI, forces one Playwright worker with no retries, validates the
credential source, and prints the selected provider, execution profile and
expected logical Agent executions. It stages the real Agent and Browser
runtimes and builds Core and Electron before launching the case.

`--provider codex` is the default. The `browser-discovery` case also accepts
`--provider deepseek`. Supply `--api-key-file` with the path to an owner-only
file containing the DeepSeek API key (`chmod 600`). The disposable Electron
Profile connects the key through the same operation as Model Settings, using
the DeepSeek international endpoint and the Codex driver. `--provider custom`
connects any compatible endpoint the same way: pass its `--base-url` and the
`--model` to select, and the case runs at High effort.

The Codex source credential defaults to `~/.codex/auth.json`; `CODEX_HOME` may point
at another source Codex home. Only authentication is copied into a disposable
Profile; user MCP servers, shell environment policy, and other portable config
are deliberately excluded. Codex still discovers user-level `~/.agents/skills`
by design, so the disposable Profile disables only the competing `agent-browser`
and `qa-testing` skill names. Other bundled skills and Desktop tool plugin skills
reconciled by Nodex remain available. The Browser case fails fast unless the
namespaced `browser:control-browsers` skill is present and the competing
skill is absent. File and Browser canaries also disable both multi-agent protocol
versions so Luna sees only the capabilities those cases exercise. Browser
discovery gives both providers a disposable host home to exclude ambient user
skills. The subagent canary leaves protocol selection to Terra's model
metadata and verifies the resulting child topology. Never point Nodex development directly at a live Profile.

## Case contract

| Case                | Exact profile                               | Expected logical executions | Unique boundary                                                                 |
| ------------------- | ------------------------------------------- | --------------------------: | ------------------------------------------------------------------------------- |
| `file`              | GPT-5.6 Luna / Max / Standard               |                      1 root | Real provider → file or shell tool → exact owned bytes → canonical thread/UI    |
| `browser`           | GPT-5.6 Luna / Max / Standard               |                      1 root | Real provider → Browser Use/IAB → loopback HTTP fixture → canonical MCP item/UI |
| `subagent`          | GPT-5.6 Terra / Medium / Standard           |            1 root + 1 child | Real provider → one child → child filesystem result → bounded Done state/UI     |
| `inbox-image`       | GPT-6 Luna / High / Standard                |                      1 root | Explicit Inbox suggestion → attached image → live model readback                |
| `browser-discovery` | GPT-6 Luna / Max or an API-key model / High |                      1 root | Plain request → Browser skill and JavaScript setup → loopback passphrase        |

“Logical execution” means a root or child Agent execution. The expected count
is verified after completion; it is topology evidence, not a hard
pre-execution quota cap. Tool loops may make multiple upstream provider
requests, so the table is not a promise about the provider's internal request
count. The subagent case reads identity, count, and Active/Done state from the
canonical Subagent overview used by the renderer. A root transcript snapshot is
message history evidence and is never treated as topology authority.

Codex cases preflight a signed-in ChatGPT subscription. API-key cases require
the connected Codex instance to advertise the selected model (`deepseek-flash`
for DeepSeek) and High effort. Browser discovery selects the exact profile through the Composer and
cross-checks the durable Run and its native Codex rollout. Both discovery
profiles use Standard service tier. Other cases check their resolved profile
through the Thread or Inbox suggestion that owns the execution. Rollout
checks use the canonical root Turn id because the root Thread can also record
descendant work.

Browser discovery sends a plain Chinese request containing only the loopback
fixture URL, the request for its passphrase, and a final marker. The native
rollout must show the Browser skill being read or invoked, a JavaScript call
that imports the Browser client and calls `setupBrowserRuntime`, and a final
assistant reply containing both the passphrase and marker. At most three tool
calls may precede Browser setup. They may include tool search and a skill
read. MCP resource probes and shell probes involving `/Applications`, `ps`,
`lsof`, `nodex --help`, or `--remote-debugging` fail the case. The fixture and
in-app Browser state confirm the page visit.

## Evidence and cleanup

Each run writes beneath:

```text
runs.local/paid-agent-smoke/<UTC timestamp>-<case>[-<discovery provider>]/
```

The result contains Playwright trace-on-failure data plus a final screenshot,
an independent bounded `runtime.log`, and `evidence.json`. The JSON evidence includes only
allowlisted execution facts: case, sanitized account type/plan, expected and resolved profile,
thread identities, expected topology, duration, tool/status facts, and
case-owned hashes or topology. The Browser discovery block records the
provider and model, count and kinds of calls before JavaScript setup, and
whether a tool returned the Browser skill instructions. A null count means
setup was not observed. On failure, the runner still records the discovery
facts available from the Thread. Tool arguments, prompts, and page URLs are
excluded from the JSON for this case, which may contain the fixture origin.
First-submission evidence records only timing,
blank/duplicate frame counts, final row count, and distinct client-identity count;
it never records prompt text. Every paid case requires a visible user row before
waiting for Session-to-Thread binding and requires zero blank or duplicate frames.
Other cases can also include a bounded, allowlisted rollout summary on
failure when a Thread exists. It does not copy authentication,
full rollout files, or user Profile data. The screenshot, trace, or runtime log may contain
the synthetic canary prompt and its random markers; treat the artifact folder
as local test evidence.

Even on failure, the harness extracts evidence and independently removes the
copied credential before disposing the rest of the Profile. If broader cleanup
must retain a diagnostic Profile, it contains no `auth.json`. A paid case never
retries or resends a prompt automatically.

## Why this is not a seed Profile or a skill

Scenario seeds own authoritative product data. The Agent execution profile is
a runtime catalog choice stored by the Composer, so encoding Luna or Terra in
a Core seed would create a second, misleading authority. The dedicated runner
is the reusable entry point: it owns consent, expected topology, runtime staging,
case selection, and artifacts in one place. A separate skill would only wrap
the same command and make authorization less obvious.

For ordinary Agent workflow iteration, run `vp run agent:smoke:scripted`. Run a
paid canary only when the real provider, subscription account, provider catalog,
or production transport is the evidence under review.

## Nodex CLI case — TBD, not runnable

A future CLI canary should ask the Agent to invoke the packaged `nodex` binary
through a real shell, route it to the same disposable Profile and Project, use
a stable JSON command to read a pre-seeded nonce or perform one owned semantic
mutation, observe the same result through Core/UI, and clean it up.

Do not add a skipped Playwright case or a runnable `nodex-cli` enum value until
all of these are settled: packaged-binary discovery, child `PATH` and
`NODEX_HOME` routing, the stable `--json` command, same-Core concurrency
semantics, and deterministic mutation cleanup.
