import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { DEFAULT_CODEX_HOST_ID } from "../../../../shared/codex-host";
import {
  CodexTranscriptReadOwnerContext,
  CodexTranscriptTurnEntityContext,
} from "../normalized-transcript-hooks";

export interface ConversationVisualizationContext {
  readonly hostId: string;
  readonly threadId: string;
  readonly turnId: string | null;
  readonly turnSearchKey?: string;
  readonly turnEntityKey?: string | null;
  readonly markdownStreaming: boolean;
  readonly readChangedFilePaths: () => readonly string[];
}

export const ConversationVisualizationContext =
  createContext<ConversationVisualizationContext | null>(null);

/**
 * How many items a running Turn has so far, or null once it has ended. The count grows as the Agent
 * moves on to its next step, and the Turn outlasts each of the messages it writes on the way.
 */
export function useConversationTurnStep(entityKey: string | null | undefined): number | null {
  const owner = useContext(CodexTranscriptReadOwnerContext);
  const subscribe = useCallback(
    (listener: () => void) =>
      (entityKey ? owner?.subscribeTurn(entityKey, listener) : undefined) ?? (() => {}),
    [owner, entityKey],
  );
  return useSyncExternalStore(subscribe, () =>
    entityKey && owner?.readTurnDetails(entityKey)?.status === "inProgress"
      ? (owner.readItemSlots(entityKey)?.length ?? 0)
      : null,
  );
}

export function useConversationVisualizationContext(
  threadId: string,
  turnId: string | null,
  markdownStreaming: boolean,
  suppliedEntityKey?: string,
  suppliedTurnSearchKey?: string,
): ConversationVisualizationContext {
  const owner = useContext(CodexTranscriptReadOwnerContext);
  const contextualEntityKey = useContext(CodexTranscriptTurnEntityContext);
  const entityKey = suppliedEntityKey ?? contextualEntityKey;
  const turnSearchKey =
    suppliedTurnSearchKey ??
    turnId ??
    (entityKey ? owner?.readTurnDetails(entityKey)?.entityKey : undefined);
  const readChangedFilePaths = () =>
    owner && entityKey
      ? (owner.readItemSlots(entityKey)?.entries ?? []).flatMap(({ itemId }) => {
          const item = owner.readItem(entityKey, itemId);
          return item?.type === "fileChange"
            ? item.changes.map((change) =>
                change.kind.type === "update"
                  ? (change.kind.move_path ?? change.path)
                  : change.path,
              )
            : [];
        })
      : [];
  return {
    hostId: owner?.key.hostId ?? DEFAULT_CODEX_HOST_ID,
    threadId,
    turnId,
    ...(turnSearchKey === undefined ? {} : { turnSearchKey }),
    turnEntityKey: entityKey,
    markdownStreaming,
    readChangedFilePaths,
  };
}
