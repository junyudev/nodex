import { useState, type ReactNode } from "react";
import { NativeMenuIcon } from "@/components/shared/icons/native-menu-icon";
import {
  NodexContextMenuContent,
  NodexContextMenuItem,
  NodexContextMenuPortal,
  NodexContextMenuRoot,
  NodexContextMenuSubmenu,
  NodexContextMenuSubmenuTrigger,
  NodexContextMenuTrigger,
} from "@/components/ui/context-menu";
import { SNOOZE_UNTIL_WOKEN, snoozeChoices } from "@/lib/chat-snooze";
import { useIntl } from "@/lib/i18n";
import { useSnoozeOptions } from "@/lib/snooze-options";
import { isMiniReminder, type MiniCard, type MiniReminder } from "./mini-model";

/** One menu for the stack. Never carry an open menu's decision over to a newer reminder. */
export function MiniCardMenu({
  cards,
  onRead,
  onSnooze,
  children,
}: {
  readonly cards: readonly MiniCard[];
  readonly onRead: (card: MiniReminder) => void;
  readonly onSnooze: (card: MiniReminder, until: string | null) => void;
  readonly children: ReactNode;
}) {
  const intl = useIntl();
  const options = useSnoozeOptions();
  const [target, setTarget] = useState<MiniReminder | null>(null);
  const card = cards.find((entry) => entry.key === target?.key && entry.version === target.version);
  if (target && !card) setTarget(null);
  return (
    <NodexContextMenuRoot
      open={!!target}
      onOpenChange={(open) => {
        if (!open) setTarget(null);
      }}
    >
      <NodexContextMenuTrigger>
        <div
          className="contents"
          onContextMenuCapture={(event) => {
            const element = event.target;
            if (!(element instanceof Element) || element.closest("input")) return;
            const key = element.closest<HTMLElement>("[data-mini-card]")?.dataset.miniCard;
            const entry = cards.find((candidate) => candidate.key === key);
            if (entry && isMiniReminder(entry)) setTarget(entry);
          }}
        >
          {children}
        </div>
      </NodexContextMenuTrigger>
      {target ? (
        <NodexContextMenuPortal>
          <NodexContextMenuContent finalFocus={false}>
            <NodexContextMenuItem
              leftSlot={<NativeMenuIcon iconKey="markRead" />}
              onSelect={() => onRead(target)}
            >
              {intl.formatMessage({
                id: "workbench.sessionContextMenuModel.markRead",
                defaultMessage: "Mark as read",
              })}
            </NodexContextMenuItem>
            <NodexContextMenuSubmenu
              trigger={
                <NodexContextMenuSubmenuTrigger leftSlot={<NativeMenuIcon iconKey="snooze" />}>
                  {intl.formatMessage({
                    id: "workbench.sessionContextMenuModel.snooze",
                    defaultMessage: "Snooze",
                  })}
                </NodexContextMenuSubmenuTrigger>
              }
              renderContent={() => (
                <>
                  {snoozeChoices(options, new Date(), intl.locale).map((choice) => (
                    <NodexContextMenuItem
                      key={choice.id}
                      rightSlot={choice.when}
                      onSelect={() => onSnooze(target, choice.until)}
                    >
                      {choice.name}
                    </NodexContextMenuItem>
                  ))}
                  {target.sessionId ? (
                    <NodexContextMenuItem onSelect={() => onSnooze(target, null)}>
                      {intl.formatMessage(SNOOZE_UNTIL_WOKEN)}
                    </NodexContextMenuItem>
                  ) : null}
                </>
              )}
            />
          </NodexContextMenuContent>
        </NodexContextMenuPortal>
      ) : null}
    </NodexContextMenuRoot>
  );
}
