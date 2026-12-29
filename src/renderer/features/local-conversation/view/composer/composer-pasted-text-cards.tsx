import {
  PastedTextCard,
  type PastedTextUnsaved,
} from "@/components/conversation-media/pasted-text-card";
import { COMPOSER_PASTED_TEXT_INLINE_MAX_CHARS } from "../../../../../shared/pasted-text-attachments";
import type { ComposerPastedTextAttachment } from "./composer-draft-state";
import type { ComposerPastedTexts } from "./use-composer-pasted-texts";

/** A draft's pasted texts. A short enough one can go back between the words, at the cursor. */
export function ComposerPastedTextCards({
  pastedTexts,
  hostId,
}: {
  readonly pastedTexts: ComposerPastedTexts;
  readonly hostId: string;
}) {
  const unsaved = (item: ComposerPastedTextAttachment): PastedTextUnsaved | undefined => {
    if (item.status === "pending") return { kind: "saving" };
    if (item.status === "failed")
      return { kind: "failed", reason: item.error, onRetry: () => pastedTexts.retry(item.id) };
    return undefined;
  };
  return pastedTexts.items.map((item) => (
    <PastedTextCard
      key={item.id}
      preview={item.preview}
      characterCount={item.characterCount}
      source={item.status === "ready" ? item.attachment.file.path : null}
      hostId={hostId}
      unsaved={unsaved(item)}
      onShowInTextField={
        item.characterCount <= COMPOSER_PASTED_TEXT_INLINE_MAX_CHARS
          ? () => pastedTexts.showInTextField(item)
          : undefined
      }
      onRemove={() => pastedTexts.remove(item.id)}
    />
  ));
}
