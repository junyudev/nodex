import { keepActivationKeys } from "@/lib/react-event-ownership";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { ChatIcon, FolderIcon, VisibilityIcon } from "@/components/shared/icons";
import { NodexCheckbox } from "@/components/ui/settings";
import {
  dropdownItemInteractiveClassName,
  NodexDropdownMessage,
  NodexDropdownSearchInput,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
  NodexDropdownTitle,
  optionPickerSearchMatcher,
} from "@/components/ui/dropdown";
import { nodexMenuRowClassName, NodexMenuRowContent } from "@/components/ui/menu-row";
import { NodexPopover, NodexPopoverAnchor, NodexPopoverContent } from "@/components/ui/popover";
import { defineMessage, defineMessages, useIntl } from "@/lib/i18n";
import { SIDEBAR_GROUP_STATUS_LABELS, type SidebarGroupStatus } from "@/lib/sidebar-status";
import {
  CODEX_SIDEBAR_DEFAULT_PAGER_ROW_CLASS,
  CODEX_SIDEBAR_PAGER_BUTTON_CLASS,
} from "@/lib/codex-sidebar-pagination";
import { cn } from "@/lib/utils";
import {
  ALL_HOME_SCOPE,
  homeScopeCanMute,
  homeScopeIncludes,
  homeScopeMuted,
  homeScopeShowsAll,
  homeScopeShownMembers,
  homeScopeSoloed,
  sameHomeSoloGroup,
  soloHomeScope,
  soloHomeScopeGroup,
  toggleHomeScopeMember,
  toggleHomeScopeMute,
  toggleHomeScopeSolo,
  type HomeScope,
  type HomeScopeMember,
  type HomeSoloGroup,
} from "../../../shared/home-scope";
import type { Project } from "../../../shared/types";
import type { ProjectAppearance } from "../../../shared/project-appearance";
import { useQuery } from "@tanstack/react-query";
import { projectActivitySummariesQueryOptions } from "@/lib/query-options";
import { mergeRuntimeProjectActivity } from "@/lib/sidebar-runtime-group-activity";
import { useSidebarRuntimeGroupActivity } from "@/lib/use-sidebar-runtime-group-activity";
import { homeScopePlaceStatus, type HomeScopePlaceActivity } from "@/lib/home-scope-view";
import { NodexTooltip } from "@/components/ui/tooltip";
import { ProjectMarker } from "./project-marker";
import { SidebarStatusIndicator } from "./sidebar-status-indicator";
import { SidebarProjectRowActionButton } from "./sidebar-new-chat-controls";

/** One place Home can show: a Project, or the chats without one. */
export interface HomeScopePlace {
  readonly member: HomeScopeMember;
  readonly name: string;
  /** A Project's marker; the chats without a Project have none. */
  readonly appearance: ProjectAppearance | null;
  /** What the place's open chats and Inbox ask of the person, as its collapsed row shows it. */
  readonly status: SidebarGroupStatus | null;
  /** How many of its chats are still open; unknown until read. */
  readonly openCount: number | null;
}

const MESSAGES = defineMessages({
  showAll: { id: "workbench.sidebarHomeScope.showAll", defaultMessage: "Show all projects" },
  allProjects: { id: "workbench.sidebarHomeScope.allProjects", defaultMessage: "All projects" },
  recent: { id: "workbench.sidebarHomeScope.recent", defaultMessage: "Recent" },
  search: { id: "workbench.sidebarHomeScope.search", defaultMessage: "Search projects…" },
  noMatches: { id: "workbench.sidebarHomeScope.noMatches", defaultMessage: "No matching projects" },
  projects: { id: "workbench.sidebarHomeScope.projects", defaultMessage: "Projects to show" },
  keys: {
    id: "workbench.sidebarHomeScope.keys",
    defaultMessage: "Enter shows only this one. Space adds it or takes it away.",
  },
  showLess: { id: "workbench.sidebarHomeScope.showLess", defaultMessage: "Show less" },
});

/** The place that holds every chat without a Project. */
export const PROJECTLESS_PLACE = defineMessage({
  id: "workbench.sidebarHomeScope.projectless",
  defaultMessage: "Chats without a project",
});
export const SHOW_PLACE_IN_HOME = defineMessage<{ place: string }>({
  id: "workbench.sidebarHomeScope.alsoShow",
  defaultMessage: "Show {place} in Home",
});
export const HIDE_PLACE_FROM_HOME = defineMessage<{ place: string }>({
  id: "workbench.sidebarHomeScope.stopShowing",
  defaultMessage: "Hide {place} from Home",
});
const HIDDEN_PLACES = defineMessage<{ count: number; names: string }>({
  id: "workbench.sidebarHomeScope.hiddenPlaces",
  defaultMessage: "{count} hidden · {names}",
});
const OPEN_CHATS = defineMessage<{ count: number }>({
  id: "workbench.sidebarHomeScope.openChats",
  defaultMessage: "{count, plural, one {# open chat} other {# open chats}}",
});

const ROW_SELECTOR = "[data-home-scope-row]";

/** Home's scope for rows deep in the sidebar that show, hide or isolate their place. */
export interface HomeScopeControls {
  readonly scope: HomeScope;
  /** Every place Home can show, in the sidebar's order. */
  readonly everyMember: readonly HomeScopeMember[];
  readonly change: (scope: HomeScope) => void;
  /**
   * Whether places show their solo and mute switches and say when they are soloed or muted. Off,
   * their menus still solo (`Show only`) and mute (`Hide from Home`) them, without the words.
   */
  readonly soloMute: boolean;
}

export const HomeScopeContext = createContext<HomeScopeControls | null>(null);

export function useHomeScopeControls(): HomeScopeControls | null {
  return useContext(HomeScopeContext);
}

/**
 * Every place Home can show, in the sidebar's Project order with the chats without a Project
 * last, and what each asks of the person: its chats as a collapsed row would summarize them, and
 * its Inbox when something there waits for an answer.
 */
export function useHomeScopePlaces({
  projects,
  inboxWaiting,
}: {
  projects: readonly Project[];
  inboxWaiting: Readonly<Record<string, boolean>>;
}): {
  readonly places: readonly HomeScopePlace[];
  readonly activities: readonly {
    readonly member: HomeScopeMember;
    readonly activity: HomeScopePlaceActivity | null;
  }[];
} {
  const intl = useIntl();
  const activityQuery = useQuery(
    projectActivitySummariesQueryOptions(projects.map((project) => project.id)),
  );
  const runtimeActivity = useSidebarRuntimeGroupActivity();
  const summaries = new Map(
    (activityQuery.data?.summaries ?? []).map((summary) => [summary.projectId, summary]),
  );
  const activities = projects.map((project) => {
    const summary = mergeRuntimeProjectActivity(
      summaries.get(project.id),
      runtimeActivity.projects.get(project.id),
    );
    const activity: HomeScopePlaceActivity | null =
      summary || inboxWaiting[project.id]
        ? {
            waiting: inboxWaiting[project.id] === true || (summary?.waitingCount ?? 0) > 0,
            unread: (summary?.unreadCount ?? 0) > 0,
            running: (summary?.activeCount ?? 0) > 0,
          }
        : null;
    return {
      project,
      member: project.id as HomeScopeMember,
      activity,
      openCount: summary?.taskCount ?? null,
    };
  });
  const projectless = activityQuery.data?.projectless;
  const projectlessActivity: HomeScopePlaceActivity | null = projectless
    ? {
        waiting: projectless.waitingCount > 0,
        unread: projectless.unreadCount > 0,
        running: projectless.activeCount > 0,
      }
    : null;
  const places: HomeScopePlace[] = [
    ...activities.map(({ project, activity, openCount }) => ({
      member: project.id,
      name: project.name,
      appearance: project.appearance,
      status: homeScopePlaceStatus(activity),
      openCount,
    })),
    {
      member: null,
      name: intl.formatMessage(PROJECTLESS_PLACE),
      appearance: null,
      status: homeScopePlaceStatus(projectlessActivity),
      openCount: projectless?.taskCount ?? null,
    },
  ];
  return {
    places,
    activities: [
      ...activities.map(({ member, activity }) => ({ member, activity })),
      { member: null, activity: projectlessActivity },
    ],
  };
}

function focusedElement(): HTMLElement | null {
  const active = typeof document === "undefined" ? null : document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

/**
 * The searchable list of every place Home can show, opened from the keyboard or the Projects
 * heading's menu. It hangs under the Projects heading, and under the title row while the Projects
 * list is off screen, so it never takes room of its own.
 */
export function SidebarHomeScopeList({
  scope,
  soloMute,
  places,
  recent,
  anchor,
  open,
  onOpenChange,
  onScopeChange,
  onRememberScope,
}: {
  scope: HomeScope;
  /** Whether each place says when it is soloed or muted. */
  soloMute: boolean;
  places: readonly HomeScopePlace[];
  /** Places recently soloed together, most recent first. */
  recent: readonly HomeSoloGroup[];
  /** The Projects heading the list hangs under, when the Projects list is in the sidebar. */
  anchor: HTMLElement | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onScopeChange: (scope: HomeScope) => void;
  /** Keeps a scope the person settled on among the recent ones. */
  onRememberScope: (scope: HomeScope) => void;
}) {
  // The places a person leaves the list on join the recent ones; a list closed untouched adds none.
  const picked = useRef<HomeScope | null>(null);
  // Every close clears the search, so the list always opens on every place.
  const [query, setQuery] = useState("");
  const pick = (next: HomeScope) => {
    picked.current = next;
    onScopeChange(next);
  };
  const changeOpen = (next: boolean) => {
    if (!next && picked.current) onRememberScope(picked.current);
    picked.current = null;
    setQuery("");
    onOpenChange(next);
  };
  // Closing hands focus back to where the person was when the list opened, read before the list
  // takes focus and kept until it opens again. Only when that place is gone, such as the menu item
  // that opened the list, does focus land on the heading the list hangs under.
  const [opening, setOpening] = useState<{
    readonly open: boolean;
    readonly returnTo: HTMLElement | null;
  }>({ open, returnTo: null });
  if (opening.open !== open)
    setOpening({ open, returnTo: open ? focusedElement() : opening.returnTo });
  // The heading may sit below the fold; the list opens where the person can see it.
  useEffect(() => {
    if (open) anchor?.scrollIntoView({ block: "nearest" });
  }, [anchor, open]);
  return (
    <NodexPopover open={open} onOpenChange={changeOpen}>
      <NodexPopoverAnchor>
        <span aria-hidden="true" className="block h-7 w-0" data-app-action-sidebar-home-scope="" />
      </NodexPopoverAnchor>
      <HomeScopePicker
        scope={scope}
        soloMute={soloMute}
        places={places}
        recent={recent}
        anchor={anchor}
        returnFocus={() => (opening.returnTo?.isConnected ? opening.returnTo : (anchor ?? false))}
        onScopeChange={pick}
        query={query}
        onQueryChange={setQuery}
        onClose={() => changeOpen(false)}
      />
    </NodexPopover>
  );
}

type PickerRow =
  | { readonly kind: "all" }
  | {
      readonly kind: "recent";
      readonly group: HomeSoloGroup;
      readonly places: readonly HomeScopePlace[];
    }
  | { readonly kind: "place"; readonly place: HomeScopePlace };

function HomeScopePicker({
  scope,
  soloMute,
  places,
  recent,
  anchor,
  returnFocus,
  onScopeChange,
  query,
  onQueryChange,
  onClose,
}: {
  scope: HomeScope;
  soloMute: boolean;
  places: readonly HomeScopePlace[];
  recent: readonly HomeSoloGroup[];
  anchor: HTMLElement | null;
  returnFocus: () => HTMLElement | false;
  onScopeChange: (scope: HomeScope) => void;
  query: string;
  onQueryChange: (query: string) => void;
  onClose: () => void;
}) {
  const intl = useIntl();
  const listId = useId();
  const keysId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searching = query.trim().length > 0;
  const matches = optionPickerSearchMatcher(query);
  const placeByMember = new Map(places.map((place) => [place.member, place]));
  const placeRows = places.filter((place) => !searching || matches(place.name));
  const recentRows = searching
    ? []
    : recent.flatMap((group) => {
        if (sameHomeSoloGroup(group, scope.solo)) return [];
        const recentPlaces = group.flatMap((member) => {
          const place = placeByMember.get(member);
          return place ? [place] : [];
        });
        return recentPlaces.length > 1 ? [{ group, places: recentPlaces }] : [];
      });

  const everyMember = places.map((place) => place.member);
  const choose = (next: HomeScope) => {
    onScopeChange(next);
    onClose();
  };
  // The box says whether a place is in view, and changes the layer in force: the soloed places
  // while any are, otherwise the muted ones. The last place in view stays.
  const toggle = (member: HomeScopeMember) =>
    onScopeChange(toggleHomeScopeMember(scope, member, everyMember));
  const shownCount = homeScopeShownMembers(scope, everyMember).length;
  const rows = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? []);
  const move = (event: KeyboardEvent<HTMLElement>, target: HTMLElement | undefined) => {
    event.preventDefault();
    target?.focus();
  };
  const handleRowKeyDown = (event: KeyboardEvent<HTMLElement>, row: PickerRow) => {
    const all = rows();
    const index = all.indexOf(event.currentTarget);
    if (event.key === "ArrowDown") return move(event, all[(index + 1) % all.length]);
    if (event.key === "ArrowUp") {
      if (index === 0) return move(event, inputRef.current ?? undefined);
      return move(event, all[index - 1]);
    }
    if (event.key === "Home") return move(event, all[0]);
    if (event.key === "End") return move(event, all.at(-1));
    if (row.kind !== "place") return;
    if (event.key === " " || (event.key === "Enter" && event.shiftKey)) {
      event.preventDefault();
      toggle(row.place.member);
    }
  };
  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") return move(event, rows()[0]);
    if (event.key === "ArrowUp") return move(event, rows().at(-1));
    if (event.key !== "Enter" || placeRows.length !== 1) return;
    event.preventDefault();
    const place = placeRows[0]!;
    if (event.shiftKey) toggle(place.member);
    else choose(soloHomeScope(scope, place.member));
  };

  return (
    <NodexPopoverContent
      anchor={anchor ?? undefined}
      align="start"
      initialFocus={inputRef}
      finalFocus={returnFocus}
      className="w-[264px] overflow-hidden p-1"
      data-app-action-sidebar-home-scope-picker=""
    >
      <NodexDropdownSearchInput
        ref={inputRef}
        role="combobox"
        aria-label={intl.formatMessage(MESSAGES.search)}
        aria-autocomplete="list"
        aria-expanded
        aria-controls={listId}
        placeholder={intl.formatMessage(MESSAGES.search)}
        value={query}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
        onKeyDown={handleSearchKeyDown}
      />
      <span id={keysId} hidden>
        {intl.formatMessage(MESSAGES.keys)}
      </span>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-multiselectable="true"
        aria-label={intl.formatMessage(MESSAGES.projects)}
        aria-describedby={keysId}
        className="flex max-h-[360px] flex-col overflow-y-auto"
      >
        {searching ? null : (
          <>
            <ScopeOptionRow
              selected={homeScopeShowsAll(scope)}
              leading={<FolderIcon />}
              selection={homeScopeShowsAll(scope) ? <NodexDropdownSelectedIcon /> : null}
              onActivate={() => choose(ALL_HOME_SCOPE)}
              onKeyDown={(event) => handleRowKeyDown(event, { kind: "all" })}
              data-home-scope-option="all"
            >
              {intl.formatMessage(MESSAGES.allProjects)}
            </ScopeOptionRow>
            {recentRows.length > 0 ? (
              <>
                <NodexDropdownTitle>{intl.formatMessage(MESSAGES.recent)}</NodexDropdownTitle>
                {recentRows.map((row) => (
                  <ScopeOptionRow
                    key={row.places.map((place) => place.member ?? "").join("|")}
                    selected={false}
                    leading={<MarkerStack places={row.places} />}
                    onActivate={() => choose(soloHomeScopeGroup(scope, row.group))}
                    onKeyDown={(event) =>
                      handleRowKeyDown(event, {
                        kind: "recent",
                        group: row.group,
                        places: row.places,
                      })
                    }
                    data-home-scope-option="recent"
                  >
                    {intl.formatList(
                      row.places.map((place) => place.name),
                      { type: "unit" },
                    )}
                  </ScopeOptionRow>
                ))}
              </>
            ) : null}
            <NodexDropdownSeparator />
          </>
        )}
        {placeRows.length === 0 ? (
          <NodexDropdownMessage compact>
            {intl.formatMessage(MESSAGES.noMatches)}
          </NodexDropdownMessage>
        ) : (
          placeRows.map((place) => {
            const shown = homeScopeIncludes(scope, place.member);
            const lastShown = shown && shownCount === 1;
            return (
              <ScopeOptionRow
                key={place.member ?? "~projectless"}
                selected={shown}
                quiet={!shown}
                leading={
                  place.appearance ? (
                    <ProjectMarker appearance={place.appearance} fallbackIcon={<FolderIcon />} />
                  ) : (
                    <ChatIcon />
                  )
                }
                trailing={
                  <PlaceTrailing
                    place={place}
                    mix={soloMute ? homeScopeMixTone(scope, place.member) : null}
                  />
                }
                selection={
                  lastShown ? null : (
                    <NodexCheckbox
                      checked={shown}
                      ariaLabel={intl.formatMessage(
                        shown ? HIDE_PLACE_FROM_HOME : SHOW_PLACE_IN_HOME,
                        {
                          place: place.name,
                        },
                      )}
                      // The row's Space toggles it from the keyboard; the box is for the pointer.
                      className="cursor-interaction opacity-0 group-hover/scope-row:opacity-100 group-focus-within/scope-row:opacity-100"
                      onCheckedChange={() => toggle(place.member)}
                    />
                  )
                }
                onActivate={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey) toggle(place.member);
                  else choose(soloHomeScope(scope, place.member));
                }}
                onKeyDown={(event) => handleRowKeyDown(event, { kind: "place", place })}
                data-home-scope-option={place.member ?? "projectless"}
              >
                {place.name}
              </ScopeOptionRow>
            );
          })
        )}
      </div>
    </NodexPopoverContent>
  );
}

/**
 * One row of the scope list. Its last column says whether the place is in view, a check for every
 * Project or a box for one place, so names and markers keep one column down the list.
 */
function ScopeOptionRow({
  selected,
  quiet = false,
  leading,
  trailing,
  selection,
  children,
  onActivate,
  onKeyDown,
  ...props
}: {
  selected: boolean;
  /** A place out of view steps back, as it does in the Projects list; what it asks still shows. */
  quiet?: boolean;
  leading: ReactNode;
  trailing?: ReactNode;
  selection?: ReactNode;
  children: ReactNode;
  onActivate: (event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  "data-home-scope-option": string;
}) {
  return (
    <div className="group/scope-row relative flex items-center">
      <button
        type="button"
        role="option"
        aria-selected={selected}
        data-home-scope-row=""
        className={cn(
          "group flex w-full",
          nodexMenuRowClassName,
          dropdownItemInteractiveClassName,
          // The last column holds the row's check or box.
          "pe-8",
        )}
        onClick={onActivate}
        onKeyDown={(event) => {
          onKeyDown(event);
          if (event.defaultPrevented) return;
          if (event.key === "Enter") {
            event.preventDefault();
            onActivate(event);
          }
        }}
        {...props}
      >
        <NodexMenuRowContent
          leading={quiet ? <span className="flex opacity-50">{leading}</span> : leading}
          trailing={trailing}
          labelClassName={quiet ? "text-token-description-foreground" : undefined}
        >
          {children}
        </NodexMenuRowContent>
      </button>
      {selection ? (
        <span className="absolute end-2.5 flex size-4 items-center justify-center">
          {selection}
        </span>
      ) : null}
    </div>
  );
}

/** Whether the place is soloed or muted, then how many chats it holds open and what it asks now. */
function PlaceTrailing({ place, mix }: { place: HomeScopePlace; mix: MixTone | null }) {
  const intl = useIntl();
  if (mix === null && place.status === null && !place.openCount) return null;
  return (
    <span className="flex shrink-0 items-center gap-0.5 text-xs text-token-description-foreground tabular-nums">
      {mix ? <HomeScopeMixBadge tone={mix} className="me-1" /> : null}
      {place.openCount ? (
        <span aria-label={intl.formatMessage(OPEN_CHATS, { count: place.openCount })}>
          {intl.formatNumber(place.openCount, { useGrouping: false })}
        </span>
      ) : null}
      {place.status ? <SidebarStatusIndicator status={place.status} /> : null}
    </span>
  );
}

/** The markers of a recent scope's places, overlapped so a few fit one row's leading slot. */
function MarkerStack({ places }: { places: readonly HomeScopePlace[] }) {
  return (
    <span className="flex">
      {places.slice(0, 3).map((place, index) => (
        <span
          key={place.member ?? "~projectless"}
          className={cn("flex rounded-md bg-token-dropdown-background", index > 0 && "-ms-2")}
        >
          {place.appearance ? (
            <ProjectMarker appearance={place.appearance} fallbackIcon={<FolderIcon />} />
          ) : (
            <ChatIcon />
          )}
        </span>
      ))}
    </span>
  );
}

/**
 * The places Home hides, folded into the last row of the Projects list. Folded, it names them and
 * summarizes what they ask of the person with a collapsed row's glyph; unfolded, it lists them
 * stepped back, each ready to show in Home again.
 */
export function SidebarHiddenPlaces({
  names,
  status,
  expanded,
  onExpandedChange,
  onShowAll,
  showAllShortcutLabel,
  children,
}: {
  names: readonly string[];
  status: SidebarGroupStatus | null;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  /** Brings every place back into view. */
  onShowAll: () => void;
  showAllShortcutLabel?: string;
  children: ReactNode;
}) {
  const intl = useIntl();
  if (names.length === 0) return null;
  return (
    <div className="flex flex-col" data-app-action-sidebar-hidden-places="">
      {expanded ? (
        // Its rows' solo and mute switches measure the list for room.
        <div className="flex flex-col @container" role="list">
          {children}
        </div>
      ) : null}
      <div className={cn(CODEX_SIDEBAR_DEFAULT_PAGER_ROW_CLASS, "group/folder-row min-w-0")}>
        <button
          type="button"
          className={cn(CODEX_SIDEBAR_PAGER_BUTTON_CLASS, "min-w-0")}
          aria-expanded={expanded}
          data-app-action-sidebar-hidden-places-toggle=""
          onClick={() => onExpandedChange(!expanded)}
        >
          <span className="min-w-0 truncate-fade">
            {expanded
              ? intl.formatMessage(MESSAGES.showLess)
              : intl.formatMessage(HIDDEN_PLACES, {
                  count: names.length,
                  names: intl.formatList(names, { type: "unit" }),
                })}
          </span>
        </button>
        <span className="ms-auto -me-2 grid items-center">
          {!expanded && status ? (
            <span
              className="col-start-1 row-start-1 justify-self-end pe-1 group-hover/folder-row:invisible group-focus-within/folder-row:invisible"
              data-app-action-sidebar-hidden-places-status={status}
            >
              <SidebarStatusIndicator status={status} label={SIDEBAR_GROUP_STATUS_LABELS[status]} />
            </span>
          ) : null}
          <span className="col-start-1 row-start-1 justify-self-end">
            <SidebarProjectRowActionButton
              label={intl.formatMessage(MESSAGES.showAll)}
              shortcutLabel={showAllShortcutLabel}
              testId="hidden-places-show-all"
              onClick={onShowAll}
            >
              <VisibilityIcon />
            </SidebarProjectRowActionButton>
          </span>
        </span>
      </div>
    </div>
  );
}

const MIX_MESSAGES = defineMessages({
  controls: { id: "workbench.sidebarHomeScope.mixControls", defaultMessage: "Solo and mute" },
  soloAddTip: {
    id: "workbench.sidebarHomeScope.soloAddTip",
    defaultMessage: "Shift-click to solo it with the others",
  },
  muteLastTip: {
    id: "workbench.sidebarHomeScope.muteLastTip",
    defaultMessage: "Home always shows at least one place",
  },
  soloed: { id: "workbench.sidebarHomeScope.soloed", defaultMessage: "Soloed" },
  muted: { id: "workbench.sidebarHomeScope.muted", defaultMessage: "Muted" },
});
const SOLO_PLACE = defineMessage<{ place: string }>({
  id: "workbench.sidebarHomeScope.solo",
  defaultMessage: "Solo {place}",
});
const MUTE_PLACE = defineMessage<{ place: string }>({
  id: "workbench.sidebarHomeScope.mute",
  defaultMessage: "Mute {place}",
});
const SOLO_TIP = defineMessage<{ place: string }>({
  id: "workbench.sidebarHomeScope.soloTip",
  defaultMessage: "Solo: show only {place}",
});
const UNSOLO_TIP = defineMessage<{ place: string }>({
  id: "workbench.sidebarHomeScope.unsoloTip",
  defaultMessage: "Stop soloing {place}",
});
const MUTE_TIP = defineMessage<{ place: string }>({
  id: "workbench.sidebarHomeScope.muteTip",
  defaultMessage: "Mute: hide {place} from Home",
});
const UNMUTE_TIP = defineMessage<{ place: string }>({
  id: "workbench.sidebarHomeScope.unmuteTip",
  defaultMessage: "Unmute: show {place} in Home",
});

type MixTone = "solo" | "mute";

/** The face of a solo or mute switch: outlined while off, solid for solo and pressed for mute. */
function mixChipClassName(tone: MixTone, lit: boolean): string {
  return cn(
    "flex size-[18px] shrink-0 items-center justify-center rounded-[5px] text-[10px] leading-none font-semibold select-none",
    !lit && "text-token-muted-foreground ring-[0.5px] ring-token-border ring-inset",
    lit && tone === "solo" && "bg-info-solid text-white",
    lit && tone === "mute" && "bg-token-foreground/10 text-token-foreground",
  );
}

const MIX_LETTER: Readonly<Record<MixTone, string>> = { solo: "S", mute: "M" };

function stopRowActivation(event: { stopPropagation: () => void }) {
  event.stopPropagation();
}

function MixSwitch({
  tone,
  pressed,
  label,
  tooltip,
  hint,
  disabled = false,
  onToggle,
}: {
  tone: MixTone;
  pressed: boolean;
  label: string;
  tooltip: string;
  hint?: string;
  disabled?: boolean;
  onToggle: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <NodexTooltip
      delayOpen
      side="right"
      tooltipContent={
        hint ? (
          <span className="flex flex-col">
            <span>{tooltip}</span>
            <span className="text-token-description-foreground">{hint}</span>
          </span>
        ) : (
          tooltip
        )
      }
    >
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        // Still hoverable when it cannot act, so its tooltip can say why.
        aria-disabled={disabled || undefined}
        data-home-scope-mix={tone}
        className={cn(
          "no-drag group/mix invisible h-6 w-5 shrink-0 items-center justify-center outline-none group-hover/folder-row:visible group-focus-within/folder-row:visible",
          // A lit switch joins the actions at any width. An unlit one shows only where the list
          // is at least 16rem wide, so the place's name keeps its room in a narrow sidebar.
          pressed
            ? "flex"
            : "hidden @min-[16rem]:group-hover/folder-row:flex @min-[16rem]:group-focus-within/folder-row:flex",
          disabled ? "cursor-not-allowed" : "cursor-interaction",
        )}
        onPointerDown={stopRowActivation}
        onMouseDown={stopRowActivation}
        onKeyDown={keepActivationKeys}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          // A pointer leaves no focus behind, so the row returns to rest once the pointer goes.
          if (event.detail > 0) event.currentTarget.blur();
          // Places a release brings back can move this switch's row; the second click of a
          // double-click would land on another place's switch.
          if (!disabled && event.detail < 2) onToggle(event);
        }}
      >
        <span
          aria-hidden="true"
          className={cn(
            mixChipClassName(tone, pressed),
            "group-focus-visible/mix:ring-2 group-focus-visible/mix:ring-token-focus-border",
            disabled
              ? "opacity-40"
              : pressed
                ? tone === "mute" && "group-hover/mix:bg-token-foreground/15"
                : "group-hover/mix:bg-token-foreground/5 group-hover/mix:text-token-foreground",
          )}
        >
          {MIX_LETTER[tone]}
        </span>
      </button>
    </NodexTooltip>
  );
}

/**
 * A place's solo and mute switches among its row's hover actions, as a mixer strip has them.
 * Solo shows the place alone, and Shift-, ⌘- or Ctrl-click solos it with the others; a lit switch
 * turns off with a click. Mute takes the place out of Home until it is unmuted.
 */
export function HomeScopeMixControls({
  member,
  place,
}: {
  member: HomeScopeMember;
  /** The place's name, for the switches' labels. */
  place: string;
}) {
  const intl = useIntl();
  const controls = useHomeScopeControls();
  if (!controls?.soloMute) return null;
  const { scope, everyMember, change } = controls;
  const soloed = homeScopeSoloed(scope, member);
  const muted = homeScopeMuted(scope, member);
  const canMute = homeScopeCanMute(scope, member, everyMember);
  return (
    <span
      role="group"
      aria-label={intl.formatMessage(MIX_MESSAGES.controls)}
      className="flex items-center"
      data-home-scope-mix-controls=""
    >
      <MixSwitch
        tone="solo"
        pressed={soloed}
        label={intl.formatMessage(SOLO_PLACE, { place })}
        tooltip={intl.formatMessage(soloed ? UNSOLO_TIP : SOLO_TIP, { place })}
        hint={soloed ? undefined : intl.formatMessage(MIX_MESSAGES.soloAddTip)}
        onToggle={(event) =>
          change(
            soloed || event.shiftKey || event.metaKey || event.ctrlKey
              ? toggleHomeScopeSolo(scope, member)
              : soloHomeScope(scope, member),
          )
        }
      />
      <MixSwitch
        tone="mute"
        pressed={muted}
        disabled={!canMute}
        label={intl.formatMessage(MUTE_PLACE, { place })}
        tooltip={
          canMute
            ? intl.formatMessage(muted ? UNMUTE_TIP : MUTE_TIP, { place })
            : intl.formatMessage(MIX_MESSAGES.muteLastTip)
        }
        onToggle={() => change(toggleHomeScopeMute(scope, member, everyMember))}
      />
    </span>
  );
}

/**
 * Whether a place is soloed or muted, as its row says at rest beside its Inbox count: a solo or
 * mute is state, so it shows whether or not the row has room for the switches. A place hidden only
 * because others are soloed says nothing.
 */
export function useHomeScopeMixState(member: HomeScopeMember): MixTone | null {
  const controls = useHomeScopeControls();
  return controls?.soloMute ? homeScopeMixTone(controls.scope, member) : null;
}

function homeScopeMixTone(scope: HomeScope, member: HomeScopeMember): MixTone | null {
  if (homeScopeSoloed(scope, member)) return "solo";
  if (homeScopeMuted(scope, member)) return "mute";
  return null;
}

export function HomeScopeMixBadge({ tone, className }: { tone: MixTone; className?: string }) {
  const intl = useIntl();
  return (
    <span
      role="img"
      aria-label={intl.formatMessage(tone === "solo" ? MIX_MESSAGES.soloed : MIX_MESSAGES.muted)}
      className={cn(mixChipClassName(tone, true), "size-4 rounded-[4px] text-[9px]", className)}
      data-home-scope-mix-state={tone}
    >
      <span aria-hidden="true">{MIX_LETTER[tone]}</span>
    </span>
  );
}
