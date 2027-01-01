import { useRef } from "react";
import type {
  MessageDraftImage,
  MessageImageAccess,
} from "@/components/message/message-images-input";
import { toast } from "@/components/ui/toast";
import {
  createInboxCapture,
  EMPTY_INBOX_CAPTURE_STATE,
} from "@/features/inbox/inbox-capture-state";
import { useInboxImageAccess } from "@/features/inbox/use-inbox-image-access";
import { useSendInboxMessage } from "@/features/inbox/use-send-inbox-message";
import { readManagedImageDataUrl } from "@/lib/assets";
import { dataUrlToBlob, materializeImageSourceAsDataUrl } from "@/lib/content-image";
import { isHostedChat } from "@/lib/hosted-chat";
import { useIntl } from "@/lib/i18n";
import type { InboxSendInput } from "../../../../../shared/inbox";
import { buildPageDeepLink } from "../../../../../shared/nodex-deeplink";
import type { PageReference } from "../../../../../shared/page-reference";
import type { ThreadFooterModel } from "../../thread-stage-types";
import type { ComposerPastedTextAttachment } from "./composer-draft-state";
import {
  isManagedComposerImageSource,
  type ComposerImageAttachment,
} from "./image-attachments/composer-image-attachment-model";
import { readPastedText } from "./use-composer-pasted-texts";

async function importImages(
  attachments: readonly ComposerImageAttachment[],
  access: MessageImageAccess,
) {
  const images: MessageDraftImage[] = [];
  try {
    for (const image of attachments) {
      const source = image.materialization;
      if (source && "fileId" in source) {
        images.push({ fileId: source.fileId, name: image.filename });
        continue;
      }
      const src = image.src.startsWith("data:image/")
        ? image.src
        : (source?.managedSource ?? image.src);
      if (!src.startsWith("data:image/") && !isManagedComposerImageSource(src))
        throw new Error("Image data unavailable");
      const blob = dataUrlToBlob(
        await materializeImageSourceAsDataUrl(src, { readManagedAsset: readManagedImageDataUrl }),
      );
      images.push(
        await access.importImage(
          new File([blob], image.filename, { type: blob.type }),
          image.origin === "paste",
        ),
      );
    }
    return images;
  } catch (error) {
    await Promise.allSettled(
      images.flatMap(({ fileId, importedRevision }) =>
        importedRevision === undefined ? [] : [access.discardImport(fileId, importedRevision)],
      ),
    );
    throw error;
  }
}

function pageLinks({ pageId, selectedBlockIds }: PageReference) {
  const blocks = selectedBlockIds.length ? selectedBlockIds : [undefined];
  return blocks.map((blockId) => `<${buildPageDeepLink({ pageId, blockId })}>`);
}

/** Keep the chat draft until Core acknowledges it. An uncertain retry must name the same Page. */
export function useNewChatInbox(model: ThreadFooterModel) {
  const intl = useIntl();
  const send = useSendInboxMessage();
  const projectId = model.newThreadTarget?.projectId;
  const scope = projectId
    ? ({ kind: "project", projectId } as const)
    : ({ kind: "library" } as const);
  const access = useInboxImageAccess(scope);
  const retry = useRef<{ key: string; intent: InboxSendInput } | null>(null);

  async function save(input: {
    text: string;
    images: readonly ComposerImageAttachment[];
    pasted: readonly ComposerPastedTextAttachment[];
    references: readonly PageReference[];
    onOpen: (pageId: string) => void;
  }) {
    if (!access || !model.newChatHome || !model.newThreadTarget) return false;
    await model.newThreadProjectSelector?.landed?.();
    const pasted = await Promise.all(
      input.pasted.map((item) => readPastedText(item, model.hostId)),
    );
    const text = [input.text, ...pasted, ...input.references.flatMap(pageLinks)]
      .filter(Boolean)
      .join("\n\n");
    const selected = model.provider?.modelCatalog?.selected;
    const agent =
      !isHostedChat() && selected?.model
        ? {
            instanceId: selected.binding.instanceId,
            model: selected.model,
            effort: model.selectedReasoningEffort ?? null,
          }
        : null;
    const { storeEpoch } = access.readAuthority;
    const key = JSON.stringify([
      storeEpoch,
      model.newThreadTarget.sessionId,
      scope,
      text,
      input.images.map((image) => image.id),
      agent,
    ]);
    if (retry.current?.key !== key) {
      const images = await importImages(input.images, access);
      const { intent } = createInboxCapture(
        { ...EMPTY_INBOX_CAPTURE_STATE, draft: { title: "", text, images, agent } },
        scope,
        storeEpoch,
      );
      retry.current = { key, intent: { ...intent, requireConfirmation: true } };
    }
    const result = await send(retry.current.intent);
    retry.current = null;
    if (result.state === "deleted") {
      toast.info(
        intl.formatMessage({
          id: "conversation.newChatInbox.deleted",
          defaultMessage: "The saved message was deleted. Your draft is still here.",
        }),
      );
      return false;
    }
    toast.success(
      intl.formatMessage({
        id: "conversation.newChatInbox.saved",
        defaultMessage: "Saved to Inbox",
      }),
      {
        id: "new-chat-inbox",
        action: {
          label: intl.formatMessage({
            id: "inbox.inboxQuickCapture.open",
            defaultMessage: "Open",
          }),
          onClick: () => input.onOpen(result.pageId),
        },
      },
    );
    return true;
  }

  return { ready: Boolean(access && model.newChatHome && model.newThreadTarget), save };
}
