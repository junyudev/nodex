import { useQueryClient } from "@tanstack/react-query";
import { AttachmentRemoveButton } from "@/components/composer/attachment-remove-button";
import { ActivitySpinnerIcon, ReadFilesIcon } from "@/components/shared/icons";
import {
  NodexDialog,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexOverflowTooltip, NodexTooltip } from "@/components/ui/tooltip";
import { readPastedTextAttachment } from "@/lib/api";
import { resolveMessageFile, useContentImageScope } from "@/lib/content-image";
import { toastFailure } from "@/lib/failure-toast";
import { useFileReferenceRouter } from "@/lib/file-reference-router";
import { isHostedChat } from "@/lib/hosted-chat";
import { useIntl } from "@/lib/i18n";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { openModal, type ModalCloseProps } from "@/lib/modal-registry";
import { cn } from "@/lib/utils";
import {
  decodeTextDataUrl,
  pastedTextFile,
  type PastedTextInfo,
} from "../../../shared/pasted-text-attachments";

const ACTION_CLASS =
  "pointer-events-auto cursor-interaction rounded-sm underline underline-offset-2 hover:text-token-foreground focus-visible:ring-1 focus-visible:ring-token-focus-border focus-visible:outline-none";

/** Why pasted text has no file to open: it is on its way to one, or could not get one. */
export type PastedTextUnsaved =
  | { readonly kind: "saving" }
  | { readonly kind: "failed"; readonly reason: string; readonly onRetry: () => void };

/**
 * Pasted text that travels as a file beside the words of its message: the same card in a draft, a
 * sent message and one being rewritten. It opens the text, and a draft's can be read back into the
 * message or taken out.
 */
export function PastedTextCard({
  preview,
  characterCount,
  source,
  hostId,
  unsaved,
  onShowInTextField,
  onRemove,
}: PastedTextInfo & {
  /** The text's file, or its message's stored copy of it. */
  readonly source: string | null;
  /** The computer a draft's file is on; a sent message knows its own. */
  readonly hostId?: string;
  readonly unsaved?: PastedTextUnsaved;
  readonly onShowInTextField?: () => void;
  readonly onRemove?: () => void;
}) {
  const intl = useIntl();
  const open = useOpenPastedText(preview, hostId);
  const card = (
    <div
      data-pasted-text-card="true"
      className="composer-attachment-surface group/pasted-text relative inline-flex h-[54px] w-fit max-w-64 shrink-0 items-center gap-2.5 rounded-2xl py-1.5 pr-6 pl-1.5 ring-[0.5px] ring-token-border ring-inset select-none has-[>[data-card-open]:hover]:bg-token-foreground/5"
    >
      {source ? (
        <button
          type="button"
          data-card-open="true"
          aria-label={intl.formatMessage(
            {
              id: "components.pastedTextCard.open",
              defaultMessage: "Open pasted text: {preview}",
            },
            { preview },
          )}
          className="absolute inset-0 cursor-interaction rounded-[inherit] focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:outline-none focus-visible:ring-inset"
          onClick={() => open(source)}
        />
      ) : null}
      <span className="pointer-events-none flex size-10 shrink-0 items-center justify-center rounded-lg bg-token-foreground/5 text-token-text-secondary">
        {unsaved?.kind === "saving" ? (
          <ActivitySpinnerIcon className="icon-xs" aria-hidden="true" />
        ) : (
          <ReadFilesIcon className="size-5" />
        )}
      </span>
      <span className="pointer-events-none relative flex min-w-0 flex-col">
        <span
          data-tooltip-overflow-target
          className="truncate text-size-chat leading-5 font-medium text-token-foreground"
        >
          {preview}
        </span>
        <span className="text-xs leading-4 text-token-text-secondary">
          {unsaved?.kind === "failed" ? (
            <span className="flex gap-1.5">
              <span role="alert" className="text-danger">
                {intl.formatMessage({
                  id: "components.pastedTextCard.failed",
                  defaultMessage: "Not saved",
                })}
              </span>
              <button type="button" className={ACTION_CLASS} onClick={unsaved.onRetry}>
                {intl.formatMessage({
                  id: "components.pastedTextCard.retry",
                  defaultMessage: "Try again",
                })}
              </button>
            </span>
          ) : unsaved ? (
            // Saving is usually over before it is worth a word.
            <span
              role="status"
              className="block opacity-100 transition-opacity delay-300 starting:opacity-0"
            >
              {intl.formatMessage({
                id: "components.pastedTextCard.saving",
                defaultMessage: "Adding pasted text…",
              })}
            </span>
          ) : (
            // How long it is gives way, in place, to what can be done with it.
            <span className="group/size grid justify-items-start *:col-start-1 *:row-start-1">
              <span
                className={cn(
                  "tabular-nums",
                  onShowInTextField &&
                    "group-hover/pasted-text:opacity-0 group-has-focus-visible/size:opacity-0",
                )}
              >
                {intl.formatMessage(
                  {
                    id: "components.pastedTextCard.characterCount",
                    defaultMessage: "{count, plural, one {# character} other {# characters}}",
                  },
                  { count: characterCount },
                )}
              </span>
              {onShowInTextField ? (
                <button
                  type="button"
                  className={cn(
                    ACTION_CLASS,
                    "opacity-0 group-hover/pasted-text:opacity-100 focus-visible:opacity-100",
                  )}
                  onClick={onShowInTextField}
                >
                  {intl.formatMessage({
                    id: "components.pastedTextCard.showInTextField",
                    defaultMessage: "Show in text field",
                  })}
                </button>
              ) : null}
            </span>
          )}
        </span>
      </span>
      {onRemove ? (
        <AttachmentRemoveButton
          label={intl.formatMessage(
            {
              id: "components.pastedTextCard.remove",
              defaultMessage: "Remove pasted text: {preview}",
            },
            { preview },
          )}
          onRemove={onRemove}
        />
      ) : null}
    </div>
  );
  return unsaved?.kind === "failed" ? (
    <NodexTooltip side="top" tooltipContent={unsaved.reason}>
      {card}
    </NodexTooltip>
  ) : (
    <NodexOverflowTooltip side="top" content={preview}>
      {card}
    </NodexOverflowTooltip>
  );
}

/** Opens pasted text as the file it is, or on its own where this window cannot open its files. */
function useOpenPastedText(title: string, hostId: string | undefined) {
  const intl = useIntl();
  const scope = useContentImageScope();
  const queryClient = useQueryClient();
  const router = useFileReferenceRouter();
  const app = useScopeHandle(appScope);
  const open = async (source: string): Promise<boolean> => {
    const file = await resolveMessageFile(queryClient, source, scope, "text");
    if (isHostedChat()) {
      const text = file.startsWith("data:")
        ? decodeTextDataUrl(file)
        : await readPastedTextAttachment({ file: pastedTextFile(file) });
      openModal(app, PastedTextDialog, { title, text });
      return true;
    }
    return await router.open(
      { path: file },
      { title, hostId: hostId ?? scope.hostId, sidePanel: true, isCurrent: scope.isCurrent },
    );
  };
  const fail = (error?: unknown) =>
    toastFailure(
      intl.formatMessage({
        id: "components.pastedTextCard.openFailed",
        defaultMessage: "Couldn’t open the pasted text",
      }),
      error,
      { id: "pasted-text-open-failed" },
    );
  return (source: string) =>
    void open(source).then((opened) => {
      if (!opened && scope.isCurrent()) fail();
    }, fail);
}

function PastedTextDialog({
  title,
  text,
  onClose,
}: ModalCloseProps & { readonly title: string; readonly text: string }) {
  return (
    <NodexDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <NodexDialogContent size="wide">
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle className="truncate pr-6">{title}</NodexDialogTitle>
          </NodexDialogHeader>
          <NodexDialogBody>
            <pre className="max-h-[60vh] overflow-auto text-sm break-words whitespace-pre-wrap select-text">
              {text}
            </pre>
          </NodexDialogBody>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}
