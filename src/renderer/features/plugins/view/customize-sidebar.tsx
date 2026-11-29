import { defineMessage, useIntl } from "@/lib/i18n";
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { InstructionsIcon, PluginsIcon, SettingsSearchIcon } from "@/components/shared/icons";
import { SkillsGlyphIcon } from "@/components/shared/icons/customize-icons";
import { NodexButton } from "@/components/ui/button";
import {
  SIDEBAR_SCROLL_AREA_CLASS,
  WorkbenchSidebarHeader,
  useSidebarScrollChrome,
} from "@/components/workbench/sidebar-new-chat-controls";
import {
  WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS,
  WORKBENCH_SIDEBAR_ROW_METRICS_CLASS,
  WorkbenchSidebarFrame,
  type WorkbenchSidebarFrameProps,
} from "@/components/workbench/workbench-sidebar-frame";
import { cn } from "@/lib/utils";
import type { CustomizeItem, CustomizeNavigation } from "../customize-navigation";
import { useInstalledPlugins, type PluginRow } from "../plugin-management";
import {
  buildInstructionsPath,
  buildPluginDirectoryPath,
  buildSkillsPath,
} from "../plugins-routes";
import { customizeHomeSection, isPluginRowSelected } from "../model/customize-selection";
import { InstalledPluginActionsMenu } from "./installed-plugin-actions-menu";
import { useOpenPluginDetail } from "./plugin-browse-context";
import { pluginLogoSource, PluginLogoImage } from "./plugin-logo";

// The section renders once its instructions load, so its code can load with them.
const InstructionsSidebarSection = lazy(async () => ({
  default: (await import("@/features/instructions/view/instructions-sidebar-section"))
    .InstructionsSidebarSection,
}));

const SEARCH_FIELD_ID = "customize-installed-search";
const SEARCH_MESSAGE = defineMessage({
  id: "plugins.customizeSidebar.searchInstalled",
  defaultMessage: "Search installed plugins",
});

/** One row: a 30px pill whose leading 16px icon and label sit 8px apart. */
const CUSTOMIZE_ROW_CLASS = `relative flex h-(--height-token-nav-row) w-full shrink-0 cursor-interaction items-center overflow-hidden rounded-lg text-start text-sm outline-none ${WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS}`;
const CUSTOMIZE_ROW_CONTENT_CLASS = "flex min-w-0 flex-1 items-center gap-2 text-base";

function CustomizeNavRow({
  icon,
  label,
  active,
  onSelect,
}: {
  readonly icon: (className: string) => ReactNode;
  readonly label: string;
  readonly active: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      className={cn(
        CUSTOMIZE_ROW_CLASS,
        "gap-2 px-row-x py-row-y",
        active ? "bg-token-list-hover-background" : "hover:bg-token-list-hover-background",
      )}
      onClick={onSelect}
    >
      <span
        className={cn(
          CUSTOMIZE_ROW_CONTENT_CLASS,
          active ? "text-(--color-text-emphasis)" : "text-token-foreground",
        )}
      >
        <span className="flex min-w-4 shrink-0 items-center justify-center">
          {icon(cn("size-4", active && "text-(--color-codex-icon-active)"))}
        </span>
        <span className="truncate">{label}</span>
      </span>
    </button>
  );
}

function InstalledPluginRow({
  row,
  active,
  context,
  onOpen,
  onMenuOpenChange,
}: {
  readonly row: PluginRow;
  readonly active: boolean;
  readonly context: CustomizeNavigation;
  readonly onOpen: () => void;
  readonly onMenuOpenChange: (open: boolean) => void;
}) {
  const label = row.summary.interface?.displayName ?? row.summary.name;
  return (
    <div
      role="listitem"
      className={cn(
        CUSTOMIZE_ROW_CLASS,
        "group pe-row-x",
        active ? "bg-token-list-hover-background" : "hover:bg-token-list-hover-background",
        "has-[[data-state=open]]:bg-token-list-hover-background",
      )}
    >
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        className="flex h-full min-w-0 flex-1 cursor-interaction items-center ps-row-x pe-2 text-start outline-none"
        onClick={onOpen}
      >
        <span
          className={cn(
            CUSTOMIZE_ROW_CONTENT_CLASS,
            active ? "text-(--color-text-emphasis)" : "text-token-foreground",
          )}
        >
          <span className="flex min-w-4 shrink-0 items-center justify-center">
            <PluginLogoImage source={pluginLogoSource(row)} className="size-4 rounded-2xs" />
          </span>
          <span className="truncate">{label}</span>
        </span>
      </button>
      <span className="pointer-events-none flex w-0 items-center gap-1 overflow-hidden opacity-0 group-focus-within:pointer-events-auto group-focus-within:w-auto group-focus-within:overflow-visible group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:w-auto group-hover:overflow-visible group-hover:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:w-auto has-[[data-state=open]]:overflow-visible has-[[data-state=open]]:opacity-100">
        <InstalledPluginActionsMenu
          row={row}
          context={{ hostId: "local", projectId: context.projectId }}
          navigation={context}
          variant="sidebar"
          onOpenChange={onMenuOpenChange}
        />
      </span>
    </div>
  );
}

function InstalledPluginsList({
  navigation,
  searchQuery,
  activeItem,
  onMenuOpenChange,
}: {
  readonly navigation: CustomizeNavigation;
  readonly searchQuery: string;
  readonly activeItem: CustomizeItem | null;
  readonly onMenuOpenChange: (key: string, open: boolean) => void;
}) {
  const intl = useIntl();
  const installed = useInstalledPlugins(
    { hostId: "local", projectId: navigation.projectId },
    { search: searchQuery },
  );
  const openPluginDetail = useOpenPluginDetail(navigation);
  if (installed.data === undefined && installed.error == null) {
    return <CustomizeSidebarSkeleton />;
  }
  if (installed.error != null) {
    return (
      <div role="alert" className="flex flex-col gap-2 p-2 text-sm text-token-text-secondary">
        {intl.formatMessage({
          id: "plugins.customizeSidebar.loadFailed",
          defaultMessage: "Failed to load plugins",
        })}
        <NodexButton
          variant="secondary"
          size="sm"
          disabled={installed.isFetching}
          onClick={() => void installed.refetch()}
        >
          {intl.formatMessage({ id: "plugins.customizeSidebar.retry", defaultMessage: "Retry" })}
        </NodexButton>
      </div>
    );
  }
  const rows = installed.data;
  if (rows.length === 0) {
    return (
      <div role="status" className="p-2 text-sm text-token-text-secondary">
        {searchQuery.trim().length > 0
          ? intl.formatMessage({
              id: "plugins.customizeSidebar.noMatchingPlugins",
              defaultMessage: "No matching plugins",
            })
          : intl.formatMessage({
              id: "plugins.customizeSidebar.noInstalledPlugins",
              defaultMessage: "No installed plugins",
            })}
      </div>
    );
  }
  return (
    <div
      role="list"
      aria-label={intl.formatMessage({
        id: "plugins.customizeSidebar.installed",
        defaultMessage: "Installed",
      })}
      className="flex flex-col gap-px"
    >
      {rows.map((row) => (
        <InstalledPluginRow
          key={row.stableIdentity}
          row={row}
          active={isPluginRowSelected(row, activeItem)}
          context={navigation}
          onOpen={() => openPluginDetail(row)}
          onMenuOpenChange={(open) => onMenuOpenChange(`plugin:${row.stableIdentity}`, open)}
        />
      ))}
    </div>
  );
}

/** Four placeholder rows while the installed list loads. */
function CustomizeSidebarSkeleton() {
  const intl = useIntl();
  return (
    <div role="status" className="flex flex-col gap-px">
      <span className="sr-only">
        {intl.formatMessage({
          id: "plugins.customizeSidebar.loading",
          defaultMessage: "Loading plugins…",
        })}
      </span>
      {["w-2/3", "w-1/2", "w-3/4", "w-5/12"].map((width) => (
        <div key={width} className="flex h-(--height-token-nav-row) items-center gap-2 px-row-x">
          <div className="size-4 shrink-0 rounded-full bg-text/10" />
          <div className={cn("h-4 max-w-full rounded bg-text/10", width)} />
        </div>
      ))}
    </div>
  );
}

/** Customize's sidebar: Instructions, Skills, Plugins, your instructions and every installed plugin. */
export function CustomizeSidebar({
  navigation,
  onHoverSurfaceOpenChange,
  ...frame
}: Omit<WorkbenchSidebarFrameProps, "children"> & {
  navigation: CustomizeNavigation;
  onHoverSurfaceOpenChange?: (open: boolean) => void;
}) {
  const intl = useIntl();
  const searchLabel = intl.formatMessage(SEARCH_MESSAGE);
  // A floating sidebar stays open while one of its menus is.
  const openSurfacesRef = useRef(new Set<string>());
  const setSurfaceOpen = (key: string, open: boolean) => {
    if (open) openSurfacesRef.current.add(key);
    else openSurfacesRef.current.delete(key);
    onHoverSurfaceOpenChange?.(openSurfacesRef.current.size > 0);
  };
  useEffect(() => () => onHoverSurfaceOpenChange?.(false), [onHoverSurfaceOpenChange]);
  const { scrollAreaRef, scrollChromeStyle, scrolledContentUnderHeader, syncScrollChrome } =
    useSidebarScrollChrome();
  const [searchQuery, setSearchQuery] = useState<string | null>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputId = useId();
  const section = customizeHomeSection(navigation.path);

  const closeSearch = () => {
    setSearchQuery(null);
    searchButtonRef.current?.focus();
  };

  return (
    <WorkbenchSidebarFrame {...frame} testId="customize-sidebar">
      <nav
        aria-label={intl.formatMessage({
          id: "plugins.customizeSidebar.customize",
          defaultMessage: "Customize",
        })}
        className={cn(
          "sidebar-foreground-muted flex h-full min-h-0 flex-col overflow-hidden",
          WORKBENCH_SIDEBAR_ROW_METRICS_CLASS,
        )}
        style={scrollChromeStyle}
      >
        <WorkbenchSidebarHeader
          title={intl.formatMessage({
            id: "plugins.customizeSidebar.customize",
            defaultMessage: "Customize",
          })}
          scrolledContentUnderHeader={scrolledContentUnderHeader}
          onSearch={() => (searchQuery === null ? setSearchQuery("") : closeSearch())}
          inlineSearch={{
            label: searchLabel,
            expanded: searchQuery !== null,
            controlsId: SEARCH_FIELD_ID,
            buttonRef: searchButtonRef,
            field: (
              <label
                id={SEARCH_FIELD_ID}
                htmlFor={searchInputId}
                className="flex h-9 items-center gap-2 rounded-full bg-token-foreground/[0.055] px-3"
              >
                <SettingsSearchIcon className="icon-xs shrink-0 text-token-description-foreground" />
                <input
                  id={searchInputId}
                  // The field exists only because the user asked to search.
                  autoFocus
                  aria-label={searchLabel}
                  placeholder={searchLabel}
                  value={searchQuery ?? ""}
                  className="min-w-0 flex-1 bg-transparent text-base text-token-foreground outline-none placeholder:text-token-description-foreground"
                  onChange={(event) => setSearchQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.preventDefault();
                    event.stopPropagation();
                    closeSearch();
                  }}
                />
              </label>
            ),
          }}
        />
        <div
          ref={scrollAreaRef}
          data-app-action-sidebar-scroll=""
          className={cn(SIDEBAR_SCROLL_AREA_CLASS, "px-row-x pt-0 pb-row-x")}
          onScroll={syncScrollChrome}
        >
          <div className="flex flex-col gap-px">
            <CustomizeNavRow
              label={intl.formatMessage({
                id: "plugins.customizeSidebar.instructions",
                defaultMessage: "Instructions",
              })}
              active={section === "instructions"}
              icon={(className) => <InstructionsIcon className={className} />}
              onSelect={() => navigation.onNavigate(buildInstructionsPath())}
            />
            <CustomizeNavRow
              label={intl.formatMessage({
                id: "plugins.customizeSidebar.skills",
                defaultMessage: "Skills",
              })}
              active={section === "skills"}
              icon={(className) => <SkillsGlyphIcon size={16} className={className} />}
              onSelect={() => navigation.onNavigate(buildSkillsPath())}
            />
            <CustomizeNavRow
              label={intl.formatMessage({
                id: "plugins.customizeSidebar.plugins",
                defaultMessage: "Plugins",
              })}
              active={section === "plugins"}
              icon={(className) => <PluginsIcon className={className} />}
              onSelect={() => navigation.onNavigate(buildPluginDirectoryPath())}
            />
          </div>
          <Suspense fallback={null}>
            <InstructionsSidebarSection
              selectedId={
                navigation.activeItem?.kind === "instruction"
                  ? navigation.activeItem.instructionId
                  : null
              }
              onOpen={(instructionId, title) =>
                navigation.openItem({ kind: "instruction", instructionId }, { title })
              }
            />
          </Suspense>
          <div className="flex flex-col gap-1">
            <div className="flex min-h-(--height-token-nav-row) items-center justify-between gap-2 ps-2 pe-1.5">
              <div className="min-w-0 flex-1 text-base font-medium text-tertiary">
                {intl.formatMessage({
                  id: "plugins.customizeSidebar.installed",
                  defaultMessage: "Installed",
                })}
              </div>
            </div>
            <InstalledPluginsList
              navigation={navigation}
              searchQuery={searchQuery ?? ""}
              activeItem={navigation.activeItem}
              onMenuOpenChange={setSurfaceOpen}
            />
          </div>
        </div>
      </nav>
    </WorkbenchSidebarFrame>
  );
}
