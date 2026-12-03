import { useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useRef, type ReactElement } from "react";

import { BoardIcon, PageIcon, SettingsImportIcon } from "@/components/shared/icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import { useApplyLibraryOperation } from "@/lib/use-library-navigation";
import { requestPageTitleFocus } from "@/lib/page-title-focus-intent";
import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
} from "../../../shared/database-identities";
import type { LibraryRouteTarget, LibraryWriteParent } from "../../../shared/library-module";
import { createUuidV7 } from "../../../shared/uuid-v7";

const LIBRARY_ROOT_PARENT: LibraryWriteParent = { kind: "library" };

export function LibraryNewMenu({
  triggerButton,
  parent = LIBRARY_ROOT_PARENT,
  onCreated,
  onImport,
}: {
  readonly triggerButton: ReactElement;
  readonly parent?: LibraryWriteParent;
  readonly onCreated: (target: LibraryRouteTarget) => void;
  /** Opens the import dialog once the menu has closed. */
  readonly onImport?: () => void;
}) {
  const intl = useIntl();
  const commands = useLibraryCreateCommands({ parent, onCreated });
  const importPending = useRef(false);

  return (
    <NodexDropdownMenu
      triggerButton={triggerButton}
      disabled={commands.isPending}
      align="end"
      contentWidth="sm"
      finalFocus={() => {
        if (!importPending.current) return true;
        importPending.current = false;
        onImport?.();
        return false;
      }}
    >
      <NodexDropdownItem leftSlot={<PageIcon />} onSelect={() => void commands.createPage()}>
        {intl.formatMessage({ id: "components.libraryNewMenu.page", defaultMessage: "Page" })}
      </NodexDropdownItem>
      <NodexDropdownItem leftSlot={<BoardIcon />} onSelect={() => void commands.createDatabase()}>
        {intl.formatMessage({
          id: "components.libraryNewMenu.database",
          defaultMessage: "Database",
        })}
      </NodexDropdownItem>
      {onImport ? (
        <>
          <NodexDropdownSeparator />
          <NodexDropdownItem
            leftSlot={<SettingsImportIcon />}
            onSelect={() => {
              importPending.current = true;
            }}
          >
            {intl.formatMessage({
              id: "components.libraryNewMenu.import",
              defaultMessage: "Import",
            })}
          </NodexDropdownItem>
        </>
      ) : null}
    </NodexDropdownMenu>
  );
}

/** Creates Library content under `parent`; each command resolves to the created target. */
export function useLibraryCreateCommands({
  parent = LIBRARY_ROOT_PARENT,
  onCreated,
}: {
  readonly parent?: LibraryWriteParent;
  readonly onCreated?: (target: LibraryRouteTarget) => void;
} = {}) {
  const intl = useIntl();
  const { mutation } = useApplyLibraryOperation();

  const createPage = async (): Promise<LibraryRouteTarget | null> => {
    return await runWithCleanup(
      async () => {
        const receipt = await mutation.mutateAsync({
          kind: "create_page",
          pageId: createUuidV7(),
          documentId: createUuidV7(),
          title: "Untitled",
          parent,
        });
        if (receipt.createdTarget?.kind !== "page") return null;
        requestPageTitleFocus(receipt.createdTarget.pageId);
        onCreated?.(receipt.createdTarget);
        return receipt.createdTarget;
      },
      {
        onError: async (error: unknown) => {
          toast.danger(
            error instanceof Error
              ? error.message
              : intl.formatMessage({
                  id: "components.libraryNewMenu.createPageFailed",
                  defaultMessage: "Could not create Page",
                }),
          );
          return null;
        },
      },
    );
  };

  const createDatabase = async () => {
    return await runWithCleanup(
      async () => {
        const receipt = await mutation.mutateAsync({
          kind: "create_database",
          databaseId: parseDatabaseId(createUuidV7()),
          dataSourceId: parseDataSourceId(createUuidV7()),
          viewId: parseDatabaseViewId(createUuidV7()),
          name: "Untitled",
          parent,
        });
        if (receipt.createdTarget?.kind === "database") onCreated?.(receipt.createdTarget);
      },
      {
        onError: async (error: unknown) => {
          toast.danger(
            error instanceof Error
              ? error.message
              : intl.formatMessage({
                  id: "components.libraryNewMenu.createDatabaseFailed",
                  defaultMessage: "Could not create Database",
                }),
          );
        },
      },
    );
  };

  return {
    isPending: mutation.isPending,
    createPage,
    createDatabase,
  };
}
