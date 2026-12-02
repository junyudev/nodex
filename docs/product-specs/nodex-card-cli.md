# nodex-card

## Intent

`npx nodex-card` gives anyone who uses coding agents [Insights](insights-behavior.md) without
installing Nodex. One command reads their local agent history and opens the same page Nodex shows:
their Skyline and Receipt, ready to copy, save or post, and the overview below them. The cards carry
`nodex.jyu.app` and its QR code back to Nodex.

## Reading history

The CLI reads usage through the pinned ccusage, a separate program it runs as a dependency, which
detects every agent ccusage supports (Claude Code, Codex, OpenCode, Gemini CLI, Antigravity, Kimi,
Qwen, DeepSeek Harness and the rest). It always runs it offline, which also keeps ccusage from
reporting its own use, and the CLI itself makes no network requests.

- **Span.** The page opens on the current calendar year through today by default, in the device's
  time zone.
  - `--year` picks another year; a past year runs to December 31.
  - `--since` and `--until` pick any range, both days included.
  - The CLI reads all history, so the page's rolling periods (`7 days` … `All time`) work too.
- **Tokens processed** is input, cache reads, cache writes and output, each counted once, the same
  definition Insights uses.
- **Cost** is ccusage's estimate from tokens at API list price and is always labelled so. `--no-cost`
  leaves it out entirely.
- **Conversations** are sessions counted on the local day of their last activity. A session without
  a date is not counted, so coverage depends on the agent.
- History cannot say how many messages a person sent, how many agents ran at once, tasks, Pages or
  the hour of day. Those numbers and the parts of the page built on them are left out, and a rule
  that needs them never applies.

## The terminal

While history is read, a spinner says so. Then the terminal shows the cards' own numbers in their
own words, sized to the window and plain when output is not a terminal or `NO_COLOR` is set:

- the span, the tokens processed and, unless left out, what they are worth at API list price;
- the activity over the span as one line of bars, a day or a week each, between its first active day
  and its last day;
- the card's strongest numbers, its club and its archetype;
- the Receipt's models with their tokens and cost;
- every agent counted;
- the preview's address and how to stop it.

With no history in the span it says so and opens nothing.

## The preview

The preview is the Insights page, served as one local document on `127.0.0.1` until the person
stops the command.

- **Offline.** It loads nothing from anywhere: fonts, script, copy and history are inside it, and
  its content security policy allows no connections.
- **Periods.** It opens on the span as the first period choice and offers the rolling periods
  beside it, even when the span has no activity.
- **Cards.** Both cards sit side by side with the same hover actions as in Nodex:
  - `Copy image`;
  - `Save PNG`, which downloads it;
  - `Post on X`, which copies the image and opens a compose window whose text carries the numbers,
    and the cost when the card shows it.
- **Card controls.** Below the cards are `Name on card` (starting from `--name`), `Show cost`
  (off with `--no-cost`) and the dark or light card style, which the page wears too.
- **Language.** A switch offers English and 中文. The page starts from the terminal's language
  (`LC_ALL`, `LC_MESSAGES`, then `LANG`; a `C` or `POSIX` value defers to the system).

## The cards

The cards are Insights' cards and follow every rule in [Sharing](insights-behavior.md#sharing): no
project names, Page titles, prompts, paths or account identity, a name only when typed, cost
hideable and labelled at API list price, the same clubs and archetypes, the agents counted named on
both, and a Receipt headed by its total. The period reads as the year (`2026`) or the chosen range,
and the Skyline draws days, since the hour of day is not known. The Skyline lists the agents that
fit on one line and counts the rest; the Receipt lists them all.
