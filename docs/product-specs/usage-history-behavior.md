# Usage History Behavior

## Intent

Nodex keeps a private record of what a person's agents did: tokens processed, models used,
messages sent, how many agents ran at once, and the tasks and Pages that came of it. It reaches
back before Nodex was installed. Agents can answer questions about it, and the
[Insights](insights-behavior.md) Mod draws it.

## Agent history access

Reading Claude Code and Codex history needs one grant per Profile, **Agent history access**.

- Before the grant, Nodex reads no provider history.
- Only the person changes it, in two places:
  - **Settings › General › Privacy › Read agent history**;
  - when a Mod that declares `get_usage_history` asks. Nodex then shows its own confirmation and
    names the Mod.
- Agents cannot change it.
- It covers counts only. Searching what those conversations say needs
  [a grant of its own](external-history-behavior.md#access), and neither grant implies the other.
- Withdrawing access forgets everything read through it. A read still in progress stops before
  anything is forgotten, so nothing it found is kept. Asking again starts over.

## What is counted

Numbers come from two owners and are joined only for display.

**Provider transcripts** supply tokens, models, cost and messages.

- The Agent Runtime reads Claude Code and Codex transcripts from each home a Profile knows about:
  - the person's own homes, whether or not a provider is configured for them;
  - homes only Nodex writes to.
- It keeps counts and nothing else: no prompts, no paths in results, no content.
- A request counts once, even when a resumed session copies it into another file.
- A rollout counts once, whether it is plain, compressed or archived. Compressed history counts.
- Work a subagent did counts toward tokens, but it is not a message a person sent.

The ledger outlives its transcripts. A provider deleting old files never lowers a number,
because Nodex already recorded them. A rewritten transcript replaces its own earlier numbers.

**Tokens processed** is the total of input, cache reads, cache writes and output. Cache reads
are usually most of it, so the total is always shown with their share.

**Cost** is always labelled `at API list price`.

- It says what the usage would cost at published prices, and never claims anyone spent it.
- Prices come from a public price table that is refreshed daily and cached on disk. The request
  names no user, model or usage.
- A model without a known price adds nothing to the cost, and the count of such models is
  reported. Without any price table there is no cost.

**Speed** compares models by how fast they write: output tokens over the time from a reply's first
output to its last, added up over the period, so long replies weigh more than short ones.

- Only requests Nodex ran can be timed. A transcript says what a request used, never how long it
  took.
- A reply shorter than a second, one cut short, and one whose first output was not seen say
  nothing about speed and are left out.
- Standard and faster service tiers are never added together.
- A chat's own [usage card](agent-runtime-behavior.md#chat-and-turn-usage) times its replies by the
  same rule, over that chat alone.

**Agents at once** and **agent hours** come from Nodex's own runs, so they only cover work Nodex
ran.

- A turn longer than six hours was waiting on someone, and is excluded from both.
- A turn still running past midnight counts toward the new day as well.
- Nodex keeps its own record of finished turns, so deleting a conversation does not lower a
  record.

**Library activity** comes from Core's public SQL relations.

- A task is a Page with a `status` value. It finished when its Status last moved to `Done`.
- Blocks are only a Library total, because their creation times are not a reliable history.

Days follow the requested time zone, including zones a quarter hour off the hour. A history read
reads the newest files first and reports how many are left. A file that cannot be read is retried
on the next pass rather than counted as empty.

## `get_usage_history`

A read-only Nodex tool for Agents, and for Mods that declare it.

- **Input:** `{timeZone?, origin?: "all" | "nodex", since?, until?}`.
  - `timeZone` defaults to the device's zone.
  - `origin: "nodex"` counts only work Nodex ran.
  - `since` and `until` are inclusive `YYYY-MM-DD` days.
- **Result:** structured daily series:
  - per-model tokens, cost and requests;
  - per-model time to first output and time spent writing, for requests Nodex timed;
  - messages and conversations;
  - tokens by hour;
  - agent turns, active time and peak concurrency;
  - `library`: Library activity and totals, or null when Core cannot answer in time;
  - the grant state, read progress and price-table status.
- **Text summary:** for Agents, covering the range: tokens processed with cache share, cost at
  API list price, messages, top models and how fast they write, agents at once, tasks done and
  Pages created.
- Without Agent history access, it says so and how the person can allow it. Library activity
  still answers.
