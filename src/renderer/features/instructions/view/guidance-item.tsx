import { useIntl } from "@/lib/i18n";
import { useCommitOnUnmount } from "@/lib/use-commit-on-unmount";
import { useState, type ReactNode } from "react";
import { PAGE_TITLE_TEXT_CLASS_NAME } from "@/components/block-documents/page-title-typography";
import { DownArrowIcon, UpArrowIcon } from "@/components/shared/icons";
import { EllipsisIcon, TrashIcon } from "@/components/shared/icons/customize-action-icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { PageEmptyState } from "@/components/ui/section-header";
import { toast } from "@/components/ui/toast";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { cn } from "@/lib/utils";
import type { CustomizeItem, CustomizeItemHost } from "../../plugins/customize-navigation";
import type { GuidanceList } from "../use-agent-guidance";

/** The page of one thing the person wrote for their Agents: its heading, then its settings. */
export function GuidanceItemPage({
  title,
  actions,
  scope,
  children,
}: {
  readonly title: ReactNode;
  readonly actions: ReactNode;
  /** One line on when Agents receive it. */
  readonly scope: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="scrollbar-token h-full w-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-8 px-6 pt-8 pb-16">
        <div className="flex flex-col gap-1">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">{title}</div>
            <div className="flex h-9 shrink-0 items-center gap-2">{actions}</div>
          </div>
          <p className="px-0.5 text-sm text-pretty text-token-description-foreground">{scope}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

/** In place of an item's page once the item is gone; blank until the list has loaded. */
export function MissingGuidanceItem({
  ready,
  title,
}: {
  readonly ready: boolean;
  readonly title: string;
}) {
  return (
    <div className="flex h-full items-center justify-center">
      {ready ? <PageEmptyState title={title} /> : null}
    </div>
  );
}

/** The person's own name for an item, edited in place as the page's title. */
export function GuidanceTitleField({
  value,
  placeholder,
  maxLength,
  autoFocus,
  onCommit,
}: {
  readonly value: string;
  readonly placeholder: string;
  readonly maxLength: number;
  readonly autoFocus: boolean;
  readonly onCommit: (title: string) => void;
}) {
  const intl = useIntl();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft !== value) onCommit(draft.trim());
    setDraft(null);
  };
  useCommitOnUnmount(commit);
  return (
    <input
      aria-label={intl.formatMessage({ id: "instructions.text.title", defaultMessage: "Title" })}
      autoFocus={autoFocus}
      maxLength={maxLength}
      className={cn(
        PAGE_TITLE_TEXT_CLASS_NAME,
        "bg-transparent outline-hidden placeholder:text-(--foreground-disabled)",
      )}
      placeholder={placeholder}
      value={draft ?? value}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          setDraft(null);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/** More actions: an item's place in its list, a copy of it, and deleting it with a way back. */
export function GuidanceActionsMenu<Item extends { readonly id: string }>({
  list,
  item,
  title,
  host,
  toCustomizeItem,
}: {
  readonly list: GuidanceList<Item>;
  readonly item: Item;
  readonly title: string;
  readonly host: CustomizeItemHost;
  readonly toCustomizeItem: (id: string) => CustomizeItem;
}) {
  const intl = useIntl();
  const index = list.items.findIndex(({ id }) => id === item.id);
  const remove = () => {
    void list.remove(item.id);
    host.onClose();
    toast.info(
      intl.formatMessage(
        { id: "instructions.deleted", defaultMessage: "Deleted “{title}”" },
        { title },
      ),
      {
        id: `instruction-deleted-${item.id}`,
        action: {
          label: intl.formatMessage({ id: "instructions.undo", defaultMessage: "Undo" }),
          onClick: () => void list.restore(item, index),
        },
      },
    );
  };
  return (
    <NodexDropdownMenu
      align="end"
      triggerButton={
        <ToolbarButton
          color="ghost"
          aria-label={intl.formatMessage({
            id: "instructions.more",
            defaultMessage: "More actions",
          })}
        >
          <EllipsisIcon />
        </ToolbarButton>
      }
    >
      <NodexDropdownItem
        disabled={index <= 0}
        leftSlot={<UpArrowIcon className="icon-xs" />}
        onSelect={() => void list.move(item.id, -1)}
      >
        {intl.formatMessage({ id: "instructions.moveUp", defaultMessage: "Move up" })}
      </NodexDropdownItem>
      <NodexDropdownItem
        disabled={index < 0 || index >= list.items.length - 1}
        leftSlot={<DownArrowIcon className="icon-xs" />}
        onSelect={() => void list.move(item.id, 1)}
      >
        {intl.formatMessage({ id: "instructions.moveDown", defaultMessage: "Move down" })}
      </NodexDropdownItem>
      <NodexDropdownItem
        onSelect={() => {
          const copy = list.duplicate(item.id);
          if (copy) host.navigation.openItem(toCustomizeItem(copy), { mode: "durable", title });
        }}
      >
        {intl.formatMessage({ id: "instructions.duplicate", defaultMessage: "Duplicate" })}
      </NodexDropdownItem>
      <NodexDropdownSeparator />
      <NodexDropdownItem
        tone="danger"
        leftSlot={<TrashIcon className="icon-xs" />}
        onSelect={remove}
      >
        {intl.formatMessage({ id: "instructions.delete", defaultMessage: "Delete" })}
      </NodexDropdownItem>
    </NodexDropdownMenu>
  );
}
