import { useState } from "react";
import { keepActivationKeys } from "@/lib/react-event-ownership";
import { getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import {
  FolderIcon,
  GearIcon,
  RefreshArrowsIcon,
  TrashIcon,
  TryNowIcon,
} from "@/components/shared/icons/customize-action-icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import type { CustomizeNavigation } from "../customize-navigation";
import { usePendingPluginActions } from "../model/install-sessions";
import { selectorToRouteTarget, type PluginContext, type PluginRow } from "../plugin-management";
import {
  MoreActionsButton,
  ToolbarButton,
  type MoreActionsVariant,
} from "@/components/ui/toolbar-button";
import { pluginTurnLabel, usePluginRowActions } from "./use-plugin-row-actions";
import { developingModFolder, modUpdateLabel } from "../model/plugin-labels";

/** Why an installed plugin cannot be uninstalled, or null when it can. */
export function forcedInstallLabel(row: PluginRow, intl: IntlShape = getIntl()): string | null {
  const summary = row.summary;
  if (summary.installPolicy !== "INSTALLED_BY_DEFAULT") return null;
  return summary.installPolicySource === "IMPLICIT_CANONICAL_APP"
    ? intl.formatMessage({
        id: "plugins.installedPluginActionsMenu.requiredByChatGpt",
        defaultMessage: "Required by ChatGPT",
      })
    : intl.formatMessage({
        id: "plugins.installedPluginActionsMenu.adminInstalled",
        defaultMessage: "Installed by admin",
      });
}

/**
 * The "More actions" menu of an installed plugin: Try now, Manage (its settings), Update from
 * folder for a plugin added from a folder, then Uninstall. While an uninstall runs, the trigger becomes an "Uninstalling" label.
 */
export function InstalledPluginActionsMenu({
  row,
  context,
  navigation,
  variant,
  onOpenChange,
}: {
  readonly row: PluginRow;
  readonly context: PluginContext;
  readonly navigation: CustomizeNavigation;
  readonly variant: MoreActionsVariant;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const intl = useIntl();
  const actions = usePluginRowActions(context, navigation);
  const [toggling, setToggling] = useState(false);
  const bundled = row.origin?.kind === "bundled";
  const pending = usePendingPluginActions().get(row.stableIdentity);
  const updateLabel = modUpdateLabel(row, intl);
  const isDisabledByAdmin = row.summary.availability === "DISABLED_BY_ADMIN";
  const forcedLabel = forcedInstallLabel(row, intl);
  const canTry = row.summary.enabled && !isDisabledByAdmin && !row.nodexOnly;
  const uninstallDisabled = forcedLabel !== null || !row.canUninstall;

  if (pending === "uninstalling") {
    return (
      <ToolbarButton color="ghost" disabled className="disabled:opacity-100">
        {intl.formatMessage({
          id: "plugins.installedPluginActionsMenu.uninstalling",
          defaultMessage: "Uninstalling",
        })}
      </ToolbarButton>
    );
  }

  return (
    <div
      role="presentation"
      className="flex h-token-button-composer shrink-0 items-center justify-end gap-2"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={keepActivationKeys}
    >
      <NodexDropdownMenu
        align="end"
        contentWidth="icon"
        onOpenChange={onOpenChange}
        triggerButton={<MoreActionsButton variant={variant} />}
      >
        {bundled ? (
          <>
            <NodexDropdownItem
              disabled={toggling || !row.canSetEnabled}
              onSelect={() => {
                setToggling(true);
                void actions
                  .setEnabled(row, !row.summary.enabled)
                  .finally(() => setToggling(false));
              }}
            >
              {pluginTurnLabel(row.summary.enabled, intl)}
            </NodexDropdownItem>
            {row.canUninstall ? (
              <>
                <NodexDropdownSeparator />
                <NodexDropdownItem
                  leftSlot={<TrashIcon />}
                  tone="danger"
                  onSelect={() => void actions.uninstall(row)}
                >
                  {intl.formatMessage({
                    id: "plugins.installedPluginActionsMenu.uninstall",
                    defaultMessage: "Uninstall",
                  })}
                </NodexDropdownItem>
              </>
            ) : null}
          </>
        ) : (
          <>
            {canTry ? (
              <NodexDropdownItem leftSlot={<TryNowIcon />} onSelect={() => actions.tryNow(row)}>
                {intl.formatMessage({
                  id: "plugins.installedPluginActionsMenu.tryNow",
                  defaultMessage: "Try now",
                })}
              </NodexDropdownItem>
            ) : null}
            <NodexDropdownItem
              leftSlot={<GearIcon />}
              onSelect={() => navigation.onOpenSettings(selectorToRouteTarget(row))}
            >
              {intl.formatMessage({
                id: "plugins.installedPluginActionsMenu.manage",
                defaultMessage: "Manage",
              })}
            </NodexDropdownItem>
            {developingModFolder(row) == null ? null : (
              <NodexDropdownItem leftSlot={<FolderIcon />} onSelect={() => actions.keep(row)}>
                {intl.formatMessage({ id: "mods.actions.keep", defaultMessage: "Keep" })}
              </NodexDropdownItem>
            )}
            {updateLabel == null ? null : (
              <NodexDropdownItem
                leftSlot={<RefreshArrowsIcon />}
                disabled={pending != null}
                onSelect={() => actions.update(row)}
              >
                {updateLabel}
              </NodexDropdownItem>
            )}
            <NodexDropdownSeparator />
            <NodexDropdownItem
              leftSlot={<TrashIcon />}
              disabled={uninstallDisabled}
              tone="danger"
              onSelect={() => void actions.uninstall(row)}
            >
              {forcedLabel ??
                intl.formatMessage({
                  id: "plugins.installedPluginActionsMenu.uninstall",
                  defaultMessage: "Uninstall",
                })}
            </NodexDropdownItem>
          </>
        )}
      </NodexDropdownMenu>
    </div>
  );
}
