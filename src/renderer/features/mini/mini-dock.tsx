import { useIntl } from "@/lib/i18n";
import type { ReactNode } from "react";
import {
  ComposerAppshotIcon,
  DictationMicrophoneIcon,
  NewChatIcon,
  NodexLogoMarkIcon,
} from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { useMiniShortcut, useSaveWindowCommand } from "@/lib/use-mini-settings";
import { cn } from "@/lib/utils";
import type { CommandShortcutPresentation } from "../../../shared/command-keybindings";
import { MINI_DOCK_HEIGHT, miniDockWidth, type MiniDockOffers } from "../../../shared/mini";
import { miniHost } from "./mini-host";
import type { MiniStatus } from "./mini-model";

const DOCK_BUTTON_CLASS =
  "cursor-interaction relative flex size-8 items-center justify-center rounded-full text-token-text-secondary hover:bg-token-foreground/[0.08] hover:text-token-foreground";

/** The dot beside the Nodex mark: nothing when all is quiet. */
const STATUS_DOT: Record<MiniStatus, string | null> = {
  idle: null,
  working: "bg-token-charts-green motion-safe:animate-pulse",
  attention: "bg-composer-primary",
  failed: "bg-(--yellow-text)",
};

/**
 * Mini at rest, drawn on the base it shares with the composer: the Nodex mark, then start a chat,
 * start one by voice, or save the window in front to the Inbox. `New chat` and `Save window` name
 * the shortcut that does the same from any app. A dot beside the mark tells how your chats stand
 * (pulsing green while work is under way, blue when something needs you, amber when something
 * failed), and the mark shows or hides their cards; with the cards hidden it carries the count of
 * what waits on you, never what is merely running.
 * Right-clicking it offers Mini's own menu: Settings, and hiding Mini.
 */
export function MiniDock({
  offers,
  cardCount,
  hiddenCount,
  cardsShown,
  status,
  onNewChat,
  onDictate,
  onSaveWindow,
  onToggleCards,
}: {
  readonly offers: MiniDockOffers;
  readonly cardCount: number;
  readonly hiddenCount: number;
  readonly cardsShown: boolean;
  readonly status: MiniStatus;
  readonly onNewChat: () => void;
  readonly onDictate: () => void;
  readonly onSaveWindow: () => void;
  readonly onToggleCards: () => void;
}) {
  const intl = useIntl();
  const shortcut = useMiniShortcut();
  const saveWindowShortcut = useSaveWindowCommand().shortcut;
  const counted = !cardsShown && hiddenCount > 0;
  const dot = counted ? null : STATUS_DOT[status];
  const mark = (
    <>
      <NodexLogoMarkIcon monochrome className="icon-sm" />
      {dot ? (
        <span
          aria-hidden
          className={cn(
            "absolute right-1 bottom-1 size-2 rounded-full ring-2 ring-background-composer-surface",
            dot,
          )}
        />
      ) : null}
      {counted ? (
        <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-composer-primary px-1 text-[10px] font-semibold text-composer-primary">
          {hiddenCount}
        </span>
      ) : null}
    </>
  );
  return (
    <div
      data-mini-dock
      className="flex items-center gap-0.5 px-1"
      onContextMenu={(event) => {
        event.preventDefault();
        miniHost.menu();
      }}
      style={{ height: MINI_DOCK_HEIGHT, width: miniDockWidth(offers) }}
    >
      {cardCount > 0 ? (
        <DockButton
          label={
            cardsShown
              ? intl.formatMessage({
                  id: "mini.dock.hideActivity",
                  defaultMessage: "Hide activity",
                })
              : intl.formatMessage({
                  id: "mini.dock.showActivity",
                  defaultMessage: "Show activity",
                })
          }
          expanded={cardsShown}
          onClick={onToggleCards}
        >
          {mark}
        </DockButton>
      ) : (
        <span className="relative flex size-8 items-center justify-center text-token-text-secondary">
          {mark}
        </span>
      )}
      <DockDivider />
      <DockButton
        label={intl.formatMessage({ id: "mini.dock.newChat", defaultMessage: "New chat" })}
        shortcut={shortcut}
        onClick={onNewChat}
      >
        <NewChatIcon className="icon-sm" />
      </DockButton>
      {offers.dictate ? (
        <DockButton
          label={intl.formatMessage({ id: "mini.dock.dictate", defaultMessage: "Dictate" })}
          onClick={onDictate}
        >
          <DictationMicrophoneIcon className="icon-sm" />
        </DockButton>
      ) : null}
      {offers.saveWindow ? (
        <DockButton
          label={intl.formatMessage({
            id: "mini.dock.saveWindow",
            defaultMessage: "Save window to Inbox",
          })}
          shortcut={saveWindowShortcut}
          onClick={onSaveWindow}
        >
          <ComposerAppshotIcon />
        </DockButton>
      ) : null}
    </div>
  );
}

function DockButton({
  label,
  shortcut,
  expanded,
  onClick,
  children,
}: {
  readonly label: string;
  readonly shortcut?: CommandShortcutPresentation | null;
  readonly expanded?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <NodexTooltip tooltipContent={label} shortcutLabel={shortcut?.label} side="top">
      <button
        type="button"
        aria-label={label}
        aria-keyshortcuts={shortcut?.ariaKeyShortcuts}
        aria-expanded={expanded}
        className={DOCK_BUTTON_CLASS}
        onClick={onClick}
      >
        {children}
      </button>
    </NodexTooltip>
  );
}

function DockDivider() {
  return <span aria-hidden className="mx-0.5 h-4 w-px bg-token-foreground/[0.12]" />;
}
