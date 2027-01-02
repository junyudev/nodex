import { LibraryFilesDialog } from "@/components/library/library-files-dialog";
import type { ToastAction } from "@/components/ui/toast";
import { getIntl } from "@/lib/i18n";
import type { ScopeHandle } from "@/lib/maitai";
import { openModal } from "@/lib/modal-registry";
import { libraryContentRoute } from "../../../shared/content-routing-context";

/** Says where the files went that the person kept from a deleted chat, and takes them there. */
export function keptFilesNotice(
  appHandle: ScopeHandle,
  count: number,
): { readonly description: string; readonly action: ToastAction } {
  const intl = getIntl();
  return {
    description: intl.formatMessage(
      {
        id: "workbench.keptFilesNotice.kept",
        defaultMessage: "{count, plural, one {# file is} other {# files are}} now in the Library",
      },
      { count },
    ),
    action: {
      label: intl.formatMessage({
        id: "workbench.keptFilesNotice.view",
        defaultMessage: "View",
      }),
      onClick: () => {
        openModal(appHandle, LibraryFilesDialog, { routingContext: libraryContentRoute });
      },
    },
  };
}
