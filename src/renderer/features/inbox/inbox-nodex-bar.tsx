import { FormattedMessage, useIntl } from "@/lib/i18n";
import {
  ActivitySpinnerIcon,
  MoreActionsIcon,
  NodexLogoMarkIcon,
  RefreshIcon,
} from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { NodexDropdownItem, NodexDropdownMenu } from "@/components/ui/dropdown";
import { FLOATING_PILL_CLASS } from "@/components/ui/floating-pill";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  describeInboxMoveBreakdown,
  inboxMoveBreakdown,
  type InboxConfirmableMove,
  type InboxMoveVerb,
} from "./inbox-tidy";

/** The kinds of move the line names before gathering the rest, so it stays one short line. */
const VISIBLE_KINDS = 3;

/** Nodex's mark as an action glyph: whatever it is on is addressed to Nodex. */
export function NodexMarkGlyph({ className }: { readonly className?: string }) {
  return <NodexLogoMarkIcon monochrome className={className} />;
}

/** The floating line's surface, shared with the selection bar it gives way to. */
export const INBOX_FLOATING_BAR_CLASS = cn(
  FLOATING_PILL_CLASS,
  "flex min-w-0 items-center gap-0.5 py-1 pr-1 pl-3",
);

/**
 * Nodex's line above the composer: what it can handle in this Inbox right now, and the rows it has
 * not looked at yet. It is the one place for many rows at once, so it is also where advice in
 * progress shows. Each kind of move names its rows: hovering it lights them in the stream, and
 * choosing it selects them.
 */
/** Nodex going through rows the reader asked about, in the line's place, until it is through. */
export function InboxNodexProgress({
  total,
  remaining,
  onStop,
}: {
  readonly total: number;
  readonly remaining: number;
  readonly onStop: () => void;
}) {
  return (
    <div
      data-testid="inbox-nodex-bar"
      data-state="advising"
      role="status"
      className={INBOX_FLOATING_BAR_CLASS}
    >
      <ActivitySpinnerIcon className="icon-xs mr-1.5 text-token-description-foreground" />
      <span className="text-sm whitespace-nowrap text-token-foreground">
        <FormattedMessage
          id="inbox.inboxNodexBar.goingThrough"
          defaultMessage="Nodex is going through the Inbox"
        />
      </span>
      {total > 0 ? (
        <span className="ml-1.5 text-sm text-token-description-foreground tabular-nums">
          {total - remaining}/{total}
        </span>
      ) : null}
      <NodexButton size="xs" variant="ghost" className="ml-1 rounded-full" onClick={onStop}>
        <FormattedMessage id="inbox.inboxNodexBar.stop" defaultMessage="Stop" />
      </NodexButton>
    </div>
  );
}

export function InboxNodexBar({
  moves,
  unadvised,
  askOffered,
  onConfirm,
  onAsk,
  onTell,
  onChoose,
  onHighlight,
}: {
  /** Every move the Inbox's advice holds as the reader can confirm it now. */
  readonly moves: readonly InboxConfirmableMove[];
  /** How many rows Nodex has not advised. */
  readonly unadvised: number;
  /** Whether Nodex can be asked for advice here. */
  readonly askOffered: boolean;
  readonly onConfirm: () => void;
  /** Asks Nodex about every row it has not advised. */
  readonly onAsk: () => void;
  /** Turns the composer to Nodex, for one sentence on how to handle the Inbox. */
  readonly onTell: () => void;
  /** Selects the rows of one kind of move, or of every move. */
  readonly onChoose: (verb: InboxMoveVerb | null) => void;
  /** Lights the rows of one kind of move while the pointer rests on it. */
  readonly onHighlight: (verb: InboxMoveVerb | null) => void;
}) {
  const intl = useIntl();
  const ask =
    askOffered && unadvised > 0 ? (
      <NodexTooltip
        side="top"
        tooltipContent={intl.formatMessage({
          id: "inbox.inboxNodexBar.askTooltip",
          defaultMessage: "Ask Nodex what to do with the rows it has not looked at",
        })}
      >
        <NodexButton
          size="xs"
          variant="ghost"
          className="shrink-0 gap-1 rounded-full text-token-description-foreground hover:text-token-foreground"
          onClick={onAsk}
        >
          <RefreshIcon className="icon-xs" />
          {moves.length > 0
            ? intl.formatMessage(
                { id: "inbox.inboxNodexBar.askMore", defaultMessage: "Ask about {count} more" },
                { count: unadvised },
              )
            : intl.formatMessage(
                {
                  id: "inbox.inboxNodexBar.askAbout",
                  defaultMessage:
                    "{count, plural, one {Ask Nodex about one row} other {Ask Nodex about # rows}}",
                },
                { count: unadvised },
              )}
        </NodexButton>
      </NodexTooltip>
    ) : null;
  const more = (
    <NodexDropdownMenu
      align="end"
      side="top"
      triggerTooltipContent={intl.formatMessage({
        id: "inbox.inboxNodexBar.more",
        defaultMessage: "More",
      })}
      triggerButton={
        <NodexButton
          size="icon-xs"
          variant="ghost"
          className="shrink-0 rounded-full text-token-description-foreground hover:text-token-foreground"
          aria-label={intl.formatMessage({
            id: "inbox.inboxNodexBar.more",
            defaultMessage: "More",
          })}
        >
          <MoreActionsIcon className="icon-xs" />
        </NodexButton>
      }
    >
      {moves.length > 0 ? (
        <NodexDropdownItem onSelect={() => onChoose(null)}>
          <FormattedMessage
            id="inbox.inboxNodexBar.choose"
            defaultMessage="Choose which to confirm"
          />
        </NodexDropdownItem>
      ) : null}
      {askOffered ? (
        <NodexDropdownItem onSelect={onTell}>
          <FormattedMessage
            id="inbox.inboxNodexBar.tell"
            defaultMessage="Tell Nodex how to handle the Inbox…"
          />
        </NodexDropdownItem>
      ) : null}
    </NodexDropdownMenu>
  );
  if (moves.length === 0 && !ask)
    return (
      <div
        data-testid="inbox-nodex-bar"
        data-state="idle"
        className={cn(INBOX_FLOATING_BAR_CLASS, "pl-2.5")}
      >
        <NodexLogoMarkIcon
          monochrome
          className="mr-1.5 size-3.5 shrink-0 text-token-description-foreground"
        />
        <span className="mr-1 text-sm whitespace-nowrap text-token-description-foreground">
          <FormattedMessage
            id="inbox.inboxNodexBar.nothingToConfirm"
            defaultMessage="Nothing for Nodex to confirm; the rest needs you"
          />
        </span>
        {askOffered ? more : null}
      </div>
    );
  if (moves.length === 0)
    return ask ? (
      <div
        data-testid="inbox-nodex-bar"
        data-state="unadvised"
        className={cn(INBOX_FLOATING_BAR_CLASS, "pl-2.5")}
      >
        <NodexLogoMarkIcon
          monochrome
          className="mr-0.5 size-3.5 shrink-0 text-token-description-foreground"
        />
        {ask}
        {more}
      </div>
    ) : null;
  const breakdown = inboxMoveBreakdown(moves);
  const phrases = describeInboxMoveBreakdown(moves, intl);
  return (
    <div data-testid="inbox-nodex-bar" data-state="suggested" className={INBOX_FLOATING_BAR_CLASS}>
      <NodexTooltip
        side="top"
        tooltipContent={intl.formatMessage({
          id: "inbox.inboxNodexBar.leadTooltip",
          defaultMessage: "What Nodex can handle for you, as each row suggests",
        })}
      >
        <NodexLogoMarkIcon
          monochrome
          className="mr-1.5 size-3.5 shrink-0 text-token-description-foreground"
        />
      </NodexTooltip>
      {/* Each kind of move names its rows: hover lights them, a click selects them. */}
      <span
        data-testid="inbox-nodex-bar-summary"
        className="mr-1 flex min-w-0 items-center overflow-hidden text-sm whitespace-nowrap"
      >
        {breakdown.slice(0, VISIBLE_KINDS).map(({ verb }, index) => (
          <span key={verb} className="flex min-w-0 items-center">
            {index > 0 ? (
              <span aria-hidden="true" className="px-1 text-token-description-foreground">
                ·
              </span>
            ) : null}
            <button
              type="button"
              onPointerEnter={() => onHighlight(verb)}
              onPointerLeave={() => onHighlight(null)}
              onFocus={() => onHighlight(verb)}
              onBlur={() => onHighlight(null)}
              onClick={() => onChoose(verb)}
              className="cursor-interaction min-w-0 truncate rounded-sm text-token-foreground decoration-token-description-foreground underline-offset-2 hover:underline"
            >
              {phrases[index]}
            </button>
          </span>
        ))}
        {breakdown.length > VISIBLE_KINDS ? (
          // The rest gather into one count; hovering names them, choosing selects every move.
          <NodexTooltip
            side="top"
            tooltipContent={
              <span className="flex flex-col">
                {phrases.slice(VISIBLE_KINDS).map((phrase) => (
                  <span key={phrase}>{phrase}</span>
                ))}
              </span>
            }
          >
            <button
              type="button"
              onClick={() => onChoose(null)}
              className="cursor-interaction ml-1.5 shrink-0 rounded-sm text-token-description-foreground tabular-nums hover:text-token-foreground"
            >
              +{breakdown.length - VISIBLE_KINDS}
            </button>
          </NodexTooltip>
        ) : null}
      </span>
      {ask}
      <NodexButton
        size="xs"
        variant="primary"
        data-testid="inbox-nodex-confirm"
        className="ml-1 shrink-0 rounded-full"
        onClick={onConfirm}
      >
        <FormattedMessage
          id="inbox.inboxRoute.confirmSelected"
          defaultMessage="Confirm {count}"
          values={{ count: moves.length }}
        />
      </NodexButton>
      {more}
    </div>
  );
}

/**
 * Nodex's place in the composer: its mark, with how many moves it can make for the reader when it
 * has some. It opens Nodex's line above the composer, which otherwise stays out of the stream.
 */
export function InboxNodexTrigger({
  count,
  open,
  onToggle,
}: {
  /** How many moves the Inbox's advice holds that the reader can confirm now. */
  readonly count: number;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const intl = useIntl();
  const label = intl.formatMessage({
    id: "inbox.inboxNodexBar.trigger",
    defaultMessage: "What Nodex can handle",
  });
  return (
    <NodexTooltip side="top" tooltipContent={label} disabled={open}>
      <button
        type="button"
        data-testid="inbox-nodex-trigger"
        aria-label={label}
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          "cursor-interaction flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs hover:bg-token-foreground/5 hover:text-token-foreground",
          open
            ? "bg-token-foreground/5 text-token-foreground"
            : "text-token-description-foreground",
        )}
      >
        <NodexLogoMarkIcon monochrome className="size-3.5 shrink-0" />
        {count > 0 ? (
          <span className="tabular-nums">
            {intl.formatMessage(
              { id: "inbox.inboxNodexBar.ready", defaultMessage: "{count} ready" },
              { count },
            )}
          </span>
        ) : null}
      </button>
    </NodexTooltip>
  );
}
