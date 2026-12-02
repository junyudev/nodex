import { useIntl } from "@/lib/i18n";
import {
  pluginAppBindingKey,
  type PluginAppBinding,
} from "../../../shared/agent-plugins/app-binding";
import type { WorkbenchModRailNavigation } from "@/lib/workbench-mod-rail";
import { PluginAppGlyph, PluginAppLogo } from "@/features/plugins/view/plugin-logo";
import type { ReactNode } from "react";
import { PluginsIcon } from "@/components/shared/icons";
import {
  WorkbenchHomeIcon,
  WorkbenchAutomationsIcon,
  WorkbenchSpaceIcon,
} from "@/components/shared/icons/workbench-navigation-icons";
import { NodexButton } from "@/components/ui/button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  WORKBENCH_SIDEBAR_PEEK_AREA_ATTRIBUTE,
  type WorkbenchSidebarPeekArea,
} from "@/lib/workbench-sidebar-peek";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";

/** Every rail control shares the destinations' quiet ghost treatment. */
export const WORKBENCH_RAIL_BUTTON_CLASS =
  "no-drag rounded-lg text-(--color-text-secondary-ghost) hover:text-(--color-text-secondary-ghost-hover)";

/** A short hairline between the rail's groups. */
export function WorkbenchRailDivider() {
  return <div role="separator" aria-hidden className="my-0.5 h-px w-6 bg-(--color-border)" />;
}

/** The hairline between the rail and a docked sidebar, inset from both ends of the column. */
export function WorkbenchRailEdge() {
  return (
    <div
      aria-hidden
      data-workbench-rail-edge=""
      className="pointer-events-none absolute inset-y-2 start-0 z-10 w-(--border-width-hairline) bg-(--color-border)"
    />
  );
}

export interface WorkbenchAppRailProps {
  contentOnly?: boolean;
  destination: WorkbenchPrimaryDestination;
  modRail?: WorkbenchModRailNavigation;
  activePlugin?: Extract<PluginAppBinding, { kind: "global" }>;
  onHome: () => void;
  onSpace: () => void;
  onAutomations: () => void;
  onPlugins: () => void;
  /** The pointer or focus reached Plugins, which may now load ahead of the click. */
  onPluginsIntent?: () => void;
  /** App-wide controls pinned to the foot of the rail. */
  footer?: ReactNode;
}

interface WorkbenchRailEntry {
  readonly id: WorkbenchPrimaryDestination;
  readonly label: string;
  readonly peekArea: WorkbenchSidebarPeekArea;
  readonly icon: (active: boolean) => ReactNode;
  readonly onSelect: () => void;
  readonly onIntent?: () => void;
}

export function WorkbenchAppRail({
  destination,
  modRail,
  activePlugin,
  onHome,
  onSpace,
  onAutomations,
  onPlugins,
  onPluginsIntent,
  footer,
  contentOnly = false,
}: WorkbenchAppRailProps) {
  const intl = useIntl();
  const destinations: readonly WorkbenchRailEntry[] = [
    {
      id: "home",
      label: intl.formatMessage({ id: "workbench.workbenchAppRail.home", defaultMessage: "Home" }),
      peekArea: "home",
      icon: (active) => <WorkbenchHomeIcon filled={active} />,
      onSelect: onHome,
    },
    {
      id: "space",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.space",
        defaultMessage: "Space",
      }),
      peekArea: "space",
      icon: (active) => <WorkbenchSpaceIcon filled={active} />,
      onSelect: onSpace,
    },
    {
      id: "automations",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.automations",
        defaultMessage: "Automations",
      }),
      peekArea: "automations",
      icon: (active) => <WorkbenchAutomationsIcon filled={active} />,
      onSelect: onAutomations,
    },
    {
      id: "plugins",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.plugins",
        defaultMessage: "Mods",
      }),
      peekArea: "plugins",
      icon: (active) => <PluginsIcon filled={active} className="size-5" />,
      onSelect: onPlugins,
      onIntent: onPluginsIntent,
    },
  ];

  // Team windows offer their shared content; Automations and Mods have local hosts.
  const visible = contentOnly
    ? destinations.filter(({ id }) => id === "home" || id === "space")
    : destinations;

  return (
    <nav
      aria-label={intl.formatMessage({
        id: "workbench.workbenchAppRail.navigation",
        defaultMessage: "App navigation",
      })}
      data-app-navigation-rail
      className="flex h-full min-h-0 w-13 shrink-0 flex-col items-center gap-2 bg-transparent px-2 pt-[calc((var(--sidebar-navigation-header-height)-var(--spacing)*9)/2)] pb-1 select-none"
    >
      <div className="flex flex-col items-center gap-2">
        {visible.map(({ id, label, peekArea, icon, onSelect, onIntent }) => {
          const active = !activePlugin && destination === id;
          return (
            <NodexTooltip key={id} tooltipContent={label} side="right">
              <NodexButton
                aria-label={label}
                aria-current={active ? "page" : undefined}
                data-workbench-destination={id}
                {...{ [WORKBENCH_SIDEBAR_PEEK_AREA_ATTRIBUTE]: peekArea }}
                variant="ghostSecondary"
                size="icon"
                className={cn(
                  WORKBENCH_RAIL_BUTTON_CLASS,
                  active &&
                    "bg-(--color-background-secondary-ghost-hover) text-(--color-text-secondary-ghost-hover)",
                )}
                onClick={onSelect}
                onPointerEnter={onIntent}
                onFocus={onIntent}
              >
                {icon(active)}
              </NodexButton>
            </NodexTooltip>
          );
        })}
      </div>
      {!contentOnly && modRail && (
        <ModRailEntries navigation={modRail} activePlugin={activePlugin} />
      )}
      {footer}
    </nav>
  );
}

function ModRailEntries({
  navigation,
  activePlugin,
}: {
  readonly navigation: WorkbenchModRailNavigation;
  readonly activePlugin: WorkbenchAppRailProps["activePlugin"];
}) {
  if (navigation.entries.length === 0) return null;
  const activeKey = activePlugin && pluginAppBindingKey(activePlugin);
  const buttons = navigation.entries.map(({ id, label, binding }) => {
    const { presentation } = binding;
    const glyphUrl = presentation?.glyphUrl;
    const active = activeKey === pluginAppBindingKey(binding);
    return (
      <NodexTooltip key={id} tooltipContent={label} side="right">
        <NodexButton
          aria-label={label}
          aria-current={active ? "page" : undefined}
          {...{ [WORKBENCH_SIDEBAR_PEEK_AREA_ATTRIBUTE]: "home" }}
          variant="ghostSecondary"
          size="icon"
          className={cn(
            WORKBENCH_RAIL_BUTTON_CLASS,
            "group",
            active &&
              "bg-(--color-background-secondary-ghost-hover) text-(--color-text-secondary-ghost-hover)",
          )}
          onClick={() => navigation.open(binding, label)}
        >
          {glyphUrl ? (
            <PluginAppGlyph url={glyphUrl} className="size-5" />
          ) : (
            <span
              className={cn(
                "icon-sm",
                !active && "grayscale opacity-75 group-hover:grayscale-0 group-hover:opacity-100",
              )}
            >
              <PluginAppLogo presentation={presentation} composer className="icon-sm" />
            </span>
          )}
        </NodexButton>
      </NodexTooltip>
    );
  });
  return (
    <>
      <WorkbenchRailDivider />
      <div className="flex flex-col items-center gap-2">{buttons}</div>
    </>
  );
}
