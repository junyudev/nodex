import type { SDKPromptSuggestionMessage } from "@anthropic-ai/claude-agent-sdk";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { NativeComposerPrediction } from "../../../../src/shared/composer-prediction.ts";

type State =
  | { readonly kind: "running"; readonly runId: string }
  | {
      readonly kind: "waiting";
      readonly runId: string;
      readonly model: string;
      readonly sessionId: string;
    }
  | { readonly kind: "ready"; readonly prediction: NativeComposerPrediction };

/** A suggestion names the native session but not the Run. Only the interval
 * between a successful result and the next input has an unambiguous owner. */
export function makeClaudePredictions(
  initial: boolean,
  changed: (threadId: string) => Effect.Effect<void>,
) {
  let enabled = initial;
  const slots = new Map<string, ReturnType<typeof open>>();
  function open(threadId: string) {
    let state: State | null = null;
    const slot = {
      clear() {
        state = null;
      },
      start(runId: string) {
        state = enabled ? { kind: "running", runId } : null;
      },
      completed(result: { runId: string; model: string; sessionId: string }) {
        if (state?.kind !== "running" || state.runId !== result.runId) return;
        state = { kind: "waiting", ...result };
      },
      read: (runId: string) =>
        state?.kind === "ready" && state.prediction.sourceTurnId === runId
          ? state.prediction
          : null,
      receive(message: SDKPromptSuggestionMessage): Effect.Effect<void> {
        if (
          slots.get(threadId) !== slot ||
          state?.kind !== "waiting" ||
          state.sessionId !== message.session_id
        )
          return Effect.void;
        const text = message.suggestion.trim();
        if (!text) return Effect.void;
        state = {
          kind: "ready",
          prediction: {
            id: message.uuid,
            sourceTurnId: state.runId,
            model: state.model,
            text,
            generationTrigger: "live",
          },
        };
        return changed(threadId);
      },
      close(): Effect.Effect<void> {
        if (slots.get(threadId) !== slot) return Effect.void;
        slots.delete(threadId);
        return state?.kind === "ready" ? changed(threadId) : Effect.void;
      },
    };
    slots.set(threadId, slot);
    return slot;
  }
  const clear = (threadId?: string) => {
    if (threadId) return slots.get(threadId)?.clear();
    for (const slot of slots.values()) slot.clear();
  };
  return {
    open,
    clear,
    get enabled() {
      return enabled;
    },
    read: (threadId: string, runId: string) => slots.get(threadId)?.read(runId) ?? null,
    configure(next: boolean) {
      if (enabled === next) return;
      enabled = next;
      clear();
    },
  };
}
export class ClaudePredictions extends Context.Service<
  ClaudePredictions,
  ReturnType<typeof makeClaudePredictions>
>()("nodex/ClaudePredictions") {}
