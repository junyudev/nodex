import { errorMessage } from "../../lib/error-message";

export type LocalConversationAttachmentState =
  | { readonly status: "idle" }
  | { readonly status: "attaching" }
  | {
      readonly status: "attached";
      /** It shows what this window has stored of it, which may lack its newest messages. */
      readonly isCatchingUp?: true;
    }
  | {
      readonly status: "failed";
      readonly message: string;
    };

export const IDLE_LOCAL_CONVERSATION_ATTACHMENT_STATE: LocalConversationAttachmentState = {
  status: "idle",
};

function collectErrorMessages(error: unknown): string[] {
  const messages = new Set<string>();
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    const message = errorMessage(current, "");
    if (message) messages.add(message);
    if (!current || typeof current !== "object" || !("cause" in current)) break;
    current = current.cause;
  }
  return [...messages];
}

/** Converts transport failures into a stable, renderer-owned presentation contract. */
export function makeLocalConversationAttachmentFailure(
  error: unknown,
): Extract<LocalConversationAttachmentState, { readonly status: "failed" }> {
  const detail = collectErrorMessages(error).join(" · ");
  return {
    status: "failed",
    message: detail || "The thread could not be restored.",
  };
}

export function areLocalConversationAttachmentStatesEqual(
  left: LocalConversationAttachmentState,
  right: LocalConversationAttachmentState,
): boolean {
  if (left.status === "attached" && right.status === "attached")
    return left.isCatchingUp === right.isCatchingUp;
  if (left.status === "failed" && right.status === "failed") return left.message === right.message;
  return left.status === right.status;
}

export function isLocalConversationWriterConflict(
  state: LocalConversationAttachmentState,
): boolean {
  if (state.status !== "failed") return false;
  const message = state.message.toLowerCase();
  return (
    message.includes("already has an active writer") ||
    message.includes("already has a live local writer")
  );
}
