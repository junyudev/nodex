import { Close16Icon } from "@/components/shared/icons";
import { NodexButton, NodexIconButton } from "@/components/ui/button";
import { FormattedMessage, useIntl } from "@/lib/i18n";

/** Times suggested for the days on screen, answered together when they are right as they are. */
export function CalendarSuggestions({
  count,
  onAnswer,
}: {
  readonly count: number;
  readonly onAnswer: (accepted: boolean) => void;
}) {
  const intl = useIntl();
  return (
    <span className="flex shrink-0 items-center gap-1 whitespace-nowrap text-token-text-secondary">
      <span className="mr-1 tabular-nums">
        <FormattedMessage
          id="schedule.suggestion.count"
          defaultMessage="{count, plural, other {# suggested}}"
          values={{ count }}
        />
      </span>
      <NodexButton size="xs" variant="secondary" onClick={() => onAnswer(true)}>
        <FormattedMessage
          id="schedule.suggestion.acceptAll"
          defaultMessage="{count, plural, one {Accept} other {Accept all}}"
          values={{ count }}
        />
      </NodexButton>
      <NodexIconButton
        icon={Close16Icon}
        size="xs"
        ariaLabel={intl.formatMessage(
          {
            id: "schedule.suggestion.declineAll",
            defaultMessage: "{count, plural, one {Decline} other {Decline all}}",
          },
          { count },
        )}
        onClick={() => onAnswer(false)}
      />
    </span>
  );
}
