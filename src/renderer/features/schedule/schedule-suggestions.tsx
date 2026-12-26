import { CheckmarkIcon, Close16Icon } from "@/components/shared/icons";
import { NodexReference } from "@/components/nodex-reference/nodex-reference";
import { NodexButton, NodexIconButton } from "@/components/ui/button";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import type { ScheduleOccurrence } from "../../../shared/page-schedule";
import { useScheduleActions } from "./schedule-actions";
import { formatSlot } from "./schedule-format";

/** A time someone suggested, which nothing follows until a person accepts it. */
export type SuggestedOccurrence = ScheduleOccurrence & {
  readonly proposal: NonNullable<ScheduleOccurrence["proposal"]>;
};

export const isSuggested = (occurrence: ScheduleOccurrence): occurrence is SuggestedOccurrence =>
  occurrence.proposal != null;

/** Who suggested a time and why, in their own words. */
export function SuggestionReason({ proposal }: Pick<SuggestedOccurrence, "proposal">) {
  return (
    <>
      {proposal.note ? (
        <p className="text-sm/5 wrap-anywhere whitespace-pre-line text-token-text-secondary">
          {proposal.note}
        </p>
      ) : null}
      {proposal.session_id ? (
        <p className="flex min-w-0 items-center gap-1 text-xs/5 text-token-description-foreground">
          <FormattedMessage
            id="schedule.suggestion.from"
            defaultMessage="From {chat}"
            values={{
              chat: (
                <NodexReference
                  key="chat"
                  destination={{ kind: "session", sessionId: proposal.session_id }}
                  variant="mention"
                />
              ),
            }}
          />
        </p>
      ) : null}
    </>
  );
}

/** One suggestion on its own: why it is made, and the two answers. */
export function SuggestionAnswer({
  pageId,
  occurrence,
  onAnswer,
}: {
  readonly pageId: string;
  readonly occurrence: SuggestedOccurrence;
  readonly onAnswer: () => void;
}) {
  const actions = useScheduleActions();
  return (
    <div className="flex shrink-0 flex-col gap-1 border-t-[0.5px] border-token-border px-3.5 pt-2.5 pb-3">
      <SuggestionReason proposal={occurrence.proposal} />
      <div className="mt-1 flex gap-1.5">
        <NodexButton
          size="sm"
          className="flex-1"
          onClick={() => {
            onAnswer();
            void actions.answer([{ pageId, key: occurrence.key }], true);
          }}
        >
          <FormattedMessage id="schedule.suggestion.accept" defaultMessage="Accept" />
        </NodexButton>
        <NodexButton
          size="sm"
          variant="secondary"
          className="flex-1"
          onClick={() => {
            onAnswer();
            void actions.answer([{ pageId, key: occurrence.key }], false);
          }}
        >
          <FormattedMessage id="schedule.suggestion.decline" defaultMessage="Decline" />
        </NodexButton>
      </div>
    </div>
  );
}

/** Every suggestion for one Page, above the schedule it would change. */
export function SuggestionList({
  pageId,
  occurrences,
}: {
  readonly pageId: string;
  readonly occurrences: readonly SuggestedOccurrence[];
}) {
  const intl = useIntl();
  const actions = useScheduleActions();
  const reason = occurrences[0]?.proposal;
  if (!reason) return null;
  return (
    <div className="flex flex-col gap-1 border-b-[0.5px] border-token-border px-3 pt-2.5 pb-2">
      <p className="text-xs/4 text-token-description-foreground">
        <FormattedMessage id="schedule.suggestion.title" defaultMessage="Suggested" />
      </p>
      <ul className="flex flex-col">
        {occurrences.map((occurrence) => (
          <li key={occurrence.key} className="flex h-7 items-center gap-0.5">
            <span className="min-w-0 flex-1 truncate text-sm text-token-foreground tabular-nums">
              {formatSlot(intl, occurrence.slot)}
            </span>
            <NodexIconButton
              icon={CheckmarkIcon}
              size="xs"
              ariaLabel={intl.formatMessage(
                { id: "schedule.suggestion.acceptTime", defaultMessage: "Accept {time}" },
                { time: formatSlot(intl, occurrence.slot) },
              )}
              onClick={() => void actions.answer([{ pageId, key: occurrence.key }], true)}
            />
            <NodexIconButton
              icon={Close16Icon}
              size="xs"
              ariaLabel={intl.formatMessage(
                { id: "schedule.suggestion.declineTime", defaultMessage: "Decline {time}" },
                { time: formatSlot(intl, occurrence.slot) },
              )}
              onClick={() => void actions.answer([{ pageId, key: occurrence.key }], false)}
            />
          </li>
        ))}
      </ul>
      <SuggestionReason proposal={reason} />
    </div>
  );
}
