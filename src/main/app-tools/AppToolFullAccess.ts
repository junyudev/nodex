import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { NodexAgentTurnContext } from "../../shared/nodex-agent-authority";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";

/**
 * Whether the person gave this exact execution Full access. A delegated task answers for its own
 * mode, which can be narrower than its chat's. An execution Nodex cannot inspect has not shown
 * that it may run code outside a sandbox, so it does not count.
 */
export const make = Effect.gen(function* () {
  const runtime = yield* Effect.serviceOption(AgentRuntimeApplication);
  return Effect.fn("AppToolFullAccess.read")(function* (authority: NodexAgentTurnContext | null) {
    if (!authority?.runtime || Option.isNone(runtime)) return false;
    const inspected = yield* runtime.value
      .inspect({ sessionId: authority.runtime.sessionId, threadId: authority.threadId })
      .pipe(Effect.catch(() => Effect.succeed(null)));
    return inspected?.thread.runtimeMode === "full-access";
  });
});
