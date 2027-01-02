import { useFileReferenceRouter } from "@/lib/file-reference-router";
import { toastFailure } from "@/lib/failure-toast";
import { useIntl } from "@/lib/i18n";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { openModal } from "@/lib/modal-registry";
import { useGuestNodexReferenceOpener } from "@/lib/nodex-reference-router";
import { encodeUtf8Base64 } from "@/lib/page-markdown-file";
import { saveWorkspaceFileData } from "@/lib/workspace-file-operations";
import { readReplyHtmlPage } from "@/lib/codex-visualizations";
import type { InlineVisualizationActions } from "@/lib/inline-visualization/inline-visualization-frame-owner";
import { sanitizeNativeSaveFileName } from "../../../../shared/native-file-save";
import type { CodexVisualizationReadInput } from "../../../../shared/types";
import { SaveReplyHtmlDialog } from "./save-reply-html-dialog";

/** Takes a view out of its reply as a page that stands on its own. */
export function useReplyHtmlActions(
  input: CodexVisualizationReadInput,
  title: string,
): InlineVisualizationActions & {
  /** Opens the file as it is, for when it cannot be shown in place. */
  readonly openFile: (path: string) => void;
} {
  const intl = useIntl();
  const router = useFileReferenceRouter();
  const app = useScopeHandle(appScope);
  const openPage = useGuestNodexReferenceOpener();
  const fileName = sanitizeNativeSaveFileName(`${title}.html`);
  const readPage = () => readReplyHtmlPage({ ...input, title });
  const openFailed = (error?: unknown) =>
    toastFailure(
      intl.formatMessage({
        id: "conversation.replyHtmlActions.openFailed",
        defaultMessage: "Couldn’t open this view",
      }),
      error,
      { id: "reply-html-open-failed" },
    );
  const open = async (path: string, hostId: string) => {
    if (!(await router.open({ path }, { hostId, title, sidePanel: true }))) openFailed();
  };
  return {
    openFile: (path) => void open(path, input.hostId).catch(openFailed),
    openBeside: () => void readPage().then((page) => open(page.path, page.hostId), openFailed),
    saveCopy: () =>
      void readPage()
        .then((page) =>
          saveWorkspaceFileData({ fileName, contentsBase64: encodeUtf8Base64(page.contents) }),
        )
        .catch((error: unknown) =>
          toastFailure(
            intl.formatMessage({
              id: "conversation.replyHtmlActions.saveFailed",
              defaultMessage: "Couldn’t save a copy",
            }),
            error,
          ),
        ),
    saveToPage: () =>
      openModal(app, SaveReplyHtmlDialog, {
        viewTitle: title,
        fileName,
        readContents: () => readPage().then(({ contents }) => contents),
        ...(openPage ? { openPage } : {}),
      }),
  };
}
