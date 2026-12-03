import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { responseVisualizationFiles } from "../../shared/response-visualizations";
import { CodexApplicationEventHub } from "./CodexApplicationEventHub";
import { CodexVisualizations } from "./CodexVisualizations";

// Completion runs even without a mounted conversation. History also captures on first read.
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const events = yield* CodexApplicationEventHub;
    const documents = yield* CodexVisualizations;
    yield* events.events.pipe(
      Stream.runForEach((event) => {
        if (event.kind !== "threadNotification" || event.value.type !== "turn-completed")
          return Effect.void;
        const { hostId, turnId, conversation, lastAgentMessage } = event.value;
        const sourceThreadId = conversation.conversationId;
        return Effect.forEach(
          responseVisualizationFiles(lastAgentMessage ?? "", sourceThreadId),
          (file) =>
            documents
              .read({ hostId, sourceThreadId, turnId, file, preserve: true })
              .pipe(
                Effect.catch(() =>
                  Effect.logDebug("Interactive reply unavailable at completion", { turnId }),
                ),
              ),
          { discard: true, concurrency: 2 },
        );
      }),
      Effect.forkScoped({ startImmediately: true }),
    );
  }),
);
