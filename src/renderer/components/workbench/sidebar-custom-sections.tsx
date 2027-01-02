import { beginWorkbenchFocus, type WorkbenchFocusAttempt } from "@/lib/workbench-focus-landing";
import { defineMessage, FormattedMessage, getIntl, useIntl } from "@/lib/i18n";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";

import {
  ArchiveIcon,
  DeleteIcon,
  NewChatIcon,
  PlusIcon,
  ProjectActionsIcon,
  ProjectFolderIcon,
  SettingsGeneralIcon,
} from "@/components/shared/icons";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogForm,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import {
  NodexDropdownFlyoutSubmenuItem,
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownRadioGroup,
  NodexDropdownRadioItem,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import { toastFailure } from "@/lib/failure-toast";
import { resolvePaginatedDropTarget } from "@/lib/codex-sidebar-pagination";
import { serializeSortableTranslation } from "@/lib/sortable-transform";
import { subscribeProjectChanges, subscribeProjectSessionChanges } from "@/lib/api";
import {
  SIDEBAR_SECTIONS_QUERY_KEY,
  sidebarSectionItemsQueryOptions,
  sidebarSectionListQueryOptions,
} from "@/lib/sidebar-sections-api";
import type { SidebarRuntimeGroupActivity } from "@/lib/sidebar-runtime-group-activity";
import { cn } from "@/lib/utils";
import type { ProjectSession } from "@/lib/types";
import type { SidebarListExtraPagesState } from "@/lib/sidebar-section-prefs";
import type { ProjectSessionSummary } from "../../../shared/types";
import {
  archiveSectionChats,
  createChatInSection,
  createSection,
  deleteSection,
  isActiveCustomSection,
  moveToSection,
  orderSections,
  renameSection as saveSectionName,
  reportProjectMoveFailure,
  reportProjectPinFailure,
  setProjectPinned,
} from "@/lib/workspace-section-actions";
import {
  presentSectionItems,
  presentSections,
  sectionJustAdded,
  sidebarSectionItemRef,
  useWorkspaceIntents,
} from "@/lib/workspace-intents";
import {
  sidebarSectionContainerId,
  type SidebarSectionItem,
  type SidebarSectionSummary,
} from "../../../shared/sidebar-sections";
import {
  CODEX_SIDEBAR_GROUP_ACTION_BUTTON_CLASS,
  CodexSidebarActionButton,
  CodexSidebarSection,
} from "./codex-sidebar";
import { SidebarPaginatedItems, SidebarPaginatedRows } from "./sidebar-paginated-items";
import type { SidebarGroupDndController } from "./sidebar-project-group-dnd";
import {
  getSidebarSectionRootDndId,
  SidebarSectionRootSortableContext,
  useSidebarSectionRootReorderController,
  type SidebarSectionRootDndController,
  type SidebarSectionRootDndPayload,
} from "./sidebar-section-root-dnd";
import { SidebarDropIndicator } from "./sidebar-drop-indicator";
import { SidebarStatusIndicator } from "./sidebar-status-indicator";
import { resolveSidebarGroupStatus, SIDEBAR_GROUP_STATUS_LABELS } from "@/lib/sidebar-status";
import { sessionExecutionThreadId } from "@/lib/session-execution";
import { SidebarSectionNameDialog } from "./sidebar-section-name-dialog";
import {
  isSidebarSectionSessionDragDisabled,
  resolveSidebarSectionItemPlacement,
} from "./sidebar-section-item-dnd";
import {
  SidebarThreadSortableItem,
  SidebarThreadDropContainer,
  useSidebarThreadReorderController,
  type SidebarThreadReorderController,
} from "./sidebar-thread-reorder";

/** A collapsed Section summarizes its chats with the same glyphs as a chat row. */
function CustomSectionStatus({
  section,
  runtimeActivity,
}: {
  section: Pick<SidebarSectionSummary, "hasWaiting" | "hasRunning" | "hasUnread">;
  runtimeActivity: SidebarRuntimeGroupActivity | undefined;
}) {
  const status = resolveSidebarGroupStatus({
    needsAttention: section.hasWaiting || (runtimeActivity?.waitingCount ?? 0) > 0,
    unread: section.hasUnread,
    running: section.hasRunning || (runtimeActivity?.runningCount ?? 0) > 0,
  });
  if (!status) return null;
  return (
    <span className="flex" data-sidebar-section-status={status}>
      <SidebarStatusIndicator status={status} label={SIDEBAR_GROUP_STATUS_LABELS[status]} />
    </span>
  );
}

function SectionRootSortable({
  section,
  controller,
  children,
}: {
  readonly section: SidebarSectionSummary;
  readonly controller: SidebarSectionRootDndController;
  readonly children: (input: {
    readonly headingButtonRef: (node: HTMLButtonElement | null) => void;
    readonly headingButtonProps: ComponentPropsWithoutRef<"button">;
  }) => ReactNode;
}) {
  const intl = useIntl();
  const dragOverlay = useMemo(
    () => (
      <div className="max-w-80 truncate px-3 py-1 text-base text-token-foreground">
        {section.name ?? intl.formatMessage(untitledSectionMessage)}
      </div>
    ),
    [intl, section.name],
  );
  const payload = useMemo<SidebarSectionRootDndPayload>(
    () => ({
      kind: "sidebar-section-root",
      controller,
      dragOverlay,
      sectionId: section.sectionId,
    }),
    [controller, dragOverlay, section.sectionId],
  );
  const {
    attributes,
    isDragging,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
  } = useSortable({
    id: getSidebarSectionRootDndId(section.sectionId),
    data: payload,
  });

  return (
    <div
      ref={setNodeRef}
      className={cn(isDragging && "opacity-20")}
      style={{ transform: serializeSortableTranslation(transform), transition }}
    >
      {children({
        headingButtonRef: setActivatorNodeRef,
        headingButtonProps: { ...attributes, ...listeners },
      })}
    </div>
  );
}

function SectionSessionDraggable({
  controller,
  itemId,
  itemIds,
  nextItemId,
  sectionId,
  sessionId,
  threadId,
  threadKey,
  children,
}: {
  readonly controller: SidebarThreadReorderController;
  readonly itemId?: string;
  readonly itemIds?: string[];
  readonly nextItemId?: string | null;
  readonly sectionId: string;
  readonly sessionId: string;
  readonly threadId: string | null;
  readonly threadKey: string;
  readonly children: ReactNode;
}) {
  return (
    <SidebarThreadSortableItem
      containerId={sidebarSectionContainerId(sectionId)}
      controller={controller}
      disabled={isSidebarSectionSessionDragDisabled({ placementId: itemId, threadId })}
      itemId={itemId}
      itemIds={itemIds}
      nextItemId={nextItemId}
      sessionId={sessionId}
      threadId={threadId}
      threadKey={threadKey}
      sortableId={itemId}
      sourceProjectKind="local"
      targetProjectKind="local"
    >
      {children}
    </SidebarThreadSortableItem>
  );
}

/** The custom Sections and what they hold, with every gesture on them shown at once. */
export function useSidebarSectionsCatalog() {
  const queryClient = useQueryClient();
  const intents = useWorkspaceIntents();
  useEffect(() => {
    const invalidateCatalog = () => {
      void queryClient.invalidateQueries({ queryKey: SIDEBAR_SECTIONS_QUERY_KEY });
    };
    const unsubscribeProjects = subscribeProjectChanges(invalidateCatalog);
    const unsubscribeSessions = subscribeProjectSessionChanges((event) => {
      // Execution observations do not affect custom placement or native thread counts.
      if (event.catalog?.kind !== "observation") invalidateCatalog();
    });
    return () => {
      unsubscribeProjects();
      unsubscribeSessions();
    };
  }, [queryClient]);
  const sectionsQuery = useQuery(sidebarSectionListQueryOptions());
  const readSections = (sectionsQuery.data?.items ?? []).filter(isActiveCustomSection);
  const itemQueries = useQueries({
    queries: readSections.map((section) => sidebarSectionItemsQueryOptions(section.sectionId)),
  });
  const itemReads = new Map(
    readSections.map((section, index) => [section.sectionId, itemQueries[index]?.data]),
  );
  const sections = presentSections(
    { items: readSections, projectionRevision: sectionsQuery.data?.projectionRevision ?? 0 },
    intents,
  );
  const itemsBySectionId = new Map(
    sections.map(({ sectionId }) => [
      sectionId,
      presentSectionItems(
        sectionId,
        itemReads.get(sectionId) ?? { items: [], projectionRevision: 0 },
        intents,
      ),
    ]),
  );
  const loadingSectionIds = new Set(
    readSections.flatMap(({ sectionId }, index) =>
      itemQueries[index]?.isPending && !sectionJustAdded(sectionId, intents) ? [sectionId] : [],
    ),
  );
  const directSessionIds = new Set(
    [...itemsBySectionId.values()].flatMap((items) =>
      items.flatMap((item) => (item.kind === "session" ? [item.session.id] : [])),
    ),
  );
  const directProjectIds = new Set(
    [...itemsBySectionId.values()].flatMap((items) =>
      items.flatMap((item) => (item.kind === "project" ? [item.project.projectId] : [])),
    ),
  );
  return {
    sections,
    sectionsQuery,
    loadingSectionIds,
    itemsBySectionId,
    directSessionIds,
    directProjectIds,
  };
}

export type SidebarSectionsCatalog = ReturnType<typeof useSidebarSectionsCatalog>;

export interface SidebarSectionProjectRowRenderInput {
  readonly controller: SidebarGroupDndController;
  readonly item: Extract<SidebarSectionItem, { kind: "project" }>;
  readonly itemIds: string[];
  readonly nextItemId: string | null;
  readonly sectionId: string;
}

/** Rows a Section shows before its first Show more. */
const untitledSectionMessage = defineMessage({
  id: "workbench.sidebarCustomSections.untitled",
  defaultMessage: "Untitled section",
});

const SECTION_FIRST_PAGE_ITEMS = 50;

interface SectionDirectItemsProps {
  /** The item holding the chat on screen, which shows past Show more. */
  readonly forcedVisibleKey: string | null;
  readonly extraPages: number;
  readonly onExtraPagesChange: (extraPages: number) => void;
  readonly getThreadKey: (sessionId: string) => string;
  readonly items: readonly SidebarSectionItem[];
  readonly loading: boolean;
  readonly renderProject: (input: SidebarSectionProjectRowRenderInput) => ReactNode;
  readonly renderSession: (session: ProjectSessionSummary) => ReactNode;
  readonly section: SidebarSectionSummary;
}

function SectionDirectItems({
  forcedVisibleKey,
  extraPages,
  onExtraPagesChange,
  ...props
}: SectionDirectItemsProps) {
  return (
    <SidebarPaginatedItems
      items={props.items}
      getKey={sectionItemKey}
      maxItems={SECTION_FIRST_PAGE_ITEMS}
      extraPages={extraPages}
      onExtraPagesChange={onExtraPagesChange}
      forcedVisibleKey={forcedVisibleKey}
    >
      {(pagination, pager) => (
        <SectionDirectItemRows {...props} visibleItems={pagination.visibleItems} pager={pager} />
      )}
    </SidebarPaginatedItems>
  );
}

const sectionItemKey = (item: SidebarSectionItem): string => item.placementId;

function SectionDirectItemRows({
  getThreadKey,
  items,
  loading,
  pager,
  renderProject,
  renderSession,
  section,
  visibleItems,
}: Omit<SectionDirectItemsProps, "forcedVisibleKey" | "extraPages" | "onExtraPagesChange"> & {
  readonly visibleItems: readonly SidebarSectionItem[];
  readonly pager: ReactNode;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const allItemIds = items.map((item) => item.placementId);
  const visibleItemIds = visibleItems.map((item) => item.placementId);
  const itemById = new Map(items.map((item) => [item.placementId, item]));
  const reorder = useSidebarThreadReorderController({
    visibleThreadKeys: visibleItemIds,
    onVisibleThreadOrderChange: async ({ activeThreadKey, nextVisibleThreadKeys }) => {
      const activeItem = itemById.get(activeThreadKey);
      if (!activeItem) return;
      if (!nextVisibleThreadKeys.includes(activeThreadKey)) return;
      const beforeItemId = resolvePaginatedDropTarget({
        keys: allItemIds,
        visibleKeys: nextVisibleThreadKeys,
        activeKey: activeThreadKey,
      });
      await moveToSection(
        queryClient,
        sidebarSectionItemRef(activeItem),
        section.sectionId,
        resolveSidebarSectionItemPlacement(items, beforeItemId),
      );
    },
  });
  const displayedItems = reorder.displayedVisibleThreadKeys.flatMap((itemId) => {
    const item = itemById.get(itemId);
    return item ? [item] : [];
  });

  return (
    <SortableContext
      items={reorder.displayedVisibleThreadKeys}
      strategy={verticalListSortingStrategy}
    >
      <div
        role="list"
        aria-label={
          section.name === null
            ? intl.formatMessage({
                id: "workbench.sidebarCustomSections.items",
                defaultMessage: "Section items",
              })
            : intl.formatMessage(
                {
                  id: "workbench.sidebarCustomSections.namedItems",
                  defaultMessage: "{section} items",
                },
                { section: section.name },
              )
        }
      >
        <SidebarPaginatedRows>
          {displayedItems.length > 0 ? (
            displayedItems.map((item) => {
              const nextItemId = allItemIds[items.indexOf(item) + 1] ?? null;
              return (
                <Fragment key={item.placementId}>
                  {reorder.dropIndicatorTarget?.beforeThreadKey === item.placementId ? (
                    <SidebarDropIndicator />
                  ) : null}
                  {item.kind === "project" ? (
                    renderProject({
                      controller: reorder.controller,
                      item,
                      itemIds: allItemIds,
                      nextItemId,
                      sectionId: section.sectionId,
                    })
                  ) : (
                    <SectionSessionDraggable
                      controller={reorder.controller}
                      itemId={item.placementId}
                      itemIds={allItemIds}
                      nextItemId={nextItemId}
                      sectionId={section.sectionId}
                      sessionId={item.session.id}
                      threadId={sessionExecutionThreadId(item.session)}
                      threadKey={getThreadKey(item.session.id)}
                    >
                      {renderSession(item.session)}
                    </SectionSessionDraggable>
                  )}
                </Fragment>
              );
            })
          ) : (
            <div className="px-row-x py-row-y text-sm text-token-description-foreground">
              {loading
                ? intl.formatMessage({
                    id: "workbench.sidebarCustomSections.loading",
                    defaultMessage: "Loading section…",
                  })
                : intl.formatMessage({
                    id: "workbench.sidebarCustomSections.dropHere",
                    defaultMessage: "Drop projects or chats here",
                  })}
            </div>
          )}
          {reorder.dropIndicatorTarget?.beforeThreadKey === null ? <SidebarDropIndicator /> : null}
        </SidebarPaginatedRows>
        {pager}
      </div>
    </SortableContext>
  );
}

function SectionActions({
  section,
  onRename,
  onArchiveAll,
  onDelete,
  archiveDisabled,
}: {
  readonly section: SidebarSectionSummary;
  readonly onRename: () => void;
  readonly onArchiveAll: () => void;
  readonly onDelete: () => void;
  readonly archiveDisabled: boolean;
}) {
  const intl = useIntl();
  return (
    <NodexDropdownMenu
      side="bottom"
      align="end"
      contentWidth="xs"
      triggerButton={
        <button
          type="button"
          className={CODEX_SIDEBAR_GROUP_ACTION_BUTTON_CLASS}
          aria-label={
            section.name === null
              ? intl.formatMessage({
                  id: "workbench.sidebarCustomSections.actions",
                  defaultMessage: "Section actions for Section",
                })
              : intl.formatMessage(
                  {
                    id: "workbench.sidebarCustomSections.namedActions",
                    defaultMessage: "Section actions for {section}",
                  },
                  { section: section.name },
                )
          }
        >
          <ProjectActionsIcon />
        </button>
      }
    >
      <NodexDropdownItem leftSlot={<SettingsGeneralIcon className="icon-xs" />} onSelect={onRename}>
        <FormattedMessage id="workbench.sidebarCustomSections.edit" defaultMessage="Edit section" />
      </NodexDropdownItem>
      {!archiveDisabled && section.effectiveSessionCount > 0 ? (
        <NodexDropdownItem leftSlot={<ArchiveIcon className="icon-xs" />} onSelect={onArchiveAll}>
          <FormattedMessage
            id="workbench.sidebarCustomSections.archiveAll"
            defaultMessage="Archive all chats"
          />
        </NodexDropdownItem>
      ) : null}
      <NodexDropdownSeparator />
      <NodexDropdownItem
        tone="danger"
        leftSlot={<DeleteIcon className="icon-xs" />}
        onSelect={onDelete}
      >
        <FormattedMessage
          id="workbench.sidebarCustomSections.delete"
          defaultMessage="Delete section"
        />
      </NodexDropdownItem>
    </NodexDropdownMenu>
  );
}

export function SidebarCustomSections({
  runtimeActivities,
  sessionsByProject,
  renderProject,
  renderSession,
  catalog,
  getThreadKey,
  activeSessionId,
  collapsedSections,
  onSetCollapsed,
  listExtraPages,
  onListExtraPagesChange,
  onSelectSession,
  listsPlace,
  holdsShownChat,
  renderShownChat,
}: {
  /**
   * Whether Home shows a place, when it shows only some. A Section lists only its Projects and
   * chats in those places, and a Section with none of them steps aside.
   */
  readonly listsPlace?: (projectId: string | null) => boolean;
  /** Whether the item is the chat on screen, or the Project listing it. */
  readonly holdsShownChat: (item: SidebarSectionItem) => boolean;
  /** The chat on screen as a row, for the collapsed Section holding it. */
  readonly renderShownChat: () => ReactNode;
  readonly runtimeActivities: ReadonlyMap<string, SidebarRuntimeGroupActivity>;
  readonly sessionsByProject: Readonly<Record<string, readonly ProjectSession[]>>;
  readonly renderProject: (input: SidebarSectionProjectRowRenderInput) => ReactNode;
  readonly renderSession: (session: ProjectSessionSummary) => ReactNode;
  readonly catalog: SidebarSectionsCatalog;
  readonly getThreadKey: (sessionId: string) => string;
  readonly activeSessionId: string | null;
  readonly collapsedSections: Readonly<Record<string, boolean>>;
  readonly onSetCollapsed: (sectionId: `custom:${string}`, collapsed: boolean) => void;
  /** Show more steps each Section keeps revealed, keyed by its `custom:` list. */
  readonly listExtraPages: SidebarListExtraPagesState;
  readonly onListExtraPagesChange: (listId: `custom:${string}`, extraPages: number) => void;
  readonly onSelectSession: (session: ProjectSession, focus?: WorkbenchFocusAttempt) => void;
}) {
  const archiveHandoff = useRef(false);
  const [archiveSection, setArchiveSection] = useState<SidebarSectionSummary | null>(null);
  const intl = useIntl();
  const [renameSection, setRenameSection] = useState<SidebarSectionSummary | null>(null);
  const queryClient = useQueryClient();
  const { sections, sectionsQuery } = catalog;
  const sectionIds = sections.map((section) => section.sectionId);
  const commitSectionOrder = (nextSectionIds: readonly string[]) => {
    orderSections(queryClient, nextSectionIds).catch((error: unknown) =>
      toastFailure(
        getIntl().formatMessage({
          id: "workbench.sidebarCustomSections.orderFailed",
          defaultMessage: "Couldn’t reorder sections",
        }),
        error,
      ),
    );
  };
  const rootReorder = useSidebarSectionRootReorderController({
    sectionIds,
    reorderSections: commitSectionOrder,
  });
  const reorder = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= sectionIds.length) return;
    const ordered = [...sectionIds];
    [ordered[index], ordered[target]] = [ordered[target] as string, ordered[index] as string];
    commitSectionOrder(ordered);
  };
  const removeSection = (section: SidebarSectionSummary) => {
    const { deleted, restore } = deleteSection(queryClient, section);
    const deletedToast = toast.info(
      getIntl().formatMessage({
        id: "workbench.sidebarCustomSections.deleted",
        defaultMessage: "Section deleted",
      }),
      {
        action: {
          label: getIntl().formatMessage({
            id: "workbench.sidebarCustomSections.undo",
            defaultMessage: "Undo",
          }),
          onClick: () => {
            restore().catch((error: unknown) =>
              toastFailure(
                getIntl().formatMessage({
                  id: "workbench.sidebarCustomSections.restoreFailed",
                  defaultMessage: "Couldn’t restore section",
                }),
                error,
              ),
            );
          },
        },
      },
    );
    deleted.catch(() => {
      deletedToast.close();
      toast.danger(
        getIntl().formatMessage({
          id: "workbench.sidebarCustomSections.deleteFailed",
          defaultMessage: "Couldn’t delete section",
        }),
      );
    });
  };

  return (
    <>
      <SidebarSectionRootSortableContext sectionIds={sectionIds}>
        {sections.map((section, index) => {
          const allItems = catalog.itemsBySectionId.get(section.sectionId) ?? [];
          const items = listsPlace
            ? allItems.filter((item) =>
                listsPlace(
                  item.kind === "project" ? item.project.projectId : item.session.projectId,
                ),
              )
            : allItems;
          if (listsPlace && items.length === 0) return null;
          const loading = catalog.loadingSectionIds.has(section.sectionId);
          const disclosureId = `custom:${section.sectionId}` as const;
          const collapsed = collapsedSections[disclosureId] ?? false;
          const shownItem = items.find(holdsShownChat);
          return (
            <Fragment key={section.sectionId}>
              {rootReorder.dropIndicatorIndex === index ? <SidebarDropIndicator /> : null}
              <SectionRootSortable section={section} controller={rootReorder.controller}>
                {({ headingButtonProps, headingButtonRef }) => (
                  <SidebarThreadDropContainer
                    acceptProjectDrop
                    className="-mb-4 pb-4"
                    containerId={sidebarSectionContainerId(section.sectionId)}
                    beforeItemId={items[0]?.placementId}
                    itemIds={items.map((item) => item.placementId)}
                    targetProjectKind="local"
                  >
                    <CodexSidebarSection
                      heading={section.name ?? intl.formatMessage(untitledSectionMessage)}
                      collapsed={collapsed}
                      collapsedContent={shownItem ? renderShownChat() : null}
                      onToggle={() => onSetCollapsed(disclosureId, !collapsed)}
                      onMove={(direction) => reorder(index, direction)}
                      headingButtonRef={headingButtonRef}
                      headingButtonProps={headingButtonProps}
                      status={
                        <CustomSectionStatus
                          section={section}
                          runtimeActivity={runtimeActivities.get(section.sectionId)}
                        />
                      }
                      actions={
                        <>
                          <CodexSidebarActionButton
                            label={
                              section.name === null
                                ? intl.formatMessage({
                                    id: "workbench.sidebarCustomSections.newChat",
                                    defaultMessage: "New chat in section",
                                  })
                                : intl.formatMessage(
                                    {
                                      id: "workbench.sidebarCustomSections.newChatNamed",
                                      defaultMessage: "New chat in {section}",
                                    },
                                    { section: section.name },
                                  )
                            }
                            onClick={() => {
                              const focus = beginWorkbenchFocus();
                              createChatInSection(queryClient, section.sectionId)
                                .then((session) => onSelectSession(session, focus))
                                .catch(() =>
                                  toast.danger(
                                    getIntl().formatMessage({
                                      id: "workbench.sidebarCustomSections.newChatFailed",
                                      defaultMessage: "Couldn’t create chat in section",
                                    }),
                                  ),
                                );
                            }}
                          >
                            <NewChatIcon />
                          </CodexSidebarActionButton>
                          <SectionActions
                            section={section}
                            onRename={() => setRenameSection(section)}
                            onArchiveAll={() => {
                              archiveHandoff.current = false;
                              setArchiveSection(section);
                            }}
                            archiveDisabled={loading}
                            onDelete={() => removeSection(section)}
                          />
                        </>
                      }
                    >
                      <SectionDirectItems
                        forcedVisibleKey={shownItem?.placementId ?? null}
                        extraPages={listExtraPages[disclosureId] ?? 0}
                        onExtraPagesChange={(extraPages) =>
                          onListExtraPagesChange(disclosureId, extraPages)
                        }
                        getThreadKey={getThreadKey}
                        items={items}
                        loading={loading}
                        renderProject={renderProject}
                        renderSession={renderSession}
                        section={section}
                      />
                    </CodexSidebarSection>
                  </SidebarThreadDropContainer>
                )}
              </SectionRootSortable>
            </Fragment>
          );
        })}
        {rootReorder.dropIndicatorIndex === sections.length ? <SidebarDropIndicator /> : null}
      </SidebarSectionRootSortableContext>
      {sectionsQuery.isError ? (
        <button
          type="button"
          className="px-row-x py-row-y text-left text-sm text-token-description-foreground hover:text-token-foreground"
          onClick={() => void sectionsQuery.refetch()}
        >
          <FormattedMessage
            id="workbench.sidebarCustomSections.retry"
            defaultMessage="Retry sections"
          />
        </button>
      ) : null}
      {renameSection ? (
        <SidebarSectionNameDialog
          title={intl.formatMessage({
            id: "workbench.sidebarCustomSections.edit",
            defaultMessage: "Edit section",
          })}
          description={intl.formatMessage({
            id: "workbench.sidebarCustomSections.editDescription",
            defaultMessage: "Group projects and chats without changing where they belong.",
          })}
          initialValue={renameSection.name ?? ""}
          onClose={() => setRenameSection(null)}
          onSave={(name) => saveSectionName(queryClient, renameSection, name)}
        />
      ) : null}
      {archiveSection ? (
        <NodexDialog open onOpenChange={(open) => !open && setArchiveSection(null)}>
          <NodexDialogContent size="compact" finalFocus={() => !archiveHandoff.current}>
            <NodexDialogForm
              onSubmit={(event) => {
                event.preventDefault();
                const items = catalog.itemsBySectionId.get(archiveSection.sectionId) ?? [];
                const directSessionIds = new Set(
                  items.flatMap((item) => (item.kind === "session" ? [item.session.id] : [])),
                );
                const projectIds = new Set(
                  items.flatMap((item) =>
                    item.kind === "project" ? [item.project.projectId] : [],
                  ),
                );
                const archivedSessionIds = new Set([
                  ...directSessionIds,
                  ...[...projectIds].flatMap((projectId) =>
                    (sessionsByProject[projectId] ?? []).map((session) => session.id),
                  ),
                ]);
                const activeWillBeArchived =
                  activeSessionId !== null && archivedSessionIds.has(activeSessionId);
                const focus = beginWorkbenchFocus();
                archiveHandoff.current = activeWillBeArchived;
                setArchiveSection(null);
                archiveSectionChats(
                  queryClient,
                  archiveSection.sectionId,
                  [...archivedSessionIds],
                  activeWillBeArchived,
                )
                  .then((replacement) => {
                    if (replacement) onSelectSession(replacement, focus);
                  })
                  .catch(() =>
                    toast.danger(
                      getIntl().formatMessage({
                        id: "workbench.sidebarCustomSections.archiveFailed",
                        defaultMessage: "Couldn’t archive section chats",
                      }),
                    ),
                  );
              }}
            >
              <NodexDialogHeader>
                <NodexDialogTitle>
                  {intl.formatMessage(
                    {
                      id: "workbench.sidebarCustomSections.archiveCount",
                      defaultMessage: "Archive {count} chats?",
                    },
                    {
                      count: intl.formatNumber(archiveSection.effectiveSessionCount, {
                        useGrouping: false,
                      }),
                    },
                  )}
                </NodexDialogTitle>
                <NodexDialogDescription>
                  {archiveSection.name === null
                    ? intl.formatMessage({
                        id: "workbench.sidebarCustomSections.archiveDescription",
                        defaultMessage:
                          "This archives every active chat in this section, including chats inherited from its projects.",
                      })
                    : intl.formatMessage(
                        {
                          id: "workbench.sidebarCustomSections.archiveNamedDescription",
                          defaultMessage:
                            "This archives every active chat in {section}, including chats inherited from its projects.",
                        },
                        { section: archiveSection.name },
                      )}
                </NodexDialogDescription>
              </NodexDialogHeader>
              <NodexDialogFooter>
                <NodexDialogAction type="button" onClick={() => setArchiveSection(null)}>
                  <FormattedMessage
                    id="workbench.sidebarCustomSections.cancel"
                    defaultMessage="Cancel"
                  />
                </NodexDialogAction>
                <NodexDialogAction tone="danger" type="submit">
                  <FormattedMessage
                    id="workbench.sidebarCustomSections.archive"
                    defaultMessage="Archive all"
                  />
                </NodexDialogAction>
              </NodexDialogFooter>
            </NodexDialogForm>
          </NodexDialogContent>
        </NodexDialog>
      ) : null}
    </>
  );
}

export function SidebarProjectSectionMenu({
  projectId,
  catalog,
  currentSectionId = null,
  pinned = false,
}: {
  readonly projectId: string;
  readonly catalog: SidebarSectionsCatalog;
  readonly currentSectionId?: string | null;
  readonly pinned?: boolean;
}) {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const choosePlace = (value: string) => {
    if (value === "pinned") {
      setProjectPinned(queryClient, projectId, true).catch(reportProjectPinFailure);
      return;
    }
    moveToSection(
      queryClient,
      { kind: "project", projectId },
      value === "default" ? null : value,
    ).catch(reportProjectMoveFailure);
  };

  return (
    <>
      <NodexDropdownFlyoutSubmenuItem
        label={intl.formatMessage({
          id: "workbench.sidebarCustomSections.section",
          defaultMessage: "Section",
        })}
        leftSlot={<ProjectFolderIcon className="icon-xs" />}
      >
        <NodexDropdownRadioGroup
          value={pinned ? "pinned" : (currentSectionId ?? "default")}
          onValueChange={choosePlace}
        >
          <NodexDropdownRadioItem value="default">
            <FormattedMessage
              id="workbench.sidebarCustomSections.projects"
              defaultMessage="Projects"
            />
          </NodexDropdownRadioItem>
          <NodexDropdownRadioItem value="pinned">
            <FormattedMessage id="workbench.sidebarCustomSections.pinned" defaultMessage="Pinned" />
          </NodexDropdownRadioItem>
          {catalog.sections.map((section) => (
            <NodexDropdownRadioItem key={section.sectionId} value={section.sectionId}>
              {section.name ?? intl.formatMessage(untitledSectionMessage)}
            </NodexDropdownRadioItem>
          ))}
        </NodexDropdownRadioGroup>
        <NodexDropdownItem
          leftSlot={<PlusIcon className="icon-xs" />}
          onSelect={() => setCreateOpen(true)}
        >
          <FormattedMessage
            id="workbench.sidebarCustomSections.newSectionMenu"
            defaultMessage="New section"
          />
        </NodexDropdownItem>
      </NodexDropdownFlyoutSubmenuItem>
      {createOpen ? (
        <SidebarSectionNameDialog
          title={intl.formatMessage({
            id: "workbench.sidebarCustomSections.newSection",
            defaultMessage: "New section",
          })}
          description={intl.formatMessage({
            id: "workbench.sidebarCustomSections.newSectionDescription",
            defaultMessage: "Create a section and move this project into it.",
          })}
          onClose={() => setCreateOpen(false)}
          allowEmpty
          onSave={(name) =>
            createSection(queryClient, { name, initialItem: { kind: "project", projectId } })
          }
        />
      ) : null}
    </>
  );
}
