import { FormattedMessage, useIntl } from "@/lib/i18n";
import type { InboxItem } from "../../../shared/inbox";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";

export interface InboxDeleteRequest {
  readonly items: readonly InboxItem[];
  /** The message itself, so the user sees exactly what will be erased. */
  readonly preview: string | null;
}

/**
 * Deleting erases, so it is confirmed once and says plainly what cannot be recalled: text
 * that already reached a suggestion runtime or a chat.
 */
export function InboxDeleteDialog({
  request,
  onCancel,
  onConfirm,
}: {
  readonly request: InboxDeleteRequest;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const intl = useIntl();
  const count = request.items.length;
  return (
    <NodexDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <NodexDialogContent size="narrow" showCloseButton={false}>
        <NodexDialogFrame data-testid="inbox-delete-dialog">
          <NodexDialogHeader>
            <NodexDialogTitle>
              {count > 1
                ? intl.formatMessage(
                    {
                      id: "inbox.inboxDeleteDialog.deleteValueMessages",
                      defaultMessage: "Delete {value1} messages?",
                    },
                    { value1: count },
                  )
                : intl.formatMessage({
                    id: "inbox.inboxDeleteDialog.deleteThisMessage",
                    defaultMessage: "Delete this message?",
                  })}
            </NodexDialogTitle>
          </NodexDialogHeader>
          <NodexDialogBody className="flex flex-col gap-3">
            {request.preview ? (
              <p className="line-clamp-3 border-l-2 border-token-border pl-3 text-sm leading-relaxed whitespace-pre-wrap text-token-foreground/85">
                {request.preview}
              </p>
            ) : null}
            <NodexDialogDescription>
              {intl.formatMessage(
                {
                  id: "inbox.inboxDeleteDialog.deleteDescription",
                  defaultMessage:
                    "Nodex erases {multiple, select, yes {them with their} other {it with its}} Page, history, and suggestions. This can’t be undone.",
                },
                { multiple: count > 1 ? "yes" : "no" },
              )}
            </NodexDialogDescription>
            <p className="text-sm leading-normal text-token-description-foreground">
              <FormattedMessage
                id="inbox.inboxDeleteDialog.textAlreadySentToA"
                defaultMessage="Text already sent to a suggestion agent or a chat can’t be recalled. If it held a secret, rotate it."
              />
            </p>
          </NodexDialogBody>
          <NodexDialogFooter>
            <NodexDialogAction onClick={onCancel}>
              <FormattedMessage id="inbox.inboxDeleteDialog.cancel" defaultMessage="Cancel" />
            </NodexDialogAction>
            <NodexDialogAction tone="danger" onClick={onConfirm}>
              <FormattedMessage id="inbox.inboxDeleteDialog.delete" defaultMessage="Delete" />
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}
