import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { claudeAgent } from "../../../shared/agents/claude";
import type { ExternalConversation } from "../../../shared/external-history";
import { errorMessage } from "@/lib/error-message";
import {
  nativeConversationImportedCopy,
  nativeConversationImportLedger,
} from "@/lib/native-conversation-import-ledger";
import {
  nativeConversationCandidate,
  nativeConversationImportSelection,
  nativeSessionSource,
  type NativeConversationCopy,
} from "@/lib/native-conversation-import-model";
import {
  importNativeConversation,
  pickNativeConversationImportDirectory,
  previewNativeConversationImport,
} from "@/lib/native-session-catalog";
import { queryKeys } from "@/lib/query-keys";

/** What stands between reading a conversation and going on with it in Nodex. */
export type ExternalConversationContinuation =
  | { readonly kind: "checking" }
  /** Claude Code has deleted the original, and a copy is made from it. */
  | { readonly kind: "gone" }
  /** The original exists, but no Claude Code profile that is on in Nodex uses its home. */
  | { readonly kind: "no_profile" }
  | { readonly kind: "folder_missing"; readonly folder: string }
  | { readonly kind: "ready" }
  | { readonly kind: "copied" }
  | { readonly kind: "copying" }
  | { readonly kind: "failed"; readonly message: string };

const ledger = nativeConversationImportLedger;

/** Continues a conversation the way Settings imports one: in a copy, leaving the original alone. */
export function useContinueExternalConversation(
  conversation: ExternalConversation,
  onCopied: (copy: NativeConversationCopy) => void,
) {
  const { id, home } = conversation;
  const removed = conversation.sourceRemovedAt !== null;
  const original = useQuery({
    queryKey: queryKeys.externalHistory.original(id, home),
    // Profiles, folders and copies change between two openings, so neither starts from the last.
    gcTime: 0,
    enabled: !removed,
    retry: false,
    queryFn: async () => {
      const observedAt = ledger.now();
      const { matches } = await previewNativeConversationImport({
        backendKind: claudeAgent.capabilities.nativeHistory,
        reference: id,
      });
      // Two homes can hold the same conversation; what is on screen was read from this one.
      const match = matches.find(({ nativeHome }) => nativeHome === home) ?? matches[0];
      return match
        ? nativeConversationCandidate(
            nativeSessionSource(match),
            match.nativeHome,
            match,
            observedAt,
          )
        : null;
    },
  });
  const [attempt, setAttempt] = useState<"idle" | "copying" | { readonly failure: string }>("idle");
  const candidate = original.data;
  const copy =
    candidate && nativeConversationImportedCopy(candidate, ledger.snapshot().get(candidate.key));

  const state: ExternalConversationContinuation =
    attempt === "copying"
      ? { kind: "copying" }
      : attempt !== "idle"
        ? { kind: "failed", message: attempt.failure }
        : original.isError
          ? { kind: "failed", message: errorMessage(original.error) }
          : removed
            ? { kind: "gone" }
            : candidate === undefined
              ? { kind: "checking" }
              : candidate === null
                ? { kind: "no_profile" }
                : copy
                  ? { kind: "copied" }
                  : candidate.cwdAvailable
                    ? { kind: "ready" }
                    : { kind: "folder_missing", folder: candidate.cwd };

  const proceed = async () => {
    if (!candidate) {
      await original.refetch();
      return;
    }
    if (copy) {
      onCopied(copy);
      return;
    }
    const cwd = candidate.cwdAvailable
      ? candidate.cwd
      : await pickNativeConversationImportDirectory();
    if (!cwd) return;
    setAttempt("copying");
    const settlement = await ledger.submit(
      candidate,
      nativeConversationImportSelection(candidate, cwd),
      importNativeConversation,
    );
    if (settlement.kind !== "imported") {
      setAttempt({ failure: settlement.message });
      return;
    }
    setAttempt("idle");
    onCopied(settlement.copy);
  };
  return { state, proceed };
}
