import * as Effect from "effect/Effect";
import type { AgentRuntimeForkResult } from "../../shared/agent-runtime-api";
import type { AppToolCallingSession } from "./AppToolCallingSession";
import { make as makeWindowSelection, observeSessionScene } from "./SessionPresentationWindow";
import { WorkbenchAgentBridge, WorkbenchAgentBridgeError } from "./WorkbenchAgentBridge";

export type ForkScenePresentation = NonNullable<Effect.Success<typeof make>>;

/** Presentation follows the committed fork. Only the chosen renderer can inherit its source Scene. */
export const make = Effect.gen(function* () {
  const available = yield* Effect.serviceOption(WorkbenchAgentBridge);
  if (available._tag === "None") return undefined;
  const bridge = available.value;
  const selectWindow = yield* makeWindowSelection(bridge);
  return Effect.fn("ForkScenePresentation.present")(
    function* (
      { sourceSessionId, sessionId, relocation }: AgentRuntimeForkResult,
      operationId: string,
      caller: Pick<AppToolCallingSession, "threadId" | "runId">,
    ) {
      const { window } = yield* selectWindow(sourceSessionId, caller, { allowFallback: true });
      if (!window) return yield* Effect.logDebug("No window for fork presentation");
      const send = Effect.gen(function* () {
        const { sceneOwner, presentationRevision } = yield* observeSessionScene(
          bridge,
          window,
          sessionId,
        );
        const { receipt } = yield* bridge.request(window, {
          kind: "command",
          envelope: {
            operationId: `${operationId}:fork-scene`,
            sceneOwner,
            expectedPresentationRevision: presentationRevision,
            command: { kind: "inherit_fork_scene", sourceSessionId, relocation },
          },
        });
        if (!receipt.error) return;
        if (receipt.error === "stale_presentation" && !receipt.applied)
          return yield* new WorkbenchAgentBridgeError({ reason: receipt.error });
        yield* Effect.logDebug("Could not inherit the fork's Scene", receipt.error);
      });
      yield* send.pipe(
        Effect.retry({
          times: 1,
          while: (error) => error.reason === "stale_presentation",
        }),
      );
    },
    Effect.catchCause((cause) => Effect.logDebug("Could not inherit the fork's Scene", cause)),
  );
});
