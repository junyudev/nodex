import type {
  ProviderAdapterV2Event,
  ProviderAdapterV2RecordedSubagent,
} from "@nodex/provider-core/server/ProviderAdapter";

/**
 * OpenCode internals the server's replay testkits and live tests drive
 * directly: the 2.x client, server, adapter, and text generation, plus the
 * 1.x transcript identifiers.
 *
 * @module provider-opencode/testing
 */
export {
  OPENCODE_DEFAULT_INSTANCE_ID,
  OPENCODE_PROVIDER,
  OPENCODE_SDK_PROTOCOL,
} from "./server/adapter.ts";
export { OPENCODE_2_STILL_STOPPING, nodexAppMcpServerName } from "./server/v2/adapter.ts";
export {
  source as nativeExecutionPluginSource,
  sourceV1 as nativeExecutionPluginSourceV1,
  environment as nativeExecutionPluginEnvironment,
} from "./server/NativeExecutionPlugin.ts";

/** The persisted rows from a turn that launched one child, for a fresh adapter session. */
export function recordedOpenCodeChild(
  events: ReadonlyArray<ProviderAdapterV2Event>,
): ProviderAdapterV2RecordedSubagent {
  const task = events.filter((e) => e.type === "subagent.updated").at(-1)!.subagent;
  const childThread = events.find((e) => e.type === "app_thread.created")!.appThread;
  const providerThread = events
    .filter((e) => e.type === "provider_thread.updated")
    .findLast((e) => e.providerThread.id === task.providerThreadId)!.providerThread;
  const row = events
    .filter((e) => e.type === "turn_item.updated")
    .find((e) => e.turnItem.nodeId === task.id)!.turnItem;
  const turn = events
    .filter((e) => e.type === "provider_turn.updated")
    .findLast((e) => e.threadId === childThread.id)!.providerTurn;
  return {
    task,
    childThread,
    providerThread,
    turnItemOrdinal: row.ordinal,
    lastTurnOrdinal: turn.ordinal,
  };
}
