import { getIntl, useIntl } from "@/lib/i18n";
import { useRef, useState, type ReactNode } from "react";

import {
  AttachmentIcon,
  CopyIcon,
  DownloadIcon,
  FolderIcon,
  OpenInIcon,
  PageIcon,
  RefreshIcon,
} from "@/components/shared/icons";
import { ChevronRightLgIcon, EllipsisIcon } from "@/components/shared/icons/customize-action-icons";
import { FileBlankIcon } from "@/components/shared/icons/file-viewer-icons";
import { FileReadBoundary } from "@/components/board/editor/file-runtime";
import { EmptyState } from "@/components/ui/empty-state";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import {
  ViewerButton,
  ViewerCapsule,
  ViewerHeader,
  ViewerIconButton,
} from "@/components/ui/viewer-header";
import { writeTextToClipboard } from "@/lib/clipboard";
import {
  materializeAuthorizedFile,
  revealFileExport,
  saveAuthorizedFile,
} from "@/lib/library-file-resources";
import { pageFileHasSourceView, resolvePageFileViewKind } from "@/lib/page-file-view-kind";
import { useLibraryMetadata } from "@/lib/use-library-navigation";
import { usePageReloadShortcut } from "@/lib/use-page-reload-shortcut";
import { useTheme } from "@/lib/use-theme";
import type { ContentRoutingContext } from "../../../shared/content-routing-context";
import { getFileManagerRevealMessage } from "../../../shared/file-link-openers";
import { fileSource } from "../../../shared/file-resources";
import type { LibraryPageFileItem } from "../../../shared/library-files";
import { LibraryFileContent } from "./library-file-content";
import { PageFileHtmlView } from "./page-file-html-view";

export interface PageFileViewerProps {
  readonly routingContext: ContentRoutingContext;
  readonly pageId: string;
  readonly pageTitle: string;
  readonly item: LibraryPageFileItem;
  readonly onOpenPage: () => void;
  readonly onManage: () => void;
  readonly onOpenInLibrary: () => void;
  readonly onOpenExternalLink: (url: string) => void;
  /** The person did something that keeps this tab: a preview tab becomes a durable one. */
  readonly onKeep: () => void;
}

/** One Page File in its own tab: its path back to the Page, then the File as itself. */
export function PageFileViewer({
  routingContext,
  pageId,
  pageTitle,
  item,
  onOpenPage,
  onManage,
  onOpenInLibrary,
  onOpenExternalLink,
  onKeep,
}: PageFileViewerProps) {
  const intl = useIntl();
  const metadata = useLibraryMetadata();
  const { resolved: colorScheme } = useTheme();
  const name = item.logical_path?.split("/").at(-1) ?? item.file.default_name;
  const kind = resolvePageFileViewKind({ name, mimeType: item.file.mime_type });
  const [showSource, setShowSource] = useState(false);
  const [reloads, setReloads] = useState(0);
  const authority = metadata.data
    ? {
        contentRoutingContext: routingContext,
        storeEpoch: metadata.data.storeEpoch,
        libraryId: metadata.data.libraryId,
        readSource: { kind: "page" as const, page_id: pageId },
      }
    : null;
  const sourceView = pageFileHasSourceView(kind) && showSource;
  const htmlPreview = kind === "html" && !sourceView;
  const viewerRef = useRef<HTMLDivElement>(null);
  const reload = () => setReloads((count) => count + 1);
  usePageReloadShortcut(viewerRef, htmlPreview ? reload : null);

  const save = async (): Promise<void> => {
    if (!authority) return;
    try {
      await saveAuthorizedFile(authority, fileSource(item.file.file_id), name);
    } catch (error) {
      toast.danger(
        error instanceof Error
          ? error.message
          : getIntl().formatMessage({
              id: "pageFiles.pageFileViewer.saveFailed",
              defaultMessage: "Couldn’t save File",
            }),
      );
    }
  };

  const reveal = (): void => {
    if (!authority) return;
    void revealFileExport(() =>
      materializeAuthorizedFile(authority, fileSource(item.file.file_id), name),
    );
  };

  return (
    <div
      ref={viewerRef}
      className="flex h-full min-h-0 flex-col bg-surface"
      data-page-file-viewer={kind}
    >
      <ViewerHeader
        className="@container/file-header w-full"
        density="compact"
        label={intl.formatMessage({
          id: "pageFiles.pageFileViewer.pageFile",
          defaultMessage: "Page File",
        })}
        leading={[
          {
            id: "file-path",
            allowShrink: true,
            grow: true,
            collapseSteps: (item.logical_path?.split("/").slice(0, -1) ?? []).map((_, index) => ({
              priority: index,
              selector: `[data-file-ancestor="${index}"]`,
            })),
            content: (
              <ViewerCapsule className="flex min-w-0 items-center">
                <PageFileBreadcrumb
                  pageTitle={pageTitle}
                  logicalPath={item.logical_path ?? null}
                  name={name}
                  onOpenPage={onOpenPage}
                />
              </ViewerCapsule>
            ),
          },
          {
            id: "file-actions",
            content: (
              <div className="flex items-center gap-1.5">
                {pageFileHasSourceView(kind) ? (
                  <ViewerButton
                    onClick={() => {
                      setShowSource((current) => !current);
                      onKeep();
                    }}
                  >
                    {showSource
                      ? intl.formatMessage({
                          id: "pageFiles.pageFileViewer.viewPreview",
                          defaultMessage: "View preview",
                        })
                      : intl.formatMessage({
                          id: "pageFiles.pageFileViewer.viewSource",
                          defaultMessage: "View source",
                        })}
                  </ViewerButton>
                ) : null}
                {htmlPreview ? (
                  <ViewerIconButton
                    label={intl.formatMessage({
                      id: "pageFiles.pageFileViewer.reload",
                      defaultMessage: "Reload",
                    })}
                    tooltipDelayOpen
                    onClick={reload}
                  >
                    <RefreshIcon className="icon-sm" />
                  </ViewerIconButton>
                ) : null}
                <ViewerIconButton
                  label={intl.formatMessage({
                    id: "board.pageFileTreeView.save",
                    defaultMessage: "Save a copy",
                  })}
                  tooltipDelayOpen
                  disabled={!authority}
                  onClick={() => void save()}
                >
                  <DownloadIcon className="icon-sm" />
                </ViewerIconButton>
                <NodexDropdownMenu
                  align="end"
                  contentWidth="menu"
                  triggerTooltipContent="More"
                  triggerButton={
                    <ViewerButton
                      aria-label={intl.formatMessage({
                        id: "pageFiles.pageFileViewer.more",
                        defaultMessage: "More",
                      })}
                      uniform
                    >
                      <EllipsisIcon />
                    </ViewerButton>
                  }
                >
                  {item.logical_path ? (
                    <NodexDropdownItem
                      leftSlot={<CopyIcon />}
                      onSelect={() => void writeTextToClipboard(item.logical_path ?? "")}
                    >
                      {intl.formatMessage({
                        id: "pageFiles.pageFileViewer.copyPath",
                        defaultMessage: "Copy path",
                      })}
                    </NodexDropdownItem>
                  ) : null}
                  <NodexDropdownItem
                    leftSlot={<FolderIcon />}
                    disabled={!authority}
                    onSelect={reveal}
                  >
                    {intl.formatMessage(getFileManagerRevealMessage(navigator.platform))}
                  </NodexDropdownItem>
                  <NodexDropdownSeparator />
                  <NodexDropdownItem leftSlot={<AttachmentIcon />} onSelect={onManage}>
                    {intl.formatMessage({
                      id: "board.pageFileTreeView.managePageFiles",
                      defaultMessage: "Manage in Page files",
                    })}
                  </NodexDropdownItem>
                  <NodexDropdownItem leftSlot={<OpenInIcon />} onSelect={onOpenInLibrary}>
                    {intl.formatMessage({
                      id: "pageFiles.pageFileViewer.openLibrary",
                      defaultMessage: "Open in Library",
                    })}
                  </NodexDropdownItem>
                </NodexDropdownMenu>
              </div>
            ),
          },
        ]}
      />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {htmlPreview ? (
          <PageFileHtmlView
            routingContext={routingContext}
            pageId={pageId}
            fileId={item.file.file_id}
            logicalPath={item.logical_path ?? null}
            colorScheme={colorScheme}
            reloadKey={`${item.file.head_version}:${reloads}`}
            className="pb-[var(--right-panel-composer-overlay-reserve,0px)]"
          />
        ) : (
          <FileReadBoundary authority={authority}>
            <LibraryFileContent
              key={`${item.file.file_id}:${item.file.head_version}`}
              file={{
                fileId: item.file.file_id,
                identity: String(item.file.head_version),
                name,
                kind,
                byteLength: item.file.byte_length,
              }}
              source={sourceView}
              onOpenExternalLink={onOpenExternalLink}
            />
          </FileReadBoundary>
        )}
      </div>
    </div>
  );
}

function PageFileBreadcrumb({
  pageTitle,
  logicalPath,
  name,
  onOpenPage,
}: {
  readonly pageTitle: string;
  readonly logicalPath: string | null;
  readonly name: string;
  readonly onOpenPage: () => void;
}) {
  const intl = useIntl();
  const folders = logicalPath?.split("/").slice(0, -1) ?? [];
  const separator = <ChevronRightLgIcon className="shrink-0 text-tertiary" />;
  return (
    <nav
      aria-label={intl.formatMessage({
        id: "pageFiles.pageFileViewer.path",
        defaultMessage: "File path",
      })}
      className="flex h-full min-w-0 items-center overflow-hidden ps-1 pe-1"
    >
      <ol className="flex min-w-0 flex-1 items-center gap-1 text-sm text-secondary">
        <li className="flex min-w-0 shrink items-center gap-1">
          <button
            type="button"
            className="no-drag flex min-w-0 cursor-interaction items-center gap-1 rounded-full px-1 py-0.5 hover:bg-(--color-background-primary-ghost-hover) hover:text-(--color-text) focus-visible:outline-2 focus-visible:outline-token-focus-border"
            onClick={onOpenPage}
          >
            <PageIcon className="icon-sm shrink-0" />
            <span className="max-w-48 min-w-0 truncate">{pageTitle}</span>
          </button>
          {separator}
        </li>
        {folders.map((folder, index) => (
          <li
            key={`${index}:${folder}`}
            data-file-ancestor={index}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap"
          >
            {folder}
            {separator}
          </li>
        ))}
        <li className="flex min-w-0 items-center">
          <span className="min-w-0 truncate pe-1 font-medium text-(--color-text)">{name}</span>
        </li>
      </ol>
    </nav>
  );
}

/** A Page File tab whose File left the Page: removed, or replaced outside its path. */
export function PageFileUnavailable({
  pageTitle,
  onOpenPage,
}: {
  readonly pageTitle: string;
  readonly onOpenPage: () => void;
}): ReactNode {
  const intl = useIntl();
  return (
    <EmptyState
      className="h-full min-h-0 px-4"
      icon={<FileBlankIcon />}
      title={intl.formatMessage({
        id: "pageFiles.pageFileViewer.removed",
        defaultMessage: "This File is no longer in the Page",
      })}
      description={intl.formatMessage(
        {
          id: "pageFiles.pageFileViewer.removedDescription",
          defaultMessage: "It was removed from {page}.",
        },
        { page: pageTitle },
      )}
      actions={
        <ViewerButton onClick={onOpenPage}>
          <PageIcon className="icon-sm" />
          {intl.formatMessage({
            id: "pageFiles.pageFileViewer.openPage",
            defaultMessage: "Open Page",
          })}
        </ViewerButton>
      }
    />
  );
}
