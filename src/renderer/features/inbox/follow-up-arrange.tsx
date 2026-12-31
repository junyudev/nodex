import { useState } from "react";
import {
  CheckmarkIcon,
  CloseIcon,
  InboxIcon,
  ListLayoutIcon,
  MoveToIcon,
  PlusIcon,
} from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { useIntl } from "@/lib/i18n";
import {
  MAX_INBOX_BATCH_NAME_CHARS,
  MAX_INBOX_BATCH_PAGES,
  type InboxFollowUpDestination,
  type InboxItem,
} from "../../../shared/inbox";
import { createUuidV7 } from "../../../shared/uuid-v7";
import type { FollowUpBatchGroup } from "./follow-ups-model";
import type { InboxActions } from "./use-inbox-actions";

/** Whether a batch can still take these, so no arrangement ends up larger than one start. */
export const batchTakes = (
  { batch }: Pick<FollowUpBatchGroup, "batch">,
  pageIds: readonly string[],
): boolean => {
  const members = new Set([...batch.members.map(({ pageId }) => pageId), ...pageIds]);
  return members.size <= MAX_INBOX_BATCH_PAGES;
};

/** How the reader arranges follow-ups, from a row's menu, the selection bar or a drag. */
export interface FollowUpArranging {
  readonly batches: readonly FollowUpBatchGroup[];
  readonly move: (pageIds: readonly string[], destination: InboxFollowUpDestination) => void;
  /** Starts a batch named after its first message, ready to be renamed. */
  readonly gather: (items: readonly InboxItem[]) => void;
  /** The batch whose name is being written. */
  readonly naming: string | null;
  readonly onNamingChange: (batchId: string | null) => void;
}

export function useFollowUpArranging(
  batches: readonly FollowUpBatchGroup[],
  actions: Pick<InboxActions, "arrange">,
  /** The rows stand in their new place, so they need no selection any more. */
  onMoved: (pageIds: readonly string[]) => void,
): FollowUpArranging {
  const [naming, setNaming] = useState<string | null>(null);
  const move = (pageIds: readonly string[], destination: InboxFollowUpDestination) => {
    if (pageIds.length === 0) return Promise.resolve(false);
    onMoved(pageIds);
    return actions.arrange(pageIds, destination);
  };
  return {
    batches,
    naming,
    onNamingChange: setNaming,
    move: (pageIds, destination) => void move(pageIds, destination),
    gather: (items) => {
      const first = items[0];
      if (!first) return;
      const batchId = createUuidV7();
      setNaming(batchId);
      void move(
        items.map((item) => item.pageId),
        {
          kind: "new_batch",
          batchId,
          name: first.title.trim().slice(0, MAX_INBOX_BATCH_NAME_CHARS),
        },
      ).then((moved) => {
        if (!moved) setNaming((current) => (current === batchId ? null : current));
      });
    },
  };
}

/** Every place the given follow-ups can go, for one row or for the selection. */
export function FollowUpMoveMenu({
  items,
  arranging,
}: {
  readonly items: readonly InboxItem[];
  readonly arranging: FollowUpArranging;
}) {
  const intl = useIntl();
  const label = intl.formatMessage({
    id: "inbox.followUpArrange.moveTo",
    defaultMessage: "Move to…",
  });
  const pageIds = items.map((item) => item.pageId);
  const batched = items.some((item) => item.batch !== null);
  const isIn = (batchId: string) => items.every((item) => item.batch?.batchId === batchId);
  return (
    <NodexDropdownMenu
      align="end"
      triggerTooltipContent={label}
      triggerButton={
        <NodexButton
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          className="text-token-description-foreground hover:text-token-foreground"
        >
          <MoveToIcon className="icon-xs" />
        </NodexButton>
      }
    >
      {arranging.batches.map((group) => (
        <NodexDropdownItem
          key={group.batch.batchId}
          leftSlot={<ListLayoutIcon className="icon-xs" />}
          rightSlot={isIn(group.batch.batchId) ? <CheckmarkIcon className="icon-xs" /> : null}
          disabled={isIn(group.batch.batchId) || !batchTakes(group, pageIds)}
          onSelect={() => arranging.move(pageIds, { kind: "batch", batchId: group.batch.batchId })}
        >
          {group.batch.name}
        </NodexDropdownItem>
      ))}
      {arranging.batches.length > 0 ? <NodexDropdownSeparator /> : null}
      <NodexDropdownItem
        leftSlot={<PlusIcon className="icon-xs" />}
        disabled={items.length > MAX_INBOX_BATCH_PAGES}
        onSelect={() => arranging.gather(items)}
      >
        {intl.formatMessage({ id: "inbox.followUpArrange.newBatch", defaultMessage: "New batch" })}
      </NodexDropdownItem>
      {batched ? (
        <NodexDropdownItem
          leftSlot={<CloseIcon className="icon-xs" />}
          onSelect={() => arranging.move(pageIds, { kind: "ungrouped" })}
        >
          {intl.formatMessage({
            id: "inbox.followUpArrange.takeOut",
            defaultMessage: "Take out of batch",
          })}
        </NodexDropdownItem>
      ) : null}
      <NodexDropdownItem
        leftSlot={<InboxIcon className="icon-xs" />}
        onSelect={() => arranging.move(pageIds, { kind: "inbox" })}
      >
        {intl.formatMessage({ id: "inbox.followUpArrange.inbox", defaultMessage: "Inbox" })}
      </NodexDropdownItem>
    </NodexDropdownMenu>
  );
}
