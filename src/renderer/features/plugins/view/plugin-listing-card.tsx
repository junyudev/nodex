import { defineMessage, getIntl, useIntl, type MessageDescriptor } from "@/lib/i18n";
import { useId, type ReactNode } from "react";
import { InfoCircleIcon, PlusLgIcon } from "@/components/shared/icons/customize-action-icons";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import { ProfileLockIcon } from "@/components/shared/icons/plugin-detail-icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { CustomizeNavigation } from "../customize-navigation";
import { usePendingPluginActions } from "../model/install-sessions";
import { pluginDisplayName, pluginShortDescription } from "../model/plugin-labels";
import type { PluginContext, PluginRow } from "../plugin-management";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { InstalledPluginActionsMenu } from "./installed-plugin-actions-menu";
import { useOpenPluginDetail } from "./plugin-browse-context";
import { pluginLogoSource, PluginLogoTile } from "./plugin-logo";
import { PluginOriginBadge } from "./plugin-origin-badge";
import { usePluginRowActions } from "./use-plugin-row-actions";

const DISABLED_REASON_TEXT: Record<string, MessageDescriptor> = {
  plan_not_eligible: defineMessage({
    id: "plugins.pluginListingCard.planUnavailable",
    defaultMessage: "Not available on your plan",
  }),
  required_app_unavailable: defineMessage({
    id: "plugins.pluginListingCard.requiredAppUnavailable",
    defaultMessage: "Required app unavailable",
  }),
  unknown: defineMessage({
    id: "plugins.pluginListingCard.unknownUnavailable",
    defaultMessage: "Unavailable",
  }),
};

function disabledReasonText(row: PluginRow): string {
  const reason = row.summary.disabledReason;
  const descriptor = reason ? DISABLED_REASON_TEXT[reason] : undefined;
  return descriptor
    ? getIntl().formatMessage(descriptor)
    : getIntl().formatMessage({
        id: "plugins.pluginListingCard.adminDisabled",
        defaultMessage: "Access is turned off by your admin",
      });
}

function AvailabilityIndicator({ row }: { readonly row: PluginRow }) {
  const intl = useIntl();
  if (row.actionState === "admin_disabled") {
    const label = disabledReasonText(row);
    return (
      <NodexTooltip tooltipContent={label} side="top">
        <span
          role="img"
          aria-label={label}
          className="flex size-token-button-composer shrink-0 items-center justify-center text-tertiary"
        >
          <ProfileLockIcon className="icon-sm" />
        </span>
      </NodexTooltip>
    );
  }
  if (row.actionState === "unavailable") {
    return (
      <NodexTooltip
        tooltipContent={intl.formatMessage({
          id: "plugins.pluginListingCard.unavailableHint",
          defaultMessage: "This Mod isn't available to install for your account or device",
        })}
        side="top"
      >
        <span
          role="img"
          aria-label={intl.formatMessage({
            id: "plugins.pluginListingCard.unavailable",
            defaultMessage: "Unavailable",
          })}
          className="flex size-token-button-composer shrink-0 items-center justify-center text-tertiary"
        >
          <InfoCircleIcon />
        </span>
      </NodexTooltip>
    );
  }
  return null;
}

/**
 * One directory row: the whole row opens the plugin; its trailing action installs it, shows its
 * menu once installed, or explains why it cannot be installed.
 */
export function PluginListingCard({
  row,
  context,
  navigation,
  showDeveloper = false,
}: {
  readonly row: PluginRow;
  readonly context: PluginContext;
  readonly navigation: CustomizeNavigation;
  readonly showDeveloper?: boolean;
}) {
  const intl = useIntl();
  const titleId = useId();
  const actions = usePluginRowActions(context, navigation);
  const pendingActions = usePendingPluginActions();
  const pending = pendingActions.get(row.stableIdentity);
  const installFlowIdle = ![...pendingActions.values()].includes("installing");
  const name = pluginDisplayName(row, intl.locale);
  const description = pluginShortDescription(row, intl.locale);
  const developer = showDeveloper ? row.summary.interface?.developerName?.trim() : null;
  const openPluginDetail = useOpenPluginDetail(navigation);
  const openDetail = () => openPluginDetail(row);
  const dimmed =
    row.actionState === "admin_disabled" ||
    (row.installState === "installed" && !row.summary.enabled);

  let action: ReactNode;
  if (pending === "installing") {
    action = (
      <ToolbarButton color="ghost" disabled className="disabled:opacity-100">
        <ActivitySpinnerIcon className="icon-sm" />
        {intl.formatMessage({
          id: "plugins.pluginListingCard.installing",
          defaultMessage: "Installing",
        })}
      </ToolbarButton>
    );
  } else if (row.actionState === "installed_menu") {
    action = (
      <InstalledPluginActionsMenu
        row={row}
        context={context}
        navigation={navigation}
        variant="card"
      />
    );
  } else if (row.actionState === "admin_disabled" || row.actionState === "unavailable") {
    action = <AvailabilityIndicator row={row} />;
  } else if (row.actionState === "loading") {
    action = (
      <ToolbarButton
        aria-label={intl.formatMessage({
          id: "plugins.pluginListingCard.loading",
          defaultMessage: "Loading",
        })}
        color="ghostActive"
        uniform
        loading
      />
    );
  } else {
    action = (
      <ToolbarButton
        aria-label={intl.formatMessage(
          { id: "plugins.pluginListingCard.installLabel", defaultMessage: "Install {name}" },
          { name },
        )}
        color="ghostActive"
        uniform
        disabled={!installFlowIdle}
        onClick={(event) => {
          event.stopPropagation();
          void actions.install(row);
        }}
      >
        <PlusLgIcon />
      </ToolbarButton>
    );
  }

  return (
    <div className="group relative flex cursor-interaction flex-col justify-center gap-2.5 rounded-2xl p-2 text-base outline-none select-none hover:bg-text/5">
      <button
        type="button"
        aria-labelledby={titleId}
        className="absolute inset-0 cursor-interaction rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:ring-inset"
        onClick={openDetail}
      />
      <div className="pointer-events-none flex items-center gap-3">
        <span className="shrink-0">
          <PluginLogoTile source={pluginLogoSource(row)} />
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div
            className={cn(
              "flex min-w-0 flex-1 flex-col justify-center gap-0.5",
              dimmed && "opacity-60",
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <div id={titleId} className="truncate font-medium text-token-foreground">
                  <span className="inline-flex max-w-full flex-wrap items-center gap-2">
                    <span className="truncate">{name}</span>
                  </span>
                </div>
                <div className="pointer-events-auto relative z-10 flex shrink-0 items-center gap-1 empty:hidden">
                  <PluginOriginBadge row={row} />
                </div>
              </div>
            </div>
            {description || developer ? (
              <div className="flex flex-col gap-0.5 text-sm leading-relaxed text-(--color-text-secondary)">
                <div className="line-clamp-1">
                  {developer && description
                    ? `${developer} • ${description}`
                    : (developer ?? description)}
                </div>
              </div>
            ) : null}
          </div>
          <div className="pointer-events-auto relative z-10 flex shrink-0 items-center">
            {action}
          </div>
        </div>
      </div>
    </div>
  );
}
