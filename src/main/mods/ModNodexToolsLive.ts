import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ModNodexToolName } from "../../shared/mods/nodex-tools";
import { usageHistoryTool } from "../../shared/nodex-app-tools/usage-history-schema";
import { make as makeUsageHistory } from "../app-tools/UsageHistoryAppTools";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { ModNodexTools } from "./ModNodexTools";

export const live = Layer.effect(
  ModNodexTools,
  Effect.gen(function* () {
    const usageHistory = yield* makeUsageHistory;
    const executors = {
      [usageHistoryTool.name]: usageHistory,
    } satisfies Record<ModNodexToolName, typeof usageHistory>;
    return ModNodexTools.of({
      call: (_caller, name, args) =>
        executors[name](args ?? {}).pipe(Effect.provideService(CoreApplicationAgent, null)),
    });
  }),
);
