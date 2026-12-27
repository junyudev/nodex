import { useIntl } from "@/lib/i18n";
import {
  selectPluginAppEntries,
  type PluginAppBinding,
} from "../../../shared/agent-plugins/app-entrypoints";
import { usePluginAppCatalogChanges, usePluginAppEntries } from "@/lib/plugin-app-adapter";
import { PluginAppLogo } from "@/features/plugins/view/plugin-logo";
import { Fragment, type ReactNode } from "react";
import { PluginsIcon } from "@/components/shared/icons";
import {
  WorkbenchCalendarIcon,
  WorkbenchHomeIcon,
  WorkbenchInsightsIcon,
  WorkbenchAutomationsIcon,
  WorkbenchSpaceIcon,
} from "@/components/shared/icons/workbench-navigation-icons";
import { NodexButton } from "@/components/ui/button";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  WORKBENCH_SIDEBAR_PEEK_DESTINATION_ATTRIBUTE,
  WORKBENCH_SIDEBAR_PEEK_ZONE_ATTRIBUTE,
} from "@/lib/workbench-sidebar-peek";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";

/** Every rail control shares the destinations' quiet ghost treatment. */
export const WORKBENCH_RAIL_BUTTON_CLASS =
  "no-drag rounded-lg text-(--color-text-secondary-ghost) hover:text-(--color-text-secondary-ghost-hover)";

/** The routed destination, and the one whose sidebar is peeking, hold the hover look at rest. */
const WORKBENCH_RAIL_BUTTON_HELD_CLASS =
  "bg-(--color-background-secondary-ghost-hover) text-(--color-text-secondary-ghost-hover)";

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
  /** The destination whose sidebar is peeking beside the rail; its button keeps the hover look. */
  peekedDestination?: WorkbenchPrimaryDestination | null;
  pluginProjectId?: string | null;
  activePlugin?: Extract<PluginAppBinding, { kind: "global" }>;
  onOpenPluginApp?: (binding: Extract<PluginAppBinding, { kind: "global" }>, title: string) => void;
  onHome: () => void;
  onSpace: () => void;
  onCalendar: () => void;
  onAutomations: () => void;
  onInsights: () => void;
  onCustomize: () => void;
  /** The pointer or focus reached Customize, which may now load ahead of the click. */
  onCustomizeIntent?: () => void;
  /** App-wide controls pinned to the foot of the rail. */
  footer?: ReactNode;
}

interface WorkbenchRailEntry {
  readonly id: WorkbenchPrimaryDestination;
  readonly label: string;
  /** Places are where work happens; tools, below the hairline, read across it. */
  readonly group: "places" | "tools";
  readonly icon: (active: boolean) => ReactNode;
  readonly onSelect: () => void;
  readonly onIntent?: () => void;
}

export function WorkbenchAppRail({
  destination,
  peekedDestination = null,
  pluginProjectId,
  activePlugin,
  onOpenPluginApp,
  onHome,
  onSpace,
  onCalendar,
  onAutomations,
  onInsights,
  onCustomize,
  onCustomizeIntent,
  footer,
  contentOnly = false,
}: WorkbenchAppRailProps) {
  const intl = useIntl();
  const destinations: readonly WorkbenchRailEntry[] = [
    {
      id: "home",
      label: intl.formatMessage({ id: "workbench.workbenchAppRail.home", defaultMessage: "Home" }),
      group: "places",
      icon: (active) => <WorkbenchHomeIcon filled={active} />,
      onSelect: onHome,
    },
    {
      id: "space",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.space",
        defaultMessage: "Space",
      }),
      group: "places",
      icon: (active) => <WorkbenchSpaceIcon filled={active} />,
      onSelect: onSpace,
    },
    {
      id: "calendar",
      label: intl.formatMessage({
        id: "lib.workbenchWindowTitle.calendar",
        defaultMessage: "Calendar",
      }),
      group: "places",
      icon: (active) => <WorkbenchCalendarIcon filled={active} />,
      onSelect: onCalendar,
    },
    {
      id: "automations",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.automations",
        defaultMessage: "Automations",
      }),
      group: "places",
      icon: (active) => <WorkbenchAutomationsIcon filled={active} />,
      onSelect: onAutomations,
    },
    {
      id: "insights",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.insights",
        defaultMessage: "Insights",
      }),
      group: "tools",
      icon: (active) => <WorkbenchInsightsIcon filled={active} />,
      onSelect: onInsights,
    },
    {
      id: "customize",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.customize",
        defaultMessage: "Customize",
      }),
      group: "places",
      icon: (active) => <PluginsIcon filled={active} className="size-5" />,
      onSelect: onCustomize,
      onIntent: onCustomizeIntent,
    },
  ];

  // A team window offers what its Space shares; Automations run on its host, and Plugins and
  // Insights are this desktop's own Agents.
  const visible = destinations.filter(
    (entry) =>
      !contentOnly ||
      (entry.id !== "automations" && entry.id !== "customize" && entry.id !== "insights"),
  );
  const groups = (["places", "tools"] as const)
    .map((group) => visible.filter((entry) => entry.group === group))
    .filter((entries) => entries.length > 0);

  return (
    <nav
      aria-label={intl.formatMessage({
        id: "workbench.workbenchAppRail.navigation",
        defaultMessage: "App navigation",
      })}
      data-app-navigation-rail
      {...{ [WORKBENCH_SIDEBAR_PEEK_ZONE_ATTRIBUTE]: destination }}
      className="flex h-full min-h-0 w-13 shrink-0 flex-col items-center gap-2 bg-transparent px-2 pt-[calc((var(--sidebar-navigation-header-height)-var(--spacing)*9)/2)] pb-1 select-none"
    >
      {groups.map((entries, index) => (
        <Fragment key={entries[0]?.group}>
          {index > 0 ? <WorkbenchRailDivider /> : null}
          <div className="flex flex-col items-center gap-2">
            {entries.map(({ id, label, icon, onSelect, onIntent }) => {
              const active = !activePlugin && destination === id;
              return (
                <NodexTooltip key={id} tooltipContent={label} side="right">
                  <NodexButton
                    aria-label={label}
                    aria-current={active ? "page" : undefined}
                    {...{ [WORKBENCH_SIDEBAR_PEEK_DESTINATION_ATTRIBUTE]: id }}
                    variant="ghostSecondary"
                    size="icon"
                    className={cn(
                      WORKBENCH_RAIL_BUTTON_CLASS,
                      (active || peekedDestination === id) && WORKBENCH_RAIL_BUTTON_HELD_CLASS,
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
        </Fragment>
      ))}
      {!contentOnly && pluginProjectId !== undefined && onOpenPluginApp && (
        <PluginAppRailEntries
          projectId={pluginProjectId}
          activePlugin={activePlugin}
          onOpen={onOpenPluginApp}
        />
      )}
      {footer}
    </nav>
  );
}

function PluginAppRailEntries({
  projectId,
  activePlugin,
  onOpen,
}: {
  readonly projectId: string | null;
  readonly activePlugin: WorkbenchAppRailProps["activePlugin"];
  readonly onOpen: NonNullable<WorkbenchAppRailProps["onOpenPluginApp"]>;
}) {
  usePluginAppCatalogChanges();
  const pluginEntries = selectPluginAppEntries(usePluginAppEntries(projectId), { kind: "global" });
  if (pluginEntries.length === 0) return null;
  // Plugin apps form their own group below the built-in destinations.
  const buttons = pluginEntries.map(({ pluginId, entry, ...presentation }) => {
    const label = pluginEntries.some(
      (item) => item.pluginId === pluginId && item.entry.id !== entry.id,
    )
      ? `${presentation.pluginName} · ${entry.title}`
      : presentation.pluginName;
    const active =
      activePlugin?.pluginId === pluginId &&
      activePlugin.entryId === entry.id &&
      activePlugin.projectId === projectId;
    return (
      <NodexTooltip key={JSON.stringify([pluginId, entry.id])} tooltipContent={label} side="right">
        <NodexButton
          aria-label={label}
          aria-current={active ? "page" : undefined}
          variant="ghostSecondary"
          size="icon"
          className={cn(
            WORKBENCH_RAIL_BUTTON_CLASS,
            "group",
            active && WORKBENCH_RAIL_BUTTON_HELD_CLASS,
          )}
          onClick={() =>
            onOpen({ kind: "global", pluginId, entryId: entry.id, projectId, presentation }, label)
          }
        >
          <span
            className={cn(
              "icon-sm",
              !active && "grayscale opacity-75 group-hover:grayscale-0 group-hover:opacity-100",
            )}
          >
            <PluginAppLogo presentation={presentation} composer className="icon-sm" />
          </span>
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
