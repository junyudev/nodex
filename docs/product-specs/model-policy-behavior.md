# Model policy

Model policy is a Profile setting. A model is either on or off. Settings and search may
retain off models; their presence in a catalog does not grant execution permission.
Conversation history remains readable with its original account and model binding.

## Choices and identity

The Profile stores the Nodex switch and exceptions to each provider's model default. Nodex is
the only provider with a switch of its own, because it spends credits; every other provider is
on while its Agent is, so turning an Agent or one of its profiles off is the one way to turn
all of it off. OpenCode's models default off, free ones included, because third parties run
them on their own terms. WorkBuddy automatically offers its zero-rate models unless the person turns them off.
A person enables each paid model in Settings at its displayed multiplier. An unknown rate is unavailable. Other models
default on. Turning Nodex off preserves its model
exceptions. New models follow the provider default. Nodex's model keys contain the Runtime
driver and exact model ID, independent of the signed-in account. Other keys contain the
configured instance and exact model ID. Changing accounts never moves an existing conversation
onto the new account.

`agentsMayChooseCredit` defaults to false. The meter's `usageMeters.nodexCredit` preference
is independent and grants no model access.

| Initiator                                  | On models        | Off models | Nodex credit                     |
| ------------------------------------------ | ---------------- | ---------- | -------------------------------- |
| Person, including explicitly saved choices | Allowed          | Refused    | Allowed                          |
| Agent executing on Nodex                   | Allowed          | Refused    | Allowed                          |
| Agent executing elsewhere                  | Allowed          | Refused    | Requires `agentsMayChooseCredit` |
| Automatic model selection                  | Skips off models | Skipped    | Never chosen                     |

Run admission keeps the exact selected model and refuses it when policy disallows it. Driver-only delegation, another
instance's default-model selection, planner candidates, Mobile fallback, Refine fallback,
an Automation's default model, and native-import fallback exclude Nodex credit.
Runtime source-control utilities resolve their automatic defaults from on, non-credit models,
including when a Project's default is off. Writing uses on models and falls back from the
saved preference to the originating chat's Agent and then to the default eligible Agent.
It can spend credit on the exact model the person selected for writing or for the chat.

## Default model

Each Agent has one default model: the one the person chose for it, otherwise the model the
Agent itself recommends, otherwise its first model. The recommendation is the Agent's own
wherever it has one: the model Codex's catalog lists first, the newest Claude Code model in
the family the bundled catalog names, the current model an ACP Agent reports, or an API key
preset's recommended model, such as DeepSeek V4.1 Flash for DeepSeek. Nodex keeps no ranking
of its own over a catalog that recommends a model, so a provider's new recommendation reaches
new work without a Nodex update.

Every place that offers **Default model**, or starts work without naming a model, resolves it
by this rule when the work starts: a standing instruction's hand-off or review, a delegated
task on another Agent, an Automation that names no model, Inbox chats, a new chat on an
Agent the composer remembers no model for, and imports. Resolution takes the first of the
person's choice, the recommendation and the Agent's first model that the initiator may start,
so an off choice falls back without being forgotten and automatic work never lands on Nodex
credit. A picker's **Default model** row names the model that would run.

The Profile stores each choice under the Agent's policy key, the one its model switches use,
so a choice outlives a Nodex account change. Choosing a default in Settings also moves new
chats the composer would start on that Agent onto it, because it is the person's newest
intent for that Agent.

## Settings and pickers

Settings → Agents shows models where each Agent is set up. For someone signed in to Nodex, a
Nodex card comes first, with its switch, **Let Agents choose Nodex models**, its models and a
link to prices and Top up. Each other Agent's card, and each profile, API key connection and
ACP instance inside it, has a **Default model** row once two or more of its models are on,
reading `Recommended · GPT-6.3 Astra` until the person chooses a model. **Recommended** returns
to following the Agent. A chosen model that is off or no longer offered keeps its place, and
the row says which model runs meanwhile. A **Models** row follows, counting what is on
(`8 of 13 on`); opening it shows the models with their own switches and whole-list moves (All
on, All off, and Free only for OpenCode). Both rows are absent until the Agent advertises
models. **Filter models** in the
page header replaces the cards with every matching model, under Nodex or the Agent that runs
it. A discounted Nodex model carries its rate mark, as in Model prices. WorkBuddy shows the
reported credit rate beside each model in Settings and in the model picker's tooltip. Settings identifies same-name models by their native IDs. **Enable free models** only enables zero-rate models.

With Nodex off its card is one quiet line, `Off. Nothing on this computer can spend your
credits.`, and turning it back on restores each model's own switch.

A model picker lists only models that are on. The composer's picker ends its list with a row
counting what is off, which opens Settings → Agents, and its gear opens the same page. The row
scrolls with the models rather than holding a place below them. Searching also finds
off models, dimmed and marked `Off`: choosing one turns it on and selects it, except that a
Nodex model opens its Settings card instead, because spending credits is a deliberate choice.
Nodex turned off as a whole returns only from Settings. Other pickers, such as Inbox, the
Inbox and Mini composers' model, Automations, the writing model and a Page's agent
configuration, list on models and keep a saved choice visible.

A chat whose model is off keeps showing it, marked `Off`, and raises a composer notice naming
the model with **Choose model**, and **Turn on** or, for Nodex, **Manage**, which opens its
card in Settings → Agents.

When a change would stop running work, Settings asks first, naming the models and how many
chats stop. The confirmation also says so when a Claude chat on an allowed model stops,
because Nodex Claude chats restart together.

## Execution authority

Main persists the policy in the Profile's `config.toml` and broadcasts canonical changes
to every window. The private Runtime bootstrap and live configuration carry it to one
Runtime policy owner. Each Run retains the origin of its model choice, which is checked
again when queued or retained work starts. Calling Run identity, rather than a next-turn
model change, determines an Agent's credit authority. Policy changes bypass deferred
provider configuration and Project overrides cannot widen them. Policy assertions require an
explicit origin. Missing historical continuation authority fails closed for Nodex credit.

The Runtime checks new message and delegated-task admission, provider-session opening,
provider turn start, queue promotion, retries and recovery, compaction, steering, native
interaction controls, and every text-generation method. The same admission covers
composer sends, Session tools, task follow-ups and automation dispatch. Main checks
Session launch before creating its product binding and checks Agent automation model
choices before saving them. Native policy restrictions supplement these boundaries;
they do not replace them.

Agent answers to live questions, information requests and plan questions carry the answering
Thread and Run, including delegated-task questions and message-based replies. Intake checks
the model of the executing Run, even if the chat's next-turn choice has changed. Agents cannot
answer execution approvals. A person's answers remain allowed on an on model. Durable
response and steering effects retain the requester's authority and recheck it at the native
control boundary. Promoting a queued message uses the promoter's authority independently of
its original author; a steer that becomes a new turn retains that authority.

A handoff with a follow-up checks that follow-up before moving execution or recording a
handoff. The caller's Thread and Run survive the background operation and persisted recovery,
and admission checks them again when the follow-up is sent. Refusing the initial follow-up
leaves the handoff untouched. A later policy change can refuse a previously admitted follow-up
without reversing a handoff that has already completed. An older handoff that records a
requester without retaining its authority completes the move with a warning and requires
a manual follow-up; its Thread's current model cannot establish the original caller's authority.

Policy refusals are non-retryable:

- `model_off`: `GPT-6.2 Sol on Nodex is off in Settings → Agents. Choose another model.`
- `credit_requires_person`: `Only the person can start Nodex models. Choose another provider.`

Errors retain these codes and actionable messages through Runtime transport, Session
tools, provider failures and rewrite generation. Off is distinct from sign-in, supply,
installation or transport unavailability.

## Applying changes

Turning Nodex off closes admission, cancels queued work before stopping active work,
closes native sessions and removes managed provider instances. The account remains signed
in; balance and account status reads keep working. Enabling Nodex restores declarations
for the current account. A Runtime that cannot confirm retirement within the bounded
retirement period is stopped.

Turning off a model that an active Automation names asks first: the confirmation names
those Automations, offers to move them to another model of the same Agent that stays on, and
otherwise lets them show `Can't run` until they use another model. Each model row says how
many Automations name it. See [Automations Behavior](automations-behavior.md#readiness).

Turning off a Nodex model cancels affected queued work and stops active work. Claude
captures managed restrictions per native process, so tightening its Nodex policy also
retires the existing managed Claude sessions, including allowed-model sessions on that
instance. New sessions receive the updated native policy. Codex sessions selected on the
disabled model are closed. Non-credit model changes leave current execution alone and
apply to the next turn.

Text utilities register their selected model with the Runtime policy owner. Disabling their
Nodex model cancels preparation and active generation and waits for owned native resources
to close. Every executing text provider rechecks policy after asynchronous preparation,
immediately before its CLI spawn, SDK query or OpenCode prompt submission. A non-credit
utility already in flight is allowed to finish; one still preparing must pass the final check.
Cancellation cannot retract requests already delivered to a provider.

Settings reads the shared Agent catalog, so model rows and filtering follow model discovery
and connection changes while Settings is open. The catalog includes every known model with
effective on/off, its own switch, provider on/off, a stable policy key, and whether it spends
credit. Live credit work identifies the root conversation, executing Thread, model and
instance. The renderer joins roots to product Session IDs using the shared activity snapshot.
Activity and policy changes refresh the credit work across windows. An incomplete activity
snapshot must not be treated as a complete list of affected chats.

The Models row of each Agent that people install or sign in to says when that Agent last listed
its models, such as `Checked 2 hours ago`, beside a `Refresh models` button that asks the Agent
again and settles once its list has been read. The time is absent while the first check runs and
while the list is one the Agent could not confirm. A refresh that never reached the models says so
and leaves the known list in place.

## Native limits

ACP Agents use the model selected for the chat. Native model controls are reserved for
that selection. Antigravity's Default choice and legacy thinking variants use the
corresponding advertised model's switch. Nodex checks the Agent's effective model again
immediately before submitting a prompt, including when session preparation changes it.
WorkBuddy verifies the exact model ID and a fresh quote before each native prompt. A chat accepts at most the multiplier the person chose, with zero as the default. Paid execution also requires the model’s current Settings allowance. A missing quote or a rate above either limit blocks the turn. Choosing the model again at an enabled rate updates that chat. Automatic selections and scheduled runs use only WorkBuddy models with a known zero rate.

Claude receives a managed exact `availableModels` list and `enforceAvailableModels`.
An off model is absent from the list, so turning off an older version leaves newer
versions in the same family available. The installed SDK's local settings resolver
checks that the list and its enforcement survive the settings merge before launch.
Missing or replaced policy refuses execution. A policy fingerprint prevents reusing a
process with old restrictions for a subsequent turn. Native text utilities receive the
same policy. Claude utilities stop if the SDK reports a different model before dispatch.
Utilities reject results when the CLI or the main response reports a different model.

This local check performs no inference. It checks the SDK's raw settings cascade, not
remote billing or the entire launched CLI's request stream. The SDK resolver does not run
an administrator's `policyHelper`; a reported helper therefore refuses launch. Environment-
scoped configuration and CLI/SDK differences remain limits of the local check. No paid
native-subagent or helper-request conformance is implied.

The pinned Codex runtime has no general per-model deny that covers all native agent-role
overrides. Nodex refuses its own work on off models, but an allowed Codex conversation's
native children can still select an off model on the parent's provider and credentials.
Nodex does not claim an exact request-level allowlist for that path. Native children of
another provider do not acquire Nodex's managed credentials merely by changing model ID.
Gateway per-key allowlists are outside this policy.

Requests already sent may already have incurred a charge. Stopping local execution cannot
reverse it.
