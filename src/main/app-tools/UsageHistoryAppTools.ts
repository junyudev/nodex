import * as Effect from "effect/Effect";
import { usageHistorySchema } from "../../shared/nodex-app-tools/usage-history-schema";
import { UsageHistory } from "../usage-history/UsageHistory";
import type { AppToolInvocation } from "./AppToolInvocationInbox";
import { parseAppToolArguments, toolFailure, toolSuccess } from "./app-tool-result";
import { summarizeUsageHistory, usageHistoryInRange } from "./usage-history-projection";

/** Shared by the Agent and Mod entry points. The caller's authority is checked at ingress. */
export const make = Effect.gen(function* () {
  const usageHistory = yield* UsageHistory;
  return Effect.fn("UsageHistoryAppTools.execute")(function* (arguments_: Record<string, unknown>) {
    const parsed = parseAppToolArguments(usageHistorySchema, arguments_);
    if (!parsed.success) return parsed.result;
    const {
      timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      origin,
      since,
      until,
    } = parsed.data;
    return yield* usageHistory.read({ timeZone, origin }).pipe(
      Effect.map((snapshot) => {
        const range = { since, until };
        const result = usageHistoryInRange(snapshot, range);
        return toolSuccess({ ...result }, undefined, summarizeUsageHistory(result, range));
      }),
      Effect.catch(() =>
        Effect.succeed(toolFailure("usage_history_unavailable", "Usage history is unavailable.")),
      ),
    );
  });
});

export const makeAgent = Effect.gen(function* () {
  const execute = yield* make;
  return Effect.fn("UsageHistoryAppTools.executeForAgent")(function* (input: AppToolInvocation) {
    if (!input.caller.isActive()) return toolFailure("call_withdrawn");
    const result = yield* execute(input.arguments);
    return input.caller.isActive() ? result : toolFailure("call_withdrawn");
  });
});
