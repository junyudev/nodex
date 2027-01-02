# Configuration

## Resolution

Desktop preferences use TOML, while Profile selection and runtime infrastructure
settings have different authorities. Bootstrap reads only `server.home` from
the user config and nearest project config to select a Profile. After that
selection, Desktop preferences come exclusively from the selected Profile's
`config.toml`. Core-owned Remote access uses the separate Profile configuration
[below](#personal-remote-access). The executable readers and behavioral tests under
`src/main/settings/` are the source of truth for accepted keys, bounds,
defaults, and override reporting.

Profile home resolves in this order:

1. nonblank `NODEX_HOME`;
2. `server.home` in the nearest `.nodex/config.toml` found from the current
   directory;
3. `server.home` in `~/.nodex/config.toml`;
4. the default `~/.nodex` home.

## Personal Remote access

Core owns the selected Profile's private listener configuration in
`team-transport/remote-access.json`: `enabled`, the required `peer_policy: "private"`,
and an IP socket `address` including its port. It may also retain a private pair of
absolute `cert` and `key` paths for a configured certificate. The public listener
intent exposes only `enabled` and `address`. The default is disabled with
`0.0.0.0:0`. Desktop settings and `nodex space remote-access on|off` share this
owner, including when Desktop is closed. A successful private listener start saves its actual chosen port.

Core restores enabled intent during startup, reusing the saved port and its
certificate. If the port is occupied, Core chooses an available port and reports
the changed routes, so a fresh Device link can be shared. Desktop settings reads
the same live listener and saved intent; it owns no second restoration loop.
Other errors preserve the saved intent and report no live listener. Turning
Remote access off stays off across restart.

This configuration is separate from `config.toml`, Device credentials and
certificate material. There is no `mobile-access.json`. Operator-managed
`nodex serve` listeners retain their own host configuration and do not change
personal Remote access intent.

## Nodex account

Nodex Account has its own production identity domain and user pool:

| Domain                   | Purpose                                                      |
| ------------------------ | ------------------------------------------------------------ |
| `nodex.jyu.app`          | Product website, Stable installer redirects and update feeds |
| `dl.nodex.jyu.app`       | Versioned Stable and Nightly release assets from R2          |
| `accounts.nodex.jyu.app` | Clerk-hosted sign-in and account management                  |
| `clerk.nodex.jyu.app`    | Clerk OAuth issuer and Frontend API                          |
| `api.nodex.jyu.app`      | Model access, supply status and Stripe Checkout              |
| `api.jyu.app`            | sub2api model gateway, prepaid wallet and usage              |
| `checkout.stripe.com`    | Stripe Checkout opened from in-app Top up                    |

The account portal is not the OAuth issuer. Other products under `jyu.app`
do not share Nodex identities or subscription access. Development and
production use separate Clerk instances and public OAuth clients.

Packaged Desktop reads its default public issuer/client pair from the Main
bundle. The build takes this pair from
[`config/nodex-account-production.json`](../config/nodex-account-production.json),
whose value is either `null` for an unconfigured build or an object containing
`issuer` and `clientId`. Installed apps therefore do not depend on a shell
environment for sign-in. `NODEX_BUILD_CLERK_ISSUER` and
`NODEX_BUILD_CLERK_CLIENT_ID` replace the pair at build time; both empty produce
a local-only build. A nonempty incomplete pair, malformed issuer or Clerk
development issuer fails the build. Build configuration is part of the
prepared-build cache identity.

At startup, either `NODEX_CLERK_ISSUER` or `NODEX_CLERK_CLIENT_ID` in the captured
process environment replaces the entire bundled pair. Supply both for a
runtime override; values are never combined across environments. Both empty
disable the connection. Unpackaged development stays local unless these runtime
values are supplied. Restart Desktop after changing them. These are public
deployment values, not secrets or TOML preferences. Missing or invalid account
configuration leaves local work available; a malformed pair is reported in
Account settings.

Configure a public Clerk OAuth application with PKCE required, opaque access
tokens, consent enabled, scopes `openid profile email offline_access` and
redirect URI `http://127.0.0.1/callback`. The desktop chooses an ephemeral port.
No Clerk secret key or OAuth client secret belongs in the Desktop environment
or bundle. DNS, TLS and Clerk configuration must be verified separately from
the build; a configured client is not evidence that production sign-in works.

The hosted Account Portal is branded through the Clerk Dashboard, separately
from the Desktop build. Its application logo and favicon reuse
[`packages/landing/public/nodex-icon.png`](../packages/landing/public/nodex-icon.png).
The production portal uses light appearance, a white background, primary blue
`#0071E3`, and flush elevation. Clerk retains ownership of authentication forms
and their validation.

Social sign-in connections require their own production credentials in Clerk.
Their provider callback is the URL supplied by Clerk, not the Desktop loopback
callback. Provider client secrets are configured in Clerk and are never consumed
by Desktop. Keep any operator backup in an ignored private file with mode `0600`,
separate from runtime/build environment files. Verify each enabled connection
through a real production browser sign-in before release.

GitHub sign-in uses the `Nodex` OAuth App owned by `NodexApp`, with the exact
callback `https://clerk.nodex.jyu.app/v1/oauth_callback`. It requests only
`read:user` and `user:email`; repository access is not part of account sign-in.
Wildcard callbacks and Device Flow remain disabled. Google remains disabled
until its own production credentials and sign-in have been verified.

OAuth and per-user model gateway credentials are encrypted under `${NODEX_HOME}/account/credentials.enc`, bound
to the Profile, issuer and client. They are separate from native Agent homes
and content backups. The test-only `NODEX_TEST_CLERK_LOOPBACK=1` flag permits a
`127.0.0.1` HTTP issuer in unpackaged fixtures; packaged builds always require
HTTPS. Managed models have private account-specific homes under
`${NODEX_HOME}/account/models/`; their configuration never changes user Agent
settings. Top up stays inside Account settings and the rail account menu. Main
reads public supply/tiers from `GET https://api.nodex.jyu.app/v1/status`, creates
`POST /v1/checkout` with the Clerk token and selected amount, then opens the
returned Stripe Checkout URL in the system browser. There is no web console.
Main automatically refreshes `GET https://api.jyu.app/v1/usage` with the gateway
key on focus, surface opening, maintenance and bounded pending-payment polling.
sub2api owns billing and usage. Finite upstream supply can disable models or
Top up independently of wallet credit; only the gateway's own
`INSUFFICIENT_BALANCE` / Claude `403 insufficient balance` reports exhausted user
credit. Upstream quota/balance errors, capacity failures, 429/5xx and network
failures report temporary Nodex model unavailability without suggesting Top up. See [Nodex Account and Model Access](product-specs/nodex-account-and-subscription-behavior.md)
and [Nodex Account Login](product-specs/nodex-account-login-behavior.md).

## Composer prediction assignments

Composer predictions default on. **Settings → Chats → Show predictions**
stores the Profile preference as `server.composer_predictions_enabled` in its configuration.
Main broadcasts successful changes to all windows. Turning it off clears previews across hosts. Claude Code supplies its own suggestions and applies generation changes at the next safe Query launch. The assignments below apply only to Codex.

The built-in prompt predicts a concise follow-up in the user's language, using the chat's
model with low reasoning effort, and permits no suggestion when the next step is unclear.
Generation is an additional model request using the selected chat's account.

For advanced overrides, the Main startup boundary reads `NODEX_COMPOSER_PREDICTION_CONFIG`
from its captured environment as a JSON object with a `hosts` map. Keys are exact Codex host
IDs; unlisted hosts use the built-in configuration. The Profile switch gates both defaults
and overrides. This environment value belongs to the selected Desktop process; restart
Desktop after changing it. Invalid JSON, missing required fields, or sampling rates outside
`[0, 1]` fail startup rather than enabling an incomplete configuration.

For example, a disabled local assignment has this shape:

```json
{
  "hosts": {
    "local": {
      "is_enabled": false,
      "prompt": "Suggest the next useful user message.",
      "prompt_version": "local-1",
      "prediction_reasoning_effort": ""
    }
  }
}
```

`unsupported_models` optionally excludes model names. `live_sample_rate` and
`catch_up_sample_rate` override `sample_rate` for their respective triggers; the effective
rate defaults to `1`. An empty `prediction_reasoning_effort` keeps the parent's effort.
An enabled assignment still requires native prediction-fork support and an eligible,
persisted OpenAI Thread outside plan mode. Availability queries reveal the enabled state
and host scope without exposing the prompt or starting a native connection. See
[Composer prediction behavior](product-specs/composer-prediction-behavior.md).

## Workspace document dependencies

On Apple silicon macOS, Nodex installs the Document Tools component into the Profile the first
time an Agent calls `load_workspace_dependencies`. Turn it off or back on under
**Settings → General → Add-ons**. If the install takes longer than the tool's wait, the Agent
can retry while the download continues. The tool returns the verified Node and Python paths and
uses only the managed runtimes.

Development checkouts stage the Apple silicon runtime with
`vp run materialize:workspace-runtime:mac:arm64`. The staged runtime becomes available on the
next tool call. See [the distribution and verification contract](../resources/workspace-runtime/README.md).

## Codex executable

**Settings → Agents → Codex → Codex executable** writes `server.codex_executable` in the
selected Profile. Leave it empty to use Nodex's own Codex. Set a command from the login
shell's PATH, an absolute path, or a path beginning with `~/` to use another executable.
Nodex checks the version in a temporary home and requires 0.141.0 or newer. Settings shows the
detected version and warns when it differs from the version tested with Nodex.

The choice takes effect after restarting Nodex. It applies to ordinary Codex chats in
the native gateway and Agent Runtime and uses the existing Codex home and account
directory. Desktop Tools stay off in those chats. Codex models accessed with Nodex
credits continue to use Nodex's managed executable and request the Component where offered.

## Codex home

Codex uses the pinned official executable and the user's native account and configuration.
Its home resolves in this order:

1. nonblank `server.codex_home` in the selected Nodex Profile;
2. inherited `CODEX_HOME`;
3. `~/.codex`.

Use **Agent > Configuration > Codex home** to choose an absolute or `~/` path. Clearing
the field restores environment/default resolution. The control shows the active directory;
saved changes apply after restarting Nodex. Changing the home selects that directory's native
configuration and history. Nodex does not move history between homes; connected native
conversations are readable only when their history exists in the active home.

**Account directory** selects an independent native login while retaining the Codex home's
configuration and conversation history. It is stored as `server.codex_account_home`; clearing it
uses the native home account. Sign into that directory using
`CODEX_HOME=/path/to/account codex -c 'cli_auth_credentials_store="file"' login`.
Account selection applies after restart and
preserves existing native conversation IDs. Nodex supports one active local Codex account;
independent account directories are available on macOS, Linux and Windows. Windows shares
state directories with junctions and existing configuration files with hard links, so account
and shared homes must be on the same volume. Replaced shared configuration files fail validation
rather than silently using divergent configuration. Recreate the affected account links before restarting. Authentication and account model
caches remain private to the selected directory; source credentials are never copied. An empty
account directory can also be signed into from Nodex after restart.

To continue the same shared history from an external terminal with that account, use
`CODEX_HOME=/path/to/account CODEX_SQLITE_HOME=/path/to/shared-home codex -c 'cli_auth_credentials_store="file"'`.
Nodex supplies that SQLite fallback when none is inherited; an explicit native `sqlite_home`
configuration takes precedence. CLI name indexes remain local to each account; native conversation
IDs and paginated history remain shared.

Profiles reuse the native home by default. Files under `${NODEX_HOME}/agent` do not select a
Codex home or change the Profile's settings. Development launchers explicitly select their own
disposable Codex home.

The native home owns login, configuration, hooks, skills, plugins, and conversation persistence. Nodex
owns its helper resources, import receipts, and desktop tool source copies under
`${NODEX_HOME}/runtime/agent`. Startup supplies missing feature defaults as process options and
leaves native configuration bytes intact. Nodex tasks use full native execution access;
only an explicit native configuration edit updates Codex settings. Nodex desktop plugins use a
distinct namespace per Profile and are enabled only in its chats. Customize manages that
native home's Codex-native plugins and versioned enablement settings, and installs the Profile's
Mods into it from the `nodex-mods` marketplace that the Mod registry publishes under
`${NODEX_HOME}/mods`; Project roots scope discovery, not installation ownership. See [Mods behavior](product-specs/mods-behavior.md).

Sharing a native home does not add all native conversations to the Nodex sidebar. In **Settings >
Conversations**, importing a Codex or Claude conversation creates an independent Nodex chat with copied history
and its own execution identity. Choose a Project or Projectless destination and an existing working
directory; a missing source directory requires a replacement. Continuing the copy leaves the source
conversation unchanged. Existing native connections retain their original identities and read-only
history. Setup migration copies supported configuration and Agent resources to the shared Codex
configuration; it does not import conversation history. Import receipts remain in the Nodex Profile. See
[Native Conversation Import Behavior](product-specs/native-conversation-connection-behavior.md).

## Agent instance identity

A configured Agent profile's `id` is its Agent Runtime instance ID. Nodex uses that ID
for model policy and saved model choices, and retains it across display name, executable,
and credential edits. An instance ID starts with a letter and uses up to 64 letters,
digits, hyphens, or underscores. Create an independent profile to use a separate account.
Settings resolves an ACP profile's Registry entry from its configuration.

## Claude Code instances

Settings > Agents > Claude Code exposes Claude Code with an enabled default instance, executable `claude`, and the
normal Claude configuration directory. Nodex searches the Desktop PATH, then the login-shell PATH
and the native `~/.local/bin/claude` installation when needed. Explicit executable paths and
instance or worktree PATH overrides remain authoritative. Add separate profiles for independent
accounts or gateways. An optional absolute or `~/` config directory sets `CLAUDE_CONFIG_DIR` for
that instance without changing HOME or copying credentials. Run `claude auth login` with the same
config directory to sign in. Restart the task connection after changing executable or account paths.

Use **Settings > Import** to import independent copies of Claude Code conversations from
enabled profiles into a Project or projectless chat. The copy retains the source profile as its Agent
and starts its own native session when continued. Imported history and media belong to the Nodex
Profile and remain available after the source conversation is removed.

The official Claude Agent SDK loads user, project, and local configuration, including instructions,
skills, hooks, and MCP servers. Use **Settings > Agents > Claude Code > Environment variables** for
API endpoints, authentication tokens, and other instance variables. Paste literal
`export KEY="value"` or `KEY=value` lines into a row to import them.
An empty value overrides inheritance with an empty string. Deleting the row restores inheritance.
Custom models pair a concrete ID with a display name and explicit supported effort, Fast, Thinking
and context traits. Adaptive thinking and support for disabling thinking are separate capabilities;
the latter enables Off in the Effort menu. Changes refresh discovery and apply when Claude next
connects, without restarting Nodex. See
[Agent Backend Behavior](product-specs/agent-backend-behavior.md#native-claude-code).

The executable and configuration select trusted user-managed code; enabling an instance does not
attest executable or configuration bytes.
The chat's selected model and the Profile's model policy own Claude's launch model and managed
settings flags.
Disabling it prevents new connections and leaves existing durable task bindings explicit.

## Built-in Agent profiles

Claude Code, OpenCode and Antigravity share the Profile's `server.agent_instances` list in
`config.toml`. Each entry has a runtime `id`, a `driver`, a `display_name`, an `enabled` flag
and a driver-specific `settings` table. Claude Code and OpenCode also have an `environment`
list. Each driver supports up to 32 profiles. An ID is unique within the list, begins with an
ASCII letter, has up to 64 characters, and may also contain ASCII digits, underscore or hyphen.

| Driver        | Settings                                                                              |
| ------------- | ------------------------------------------------------------------------------------- |
| `claudeAgent` | `binaryPath`, `configDirectory`, `customModels`                                       |
| `opencode`    | `binaryPath`, `profileDirectory`, `serverUrl`                                         |
| `antigravity` | `binaryPath`, `authMethod`, `gcpProject`, `gcpLocation`, encrypted `apiKey` reference |

Nodex writes sensitive values to `<Profile>/agent-secrets/<driver>/` and keeps references in
the settings document. It stages encrypted values before publishing the document and releases
replaced or removed references after a successful save. Turning off a profile preserves its
credentials. Removing it releases them. Settings reads show which secrets are saved. Resolved
values are available only to trusted local launch code.

ACP instances, API key connections and Codex home settings each have their own configuration
and lifecycle.

## API key connections

The Profile's `server.provider_keys` setting records each connection's target, name, enabled state,
models, key hint, encrypted secret reference and the Agent it runs on: Nodex-managed Codex or Claude
Code, with a separate configuration directory for each connection. For a custom gateway, use the
base URL before `/responses` when it runs on Codex, and the one before `/v1/messages` when it runs
on Claude Code.

## Antigravity instances

Antigravity starts with one enabled profile whose authentication method is `computer`: agy's own
sign-in on this computer. That profile runs agy with the person's `~/.gemini` as its Gemini
folder and agy's sign-in in the OS keyring, or in agy's sign-in file where there is no keyring;
Nodex keeps its chats in that folder's `antigravity-acp` data, apart from the `antigravity-cli`
history of agy in a terminal, and writes no other files there. The folder and the keyring are
those of the `HOME` agy runs with, so a Nodex whose environment sets another home, such as a
development environment, finds agy signed out there instead of reading the account's sign-in. At
most one profile uses `computer`. The other methods are `oauth-personal`, `oauth-business`,
`gemini-api-key` and `agent-platform`; a profile using one of them keeps an isolated Gemini folder under the Nodex
Profile, with its own credentials. `gcpProject` and `gcpLocation` specify the Google Cloud project
and region when the method uses them. An empty executable selects the Nodex-managed runtime, then
a compatible `agy` on PATH.

Supply keys through Agent settings. A saved key stays with its account until it is replaced,
cleared, or the sign-in method stops using it. Antigravity strips ambient Google credentials and
loads the models available to the profile's account. Those models default on under model policy.

Nodex stores the managed download under
`<Profile>/agent-runtime/tools/antigravity-acp/<os>-<arch>/`. All Antigravity profiles
in this Profile share the installation. Each profile can select its own executable
with `binaryPath`. See [Antigravity runtime](product-specs/antigravity-agent-behavior.md#runtime)
for installation and removal behavior.

Use **Settings > Import** to import copies of Antigravity's own conversations, from the
Antigravity app (`~/.gemini/antigravity`) and its command line (`~/.gemini/antigravity-cli`). The
first enabled profile reads them and continues each copy as its account; see
[Antigravity history](product-specs/native-conversation-connection-behavior.md#antigravity-history).

## OpenCode instances

The default OpenCode instance is enabled for new, unconfigured Profiles and uses the
installed `opencode` executable. Use **Agent > OpenCode** to disable it or configure an instance.
If OpenCode is missing, Nodex can run its official installer after you choose to install it.
On Windows, installation downloads the official standalone executable for the host architecture.
Installation uses your operating-system user directory. Nodex verifies the installed
executable and discovers it immediately, without requiring an application restart.
Choose its profile directory or leave it empty for Nodex's isolated
`<Profile>/agents/opencode/<instance-id>` directory. Native provider configuration belongs under
`config/opencode` and authentication/history under `data/opencode` within that directory. Add provider
keys such as `MOONSHOT_API_KEY` or `OPENROUTER_API_KEY` as sensitive environment rows. Nodex stores
explicit secrets through system secure storage; it does not import another OpenCode account.
Native project configuration remains active in the selected execution folder.

Model discovery supports OpenCode 1.x and 2.x and verifies the native metadata it requires.
Nodex reuses a compatible installed executable; the install action leaves version selection
to OpenCode's official installer. Nodex installs native permission rules for the chat's
permission mode; OpenCode offers Ask for approval and Full access. Unsupported metadata produces a compatibility error with the native
version when available. An incompatible local executable includes an upgrade hint.

OpenCode models with native IDs ending in `-free` start on and the rest start off; see
[Model policy](product-specs/model-policy-behavior.md). Model availability follows the instance's native catalog. Upgrading the executable alone
does not replace cached model data; use **Refresh models** when a newly offered model is missing.
Selecting a model selects
its instance and exposes only its native variants and primary agents. An optional Server
URL connects an externally managed OpenCode HTTP(S) endpoint; configure
`OPENCODE_SERVER_PASSWORD` as a sensitive environment row and optional `OPENCODE_SERVER_USERNAME` when needed. External servers retain their
own account, configuration and history and do not receive Nodex application tools.
See [Agent Backend Behavior](product-specs/agent-backend-behavior.md#native-opencode).

## ACP Agent instances

ACP Agent instances are named Profile-local configurations of trusted local code. An instance selects
an official Registry Agent and concrete installation, or a local executable with individual arguments.
Local executables can use an absolute path or resolve through the explicitly configured PATH.
Registry distributions support binary, npm and uv where available for the platform. Installing and
connecting are explicit actions; searching and reading cached state do not install or send tasks.

Instances independently configure environment values, encrypted secret references, credential-home
selection and proxy inheritance. Host native profiles and isolated homes are explicit choices; an
Agent may also use its own configuration arguments to select native storage. Secret values never
appear in ordinary settings reads or the Runtime settings store. Multiple instances may use the
same Agent while retaining separate names, launch environments and execution identities.

Enabling an instance trusts its software to run as the current user. Installation receipts describe
the selected source, version and verified bytes; they do not attest all third-party dependencies.
Disabling or deleting an instance blocks new admitted work immediately. Already admitted work retains
its captured configuration, and ordinary edits can remain deferred until idle. Durable conversations
retain their explicit instance binding and report unavailability rather than selecting another Agent.

Login uses the Agent's advertised protocol or terminal flow, explicit environment credentials, or a
recheck after external CLI login. For example, Qoder reuses its CLI login state or an explicitly
configured QODER_PERSONAL_ACCESS_TOKEN. Model IDs come from the actual CLI or negotiated catalog;
Agents exposing only startup model selection use Local command arguments. Native history and model
services are available according to negotiated capabilities. See [ACP Agent behavior](product-specs/acp-agent-behavior.md).

A Dock-launched app has no repository cwd and therefore uses environment/user
configuration. Malformed, oversized, or non-UTF-8 configuration fails closed
instead of selecting another Profile silently.

The selected Profile owns one absolute Desktop preferences document at
`${NODEX_HOME}/config.toml`. The default Profile therefore keeps the familiar
`~/.nodex/config.toml` path. A custom or isolated Profile gets a separate
document; project configuration does not overlay its backup, notification,
Git, worktree, execution-host, keyboard, update, or window settings.

The optional `[plugin_project_scope]` table maps quoted Codex plugin IDs to
arrays of Project IDs. A missing entry applies to every Project and to chats
without a Project. The Profile's `nodex-local/` marketplace stores reviewed
folder copies under `plugins/`, its catalog under `.agents/plugins/`, and
source paths in `sources.json`. Codex owns the installed copies in its cache.

An unpackaged Desktop process requires an explicit nonblank `NODEX_HOME` and
does not fall back to project or user configuration. The supported `vp run dev`
launcher supplies an isolated Profile, defaulting to `<worktree>/runs.local/default`
when `--home` is omitted; this prevents a direct low-level development launch
from opening the user's default Profile. Agent-created manual development
instances and Profile snapshots use an explicit absolute `--home` under the
primary repository's `runs.local/<slug>/`, following
[AGENTS.md](../AGENTS.md#worktrees-and-local-artifacts).
Automatic test harnesses retain their fresh temporary Profiles. See
[Development](development.md) for launch commands.

The development launcher persists each home's renderer origin in
`renderer-origin.json` and starts Vite with `strictPort`. An occupied saved port
fails visibly instead of moving IndexedDB to another origin. New homes receive
an available port; an existing home with one localhost IndexedDB origin reuses
it. If several older origins exist, `--renderer-port <port>` explicitly selects
which cache to reopen and persists that choice. No existing origin is deleted.
The port can also be explicitly selected when setting up a new home. Built
Desktop runs continue to use the packaged application origin.

## Open at login

**Settings > General > Open at login** controls the installed app’s login item
on macOS and Windows. The operating system stores this setting for the current
user independently of the Profile and its `config.toml`. Fresh installations
start with the setting off. See [Desktop Startup Behavior](product-specs/desktop-startup-behavior.md).

## Components

Supported Components install in the background at startup or on first use. Each Profile keeps its
choices in `config.toml`. All Components are enabled by default. Save this configuration before
starting Nodex to turn off Desktop Tools.

```toml
[components]
disabled = ["desktop-tools"]
```

On Apple silicon, add `"codex"` to this list to turn off the Codex Component. The pinned package
lives in the selected Profile at `components/codex/<archive-sha256>/`. A local `nodex serve`
uses its own Component store under the Profile's `runtime/host/`.

Turning off a Component frees its disk space. If Nodex is using its files, removal finishes
the next time Nodex starts. Turning it back on before restarting keeps the installation.

## Main setting groups

Settings → General → App → **Language** saves the Profile's display language
as top-level `locale = "en-US"` or `locale = "zh-CN"` in `config.toml`.
Auto detect removes the key. A missing or unsupported value follows the
operating system's preferred languages.
See [Localization Behavior](product-specs/localization-behavior.md).

The `[server]` table currently owns these product setting families:

- `home` for Profile selection;
- `codex_home` for the selected native Codex directory;
- `codex_executable` for an optional Codex command or executable path;
- `automatic_work_at_once` for concurrent automatic work trees (1–16, default 4), controlled by Settings → Agents;
- `subagents_may_delegate` for whether subagents may delegate or start chats where a conversation has not chosen (default true), controlled by Settings → Agents;
- `continue_after_usage_limits` for whether a reply stopped by a subscription usage limit continues once the limit resets (default true), controlled by Settings → Chats;
- `snooze_options` for the times snooze menus offer, up to six of `90m`, `3h`, `2d`, `today 18:00`, `tomorrow 9:00` or a weekday such as `monday 9:00`, controlled by `Edit options` in `Snooze until…` and Settings → Chats;
- `agent_instructions` and `system_prompts` for the person's [instructions and system prompts](product-specs/agent-instructions-behavior.md), controlled by Customize → Instructions;
- `project_system_prompts` for the system prompt the person starts each Project's chats with, by Project id, controlled by Edit project;
- `writing_model` for the selected Agent instance and model used to write chat titles, commit messages and pull request descriptions, controlled by Settings → General;
- automatic backup enablement, interval, count retention, and automatic-snapshot byte budget;
- deleted-content history retention compatibility setting;
- automatic app-update checks, and `app_updates_install_when_idle` for whether Nodex restarts to
  install a downloaded update while the computer is idle (default false);
- crash reports and optional renderer Session Replay;
- usage analytics.

Settings → Backups and Settings → General update the selected Profile document
through serialized typed Main operations. Unrelated TOML sections survive each
atomic replacement, and concurrent setting-family updates cannot overwrite one
another. Existing but malformed, oversized, non-UTF-8, symlinked, or
non-regular documents fail closed and are not replaced. An environment
override captured during bootstrap remains effective and the UI marks the
affected control as managed. Backup scheduling reapplies immediately; settings
that require restart say so in the UI.

Settings → Inbox keeps the suggestion mode, whether it includes saved windows, its Agent,
concurrency, and routing preferences in the Profile. The **Nodex may, without asking** choices belong to
each Member of each Space and are saved in Core. All four choices are off by
default.

## Environment overrides

Supported operational overrides include:

- `NODEX_HOME`;
- `CODEX_HOME` when the Profile has no explicit `server.codex_home`;
- `NODEX_BACKUP_AUTO_ENABLED`, `NODEX_BACKUP_INTERVAL_HOURS`,
  `NODEX_BACKUP_RETENTION`, and `NODEX_BACKUP_RETENTION_GIB`;
- `NODEX_HISTORY_RETENTION` for the retained compatibility setting;
- `NODEX_SENTRY_ENABLED`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT`,
  `SENTRY_RELEASE`, `NODEX_SENTRY_TRACES_SAMPLE_RATE`,
  `NODEX_SENTRY_REPLAY_ENABLED`,
  `NODEX_SENTRY_REPLAYS_SESSION_SAMPLE_RATE`, and
  `NODEX_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE`;
- `NODEX_TELEMETRY_ENABLED`, and `NODEX_TELEMETRY_ENDPOINT` to send usage analytics
  to a local test receiver, under which a development build follows the preference
  as a released build does;
- `DO_NOT_TRACK`, which turns off crash reports and usage analytics unless their
  own variable says otherwise. `CI` does the same.

Use the current executable parser for exact boolean/number syntax and bounds.
Do not add a setting to this reference before adding it to the typed parser,
Settings snapshot, and behavioral tests.

## Privacy

Crash reports (`diagnostics_enabled`) and usage analytics (`telemetry_enabled`)
default on in released builds, and are silent in development builds, on CI and
under `DO_NOT_TRACK`. Session replay is off by default and is effective only with
crash reports. Usage analytics state, including the random installation ID, lives
in `product-analytics/` in the Profile. See
[Product Analytics Behavior](product-specs/product-analytics-behavior.md). The
Desktop Tools runtime has its own ambient network policy and is not enabled by
Nodex telemetry preferences.

## Link destinations

Main owns the Profile's Browser link preferences in `[server]`. Settings changes
are validated, saved atomically, and published to every open Desktop window.

| Key                              | Values                                          | Effective default  |
| -------------------------------- | ----------------------------------------------- | ------------------ |
| `open_link_in_target`            | `in-app-browser`, `external-browser`            | `external-browser` |
| `open_local_url_in_target`       | `in-app-browser`, `external-browser`            | `in-app-browser`   |
| `external_browser_link_shortcut` | `unassigned`, `primary`, `alt`, `primary-shift` | `primary`          |

**Web URL and link open destination** controls ordinary HTTP(S) links.
**Local URL open destination** controls local development sites and local file
URLs. The keyboard preference **Open web link in default browser** matches
⌘ on macOS and Ctrl elsewhere; its assigned gesture applies only to HTTP(S)
links without an explicit destination. These choices are independent of Agent
Browser Use permission. A context without a Project or Session Browser owner
opens links externally. See [Workbench link opening](product-specs/workbench-shell.md#link-opening).

## Related documentation

- [Development](development.md) for local run and isolated Profile commands.
- [Reliability](RELIABILITY.md) for backup, restore, and Profile lifecycle.
- [Security](SECURITY.md) for diagnostics, sandbox, and trust boundaries.
- [Settings Route Behavior](product-specs/settings-route-behavior.md) for UI
  routing and ownership.

## Writing model

Settings → Chats saves the exact Agent instance and model in the Profile.

```toml
[server.writing_model]
instanceId = "codex"
model = "gpt-6-luna"
```

When the table is absent or its model is unavailable, Nodex uses the originating chat's
Agent when possible, then the default available Agent that supports structured text
generation. The same preference applies to chat titles and Git drafts. Without a saved
choice, a chat title that Agent fails to write goes once to the next Agent in that order.

## Usage meters

The `[server.usage_meters]` table holds the `antigravity`, `claude`, `codex`, and
`nodexCredit` switches. Each defaults to `true`. Settings → Appearance → Usage meters
applies changes to every window in the Profile.

## Model policy

`server.model_policy` is a Profile preference owned by ApplicationSettings. It is independent
of usage-meter visibility and applies to Runtime execution as well as catalogs.

```toml
[server.model_policy]
nodexOff = false
exceptions = []
agentsMayChooseCredit = false
```

`nodexOff` is the one provider switch: Nodex's, because it spends credits. Every other
provider is on while its Agent is. `exceptions` stores model keys whose switch differs from
their provider's default. A Nodex model key is a JSON array such as
`["nodex","codex","gpt-6.1-sol"]`; other model keys contain the configured Runtime instance
ID and the exact model ID. Prefer the shared policy helpers when changing these keys; the Nodex
switch preserves model exceptions. OpenCode's models default off; all other models default on. Malformed stored policy fails the
settings read rather than enabling models. Changes synchronize across windows and reach
Runtime admission immediately when applied. See [Model policy behavior](product-specs/model-policy-behavior.md)
for origin rules, retirement and native limitations.
