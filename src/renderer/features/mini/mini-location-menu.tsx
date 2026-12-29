import { useIntl } from "@/lib/i18n";
import { useMemo, useState } from "react";
import { z } from "zod";
import { ChevronDownIcon, FolderIcon, WorktreeStatusIcon } from "@/components/shared/icons";
import { NodexSwitchTrack } from "@/components/ui/button";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownMessage,
  NodexDropdownScrollList,
  NodexDropdownSection,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { orderProjectsForChoice } from "@/lib/new-chat-project-selector";
import { useRecentProjectIds } from "@/lib/recent-projects";
import { USE_A_WORKTREE } from "../inbox/inbox-chat-location";
import { persistedAtom, usePersistedAtomValue, useSetPersistedAtom } from "@/lib/maitai";
import { COMPOSER_PICKER_ITEM_CLASS_NAME } from "../local-conversation/view/shared/inline-composer-picker";

export interface MiniProject {
  readonly id: string;
  readonly name: string;
  /** Whether a chat here can start in a new worktree. */
  readonly supportsWorktree: boolean;
}

const locationAtom = persistedAtom({
  debugLabel: "mini-location",
  storageKey: "mini-location-v1",
  defaultValue: { projectId: null as string | null, worktree: false },
  hydration: "eager",
  synchronization: "same-window",
  writeFailure: "retain-and-error",
  decode: (value: unknown) =>
    z
      .object({ projectId: z.string().min(1).nullable(), worktree: z.boolean().default(false) })
      .parse(value),
});

/**
 * Where a chat Mini starts works: the Project chosen last, kept until changed, or no Project, and
 * whether it works in a new worktree, kept as chosen for any Project that can use one. A Project
 * that is gone falls back to none, but only once the Projects are read: until then the place is
 * unresolved and nothing is sent.
 */
export function useMiniLocation(projects: readonly MiniProject[] | null) {
  const stored = usePersistedAtomValue(locationAtom);
  const write = useSetPersistedAtom(locationAtom);
  const { projectId } = stored.value;
  const project =
    projectId === null || projects === null
      ? null
      : (projects.find((candidate) => candidate.id === projectId) ?? null);
  return {
    project,
    worktree: project?.supportsWorktree === true && stored.value.worktree,
    resolved: stored.status !== "loading" && (projectId === null || projects !== null),
    choose: (next: string | null) =>
      void write((current) => ({ ...current, projectId: next })).catch(() => undefined),
    chooseWorktree: (worktree: boolean) =>
      void write((current) => ({ ...current, worktree })).catch(() => undefined),
  };
}

/** Chooses where the next chat Mini starts works, as the chip would. */
export function useChooseMiniLocation() {
  const write = useSetPersistedAtom(locationAtom);
  return (projectId: string | null) =>
    write((current) => ({ ...current, projectId })).catch(() => undefined);
}

const focusComposerText = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-inbox-composer] [data-message-editor]");

/**
 * The composer's chip naming where a new chat works, opening the Projects it can work in and, for
 * a Project that can use one, the switch for a new worktree, whose glyph the chip then carries.
 */
export function MiniLocationMenu({
  project,
  resolved,
  projects,
  onChange,
  worktree,
  onWorktreeChange,
}: {
  readonly project: MiniProject | null;
  /** False until the chosen Project is known; the chip names nothing meanwhile. */
  readonly resolved: boolean;
  readonly projects: readonly MiniProject[];
  readonly onChange: (projectId: string | null) => void;
  readonly worktree: boolean;
  readonly onWorktreeChange: (worktree: boolean) => void;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const recentProjectIds = useRecentProjectIds();
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const ordered = orderProjectsForChoice(projects, project?.id ?? null, recentProjectIds);
    return query
      ? ordered.filter((candidate) => candidate.name.toLowerCase().includes(query))
      : ordered;
  }, [project?.id, projects, recentProjectIds, search]);
  const noProject = intl.formatMessage({
    id: "mini.location.noProject",
    defaultMessage: "No project",
  });
  // While searching, a row that is not a Project answers to its name like the Projects do.
  const matches = (label: string) => label.toLowerCase().includes(search.trim().toLowerCase());
  const choose = (projectId: string | null) => {
    onChange(projectId);
    setOpen(false);
  };
  return (
    <NodexDropdownMenu
      open={open}
      onOpenChange={setOpen}
      search={
        projects.length > 5
          ? {
              query: search,
              onQueryChange: setSearch,
              placeholder: intl.formatMessage({
                id: "mini.location.searchProjects",
                defaultMessage: "Search projects",
              }),
            }
          : undefined
      }
      side="top"
      align="start"
      sideOffset={6}
      finalFocus={focusComposerText}
      contentClassName="w-[240px]"
      triggerTooltipContent={intl.formatMessage({
        id: "mini.location.hint",
        defaultMessage: "Where a new chat works",
      })}
      triggerButton={
        <button
          type="button"
          data-mini-location-trigger
          className="cursor-interaction inline-flex h-7 min-w-0 max-w-40 items-center gap-1.5 rounded-full px-2 text-xs text-token-text-secondary hover:bg-token-foreground/[0.07] hover:text-token-foreground data-popup-open:bg-token-foreground/[0.07]"
        >
          <FolderIcon className="icon-xs shrink-0" />
          {resolved ? <span className="min-w-0 truncate">{project?.name ?? noProject}</span> : null}
          {worktree ? (
            <WorktreeStatusIcon
              aria-label={intl.formatMessage(USE_A_WORKTREE)}
              className="icon-2xs shrink-0"
            />
          ) : null}
          <ChevronDownIcon className="icon-2xs shrink-0 opacity-60" />
        </button>
      }
    >
      {projects.length > 0 ? (
        <NodexDropdownSection className="flex min-w-0 flex-col overflow-hidden">
          <NodexDropdownScrollList className="vertical-scroll-fade-mask max-h-[calc((1lh+var(--padding-row-y)*2)*6)]">
            {filtered.length === 0 ? (
              <NodexDropdownMessage compact>
                {intl.formatMessage({
                  id: "mini.location.noMatches",
                  defaultMessage: "No projects found",
                })}
              </NodexDropdownMessage>
            ) : (
              filtered.map((candidate) => (
                <NodexDropdownItem
                  key={candidate.id}
                  className={COMPOSER_PICKER_ITEM_CLASS_NAME}
                  leftSlot={<FolderIcon className="icon-xs text-token-description-foreground" />}
                  rightSlot={candidate.id === project?.id ? <NodexDropdownSelectedIcon /> : null}
                  onSelect={() => choose(candidate.id)}
                >
                  {candidate.name}
                </NodexDropdownItem>
              ))
            )}
          </NodexDropdownScrollList>
        </NodexDropdownSection>
      ) : null}
      {matches(noProject) ? (
        <NodexDropdownSection className="flex flex-col">
          {projects.length > 0 ? <NodexDropdownSeparator /> : null}
          <NodexDropdownItem
            className={COMPOSER_PICKER_ITEM_CLASS_NAME}
            leftSlot={<FolderIcon className="icon-xs text-token-description-foreground" />}
            rightSlot={project === null ? <NodexDropdownSelectedIcon /> : null}
            onSelect={() => choose(null)}
          >
            {noProject}
          </NodexDropdownItem>
        </NodexDropdownSection>
      ) : null}
      {project?.supportsWorktree && matches(intl.formatMessage(USE_A_WORKTREE)) ? (
        <>
          <NodexDropdownSeparator />
          <NodexDropdownItem
            role="menuitemcheckbox"
            aria-checked={worktree}
            className={COMPOSER_PICKER_ITEM_CLASS_NAME}
            leftSlot={<WorktreeStatusIcon className="icon-xs text-token-description-foreground" />}
            rightSlot={<NodexSwitchTrack checked={worktree} size="compact" />}
            // The switch changes in place, so the menu stays open on what it changed.
            closeOnClick={false}
            onSelect={() => onWorktreeChange(!worktree)}
          >
            {intl.formatMessage(USE_A_WORKTREE)}
          </NodexDropdownItem>
        </>
      ) : null}
    </NodexDropdownMenu>
  );
}
