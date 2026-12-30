import { readableIpcError } from "../../lib/ipc-error-message";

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

function readErrorField(value: unknown, field: "message" | "cause"): unknown {
  if (!value || typeof value !== "object") return undefined;
  return Reflect.get(value, field);
}

function collectErrorMessages(error: unknown): string[] {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    const message = current instanceof Error ? current.message : readErrorField(current, "message");
    // A rejected IPC call names its channel first; only the reason that follows is readable.
    const readable = typeof message === "string" ? readableIpcError(message) : "";
    if (readable) messages.push(readable);
    current = current instanceof Error ? current.cause : readErrorField(current, "cause");
  }
  if (messages.length === 0 && !(error instanceof Error)) {
    const fallback = String(error).trim();
    if (fallback && fallback !== "[object Object]") messages.push(fallback);
  }
  return [...new Set(messages)];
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
