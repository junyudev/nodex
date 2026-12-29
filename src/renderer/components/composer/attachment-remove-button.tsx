import type { MouseEvent, PointerEvent } from "react";
import { CloseIcon } from "@/components/shared/icons";

function claimPress(event: MouseEvent | PointerEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

/** Takes an attachment out of a message, from the corner of whatever shows it. */
export function AttachmentRemoveButton({
  label,
  onRemove,
}: {
  readonly label: string;
  readonly onRemove: () => void;
}) {
  return (
    <button
      type="button"
      data-tab-preview-pin-exempt
      aria-label={label}
      className="absolute top-1 right-1 flex size-4 cursor-interaction items-center justify-center rounded-full bg-token-foreground text-token-dropdown-background shadow-sm"
      onPointerDown={claimPress}
      onClick={(event) => {
        claimPress(event);
        onRemove();
      }}
    >
      <CloseIcon className="icon-xxs" aria-hidden="true" />
    </button>
  );
}
