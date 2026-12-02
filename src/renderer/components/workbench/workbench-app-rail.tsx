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
  modRail?: WorkbenchModRailNavigation;
  activePlugin?: Extract<PluginAppBinding, { kind: "global" }>;
  onHome: () => void;
  onSpace: () => void;
  onAutomations: () => void;
  onCustomize: () => void;
  /** The pointer or focus reached Customize, which may now load ahead of the click. */
  onCustomizeIntent?: () => void;
  /** App-wide controls pinned to the foot of the rail. */
  footer?: ReactNode;
}

interface WorkbenchRailEntry {
  readonly id: WorkbenchPrimaryDestination;
  readonly label: string;
  readonly icon: (active: boolean) => ReactNode;
  readonly onSelect: () => void;
  readonly onIntent?: () => void;
}

export function WorkbenchAppRail({
  destination,
  peekedDestination = null,
  modRail,
  activePlugin,
  onHome,
  onSpace,
  onAutomations,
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
      icon: (active) => <WorkbenchHomeIcon filled={active} />,
      onSelect: onHome,
    },
    {
      id: "space",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.space",
        defaultMessage: "Space",
      }),
      icon: (active) => <WorkbenchSpaceIcon filled={active} />,
      onSelect: onSpace,
    },
    {
      id: "automations",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.automations",
        defaultMessage: "Automations",
      }),
      icon: (active) => <WorkbenchAutomationsIcon filled={active} />,
      onSelect: onAutomations,
    },
    {
      id: "customize",
      label: intl.formatMessage({
        id: "workbench.workbenchAppRail.customize",
        defaultMessage: "Customize",
      }),
      icon: (active) => <PluginsIcon filled={active} className="size-5" />,
      onSelect: onCustomize,
      onIntent: onCustomizeIntent,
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
      {...{ [WORKBENCH_SIDEBAR_PEEK_ZONE_ATTRIBUTE]: destination }}
      className="flex h-full min-h-0 w-13 shrink-0 flex-col items-center gap-2 bg-transparent px-2 pt-[calc((var(--sidebar-navigation-header-height)-var(--spacing)*9)/2)] pb-1 select-none"
    >
      <div className="flex flex-col items-center gap-2">
        {visible.map(({ id, label, icon, onSelect, onIntent }) => {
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
          variant="ghostSecondary"
          size="icon"
          className={cn(
            WORKBENCH_RAIL_BUTTON_CLASS,
            "group",
            active && WORKBENCH_RAIL_BUTTON_HELD_CLASS,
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
