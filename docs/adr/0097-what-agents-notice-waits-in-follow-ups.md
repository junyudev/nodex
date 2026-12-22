# ADR 0097: What Agents notice waits in Follow-ups, decided in batches

- Status: Accepted
- Date: 2026-12-22
- Owners: Nodex maintainers
- Extends: [ADR 0085](0085-the-inbox-is-pages-whose-move-is-yours.md) and
  [ADR 0093](0093-nodex-advises-every-row-it-is-asked-about.md)

## Context

The Inbox mixed two kinds of messages. The person writes down what matters to them, and chats come
back with what they were asked to do. Agents also leave what they noticed on the way: small
defects, stale text, a better way to do something. Nobody asked for those, each is minor, and there
are more of them than of anything else. In one stream they buried the person's own messages and
inflated the count that says how much needs them.

Deciding them one at a time also costs more than they are worth. Several usually share one cause or
one file, and some are fixed by the time anyone reads them.

## Decision

- **The Inbox holds what the person asked for or must answer.** What Agents or the command line
  noticed waits in Follow-ups, a view beside it that counts toward no badge and never notifies.
- **Core derives the place from the verified source.** An Agent cannot choose it, and no model
  classifies messages. Only the person's own move into the Inbox is stored. A follow-up whose
  decision comes back to the person, as a failed start or a handback, waits in the Inbox from then
  on, because they have asked for it.
- **The unit of decision is a batch.** A batch is up to sixteen follow-ups that one change can
  finish, with a name, a reason and one advised start. It is its own record rather than a grouped
  proposal: advice is replaced whenever Nodex looks again, while an arrangement belongs to the
  person and must outlast it.
- **Nodex groups; the person arranges.** Grouping is a mode of the ordinary routing decision run,
  asked once enough follow-ups gather or one has waited a day, across Projects. It adds to batches
  and creates them. It never moves, renames or empties one, and leaves alone what a person took out.
  The same run checks whether each problem still exists and advises Mark done with its evidence.
- **One batch starts one chat, and one chat reports in one card.** Members stay separate Pages with
  their own Projects, work and results. The Inbox gathers the Turns of one chat, whether or not it
  started from a batch, and counts them once.
- **Starting without asking is its own consent.** It is off by default, runs one batch at a time,
  waits until the person has settled everything the last one delivered, and spends only usage to
  spare. Accepting always stays with the person.

## Consequences

The Inbox count means decisions the person has to make. Agents can report freely without costing
attention, so nothing needs to limit what they notice.

A follow-up can wait unseen for as long as the person leaves the view alone. That is intended; the
person marks one important, or moves it, when it should not wait.

A batch may cross Projects, and a Project's Follow-ups shows only its own members, so a batch there
says how many more its start includes.

Grouping spends usage on messages nobody asked about. It gathers several per run and follows the
same preference and usage limits as other automatic suggestions.

See [Follow-ups](../product-specs/inbox-behavior.md#follow-ups).
