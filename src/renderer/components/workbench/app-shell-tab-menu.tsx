import {
  defineMessages,
  FormattedMessage,
  useIntl,
  type IntlShape,
  type MessageDescriptor,
} from "@/lib/i18n";
import { createContext, useContext, useState, type ReactNode } from "react";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexDropdownItem, NodexDropdownSeparator } from "@/components/ui/dropdown";
import { NativeMenuIcon } from "@/components/shared/icons/native-menu-icon";
import { useResolvedCommandKeymapState } from "@/lib/use-command-keymap-state";
import {
  resolveContentTabPaneMoves,
  type SessionWorkspacePresentation,
  type WorkbenchPanelSide,
} from "@/lib/workbench-session-workspace";
import { formatCommandShortcutLabel, type CommandId } from "../../../shared/command-keybindings";
import type { NativeContextMenuIconKey } from "../../../shared/native-context-menu";
import type { AppShellTabItem } from "./app-shell-tabs";

export type AppShellTabSplitSide = "left" | "right" | "up" | "down";

/**
 * A Session's content pane: where its content tabs can be presented beside the Conversation,
 * and the side bottom tabs move into. Scenes without a Conversation provide none.
 */
export interface AppShellContentPane {
  readonly presentation: SessionWorkspacePresentation;
  /** Selects a content tab and presents it in the pane on `side`, beside the Conversation. */
  readonly presentTab: (tabId: string, side: WorkbenchPanelSide) => void;
}

export const AppShellContentPaneContext = createContext<AppShellContentPane | null>(null);

export type AppShellTabContextMenuItem =
  | AppShellTabContextMenuActionItem
  | AppShellTabContextMenuSeparatorItem;

export interface AppShellTabContextMenuActionItem {
  id: string;
  type?: "item";
  label: string;
  /** Shown beside the label, natively on the desktop and in the page menu elsewhere. */
  iconKey?: NativeContextMenuIconKey;
  commandId?: CommandId;
  disabled?: boolean;
  tone?: "default" | "destructive";
  /** Asked before `onSelect` runs, for an action that cannot be undone. */
  confirmation?: AppShellTabActionConfirmation;
  onSelect: () => void;
}

export interface AppShellTabActionConfirmation {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
}

type TabConfirmationCopy = {
  readonly [Field in keyof AppShellTabActionConfirmation]: string | MessageDescriptor;
};

type PendingTabConfirmation = TabConfirmationCopy & {
  readonly onConfirm: () => void;
  readonly danger: boolean;
};

export interface AppShellTabContextMenuSeparatorItem {
  id: string;
  type: "separator";
}

const APP_SHELL_SPLIT_ACTIONS: {
  side: AppShellTabSplitSide;
  iconKey: NativeContextMenuIconKey;
}[] = [
  { side: "left", iconKey: "splitLeft" },
  { side: "right", iconKey: "splitRight" },
  { side: "up", iconKey: "splitUp" },
  { side: "down", iconKey: "splitDown" },
];

/** Closing every tab at once is confirmed, as one stray click would otherwise clear the group. */
const CLOSE_ALL_TABS_CONFIRMATION = defineMessages({
  title: { id: "workbench.appShellTabs.closeAllTitle", defaultMessage: "Close all tabs?" },
  description: {
    id: "workbench.appShellTabs.closeAllDescription",
    defaultMessage: "All tabs in this group will close.",
  },
  confirmLabel: { id: "workbench.appShellTabs.close", defaultMessage: "Close" },
});

export interface AppShellTabMenuInput {
  readonly tab: AppShellTabItem;
  /** The tab's group, in strip order. */
  readonly tabs: readonly AppShellTabItem[];
  readonly controllerId: string;
  readonly isActive: boolean;
  /** Omitted for a tab that cannot close, which has no menu. */
  readonly onClose?: (tabId: string) => void;
  readonly onPin?: (tabId: string) => void;
  readonly onMove?: (tabId: string, targetPanelId: string) => void;
  readonly onSplit?: (tabId: string, side: AppShellTabSplitSide) => void;
}

export interface AppShellTabMenu {
  /** `null` for a tab that cannot close. */
  readonly items: readonly AppShellTabContextMenuItem[] | null;
  /** Asks before a confirmed item runs; render it beside the menu. */
  readonly confirmation: ReactNode;
}

/**
 * A tab's actions: its own items, placement, closing within its group and splitting. The tab's
 * context menu and its panel's More menu present the same list.
 */
export function useAppShellTabMenu({
  tab,
  tabs,
  controllerId,
  isActive,
  onClose,
  onPin,
  onMove,
  onSplit,
}: AppShellTabMenuInput): AppShellTabMenu {
  const intl = useIntl();
  const contentPane = useContext(AppShellContentPaneContext);
  const [confirming, setConfirming] = useState<PendingTabConfirmation | null>(null);
  const confirmation = confirming ? (
    <AppShellTabConfirmationDialog
      confirmation={confirming}
      danger={confirming.danger}
      onCancel={() => setConfirming(null)}
      onConfirm={() => {
        setConfirming(null);
        confirming.onConfirm();
      }}
    />
  ) : null;
  if (!onClose) return { items: null, confirmation };

  const closeEach = (candidates: readonly AppShellTabItem[]) => {
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const candidate = candidates[index];
      if (candidate?.closable === true) onClose(candidate.id);
    }
  };
  const tabIndex = tabs.findIndex((candidate) => candidate.id === tab.id);
  const others = tabs.filter((candidate) => candidate.id !== tab.id);
  const toRight = tabIndex === -1 ? [] : tabs.slice(tabIndex + 1);
  const hasOtherClosableTabs = others.some((candidate) => candidate.closable === true);
  const targetPanelId = controllerId.includes("bottom") ? "right" : "bottom";
  const contentPanelSide = contentPane?.presentation.contentSide ?? "right";
  const placement = tab.isLabel === true ? undefined : tab.placement;
  const items = buildAppShellTabContextMenuItems({
    intl,
    customItems: tab.contextMenuItems?.map((item) => {
      if (item.type === "separator" || !item.confirmation) return item;
      const itemConfirmation = item.confirmation;
      return {
        ...item,
        onSelect: () =>
          setConfirming({
            ...itemConfirmation,
            danger: item.tone === "destructive",
            onConfirm: item.onSelect,
          }),
      };
    }),
    showCloseShortcut: isActive,
    canCloseOtherTabs: hasOtherClosableTabs,
    canCloseTabsToRight: toRight.some((candidate) => candidate.closable === true),
    canCloseAllTabs: hasOtherClosableTabs,
    canPinTab: tab.preview === true && Boolean(onPin),
    canMoveTab: Boolean(onMove && placement?.includes(targetPanelId)),
    canSplitTab: Boolean(onSplit) && Boolean(placement && placement.length > 0),
    moveTarget:
      targetPanelId === "bottom"
        ? {
            label: intl.formatMessage({
              id: "workbench.appShellTabs.bottomPanel",
              defaultMessage: "bottom panel",
            }),
            iconKey: "moveDown",
          }
        : {
            label: intl.formatMessage(
              {
                id: "workbench.appShellTabs.sidePanel",
                defaultMessage: "{side, select, left {left panel} other {right panel}}",
              },
              { side: contentPanelSide },
            ),
            iconKey: contentPanelSide === "left" ? "moveLeft" : "moveRight",
          },
    onClose: () => onClose(tab.id),
    onCloseOtherTabs: () => closeEach(others),
    onCloseTabsToRight: () => closeEach(toRight),
    onCloseAllTabs: () =>
      setConfirming({
        ...CLOSE_ALL_TABS_CONFIRMATION,
        danger: false,
        onConfirm: () => closeEach(tabs),
      }),
    onPin: () => onPin?.(tab.id),
    paneMoves:
      contentPane && targetPanelId === "bottom"
        ? resolveContentTabPaneMoves({
            presentation: contentPane.presentation,
            tabSelected: isActive,
          }).map((side) => ({ side, onSelect: () => contentPane.presentTab(tab.id, side) }))
        : [],
    onMove: () => onMove?.(tab.id, targetPanelId),
    onSplit: (side) => onSplit?.(tab.id, side),
  });
  return { items, confirmation };
}

const AppShellTabMenuContext = createContext<readonly AppShellTabContextMenuItem[] | null>(null);

/** Offers the selected tab's actions to its panel, which may present them as its More menu. */
export const AppShellTabMenuProvider = AppShellTabMenuContext.Provider;

/** The enclosing tab's actions, or `null` outside a tab panel or for a tab that cannot close. */
export function useAppShellTabMenuItems(): readonly AppShellTabContextMenuItem[] | null {
  return useContext(AppShellTabMenuContext);
}

/** A tab's actions as dropdown rows, for a panel's More menu. */
export function AppShellTabMenuDropdownItems({
  items,
}: {
  readonly items: readonly AppShellTabContextMenuItem[];
}) {
  const keymap = useResolvedCommandKeymapState();
  return items.map((item) =>
    item.type === "separator" ? (
      <NodexDropdownSeparator key={item.id} />
    ) : (
      <NodexDropdownItem
        key={item.id}
        disabled={item.disabled}
        tone={item.tone === "destructive" ? "danger" : undefined}
        leftSlot={item.iconKey ? <NativeMenuIcon iconKey={item.iconKey} /> : undefined}
        keyboardShortcut={
          item.commandId ? formatCommandShortcutLabel(keymap, item.commandId) : undefined
        }
        onSelect={item.disabled ? undefined : item.onSelect}
      >
        {item.label}
      </NodexDropdownItem>
    ),
  );
}

function AppShellTabConfirmationDialog({
  confirmation,
  danger,
  onCancel,
  onConfirm,
}: {
  readonly confirmation: TabConfirmationCopy;
  readonly danger: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const intl = useIntl();
  const format = (copy: string | MessageDescriptor) =>
    typeof copy === "string" ? copy : intl.formatMessage(copy);
  return (
    <NodexDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <NodexDialogContent size="narrow" showCloseButton={false}>
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>{format(confirmation.title)}</NodexDialogTitle>
          </NodexDialogHeader>
          <NodexDialogBody>
            <NodexDialogDescription>{format(confirmation.description)}</NodexDialogDescription>
          </NodexDialogBody>
          <NodexDialogFooter>
            <NodexDialogAction onClick={onCancel}>
              <FormattedMessage id="workbench.appShellTabs.cancel" defaultMessage={"Cancel"} />
            </NodexDialogAction>
            <NodexDialogAction tone={danger ? "danger" : "primary"} onClick={onConfirm} autoFocus>
              {format(confirmation.confirmLabel)}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}

function buildAppShellTabContextMenuItems({
  intl,
  customItems,
  showCloseShortcut,
  canCloseOtherTabs,
  canCloseTabsToRight,
  canCloseAllTabs,
  canPinTab,
  canMoveTab,
  canSplitTab,
  moveTarget,
  onClose,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onCloseAllTabs,
  onPin,
  paneMoves,
  onMove,
  onSplit,
}: {
  intl: IntlShape;
  customItems: AppShellTabContextMenuItem[] | undefined;
  showCloseShortcut: boolean;
  canCloseOtherTabs: boolean;
  canCloseTabsToRight: boolean;
  canCloseAllTabs: boolean;
  canPinTab: boolean;
  canMoveTab: boolean;
  canSplitTab: boolean;
  moveTarget: { label: string; iconKey: NativeContextMenuIconKey };
  onClose: () => void;
  onCloseOtherTabs: () => void;
  onCloseTabsToRight: () => void;
  onCloseAllTabs: () => void;
  onPin: () => void;
  paneMoves: readonly { side: WorkbenchPanelSide; onSelect: () => void }[];
  onMove: () => void;
  onSplit: (side: AppShellTabSplitSide) => void;
}): AppShellTabContextMenuItem[] {
  const destructiveItems = (customItems ?? []).filter(
    (item) => item.type !== "separator" && item.tone === "destructive" && !item.disabled,
  );
  const items = (customItems ?? []).filter(
    (item) => item.type === "separator" || (item.tone !== "destructive" && !item.disabled),
  );
  const placementItems: AppShellTabContextMenuItem[] = [];
  if (canPinTab) {
    placementItems.push({
      id: "pin-tab",
      label: intl.formatMessage({ id: "workbench.appShellTabs.pinTab", defaultMessage: "Pin tab" }),
      iconKey: "pin",
      onSelect: onPin,
    });
  }
  for (const move of paneMoves) {
    placementItems.push({
      id: `move-tab-${move.side}-pane`,
      label: intl.formatMessage(
        {
          id: "workbench.appShellTabs.moveToPane",
          defaultMessage: "{side, select, left {Move to left pane} other {Move to right pane}}",
        },
        { side: move.side },
      ),
      iconKey: move.side === "left" ? "moveLeft" : "moveRight",
      onSelect: move.onSelect,
    });
  }
  if (canMoveTab) {
    placementItems.push({
      id: "move-tab",
      label: intl.formatMessage(
        { id: "workbench.appShellTabs.moveToPanel", defaultMessage: "Move to {panel}" },
        { panel: moveTarget.label },
      ),
      iconKey: moveTarget.iconKey,
      onSelect: onMove,
    });
  }
  if (placementItems.length > 0) {
    if (items.length > 0) items.push({ id: "placement-separator", type: "separator" });
    items.push(...placementItems);
  }
  if (items.length > 0) {
    items.push({ id: "close-tab-separator", type: "separator" });
  }
  items.push({
    id: "close-tab",
    commandId: showCloseShortcut ? "closeTab" : undefined,
    label: intl.formatMessage({ id: "workbench.appShellTabs.close", defaultMessage: "Close" }),
    iconKey: "close",
    onSelect: onClose,
  });
  if (canCloseOtherTabs)
    items.push({
      id: "close-other-tabs",
      label: intl.formatMessage({
        id: "workbench.appShellTabs.closeOtherTabs",
        defaultMessage: "Close other tabs",
      }),
      iconKey: "close",
      onSelect: onCloseOtherTabs,
    });
  if (canCloseTabsToRight)
    items.push({
      id: "close-tabs-to-the-right",
      label: intl.formatMessage({
        id: "workbench.appShellTabs.closeTabsToRight",
        defaultMessage: "Close tabs to the right",
      }),
      iconKey: "close",
      onSelect: onCloseTabsToRight,
    });
  if (canCloseAllTabs)
    items.push({
      id: "close-all-tabs",
      label: intl.formatMessage({
        id: "workbench.appShellTabs.closeAllTabs",
        defaultMessage: "Close all tabs",
      }),
      iconKey: "close",
      onSelect: onCloseAllTabs,
    });
  if (canSplitTab) {
    items.push({ id: "split-tab-separator", type: "separator" });
    for (const action of APP_SHELL_SPLIT_ACTIONS) {
      items.push({
        id: `split-tab-${action.side}`,
        label: intl.formatMessage(
          {
            id: "workbench.appShellTabs.splitTab",
            defaultMessage:
              "{side, select, left {Split tab left} right {Split tab right} up {Split tab up} other {Split tab down}}",
          },
          { side: action.side },
        ),
        iconKey: action.iconKey,
        onSelect: () => onSplit(action.side),
      });
    }
  }
  if (destructiveItems.length > 0) {
    items.push({ id: "destructive-tab-actions", type: "separator" }, ...destructiveItems);
  }
  return items;
}
