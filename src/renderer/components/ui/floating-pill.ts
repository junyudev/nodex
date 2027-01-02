/**
 * The surface of a short line that floats over content, such as a tip above the composer or the
 * bar over the Inbox. It is cut from the composer's material: an opaque fill, a hairline edge and
 * a shadow, so the words beneath read as passing under it instead of being cut off. One line ends
 * in true half circles, which the round actions inside nest in, and a wrapped line in a card's
 * corners. The radius is named by its variable because `rounded-2xl` itself draws a superellipse.
 */
export const FLOATING_PILL_CLASS =
  "rounded-(--radius-2xl) bg-background-composer-surface elevation-floating";

/** For a pill that is itself the button: the hover tint lies on the fill, which stays opaque. */
export const FLOATING_PILL_HOVER_CLASS =
  "hover:surface-tint [--surface-tint:var(--color-token-list-hover-background)]";

/** An action inside a pill or a composer notice, a round that nests in the line's own. */
export const FLOATING_PILL_ACTION_CLASS =
  "h-6 shrink-0 cursor-interaction rounded-full px-2 whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-token-focus-border disabled:cursor-default disabled:opacity-60";

/** The one thing a line asks for. */
export const FLOATING_PILL_PRIMARY_ACTION_CLASS =
  "bg-token-foreground/[0.07] text-token-foreground enabled:hover:bg-token-foreground/[0.12]";

/** What else a line offers. */
export const FLOATING_PILL_QUIET_ACTION_CLASS =
  "text-token-text-secondary enabled:hover:bg-token-foreground/[0.07] enabled:hover:text-token-foreground";
