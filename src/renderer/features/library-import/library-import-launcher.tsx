import { createContext, lazy, useContext, useEffect, useMemo, type ReactNode } from "react";
import { toast } from "@/components/ui/toast";
import { getIntl } from "@/lib/i18n";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { isModalOpen, openModal } from "@/lib/modal-registry";
import type { LibraryImportRequest } from "./library-import-dialog";
import type { LibraryImportOwner } from "./library-import-owner";
import { libraryImportOwner } from "./use-library-import";

const LibraryImportDialog = lazy(async () => ({
  default: (await import("./library-import-dialog")).LibraryImportDialog,
}));

export interface LibraryImportLauncher {
  readonly owner: LibraryImportOwner;
  /** Opens the import dialog: choosing a source, reviewing one, or following an import. */
  readonly open: (request: LibraryImportRequest) => void;
  /** Opens an imported Page in this window. */
  readonly openPage: (pageId: string) => void;
}

const LibraryImportLauncherContext = createContext<LibraryImportLauncher | null>(null);

/**
 * Lets any Workbench surface start an import: Settings, the Library menu, the command palette and
 * desktop drops all open the same dialog with this window's navigation. It also announces imports
 * this window started that finish while their dialog is closed.
 */
export function LibraryImportLauncherProvider({
  enabled = true,
  onOpenPage,
  onStartChat,
  owner = libraryImportOwner,
  children,
}: {
  /** Imports read this computer's files, so only a local Space offers them. */
  readonly enabled?: boolean;
  readonly onOpenPage: (pageId: string) => void;
  readonly onStartChat?: (prompt: string) => void;
  readonly owner?: LibraryImportOwner;
  readonly children: ReactNode;
}) {
  const appHandle = useScopeHandle(appScope);
  const launcher = useMemo<LibraryImportLauncher>(
    () => ({
      owner,
      open: (request) =>
        openModal(appHandle, LibraryImportDialog, { owner, request, onOpenPage, onStartChat }),
      openPage: onOpenPage,
    }),
    [appHandle, owner, onOpenPage, onStartChat],
  );

  useEffect(() => {
    if (!enabled) return;
    return owner.onSettled((summary) => {
      if (isModalOpen(appHandle, LibraryImportDialog)) return;
      const intl = getIntl();
      const rootPageId = summary.rootPageId;
      const report = {
        label: intl.formatMessage({ id: "libraryImport.toast.report", defaultMessage: "Details" }),
        onClick: () => launcher.open({ kind: "import", importId: summary.importId }),
      };
      if (summary.state === "completed")
        toast.success(
          intl.formatMessage(
            { id: "libraryImport.toast.completed", defaultMessage: "Imported {name}" },
            { name: summary.sourceName },
          ),
          {
            id: `library-import:${summary.importId}`,
            secondaryAction: summary.progress.failed > 0 ? report : undefined,
            action: rootPageId
              ? {
                  label: intl.formatMessage({
                    id: "libraryImport.open",
                    defaultMessage: "Open",
                  }),
                  onClick: () => onOpenPage(rootPageId),
                }
              : undefined,
          },
        );
      else if (summary.state === "failed")
        toast.danger(
          intl.formatMessage(
            { id: "libraryImport.toast.failed", defaultMessage: "Couldn’t import {name}" },
            { name: summary.sourceName },
          ),
          { id: `library-import:${summary.importId}`, description: summary.error, action: report },
        );
    });
  }, [appHandle, enabled, launcher, onOpenPage, owner]);

  return (
    <LibraryImportLauncherContext.Provider value={enabled ? launcher : null}>
      {children}
    </LibraryImportLauncherContext.Provider>
  );
}

/** The Workbench's import launcher; `null` outside a Workbench, such as in a remote Space. */
export function useLibraryImportLauncher(): LibraryImportLauncher | null {
  return useContext(LibraryImportLauncherContext);
}
