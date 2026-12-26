import type { ReactNode } from "react";
import { RenderBoundary, RenderFailureNotice } from "@/components/ui/render-boundary";
import { FormattedMessage } from "@/lib/i18n";

/**
 * Keeps a failure inside a transcript to the part that failed. Work under way changes the
 * transcript many times a second, so the part gets one fresh attempt when its Turn settles rather
 * than one per change.
 */
export function ThreadRenderBoundary({
  children,
  partKey,
  streaming,
}: {
  readonly children: ReactNode;
  /** The message, tool call, card or Turn shown. One place can show another later. */
  readonly partKey: string;
  readonly streaming: boolean;
}) {
  return (
    <RenderBoundary
      resetKey={`${streaming}:${partKey}`}
      renderFailure={({ retry }) => (
        <RenderFailureNotice className="text-size-chat-sm" onRetry={retry}>
          <FormattedMessage
            id="conversation.threadRenderBoundary.failed"
            defaultMessage="This part of the chat couldn’t be shown"
          />
        </RenderFailureNotice>
      )}
    >
      {children}
    </RenderBoundary>
  );
}
