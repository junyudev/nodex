import { FormattedMessage, useIntl } from "@/lib/i18n";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { NodexButton } from "@/components/ui/button";
import { libraryPageDetailQueryOptions } from "@/lib/library-page-detail-query";
import type { AgentSelection } from "../../../shared/work-graph";

export interface InboxGroupMember {
  readonly pageId: string;
  readonly label: string;
  /** The message as one line of plain text. */
  readonly preview: string | null;
  readonly submittedAt: string;
  /** What the message was assigned to do its work; see `InboxItem.agent`. */
  readonly agent: AgentSelection | null;
}

function Member({
  pageId,
  member,
  index,
  onOpenPage,
  onRemove,
}: {
  readonly pageId: string;
  readonly member: InboxGroupMember | undefined;
  readonly index: number;
  readonly onOpenPage?: (pageId: string) => void;
  readonly onRemove?: (pageId: string) => void;
}) {
  const intl = useIntl();
  // Opening a group can reach members outside the Inbox's current page of results.
  const detail = useQuery({ ...libraryPageDetailQueryOptions(pageId), enabled: !member });
  const page = detail.data;
  const label =
    member?.label ??
    (page?.dataSourceContext.kind === "member" ? page.dataSourceContext.pageKey : null) ??
    page?.page.title ??
    intl.formatMessage(
      { id: "inbox.inboxGroupMembers.messageFallback", defaultMessage: "Message {number}" },
      { number: index + 1 },
    );
  return (
    <div className="flex min-w-0 items-start gap-2">
      <button
        type="button"
        className="cursor-interaction min-w-0 flex-1 truncate text-left hover:text-token-foreground"
        onClick={() => onOpenPage?.(pageId)}
      >
        {label}
        {member?.preview ? ` · ${member.preview}` : ""}
      </button>
      {detail.error ? (
        <NodexButton size="xs" variant="ghost" onClick={() => void detail.refetch()}>
          <FormattedMessage id="inbox.inboxGroupMembers.retry" defaultMessage="Retry" />
        </NodexButton>
      ) : null}
      {onRemove ? (
        <NodexButton
          size="xs"
          variant="ghost"
          aria-label={intl.formatMessage(
            {
              id: "inbox.inboxGroupMembers.removeValueFromSuggestion",
              defaultMessage: "Remove {value1} from suggestion",
            },
            { value1: label },
          )}
          onClick={() => onRemove(pageId)}
        >
          <FormattedMessage id="inbox.inboxGroupMembers.remove" defaultMessage="Remove" />
        </NodexButton>
      ) : null}
    </div>
  );
}

/** Membership is inspectable without loading every source Page in the stream. */
export function InboxGroupMembers({
  pageIds,
  members,
  onOpenPage,
  onRemove,
}: {
  readonly pageIds: readonly string[];
  readonly members: readonly InboxGroupMember[];
  readonly onOpenPage?: (pageId: string) => void;
  readonly onRemove?: (pageId: string) => void;
}) {
  const intl = useIntl();
  const [expanded, setExpanded] = useState(false);
  if (pageIds.length < 2) return null;
  return (
    <details
      className="text-xs text-token-description-foreground"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-interaction">
        {intl.formatMessage(
          { id: "inbox.inboxGroupMembers.messageCount", defaultMessage: "{count} messages" },
          { count: pageIds.length },
        )}
      </summary>
      {expanded ? (
        <div className="mt-1 flex flex-col gap-1">
          {pageIds.map((pageId, index) => (
            <Member
              key={pageId}
              pageId={pageId}
              index={index}
              member={members.find((member) => member.pageId === pageId)}
              onOpenPage={onOpenPage}
              onRemove={onRemove}
            />
          ))}
        </div>
      ) : null}
    </details>
  );
}
