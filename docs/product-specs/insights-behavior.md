# Insights Behavior

## Intent

Insights shows what a person's agents did and what came of it, and turns those numbers into a
picture worth sharing. It is a [Mod](mods-behavior.md) that ships with Nodex, so it reads
[usage history](usage-history-behavior.md) the way any Mod could, and the same page is what
[`npx nodex-card`](nodex-card-cli.md) opens for people who do not use Nodex yet.

## Access

- Insights is `insights@nodex-mods`, a rail view after the built-in destinations. The command
  palette offers `Go to Insights`.
- It is on by default and updates with Nodex. **Mods › Insights › Turn off** hides it, and
  **Uninstall** removes it until the person adds it back from **Mods › From Nodex**. Neither
  touches usage history or Agent history access.
- It declares one Nodex tool, `get_usage_history`.
- Before Agent history access is granted, the page asks with `Read my agent history`, and Nodex
  confirms in its own dialog.
- `Stop reading history` in the page header withdraws the grant, also after Nodex confirms.

## The page

A period and a scope apply to everything on the page, including the cards.

- **Period:** `7 days`, `30 days`, `90 days`, `12 months` or `All time`. nodex-card adds the span
  it was asked for, such as a calendar year, as the first choice.
- **Scope:** `All agents` or `Nodex only`. Inside Nodex only.

From the top, the page shows:

1. Both share cards.
2. The main numbers: tokens processed with cost and cache share, agents at once, tasks done,
   messages and longest streak.
3. Three plain-language findings.
4. An activity calendar, switchable between tokens, messages, tasks and Pages.
5. Tokens over time by model family, with the model table beside it: each model's tokens, share,
   cost and, where Nodex timed it, [speed](usage-history-behavior.md#what-is-counted). The speed is
   the service tier used most. Hovering it shows every tier, how long replies take to begin and how
   many requests the numbers rest on.
6. Rhythm by hour.
7. Agent totals.
8. Library totals. These describe the Library now, whatever the period.

A part the source cannot tell is left out rather than shown as zero. For example, nodex-card has
no messages or Library, so their numbers, findings and calendar choices do not appear.

While history is being read the page stays usable. It reads the newest files first, says how many
are left, and the numbers grow as it goes. Without Core, Library numbers show `—` and everything
else still works.

Inside Nodex the page follows Nodex's appearance, fonts and display language. On its own it offers
English and 中文, and wears the cards' style: a night sky for dark cards, paper for light ones.

## Sharing

The page opens on two 4:5 cards side by side, drawn for its period and scope. Under them are an
optional `Name on card`, a `Show cost` switch when there is a cost, and `Dark` or `Light`. These
apply to both cards, and the name and the style are remembered.

- **Skyline** draws activity as a city, one tower per day, with the tallest labelled. `7 days` draws
  hours instead of days. Empty weeks before the first activity are left out, so a short history
  still fills the card.
- **Receipt** itemizes models and the cache discount on a till receipt, with a barcode whose bars are
  days. Its headline is the total: what the usage is worth at API list price, or the tokens when
  cost is hidden.

Both cards:

- state the period;
- name the agents whose history they counted;
- carry a QR code and `nodex.jyu.app`;
- show the strongest non-zero numbers.

Under the closing question, each card tells a viewer in one plain sentence how to make their own:
run `npx nodex-card` in a terminal, or visit `nodex.jyu.app`. A fixed mark (`1B Club`, `10B Club`,
`100B Club`, `1T Club`) and an archetype read from the numbers give the cards something to wear.
Neither compares anyone with anyone.

A card contains no project names, Page titles, prompts, paths or account identity. A name appears
only if the person types one. Cost can be hidden.

The card on the page is the export: one image, drawn on the device at 2160×2700. Hovering a card
offers three actions:

- `Copy image` puts it on the clipboard.
- `Save PNG` asks where to put it.
- `Post on X` copies it and opens a compose window with the numbers as text (the cost too, when the
  card shows it) and the same command, ready to paste.

Nothing is uploaded unless the person posts it.
