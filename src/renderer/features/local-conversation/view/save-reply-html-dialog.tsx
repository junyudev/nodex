import { useState } from "react";
import { PagePicker } from "@/components/library/page-picker";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import {
  NodexDialog,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl } from "@/lib/i18n";
import { importPreparedPageEntries } from "@/lib/library-file-commands";
import { prepareBrowserFiles, readPageFileInventoryPage } from "@/lib/library-file-resources";
import type { ModalCloseProps } from "@/lib/modal-registry";
import type { OpenGuestNodexReference } from "@/lib/nodex-reference-router";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { presentSpaceTopLevel } from "@/lib/resource-location-presentation";
import { useApplyLibraryOperation, useLibraryMetadata } from "@/lib/use-library-navigation";
import { libraryContentRoute } from "../../../../shared/content-routing-context";
import { createUuidV7 } from "../../../../shared/uuid-v7";

/** Keeps a reply's view with a Page, as a file that opens there without the chat. */
export function SaveReplyHtmlDialog({
  viewTitle,
  fileName,
  readContents,
  openPage,
  onClose,
}: ModalCloseProps & {
  readonly viewTitle: string;
  readonly fileName: string;
  readonly readContents: () => Promise<string>;
  readonly openPage?: OpenGuestNodexReference;
}) {
  const intl = useIntl();
  const library = useLibraryMetadata().data;
  const { mutation } = useApplyLibraryOperation();
  const [saving, setSaving] = useState(false);
  const title = intl.formatMessage({
    id: "conversation.saveReplyHtml.title",
    defaultMessage: "Save to Page",
  });
  const createPage = async (pageTitle: string) => {
    const pageId = createUuidV7();
    await mutation.mutateAsync({
      kind: "create_page",
      pageId,
      documentId: createUuidV7(),
      title: pageTitle,
      parent: { kind: "library" },
    });
    return { pageId, title: pageTitle };
  };
  const save = (
    choose: () =>
      | { readonly pageId: string; readonly title: string }
      | ReturnType<typeof createPage>,
  ) => {
    if (!library || saving) return;
    setSaving(true);
    return runWithCleanup(
      async () => {
        const operationId = createUuidV7();
        // A new Page is made only for a file that is ready to go into it.
        const prepared = await prepareBrowserFiles(libraryContentRoute, operationId, [
          new File([await readContents()], fileName, { type: "text/html" }),
        ]);
        const page = await choose();
        const inventory = await readPageFileInventoryPage(libraryContentRoute, page.pageId, {
          limit: 1,
        });
        await importPreparedPageEntries(
          {
            contentRoutingContext: libraryContentRoute,
            storeEpoch: library.storeEpoch,
          },
          page.pageId,
          inventory.revision,
          operationId,
          prepared,
        );
        onClose();
        toast.success(
          page.title.trim()
            ? intl.formatMessage(
                {
                  id: "conversation.saveReplyHtml.saved",
                  defaultMessage: "Saved to {page}",
                },
                { page: page.title.trim() },
              )
            : intl.formatMessage({
                id: "conversation.saveReplyHtml.savedUntitled",
                defaultMessage: "Saved to the Page",
              }),
          openPage
            ? {
                action: {
                  label: intl.formatMessage({
                    id: "conversation.saveReplyHtml.openPage",
                    defaultMessage: "Open Page",
                  }),
                  onClick: () => void openPage({ kind: "page", pageId: page.pageId }),
                },
              }
            : undefined,
        );
      },
      {
        onError: (error: unknown) =>
          toastFailure(
            intl.formatMessage({
              id: "conversation.saveReplyHtml.failed",
              defaultMessage: "Couldn’t save to the Page",
            }),
            error,
          ),
        cleanup: () => setSaving(false),
      },
    );
  };
  return (
    <NodexDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <NodexDialogContent size="compact">
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle className="flex items-center gap-2">
              {title}
              {saving ? <ActivitySpinnerIcon className="icon-xs" /> : null}
            </NodexDialogTitle>
          </NodexDialogHeader>
          <NodexDialogBody>
            <div inert={saving || !library} className="-mx-2">
              <PagePicker
                ariaLabel={title}
                className="w-full max-w-none"
                creation={{
                  title: viewTitle,
                  location: presentSpaceTopLevel(intl),
                  onSelect: (pageTitle) => void save(() => createPage(pageTitle)),
                }}
                onSelect={(page) => void save(() => page)}
              />
            </div>
          </NodexDialogBody>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}
