import { useIntl } from "@/lib/i18n";
import { writePortableMarkdown } from "../../../shared/nodex-markdown";
import {
  Fragment,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";

import {
  ChevronRightIcon,
  CopyIcon,
  MoveToIcon,
  PageMenuCopyIdIcon,
  PageMenuCopyLinkIcon,
  PageMenuCopyMarkdownIcon,
  PageMenuCopyTitleIcon,
  PageMenuDeleteIcon,
  PageMenuMoveBottomIcon,
  PageMenuMoveDownIcon,
  PageMenuMoveIcon,
  PageMenuMoveTopIcon,
  PageMenuMoveUpIcon,
  PageMenuOpenInIcon,
  PageMenuOpenNewChatIcon,
  SendToChatIcon,
} from "@/components/shared/icons";
import {
  DataSourcePagePropertyContextMenuItems,
  pagePropertyContextMenuHasMatches,
} from "@/components/database/data-source-page-property-context-menu";
import type { DataSourcePagePropertyMenuSource } from "@/components/database/data-source-page-property-menu-source";
import {
  NodexContextMenuContent,
  NodexContextMenuItem,
  NodexContextMenuPortal,
  NodexContextMenuRoot,
  NodexContextMenuSubmenu,
  NodexContextMenuSubmenuTrigger,
  NodexContextMenuTrigger,
} from "@/components/ui/context-menu";
import { NodexDropdown } from "@/components/ui/dropdown";
import { NodexPopover, NodexPopoverAnchor, NodexPopoverContent } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import {
  NfmSendToThreadMenu,
  useWarmSendToThreadMenu,
} from "@/components/board/editor/nfm-send-to-thread-menu";
import { loadPageDocumentMaterialization } from "@/lib/page-prompt-context";
import { usePresentedPageTitle } from "@/lib/page-title-projection-context";
import { useDevelopmentFeature } from "@/lib/development-features-context";
import type {
  DatabaseViewPageActionPort,
  DatabaseViewPageTarget,
} from "./database-view-page-actions";
import {
  buildDatabaseViewPageMenuEntries,
  databaseViewPageReorderDirection,
  filterDatabaseViewPageMenuEntries,
  type DatabaseViewPageMenuActionId,
  type DatabaseViewPageMenuEntry,
  type DatabaseViewPageReorderDirection,
} from "./database-view-page-menu-model";
import { isPageCopyActionId, resolvePageCopyRequest } from "@/lib/page-copy-model";
import { copyTextWithFeedback } from "@/lib/copy-with-feedback";
import { PageMoveDestinationPicker } from "@/components/library/page-move-destination-picker";

import { appScope, useScopeHandle } from "@/lib/maitai";
import { openModal } from "@/lib/modal-registry";

interface ChatPickerSnapshot {
  readonly anchorRect: DOMRect;
  readonly page: DatabaseViewPageTarget;
  readonly actionPort: DatabaseViewPageActionPort;
}

function DatabaseViewPageMenuActionIcon({
  actionId,
}: {
  readonly actionId: DatabaseViewPageMenuActionId;
}) {
  switch (actionId) {
    case "move-to":
      return <MoveToIcon />;
    case "reorder":
      return <PageMenuMoveIcon />;
    case "reorder-top":
      return <PageMenuMoveTopIcon />;
    case "reorder-up":
      return <PageMenuMoveUpIcon />;
    case "reorder-down":
      return <PageMenuMoveDownIcon />;
    case "reorder-bottom":
      return <PageMenuMoveBottomIcon />;
    case "copy":
      return <CopyIcon />;
    case "copy-id":
      return <PageMenuCopyIdIcon />;
    case "copy-deeplink":
      return <PageMenuCopyLinkIcon />;
    case "copy-title":
      return <PageMenuCopyTitleIcon />;
    case "copy-markdown":
      return <PageMenuCopyMarkdownIcon />;
    case "open-in":
      return <PageMenuOpenInIcon />;
    case "open-in-new-chat":
      return <PageMenuOpenNewChatIcon />;
    case "send-to-chat":
      return <SendToChatIcon className="icon-xs shrink-0" />;
    case "delete":
      return <PageMenuDeleteIcon />;
  }
}

function PageActionSubmenu({
  entry,
  onSelect,
}: {
  readonly entry: DatabaseViewPageMenuEntry;
  readonly onSelect: (actionId: DatabaseViewPageMenuActionId) => void;
}) {
  return (
    <NodexContextMenuSubmenu
      trigger={
        <NodexContextMenuSubmenuTrigger
          leftSlot={<DatabaseViewPageMenuActionIcon actionId={entry.id} />}
          rightSlot={<ChevronRightIcon className="icon-xs opacity-75" />}
        >
          {entry.label}
        </NodexContextMenuSubmenuTrigger>
      }
      alignOffset={-4}
      contentClassName="min-w-[220px]"
      renderContent={() => (
        <>
          {entry.children?.map((child) => (
            <NodexContextMenuItem
              key={child.id}
              disabled={child.disabled}
              leftSlot={<DatabaseViewPageMenuActionIcon actionId={child.id} />}
              onSelect={() => onSelect(child.id)}
            >
              {child.label}
            </NodexContextMenuItem>
          ))}
        </>
      )}
    />
  );
}

function ChatPicker({
  anchorRect,
  page,
  actionPort,
  onClose,
}: {
  readonly anchorRect: DOMRect;
  readonly page: DatabaseViewPageTarget;
  readonly actionPort: DatabaseViewPageActionPort;
  readonly onClose: () => void;
}) {
  const projectId = page.projectId;
  if (!projectId || !actionPort.sendToChat) return null;

  return (
    <NodexPopover
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <NodexPopoverAnchor>
        <span
          aria-hidden="true"
          className="pointer-events-none fixed size-px"
          style={{
            left: anchorRect.left,
            top: anchorRect.bottom,
          }}
        />
      </NodexPopoverAnchor>
      <NodexPopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        className="w-[330px] max-w-[calc(100vw-24px)] overflow-hidden p-1"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        finalFocus={false}
      >
        <NfmSendToThreadMenu
          projectId={projectId}
          sourcePageId={page.pageId}
          preferredTarget={actionPort.currentChat ?? null}
          onAccept={async ({ target }) => {
            await actionPort.sendToChat?.({
              projectId,
              pageId: page.pageId,
              ...(page.pageKey ? { pageKey: page.pageKey } : {}),
              titleSnapshot: page.titleSnapshot,
              target,
            });
            onClose();
          }}
          onClose={onClose}
        />
      </NodexPopoverContent>
    </NodexPopover>
  );
}

export interface DatabaseViewPageMenuSession {
  readonly page: DatabaseViewPageTarget;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly propertySource: DataSourcePagePropertyMenuSource;
  readonly groupingPropertyId?: string | null;
  readonly actionPort?: DatabaseViewPageActionPort;
  readonly deleteDisabled?: boolean;
  readonly onReorder: (direction: DatabaseViewPageReorderDirection) => void;
}

const EMPTY_PAGE_ACTION_PORT: DatabaseViewPageActionPort = {};

export function DatabaseViewPageContextMenuOverlay({
  menuOpen,
  onMenuOpenChange,
  returnFocusRef,
  page,
  canMoveUp,
  canMoveDown,
  propertySource,
  groupingPropertyId = null,
  actionPort = EMPTY_PAGE_ACTION_PORT,
  deleteDisabled = false,
  onReorder,
}: {
  readonly menuOpen: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
} & DatabaseViewPageMenuSession) {
  const intl = useIntl();
  const [query, setQuery] = useState("");
  const appHandle = useScopeHandle(appScope);
  const pendingChatPickerRef = useRef<ChatPickerSnapshot | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const redirectedInitialFocusRef = useRef(false);
  const presentedTitle = usePresentedPageTitle(page.pageId, page.titleSnapshot, page.libraryId);
  useWarmSendToThreadMenu({
    projectId: page.projectId ?? null,
    sourcePageId: page.pageId,
    enabled: menuOpen && Boolean(page.projectId && actionPort.sendToChat),
  });
  const showReorder = useDevelopmentFeature("database-page-reorder-menu");
  const actions = filterDatabaseViewPageMenuEntries(
    buildDatabaseViewPageMenuEntries(
      {
        hasPageKey: Boolean(page.pageKey),
        canMoveUp,
        canMoveDown,
        showReorder,
        canCopyMarkdown: true,
        canOpenInNewChat: Boolean(page.projectId && actionPort.openInNewChat),
        canSendToChat: Boolean(page.projectId && actionPort.sendToChat),
        canDelete: Boolean(actionPort.deletePage) && !deleteDisabled,
      },
      intl,
    ),
    query,
  );
  const hasVisibleProperties = pagePropertyContextMenuHasMatches(propertySource.descriptors, query);

  const handleMenuOpenChange = (open: boolean): void => {
    onMenuOpenChange(open);
    redirectedInitialFocusRef.current = false;
    if (!open) setQuery("");
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleMenuOpenChange(false);
      return;
    }
    if (event.key !== "ArrowDown") return;
    const firstItem = contentRef.current?.querySelector<HTMLElement>(
      '[role="menuitem"]:not([data-disabled])',
    );
    if (!firstItem) return;
    event.preventDefault();
    firstItem.focus();
  };

  const selectAction = (actionId: DatabaseViewPageMenuActionId): void => {
    const reorderDirection = databaseViewPageReorderDirection(actionId);
    if (reorderDirection) {
      onReorder(reorderDirection);
      return;
    }

    if (isPageCopyActionId(actionId)) {
      const request = resolvePageCopyRequest({
        actionId,
        page,
        presentedTitle: page.titleSnapshot,
      });
      if (!request) return;
      if (request.kind === "value") {
        void copyTextWithFeedback(request.value, request.successMessage, request.failureMessage);
        return;
      }
      void loadPageDocumentMaterialization({
        routingContext: request.routingContext,
        pageId: request.pageId,
      })
        .then((materialized) =>
          copyTextWithFeedback(
            writePortableMarkdown(materialized.blockTree).markdown,
            request.successMessage,
            request.failureMessage,
          ),
        )
        .catch(() => {
          toast.danger(request.failureMessage);
        });
      return;
    }

    const pageChatInput = page.projectId
      ? {
          projectId: page.projectId,
          pageId: page.pageId,
          ...(page.pageKey ? { pageKey: page.pageKey } : {}),
          titleSnapshot: page.titleSnapshot,
        }
      : null;
    if (actionId === "open-in-new-chat" && pageChatInput) {
      void Promise.resolve()
        .then(() => actionPort.openInNewChat?.(pageChatInput))
        .catch(() => {
          toast.danger(
            intl.formatMessage({
              id: "database.databaseViewPageContextMenu.openInNewChatFailed",
              defaultMessage: "Failed to open Page in a new chat",
            }),
          );
        });
      return;
    }
    if (actionId === "send-to-chat") {
      const anchorRect = contentRef.current?.getBoundingClientRect();
      if (anchorRect) {
        pendingChatPickerRef.current = { anchorRect, page, actionPort };
      }
      return;
    }
    if (actionId !== "delete" || !actionPort.deletePage) return;
    void Promise.resolve()
      .then(() => actionPort.deletePage?.(page))
      .catch(() => {
        toast.danger(
          intl.formatMessage({
            id: "database.databaseViewPageContextMenu.deleteFailed",
            defaultMessage: "Failed to delete Page",
          }),
        );
      });
  };

  const selectActionAndClose = (actionId: DatabaseViewPageMenuActionId): void => {
    selectAction(actionId);
    handleMenuOpenChange(false);
  };

  const renderAction = (action: DatabaseViewPageMenuEntry): ReactNode => {
    if (action.id === "move-to") {
      return (
        <NodexContextMenuSubmenu
          trigger={
            <NodexContextMenuSubmenuTrigger
              leftSlot={<DatabaseViewPageMenuActionIcon actionId={action.id} />}
              rightSlot={<ChevronRightIcon className="icon-xs opacity-75" />}
            >
              {action.label}
            </NodexContextMenuSubmenuTrigger>
          }
          alignOffset={-4}
          contentClassName="w-[330px] max-w-[calc(100vw-24px)] overflow-hidden p-0"
          renderContent={() => (
            <PageMoveDestinationPicker
              pageId={page.pageId}
              title={presentedTitle}
              onClose={() => handleMenuOpenChange(false)}
            />
          )}
        />
      );
    }
    if (action.children) {
      return <PageActionSubmenu entry={action} onSelect={selectActionAndClose} />;
    }
    return (
      <NodexContextMenuItem
        disabled={action.disabled}
        tone={action.id === "delete" ? "danger" : "default"}
        leftSlot={<DatabaseViewPageMenuActionIcon actionId={action.id} />}
        onSelect={() => selectActionAndClose(action.id)}
      >
        {action.label}
      </NodexContextMenuItem>
    );
  };

  return (
    <>
      <NodexContextMenuPortal>
        <NodexContextMenuContent
          ref={contentRef}
          finalFocus={() => {
            const pending = pendingChatPickerRef.current;
            if (!pending) return returnFocusRef?.current ?? true;
            pendingChatPickerRef.current = null;
            openModal(appHandle, ChatPicker, pending);
            return false;
          }}
          onFocusCapture={(event) => {
            if (redirectedInitialFocusRef.current) return;
            redirectedInitialFocusRef.current = true;
            if (event.target === inputRef.current) return;
            queueMicrotask(() => inputRef.current?.focus());
          }}
          className="w-[265px]"
        >
          <NodexDropdown.SearchInput
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            onKeyDown={handleSearchKeyDown}
            onPointerDown={(event) => event.stopPropagation()}
            placeholder={intl.formatMessage({
              id: "database.databaseViewPageContextMenu.searchActionsAndProperties",
              defaultMessage: "Search actions and properties…",
            })}
            aria-label={intl.formatMessage({
              id: "database.databaseViewPageContextMenu.searchPageActionsAndProperties",
              defaultMessage: "Search Page actions and properties",
            })}
          />
          {!hasVisibleProperties && actions.length === 0 ? (
            <NodexDropdown.Message compact>
              {intl.formatMessage({
                id: "database.databaseViewPageContextMenu.noActionsFound",
                defaultMessage: "No actions found",
              })}
            </NodexDropdown.Message>
          ) : null}
          {hasVisibleProperties ? (
            <>
              <NodexDropdown.SectionLabel>
                {intl.formatMessage({
                  id: "database.databaseViewPageContextMenu.properties",
                  defaultMessage: "Properties",
                })}
              </NodexDropdown.SectionLabel>
              <DataSourcePagePropertyContextMenuItems
                source={propertySource}
                groupingPropertyId={groupingPropertyId}
                query={query}
                onContextMenuCommit={() => handleMenuOpenChange(false)}
              />
            </>
          ) : null}
          {hasVisibleProperties && actions.length > 0 ? <NodexDropdown.Separator /> : null}
          {actions.map((action, index) => {
            // Page actions read as one group; only Delete stands apart.
            const startsGroup = index > 0 && action.id === "delete";
            return (
              <Fragment key={action.id}>
                {startsGroup ? <NodexDropdown.Separator /> : null}
                {renderAction(action)}
              </Fragment>
            );
          })}
        </NodexContextMenuContent>
      </NodexContextMenuPortal>
    </>
  );
}

export function DatabaseViewPageContextMenu({
  children,
  ...session
}: {
  readonly children: ReactElement;
} & DatabaseViewPageMenuSession) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <NodexContextMenuRoot open={menuOpen} onOpenChange={setMenuOpen}>
      <NodexContextMenuTrigger className="contents">{children}</NodexContextMenuTrigger>
      <DatabaseViewPageContextMenuOverlay
        {...session}
        menuOpen={menuOpen}
        onMenuOpenChange={setMenuOpen}
      />
    </NodexContextMenuRoot>
  );
}
