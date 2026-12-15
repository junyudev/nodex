import { duringRuntimeStep } from "../platform/node/RuntimeWatchdog.ts";
import {
  OrchestrationV2ThreadStreamItem,
  type OrchestrationV2ThreadProjection,
} from "@nodex/runtime-contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { omitLocalVisibleTurnItems } from "@nodex/runtime-shared/orchestrationV2BoundedSnapshot";

import { encodePayloadJson } from "../nodex/JsonLines.ts";
import {
  buildBoundedThreadProjection,
  type BoundedProjectionResult,
} from "./threadHistoryPaging.ts";
import { projectThreadProjectionForWire } from "./WireProjection.ts";
import { retainPublicThreadControlClosure } from "./PublicThreadProjection.ts";
import { THREAD_HISTORY_PAGE_POLICY } from "./threadHistoryPaging.ts";

/** Maximum number of reducer applications allowed during a thread resume. */
export const THREAD_RESUME_MAX_REPLAY_EVENTS = 128;

/** Maximum encoded event JSON allowed during a thread resume. */
export const THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES = 1_048_576;

/**
 * Maximum aggregate persisted payload JSON decoded for one thread resume.
 * Keep the original preflight budget: decoded objects and temporary strings
 * cost more than their stored JSON, even if wire projection shrinks them later.
 */
export const THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES = 1_048_576;

/** Resource-safety check applied before persisted replay payloads are decoded. */
export function isThreadReplayRawPayloadSafe(rawPayloadBytes: number): boolean {
  return rawPayloadBytes <= THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES;
}

/** Encoded payload cost after events have been projected for the wire. */
export function threadReplayEncodedBytes(items: ReadonlyArray<unknown>): number {
  let total = 0;
  for (const item of items) {
    const encoded = JSON.stringify(item);
    total += Buffer.byteLength(encoded ?? "", "utf8");
  }
  return total;
}

type ThreadSnapshotStreamItem = Extract<
  OrchestrationV2ThreadStreamItem,
  { readonly kind: "snapshot" }
>;

const controlStateExceedsBudget = () =>
  new Error("The thread's control state exceeds the snapshot transport budget.");

/**
 * Bounded snapshot fields of an already wire-projected window. Only clients that opted in get
 * compact `turnItems` and the marker; everyone else gets the unchanged representation.
 */
function boundedSnapshotResponseFields(input: {
  readonly bounded: BoundedProjectionResult;
  readonly compactTurnItems: boolean;
  readonly requiredRunId?: string | undefined;
  readonly requiredRequestId?: string | undefined;
}) {
  const { bounded } = input;
  const publicProjection = retainPublicThreadControlClosure(
    bounded.projection,
    input.requiredRunId,
    input.requiredRequestId,
  );
  const compactProjection = input.compactTurnItems
    ? omitLocalVisibleTurnItems(publicProjection)
    : null;
  const fields = {
    projection: compactProjection ?? publicProjection,
    historyCursor: bounded.historyCursor,
    hasMoreHistory: bounded.hasMoreHistory,
    latestLocalTurnOrdinal: bounded.latestLocalTurnOrdinal,
    payloadBudgetExceeded: false,
    ...(compactProjection === null ? {} : { turnItemsOmitLocalVisible: true as const }),
  };
  const itemIds = new Set(fields.projection.turnItems.map((item) => `${item.threadId}:${item.id}`));
  for (const row of fields.projection.visibleTurnItems)
    itemIds.add(`${row.sourceThreadId}:${row.sourceItemId}`);
  if (itemIds.size > THREAD_HISTORY_PAGE_POLICY.maxItems) throw controlStateExceedsBudget();
  return fields;
}

const encodeStreamItem = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));

/**
 * Encodes a bounded snapshot for its response, serializing it once. Its own fields reserve the
 * enclosing response fields inside the history budget, which also keeps the whole item inside the
 * public wire budget; oversized control state is an explicit read failure, never an exception to
 * either. The response frame then carries the measured text as it is.
 */
export const encodeBoundedThreadStreamSnapshot = (snapshot: ThreadSnapshotStreamItem) =>
  encodeStreamItem(snapshot).pipe(
    Effect.map((encoded) => {
      // The fields are the item's JSON less its kind and sequence members and their comma.
      const envelope = { kind: snapshot.kind, snapshotSequence: snapshot.snapshotSequence };
      const fieldBytes =
        duringRuntimeStep("chat.encode", () =>
          Buffer.byteLength(encodePayloadJson(encoded), "utf8"),
        ) -
        Buffer.byteLength(JSON.stringify(envelope), "utf8") +
        1;
      if (fieldBytes > THREAD_HISTORY_PAGE_POLICY.maxEncodedBytes - 1_024)
        throw controlStateExceedsBudget();
      return encoded;
    }),
  );

/** Build the same bounded, wire-projected snapshot for every socket fallback path. */
export function buildBoundedThreadStreamSnapshot(input: {
  readonly snapshotSequence: number;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly compactTurnItems?: boolean;
  readonly hasEarlierHistory?: boolean | undefined;
  readonly latestLocalTurnOrdinal?: number | null | undefined;
  readonly requiredRunId?: string | undefined;
  readonly requiredRequestId?: string | undefined;
}): ThreadSnapshotStreamItem {
  const projection = duringRuntimeStep("chat.project", () =>
    projectThreadProjectionForWire(input.projection),
  );
  const bounded = buildBoundedThreadProjection({
    snapshotSequence: input.snapshotSequence,
    projection,
    hasEarlierHistory: input.hasEarlierHistory,
    latestLocalTurnOrdinal: input.latestLocalTurnOrdinal,
  });
  // An explicitly addressed card is a control dependency, independent of visible history.
  const requestItem = projection.turnItems.find(
    (item) =>
      (item.type === "approval_request" || item.type === "user_input_request") &&
      item.requestId === input.requiredRequestId,
  );
  const retained =
    requestItem === undefined ||
    bounded.projection.turnItems.some((item) => item.id === requestItem.id)
      ? bounded
      : {
          ...bounded,
          projection: {
            ...bounded.projection,
            turnItems: [...bounded.projection.turnItems, requestItem],
          },
        };
  return {
    kind: "snapshot",
    snapshotSequence: input.snapshotSequence,
    ...boundedSnapshotResponseFields({
      bounded: retained,
      compactTurnItems: input.compactTurnItems === true,
      requiredRunId: input.requiredRunId,
      requiredRequestId: input.requiredRequestId,
    }),
  };
}

export type ThreadResumePlan =
  | {
      readonly mode: "replay";
      readonly afterSequence: number;
      readonly throughSequence: number;
    }
  | { readonly mode: "snapshot" };

/**
 * Decide whether a thread subscription should replay the event gap after the
 * client's cursor or send a fresh snapshot instead.
 *
 * A client cursor above the high water mark is stale or invalid. Event count
 * limits reducer churn while encoded bytes limit a small number of large
 * updates. Either excess is cheaper to replace with one current snapshot.
 */
export function decideThreadResume(input: {
  readonly afterSequence: number;
  readonly highWater: number;
  readonly replayEventCount: number;
  readonly replayEncodedBytes: number;
}): ThreadResumePlan {
  if (
    input.afterSequence > input.highWater ||
    input.replayEventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
    input.replayEncodedBytes > THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES
  ) {
    return { mode: "snapshot" };
  }
  return {
    mode: "replay",
    afterSequence: input.afterSequence,
    throughSequence: input.highWater,
  };
}
