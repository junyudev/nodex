import { developingModFolder, modSourceFolder, modUpdateLabel } from "../model/plugin-labels";
import { useIntl } from "@/lib/i18n";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ActivitySpinnerIcon, FolderIcon } from "@/components/shared/icons";
import { RefreshArrowsIcon, TrashIcon } from "@/components/shared/icons/customize-action-icons";
import {
  GearIcon20,
  PlusMdIcon,
  ProfileLockIcon,
  TryInChatIcon,
} from "@/components/shared/icons/plugin-detail-icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { getFileManagerRevealMessage } from "../../../../shared/file-link-openers";
import { MoreActionsButton, ToolbarButton } from "@/components/ui/toolbar-button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { usePendingPluginActions } from "../model/install-sessions";
import { pluginDisabledReasonLabel, pluginPrimaryAction } from "../model/plugin-detail-model";
import type { PluginRow } from "../plugin-management";
import { forcedInstallLabel } from "./installed-plugin-actions-menu";
import { pluginTurnLabel } from "./use-plugin-row-actions";

const WIDTH_EASE = [0.77, 0, 0.175, 1] as const;

/** Keeps a toolbar button's width while it is disabled, so a tooltip can still explain why. */
function DisabledWithTooltip({
  label,
  tooltip,
  children,
}: {
  readonly label: string;
  readonly tooltip: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <NodexTooltip tooltipContent={tooltip} side="top">
      <span
        role="button"
        tabIndex={0}
        aria-disabled="true"
        aria-label={label}
        className="inline-flex"
      >
        {children}
      </span>
    </NodexTooltip>
  );
}

/**
 * Animates the primary action's width as its label changes (Install plugin → Installing → Try
 * now), measuring an invisible copy. The first measurement and reduced motion jump instantly.
 */
function AnimatedPrimaryAction({
  measurement,
  children,
}: {
  readonly measurement: ReactNode;
  readonly children: ReactNode;
}) {
  const measureRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion() ?? false;
  const [width, setWidth] = useState<number | null>(null);
  const [settled, setSettled] = useState(false);

  useLayoutEffect(() => {
    const element = measureRef.current;
    if (element == null) return;
    const update = () => setWidth(element.getBoundingClientRect().width);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div
        ref={measureRef}
        aria-hidden
        inert
        className="pointer-events-none invisible fixed top-0 left-0 min-w-max"
      >
        {measurement}
      </div>
      <motion.div
        initial={false}
        animate={{ width: width ?? "auto" }}
        transition={{ duration: reducedMotion || !settled ? 0 : 0.18, ease: WIDTH_EASE }}
        onAnimationComplete={() => {
          if (width != null) setSettled(true);
        }}
        className="inline-flex shrink-0 justify-end overflow-hidden [&>button]:w-full [&>button]:min-w-0 [&>button]:shrink-0 [&>button]:justify-center [&>button]:overflow-hidden"
      >
        {children}
      </motion.div>
    </>
  );
}

export interface PluginDetailActionHandlers {
  readonly onInstall: () => void;
  readonly onSetEnabled: (enabled: boolean) => Promise<void>;
  readonly onTryNow: () => void;
  readonly onUninstall: () => void;
  /** Opens the plugin's settings; omitted while there is no settings page for it. */
  readonly onManage?: () => void;
  /** For a Mod from a folder or repository: check its source again. */
  readonly onUpdate?: () => void;
  /** For a Developing Mod: install its folder as a reviewed copy. */
  readonly onKeep?: () => void;
  /** For a Mod read from or copied from a folder: show that folder in the file manager. */
  readonly onRevealFolder?: () => void;
}

/** The detail page's "…" menu, Manage, and the primary action for the plugin's state. */
export function PluginDetailActions({
  row,
  handlers,
}: {
  readonly row: PluginRow;
  readonly handlers: PluginDetailActionHandlers;
}) {
  const intl = useIntl();
  const pendingActions = usePendingPluginActions();
  const pending = pendingActions.get(row.stableIdentity);
  const installLocked = [...pendingActions.values()].includes("installing");
  const [enabling, setEnabling] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const action = pluginPrimaryAction({ row, pending });
  const installed = row.summary.installed && pending !== "installing";
  const forcedLabel = forcedInstallLabel(row, intl);
  const setEnabled = (enabled: boolean) => {
    setEnabling(true);
    void handlers.onSetEnabled(enabled).finally(() => setEnabling(false));
  };

  // A Mod that ships with Nodex turns off in place; uninstalling it is the rarer choice.
  if (row.origin?.kind === "bundled") {
    return (
      <div className="flex flex-wrap items-center justify-end gap-2">
        {installed && row.canUninstall ? (
          <NodexDropdownMenu
            align="end"
            contentWidth="sm"
            open={menuOpen}
            onOpenChange={setMenuOpen}
            triggerButton={<MoreActionsButton variant="toolbar" />}
          >
            <NodexDropdownItem
              leftSlot={<TrashIcon />}
              disabled={enabling || pending === "uninstalling"}
              tone="danger"
              onSelect={() => {
                setMenuOpen(false);
                handlers.onUninstall();
              }}
            >
              {intl.formatMessage({
                id: "plugins.pluginDetailActions.uninstall",
                defaultMessage: "Uninstall",
              })}
            </NodexDropdownItem>
          </NodexDropdownMenu>
        ) : null}
        <ToolbarButton
          color="secondary"
          disabled={!row.canSetEnabled || pending === "uninstalling"}
          loading={enabling}
          onClick={() => setEnabled(!row.summary.enabled)}
        >
          {pluginTurnLabel(row.summary.enabled, intl)}
        </ToolbarButton>
      </div>
    );
  }

  let primary: ReactNode = null;
  switch (action) {
    case "uninstalling":
      primary = (
        <ToolbarButton color="primary" disabled aria-busy className="disabled:opacity-100">
          <ActivitySpinnerIcon className="icon-xs" />
          {intl.formatMessage({
            id: "plugins.pluginDetailActions.uninstalling",
            defaultMessage: "Uninstalling",
          })}
        </ToolbarButton>
      );
      break;
    case "installing":
      primary = (
        <ToolbarButton color="primary" disabled aria-busy className="disabled:opacity-100">
          <ActivitySpinnerIcon className="icon-xs" />
          {intl.formatMessage({
            id: "plugins.pluginDetailActions.installing",
            defaultMessage: "Installing",
          })}
        </ToolbarButton>
      );
      break;
    case "disabled_by_admin": {
      const label = pluginDisabledReasonLabel(
        row.summary.disabledReason,
        intl.formatMessage({
          id: "plugins.pluginDetailActions.adminDisabled",
          defaultMessage: "Disabled by admin",
        }),
        intl,
      );
      const tooltip =
        row.summary.disabledReason === "required_app_unavailable"
          ? intl.formatMessage({
              id: "plugins.pluginDetailActions.requiredAppUnavailable",
              defaultMessage: "This Mod can’t be used because a required app is unavailable",
            })
          : row.summary.disabledReason === "disabled_by_admin" || row.summary.disabledReason == null
            ? intl.formatMessage({
                id: "plugins.pluginDetailActions.unavailableToYou",
                defaultMessage: "This Mod isn’t available to you",
              })
            : label;
      primary = (
        <DisabledWithTooltip label={label} tooltip={tooltip}>
          <ToolbarButton color="primary" disabled aria-hidden>
            <ProfileLockIcon className="icon-sm" />
            {label}
          </ToolbarButton>
        </DisabledWithTooltip>
      );
      break;
    }
    case "unavailable":
      primary = (
        <DisabledWithTooltip
          label={intl.formatMessage({
            id: "plugins.pluginDetailActions.unavailable",
            defaultMessage: "Unavailable",
          })}
          tooltip={intl.formatMessage({
            id: "plugins.pluginDetailActions.unavailableHint",
            defaultMessage: "This Mod isn't available to install for your account or device",
          })}
        >
          <ToolbarButton color="primary" disabled aria-hidden>
            {intl.formatMessage({
              id: "plugins.pluginDetailActions.unavailable",
              defaultMessage: "Unavailable",
            })}
          </ToolbarButton>
        </DisabledWithTooltip>
      );
      break;
    case "install":
      primary = (
        <ToolbarButton
          color="primary"
          disabled={installLocked}
          className="focus-visible:ring-inset"
          onClick={handlers.onInstall}
        >
          <PlusMdIcon />
          {intl.formatMessage({
            id: "plugins.pluginDetailActions.install",
            defaultMessage: "Install Mod",
          })}
        </ToolbarButton>
      );
      break;
    case "enable":
      primary = (
        <ToolbarButton
          color="primary"
          loading={enabling}
          className="focus-visible:ring-inset"
          onClick={() => setEnabled(true)}
        >
          {intl.formatMessage({
            id: "plugins.pluginDetailActions.enable",
            defaultMessage: "Enable",
          })}
        </ToolbarButton>
      );
      break;
    case "try":
      primary = (
        <ToolbarButton
          color="primary"
          className="focus-visible:ring-inset"
          onClick={handlers.onTryNow}
        >
          <TryInChatIcon className="icon-xs" />
          {intl.formatMessage({
            id: "plugins.pluginDetailActions.tryNow",
            defaultMessage: "Try now",
          })}
        </ToolbarButton>
      );
      break;
  }

  const canUninstall = installed && row.canUninstall;
  const updateLabel = installed ? modUpdateLabel(row, intl) : null;
  const canUpdateFromFolder = updateLabel != null && handlers.onUpdate != null;
  const canKeep = installed && developingModFolder(row) != null && handlers.onKeep != null;
  const canRevealFolder =
    installed && modSourceFolder(row) != null && handlers.onRevealFolder != null;
  const hasFolderActions = canUpdateFromFolder || canRevealFolder || canKeep;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {canUninstall || hasFolderActions ? (
        <NodexDropdownMenu
          align="end"
          contentWidth="sm"
          open={menuOpen}
          onOpenChange={setMenuOpen}
          triggerButton={<MoreActionsButton variant="toolbar" />}
        >
          {canRevealFolder ? (
            <NodexDropdownItem
              leftSlot={<FolderIcon />}
              onSelect={() => {
                setMenuOpen(false);
                handlers.onRevealFolder?.();
              }}
            >
              {intl.formatMessage(getFileManagerRevealMessage(navigator.platform))}
            </NodexDropdownItem>
          ) : null}
          {canKeep ? (
            <NodexDropdownItem
              leftSlot={<FolderIcon />}
              onSelect={() => {
                setMenuOpen(false);
                handlers.onKeep?.();
              }}
            >
              {intl.formatMessage({ id: "mods.actions.keep", defaultMessage: "Keep" })}
            </NodexDropdownItem>
          ) : null}
          {canRevealFolder && canUpdateFromFolder ? <NodexDropdownSeparator /> : null}
          {canUpdateFromFolder ? (
            <NodexDropdownItem
              leftSlot={<RefreshArrowsIcon />}
              disabled={pending != null}
              onSelect={() => {
                setMenuOpen(false);
                handlers.onUpdate?.();
              }}
            >
              {updateLabel}
            </NodexDropdownItem>
          ) : null}
          {hasFolderActions && canUninstall ? <NodexDropdownSeparator /> : null}
          {canUninstall ? (
            <NodexDropdownItem
              leftSlot={<TrashIcon />}
              disabled={forcedLabel != null || enabling || pending === "uninstalling"}
              tone="danger"
              onSelect={() => {
                setMenuOpen(false);
                handlers.onUninstall();
              }}
            >
              {forcedLabel ??
                intl.formatMessage({
                  id: "plugins.pluginDetailActions.uninstall",
                  defaultMessage: "Uninstall",
                })}
            </NodexDropdownItem>
          ) : null}
        </NodexDropdownMenu>
      ) : null}
      {installed && handlers.onManage != null ? (
        <ToolbarButton color="secondary" onClick={handlers.onManage}>
          <GearIcon20 />
          {intl.formatMessage({
            id: "plugins.pluginDetailActions.manage",
            defaultMessage: "Manage",
          })}
        </ToolbarButton>
      ) : null}
      {primary ? (
        <AnimatedPrimaryAction measurement={primary}>{primary}</AnimatedPrimaryAction>
      ) : null}
    </div>
  );
}
