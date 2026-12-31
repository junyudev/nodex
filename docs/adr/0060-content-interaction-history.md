# ADR 0060: Content history follows interaction order within a window

Status: Accepted; supersedes the per-surface chronology decision in ADR 0058.

Page body, Page title, and Database View actions share one chronological history
for everything a window does in one Library and Store epoch. Where content was
opened, be it the Library, a Project or a chat, says where an action was made; it
never starts a history of its own. Focus selects the input boundary, not the
content action to reverse. Typed participants retain their own inverse resources
and presentation capabilities; one interaction owner admits commands, orders
replay, and bounds the reachable interval.

Combining independent stacks by focus or timestamps cannot preserve pending
gesture order or prevent native typing from merging across a Database action. A
history per presentation route separates the very gestures that need one order: a
Page is shown through the Library and its Project's Board through the Project, so
a Block dropped from one onto the other would lie beyond the reach of both.

## Consequences

- Native capture groups close before another participant's local capture or a
  durable command can join the timeline. Remote updates remain outside local
  history, and canonical Documents remain separate content authorities.
- Forward results are typed to their participant. Shared replay reports status
  and action identity; only the originating participant interprets the receipt
  and applies presentation. Undo never needs to focus another Page to execute.
  When the content it changed is not on screen, the window says what changed and
  where.
- The timeline lasts as long as the window shows its Store. Core holds the inverse
  of a Database action, so that action needs no View and stays when its View leaves
  the screen. The inverse of typing lives in its editor. Disposing an editor ends
  what was typed in its Document and whatever was done there before, which could
  only be reached through that typing. Actions in other Documents keep their place.
- An action belongs to this order and not to the view it was made in. A Page can be
  left or closed at any moment, so its editor is disposed only once every action
  asked for in it has an answer.
- An Undo or Redo that can't be done says why, changes nothing and gives that one
  action up. The next goes on with what was done before it. This covers an action
  without a complete inverse, one whose outcome nobody can confirm any more, and an
  inverse that Core refuses: a replay request carries no Document head, so a refusal
  lies in the content and asking again would change nothing. Passing an action
  silently would take back something the person did not ask for. Stopping at it for
  good would end Undo for the whole window. Dropping whatever lies beneath it would
  lose actions that Core checks by themselves anyway. Only an inverse that could not
  be prepared is worth a second attempt.
- Unknown sent outcomes hold back later durable edits and earlier Undo until the
  exact attempt is settled, and retain their Main recovery responsibility. The
  window asks again by itself, because a history this long must not wait for a
  person to find the question. It also says when the late answer is a refusal, since
  whoever acted has only heard that nobody knew yet.
- "Unknown" promises that the same request may be sent again. Main and the window
  both repeat it for as long as they hear that answer, so only an outcome that Core
  leaves open may carry the name: Core was busy, or stopped before it could answer.
  Every refusal has a name of its own and reaches whoever asked at once.
- Native input drafts, Composer drafts, Canvas scene editing, and embedded
  file editing keep independent input boundaries. Other windows never inherit
  this timeline.
- Core remains the authority for inverse capability validity and semantic
  address recovery. The address, retention, and durable recovery decisions in
  [ADR 0058](0058-surface-history-and-semantic-address-recovery.md) remain in force.

User behavior belongs to [NFM structural editing](../product-specs/nfm-editor-structural-editing-behavior.md)
and [Database Pages and Views](../product-specs/database-pages-and-views-behavior.md).
