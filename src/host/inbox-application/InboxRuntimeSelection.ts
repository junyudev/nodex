import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type { AgentRuntimeLaunch } from "../../shared/agent-runtime-api";
import { resolveInboxModel as resolveFromCatalog, type InboxAgentChoice } from "../../shared/inbox";
import { inboxAgentChoiceOf } from "../../shared/inbox-assignment";
import { agentRuntimeWorkSelection } from "../../shared/agent-runtime-provider";
import type { AgentSelection } from "../../shared/work-graph";
import type { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { InboxRuntimeError } from "./InboxRuntimeError";

/** Explicit Inbox work waits for the configured Runtime's bounded model metadata. */
export const resolveInboxModel = Effect.fn("InboxRuntimeSelection.resolve")(function* (
  runtime: Pick<AgentRuntimeApplication["Service"], "catalog">,
  choice: InboxAgentChoice,
  purpose: "chat" | "suggestion" = "chat",
): Effect.fn.Return<AgentRuntimeLaunch["modelSelection"], InboxRuntimeError> {
  if (!choice.instanceId)
    return yield* new InboxRuntimeError({ message: "The Agent is not configured" });
  const readCatalog = (...args: Parameters<typeof runtime.catalog>) =>
    runtime
      .catalog(...args)
      .pipe(
        Effect.mapError(
          (error) =>
            new InboxRuntimeError({ message: error.message, retryable: error.retryable !== false }),
        ),
      );
  const read = Effect.gen(function* () {
    const resolution = resolveFromCatalog(yield* readCatalog(), choice, purpose);
    if (resolution.kind === "unavailable")
      return yield* new InboxRuntimeError({ message: resolution.message });
    return resolution.kind === "ready" ? resolution.selection : null;
  });
  const cached = yield* read;
  if (cached) return cached;
  yield* readCatalog({ refresh: true });
  const selection = yield* read.pipe(
    Effect.repeat({
      times: 75,
      schedule: Schedule.spaced("200 millis"),
      until: (value) => value !== null,
    }),
  );
  if (!selection)
    return yield* new InboxRuntimeError({
      message: "The Agent model catalog did not become ready",
      retryable: true,
    });
  return selection;
});

/** Assignments keep their exact model and any named effort as the catalog changes. */
export const resolveAssignedInboxModel = Effect.fn("InboxRuntimeSelection.resolveAssigned")(
  function* (
    runtime: Pick<AgentRuntimeApplication["Service"], "catalog">,
    assigned: AgentSelection,
  ): Effect.fn.Return<AgentRuntimeLaunch["modelSelection"], InboxRuntimeError> {
    const selection = yield* resolveInboxModel(runtime, inboxAgentChoiceOf(assigned));
    const resolved = agentRuntimeWorkSelection(selection);
    if (resolved.instanceId !== assigned.instanceId || resolved.model !== assigned.model)
      return yield* new InboxRuntimeError({
        message: "The assigned Agent or model is unavailable",
      });
    if (assigned.effort !== null && resolved.effort !== assigned.effort)
      return yield* new InboxRuntimeError({ message: "The assigned model effort is unavailable" });
    return selection;
  },
);
