import { toast } from "@/components/ui/toast";
import { isPageCreatedHere } from "@/lib/page-creation-gate";
import { useLibraryImportLauncher } from "@/features/library-import/library-import-launcher";
import { useLibraryImportSourceDrop } from "@/features/library-import/use-library-import-source-drop";
import { isEventWithinCurrentTarget } from "@/lib/react-event-ownership";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BoardIcon, PageIcon, ProjectActionsIcon, CanvasIcon } from "@/components/shared/icons";
import type {
  LibraryNavigationNode,
  LibraryPlacedResourceTarget,
  LibraryReadValue,
  LibraryViewNavigationNode,
} from "../../../shared/library-module";
import {
  libraryChildrenQueryOptions,
  useInfiniteLibraryChildren,
} from "@/lib/use-library-navigation";
import {
  CODEX_SIDEBAR_GROUP_ACTION_BUTTON_CLASS,
  CODEX_SIDEBAR_ROW_LABEL_CLASS,
  CodexSidebarRowLayout,
  CodexSidebarSection,
  CodexSidebarTreeRow,
} from "./codex-sidebar";
import {
  LibraryResourceActions,
  type LibraryProjectOption,
  type LibraryResourceTarget as ActionableLibraryResourceTarget,
} from "../library/library-resource-actions";
import {
  useSidebarLibraryResourceDnd,
  useSidebarLibraryRootDropTarget,
} from "./sidebar-library-dnd";
import { SidebarPaginatedItems, SidebarPaginatedRows } from "./sidebar-paginated-items";
import { presentLibraryRoots, useLibraryRootMoves } from "@/lib/library-root-moves";
import { cn } from "@/lib/utils";
import { usePresentedPageTitle } from "@/lib/page-title-projection-context";
import { WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS } from "./workbench-sidebar-frame";

type LibraryRootsValue = Extract<LibraryReadValue, { readonly kind: "children" }> & {
  /** The Library position the window was read at. */
  readonly commitSeq: number;
};
type LibraryRoot = Exclude<LibraryNavigationNode, LibraryViewNavigationNode>;

interface LibraryRootsQueryState {
  readonly data?: { readonly pages: readonly LibraryRootsValue[] };
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly refetch: () => Promise<unknown>;
  readonly fetchNextPage: () => Promise<unknown>;
}

export interface SidebarPagesDataSource {
  /** Library roots in Library order, read through stable continuation windows. */
  readonly useRoots: (input: Readonly<{ limit: number }>) => LibraryRootsQueryState;
  /** Core's Content row for a selected root, or null while unread or when Content omits it. */
  readonly useSelectedRoot: (target: LibraryPlacedResourceTarget | null) => LibraryRoot | null;
}

const rootKey = (root: LibraryPlacedResourceTarget): string => {
  if (root.kind === "page") return `page:${root.pageId}`;
  if (root.kind === "database") return `database:${root.databaseId}`;
  return `canvas:${root.canvasId}`;
};

const nodeTarget = (node: LibraryRoot): LibraryPlacedResourceTarget => {
  if (node.kind === "page") return { kind: "page", pageId: node.pageId };
  if (node.kind === "database") {
    return { kind: "database", databaseId: node.databaseId };
  }
  return { kind: "canvas", canvasId: node.canvasId };
};

const nodeKey = (node: LibraryRoot): string => rootKey(nodeTarget(node));

const nodeBlockId = (node: LibraryRoot): string => {
  if (node.kind === "page") return node.pageId;
  return node.kind === "database" ? node.databaseId : node.canvasId;
};

/** The revision a move of this row names, or one that places another row beside it. */
const nodeLocationRevision = (node: LibraryRoot): number =>
  node.kind === "page" ? node.parentRevision : node.locationRevision;

const relocatedNode = (node: LibraryRoot): LibraryRoot =>
  node.kind === "page"
    ? { ...node, parentRevision: node.parentRevision + 1 }
    : { ...node, locationRevision: node.locationRevision + 1 };

/** Rows shown before the first Show more. */
const CONTENT_FIRST_PAGE_ROWS = 5;
/** Rows per Library read; a deeper revealed depth reads further windows. */
const CONTENT_SOURCE_WINDOW_ROWS = 20;

const DEFAULT_PAGES_DATA_SOURCE: SidebarPagesDataSource = {
  useRoots: (input) => useInfiniteLibraryChildren({ kind: "library" }, input),
  useSelectedRoot: (target) => {
    // A one-row window lets Core decide whether the target is a Content root without
    // making the listed window depend on selection.
    const query = useQuery({
      ...libraryChildrenQueryOptions(
        { kind: "library" },
        target ? { limit: 1, forceIncludeTarget: target } : { limit: 1 },
      ),
      enabled: target !== null,
    });
    if (!target) return null;
    const key = rootKey(target);
    return (
      query.data?.items.find(
        (node): node is LibraryRoot => node.kind !== "view" && nodeKey(node) === key,
      ) ?? null
    );
  },
};

const nodeIcon = (node: LibraryRoot) => {
  if (node.kind === "page") return <PageIcon />;
  if (node.kind === "database") return <BoardIcon />;
  return <CanvasIcon className="icon-xs" />;
};

function SidebarPageRootRow({
  node,
  active,
  projects,
  mutationsEnabled,
  onOpen,
  onOpenInProject,
  onHoverSurfaceOpenChange,
}: {
  readonly node: LibraryRoot;
  readonly active: boolean;
  readonly projects: readonly LibraryProjectOption[];
  readonly mutationsEnabled: boolean;
  readonly onOpen: (target: LibraryPlacedResourceTarget) => void;
  readonly onOpenInProject?: (
    projectId: string,
    target: ActionableLibraryResourceTarget,
    title: string,
  ) => void | Promise<void>;
  readonly onHoverSurfaceOpenChange?: (open: boolean) => void;
}) {
  const intl = useIntl();
  const target = nodeTarget(node);
  const key = nodeKey(node);
  const title = usePresentedPageTitle(
    node.kind === "page" ? node.pageId : null,
    node.title,
    undefined,
    node.kind === "page"
      ? {
          generation: node.documentGeneration,
          headSeq: node.documentHeadSeq,
        }
      : undefined,
  );
  const actionableTarget =
    node.kind === "canvas" ? null : (target as ActionableLibraryResourceTarget);
  const expectedLocationRevision = nodeLocationRevision(node);
  // A primary Database stays while its Project or the Library Inbox depends on it: no Archive.
  const lifecycleRevision =
    node.kind === "database" && node.isPrimary ? undefined : node.metadataRevision;
  const [actionsOpen, setActionsOpen] = useState(false);
  const changeActionsOpen = (open: boolean) => {
    onHoverSurfaceOpenChange?.(open);
    setActionsOpen(open);
  };
  useEffect(() => {
    if (!actionsOpen) return;
    onHoverSurfaceOpenChange?.(true);
    return () => onHoverSurfaceOpenChange?.(false);
  }, [actionsOpen, onHoverSurfaceOpenChange]);
  const { setNodeRef, ...dnd } = useSidebarLibraryResourceDnd({
    resource: actionableTarget
      ? {
          target: actionableTarget,
          title,
          expectedLocationRevision,
          dragOverlay: (
            <div className="flex h-(--height-token-nav-row) items-center gap-2 px-2 text-sm text-token-text-primary">
              {nodeIcon(node)}
              <span className="max-w-56 truncate">{title}</span>
            </div>
          ),
        }
      : null,
    disabledKey: key,
    ownerParent: { kind: "library" },
    ...(actionableTarget
      ? {
          before: {
            blockId:
              actionableTarget.kind === "page"
                ? actionableTarget.pageId
                : actionableTarget.databaseId,
            expectedLocationRevision,
          },
        }
      : {}),
  });

  return (
    <CodexSidebarTreeRow
      ref={setNodeRef}
      {...dnd.attributes}
      {...dnd.listeners}
      role="listitem"
      aria-current={active ? "page" : undefined}
      active={active}
      className={cn(dnd.isOver && "ring-1 ring-token-border", dnd.isDragging && "opacity-40")}
      onClick={() => onOpen(target)}
      onContextMenu={
        actionableTarget && mutationsEnabled
          ? (event) => {
              if (!isEventWithinCurrentTarget(event)) return;
              event.preventDefault();
              event.stopPropagation();
              changeActionsOpen(true);
            }
          : undefined
      }
    >
      <CodexSidebarRowLayout
        leadingSlotProps={{ className: "text-token-text-secondary" }}
        leadingSlot={nodeIcon(node)}
        actions={
          actionableTarget && mutationsEnabled ? (
            <span
              className="shrink-0 opacity-0 group-hover/folder-row:opacity-100 group-focus-within/folder-row:opacity-100 has-[[data-state=open]]:opacity-100"
              onClick={(event) => event.stopPropagation()}
            >
              <LibraryResourceActions
                target={actionableTarget}
                title={title}
                expectedLocationRevision={expectedLocationRevision}
                expectedMetadataRevision={lifecycleRevision}
                projects={projects}
                onOpenInProject={onOpenInProject}
                open={actionsOpen}
                onOpenChange={changeActionsOpen}
                triggerButton={
                  <button
                    type="button"
                    aria-label={intl.formatMessage(
                      {
                        id: "workbench.sidebarPagesSection.itemActions",
                        defaultMessage: "Actions for {title}",
                      },
                      { title },
                    )}
                    className={CODEX_SIDEBAR_GROUP_ACTION_BUTTON_CLASS}
                    onClick={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    <ProjectActionsIcon className="icon-xs shrink-0" />
                  </button>
                }
              />
            </span>
          ) : null
        }
      >
        <span className={CODEX_SIDEBAR_ROW_LABEL_CLASS}>
          <span className="min-w-0 flex-1 truncate pr-1">{title}</span>
        </span>
      </CodexSidebarRowLayout>
    </CodexSidebarTreeRow>
  );
}

const EMPTY_LIBRARY_PROJECT_OPTIONS: readonly LibraryProjectOption[] = [];

export interface SidebarPagesSectionProps {
  readonly collapsed: boolean;
  readonly activeRoot: LibraryPlacedResourceTarget | null;
  readonly onToggle: () => void;
  /** Show more steps the Profile keeps revealed for Content. */
  readonly extraPages: number;
  readonly onExtraPagesChange: (extraPages: number) => void;
  readonly onOpenRoot: (target: LibraryPlacedResourceTarget) => void;
  readonly projects?: readonly LibraryProjectOption[];
  readonly onOpenInProject?: (
    projectId: string,
    target: ActionableLibraryResourceTarget,
    title: string,
  ) => void | Promise<void>;
  readonly dataSource?: SidebarPagesDataSource;
  readonly mutationsEnabled?: boolean;
  readonly onHoverSurfaceOpenChange?: (open: boolean) => void;
}

export function SidebarPagesSection({
  collapsed,
  activeRoot,
  onToggle,
  extraPages,
  onExtraPagesChange,
  onOpenRoot,
  projects = EMPTY_LIBRARY_PROJECT_OPTIONS,
  onOpenInProject,
  dataSource = DEFAULT_PAGES_DATA_SOURCE,
  mutationsEnabled: suppliedMutationsEnabled,
  onHoverSurfaceOpenChange,
}: SidebarPagesSectionProps) {
  const intl = useIntl();
  const mutationsEnabled =
    suppliedMutationsEnabled === undefined
      ? dataSource === DEFAULT_PAGES_DATA_SOURCE
      : suppliedMutationsEnabled;
  // The listed window is a prefix of Library order whose identity never includes the
  // selection, so opening content can neither reorder rows nor drop loaded windows.
  const query = dataSource.useRoots({ limit: CONTENT_SOURCE_WINDOW_ROWS });
  const moves = useLibraryRootMoves();
  const loadedRoots = useMemo(() => {
    const windows = query.data?.pages ?? [];
    const read = new Map(
      windows
        .flatMap((page) => page.items)
        .filter((node): node is LibraryRoot => node.kind !== "view")
        .map((node) => [nodeKey(node), node] as const),
    );
    return presentLibraryRoots([...read.values()], moves, {
      blockIdOf: nodeBlockId,
      relocated: relocatedNode,
      commitSeq: Math.min(...windows.map((page) => page.commitSeq)),
      hasMore: query.hasNextPage,
    });
  }, [moves, query.data?.pages, query.hasNextPage]);
  const activeKey = activeRoot ? rootKey(activeRoot) : null;
  const activeRootLoaded = loadedRoots.some((node) => nodeKey(node) === activeKey);
  const selectedRoot = dataSource.useSelectedRoot(
    activeRoot && !activeRootLoaded && query.hasNextPage ? activeRoot : null,
  );
  // Every loaded row precedes a selected root that is not loaded yet, so it joins last; a Page
  // this window just created joins first, where new content enters, until Content reads it.
  const roots = useMemo(() => {
    if (!selectedRoot) return loadedRoots;
    return selectedRoot.kind === "page" && isPageCreatedHere(selectedRoot.pageId)
      ? [selectedRoot, ...loadedRoots]
      : [...loadedRoots, selectedRoot];
  }, [loadedRoots, selectedRoot]);
  const { setNodeRef: setRootNode, isOver: rootIsOver } = useSidebarLibraryRootDropTarget();
  const libraryImport = useLibraryImportLauncher();
  const importDrop = useLibraryImportSourceDrop(
    (sourcePath) => libraryImport?.open({ kind: "source", sourcePath }),
    (reason) => toast.warning(reason, { id: "library-import-drop" }),
  );

  return (
    <CodexSidebarSection
      heading={intl.formatMessage({
        id: "workbench.sidebarPagesSection.content",
        defaultMessage: "Content",
      })}
      collapsed={collapsed}
      onToggle={onToggle}
    >
      <div
        ref={setRootNode}
        {...(libraryImport ? importDrop.handlers : {})}
        className={cn((rootIsOver || importDrop.dragging) && "rounded-lg ring-1 ring-token-border")}
      >
        {query.isPending ? (
          <div className="flex h-(--height-token-nav-row) items-center rounded-lg px-1 text-base text-token-description-foreground">
            <span className="flex size-6 shrink-0 items-center justify-center" aria-hidden>
              ·
            </span>
            <span className="min-w-0 truncate px-1">
              <FormattedMessage
                id="workbench.sidebarPagesSection.loading"
                defaultMessage="Loading…"
              />
            </span>
          </div>
        ) : query.isError ? (
          <button
            type="button"
            className={cn(
              "flex h-(--height-token-nav-row) w-full items-center rounded-lg px-1 text-left text-base text-token-description-foreground hover:bg-token-list-hover-background hover:text-token-text-primary",
              WORKBENCH_SIDEBAR_ROW_FOCUS_CLASS,
            )}
            onClick={() => void query.refetch()}
          >
            <span className="flex size-6 shrink-0 items-center justify-center" aria-hidden>
              !
            </span>
            <span className="min-w-0 truncate px-1">
              <FormattedMessage id="workbench.sidebarPagesSection.retry" defaultMessage="Retry" />
            </span>
          </button>
        ) : roots.length === 0 ? (
          <div className="px-row-x py-row-y text-sm text-token-description-foreground">
            <FormattedMessage
              id="workbench.sidebarPagesSection.empty"
              defaultMessage="No content yet"
            />
          </div>
        ) : (
          <SidebarPaginatedItems
            items={roots}
            getKey={nodeKey}
            maxItems={CONTENT_FIRST_PAGE_ROWS}
            extraPages={extraPages}
            onExtraPagesChange={onExtraPagesChange}
            forcedVisibleKey={activeKey}
            source={{
              hasMore: query.hasNextPage,
              loading: query.isFetchingNextPage,
              failed: query.isError,
              loadMore: query.fetchNextPage,
            }}
          >
            {(pagination, pager) => (
              <div
                role="list"
                aria-label={intl.formatMessage({
                  id: "workbench.sidebarPagesSection.content",
                  defaultMessage: "Content",
                })}
              >
                <SidebarPaginatedRows>
                  {pagination.visibleItems.map((node) => (
                    <SidebarPageRootRow
                      key={nodeKey(node)}
                      node={node}
                      active={nodeKey(node) === activeKey}
                      projects={projects}
                      mutationsEnabled={mutationsEnabled}
                      onOpen={onOpenRoot}
                      onOpenInProject={onOpenInProject}
                      onHoverSurfaceOpenChange={onHoverSurfaceOpenChange}
                    />
                  ))}
                </SidebarPaginatedRows>
                {pager}
              </div>
            )}
          </SidebarPaginatedItems>
        )}
      </div>
    </CodexSidebarSection>
  );
}
