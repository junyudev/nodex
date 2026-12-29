import type {
  OrchestrationV2ContextHandoff,
  OrchestrationV2ProviderThread,
} from "@nodex/runtime-contracts";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  contextHandoffDeliveredTo,
  HISTORY_PASTED_TEXT_CONTEXT,
  historyCost,
  renderHistory,
  selectHistory,
  taskHistoryRecoveryInstructions,
} from "@nodex/provider-core/server/handoffBudget";

/**
 * Delivers what earlier work left for this request. The budget bounds only the history that
 * travels along; the marker saying where to read the rest always does, however little room an
 * estimate leaves, so a handoff never keeps the Agent from hearing the request.
 *
 * Persist before/after injection: an ambiguous pending delivery requires a fresh native thread.
 * Run `unsent` when the provider refused the turn before reading the prompt, so that
 * refusal does not leave an ambiguous marker behind.
 */
export const deliverContextHandoffs = Effect.fn("orchestrationV2.deliverContextHandoffs")(
  function* <InjectError = never, PersistError = never, BudgetError = never>(input: {
    readonly handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
    /** Earlier durable markers excluded by the database read budget remain retrievable. */
    readonly omittedHandoffCount?: number;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly budget: number | Effect.Effect<number, BudgetError>;
    readonly deferInline?: boolean;
    readonly alreadyDeliveredItemIds: ReadonlySet<string>;
    /** Where the pasted text files that history names are kept. */
    readonly attachmentsDir: string;
    readonly inject?: (
      history: ProviderAdapter.ProviderAdapterV2HistoricalContext,
    ) => Effect.Effect<boolean, InjectError>;
    readonly persist: (handoff: OrchestrationV2ContextHandoff) => Effect.Effect<void, PersistError>;
  }) {
    const nativeThreadId = input.providerThread.nativeThreadRef?.nativeId ?? undefined;
    const pending = input.handoffs.filter(
      (handoff) => !contextHandoffDeliveredTo(handoff, input.providerThread),
    );
    const omittedHandoffCount = input.omittedHandoffCount ?? 0;
    if (
      (pending.length === 0 && omittedHandoffCount === 0) ||
      (input.deferInline && input.inject === undefined)
    )
      return { context: "", delivered: Effect.void, unsent: Effect.void };
    const budget = typeof input.budget === "number" ? input.budget : yield* input.budget;
    let coverage = pending
      .map(
        (handoff) =>
          `Context handoff (${handoff.strategy === "fork_delta_summary" ? "merge_back / fork_delta_summary" : handoff.strategy}):\n${
            handoff.history?.coverage ??
            `Covers runs ${handoff.coveredRunOrdinals.from}-${handoff.coveredRunOrdinals.to}. ${taskHistoryRecoveryInstructions}`
          }`,
      )
      .join("\n");
    if (omittedHandoffCount > 0)
      coverage += `\nEarlier handoff records omitted by the read budget: ${omittedHandoffCount}. ${taskHistoryRecoveryInstructions}`;
    // Repeated failures can accumulate many recovery markers. Keep a single
    // thread-level entry point when detailed coverage would crowd out history;
    // its activity includes the original handoff/fork source references.
    if (historyCost([], coverage) > Math.min(4_000, budget / 2)) {
      const strategies = Array.from(new Set(pending.map((handoff) => handoff.strategy)));
      coverage = `Context handoff (${strategies.join(", ")}). ${pending.length + omittedHandoffCount} handoff records;${omittedHandoffCount > 0 ? ` omitted by the read budget: ${omittedHandoffCount};` : ""} detailed coverage references omitted. ${taskHistoryRecoveryInstructions}`;
    }
    const seen = new Set(input.alreadyDeliveredItemIds);
    const messages = pending
      .flatMap((handoff) => handoff.history?.messages ?? [])
      .filter((message) => {
        if (seen.has(message.itemId)) return false;
        seen.add(message.itemId);
        return true;
      });
    // Old preview handoffs remain readable. Their preformatted context is included
    // as a whole when it fits, otherwise it counts as omitted and the coverage marker
    // points to retrieval.
    const oldHandoffs = pending.filter((handoff) => handoff.history === undefined);
    const oldContext = oldHandoffs.map((handoff) => handoff.summaryText).join("\n\n");
    if (
      [oldContext, ...messages.map((message) => message.text)].some((text) =>
        text.includes(HISTORY_PASTED_TEXT_CONTEXT.prefix),
      )
    )
      coverage += `\nPasted text files named in this history are in ${input.attachmentsDir}.`;
    const oldContextFits = historyCost([], `${coverage}\n${oldContext}`) + 512 <= budget;
    const fullCoverage = oldContext && oldContextFits ? `${coverage}\n${oldContext}` : coverage;
    const selected = selectHistory({
      messages,
      coverage: fullCoverage,
      omittedItems: pending.reduce(
        (sum, handoff) => sum + (handoff.history?.omittedItems ?? 0),
        oldContextFits ? 0 : oldHandoffs.length,
      ),
      budget,
    });
    // Compaction makes the room this handoff lacks, so it can wait for the turn after.
    if (input.deferInline && historyCost(selected.messages, selected.context) > budget)
      return { context: "", delivered: Effect.void, unsent: Effect.void };
    const omittedItemIds = new Set(selected.omittedItemIds);
    const persist = (status: "pending" | "injected" | "inline") =>
      Effect.forEach(
        pending,
        (handoff) =>
          input.persist({
            ...handoff,
            ...(nativeThreadId === undefined
              ? {}
              : {
                  delivery: {
                    nativeThreadId,
                    status,
                    omittedItemIds: [
                      ...(handoff.history?.omittedItemIds ?? []),
                      ...(handoff.history?.messages ?? [])
                        .filter((message) => omittedItemIds.has(message.itemId))
                        .map((message) => message.itemId),
                    ],
                    itemIds: selected.messages
                      .filter((message) =>
                        handoff.history?.messages.some(
                          (candidate) => candidate.itemId === message.itemId,
                        ),
                      )
                      .map((message) => message.itemId),
                  },
                }),
          }),
        { discard: true },
      );
    if (input.inject !== undefined && nativeThreadId !== undefined) {
      if (
        pending.some(
          (handoff) =>
            handoff.delivery?.nativeThreadId === nativeThreadId &&
            handoff.delivery.status === "pending",
        )
      ) {
        return yield* new ContextHandoffDeliveryUncertainError();
      }
      yield* persist("pending");
      const injected = yield* input.inject({
        messages: selected.messages,
        context: selected.context,
      });
      if (injected) {
        yield* persist("injected");
        return { context: "", delivered: Effect.void, unsent: Effect.void };
      }
    } else {
      // Text-only delivery can also be accepted before a connection drops.
      yield* persist("pending");
    }
    if (input.deferInline) {
      // Compaction APIs cannot accept an inline transcript. Keep it available
      // for the next ordinary turn when native injection is unsupported.
      yield* Effect.forEach(pending, input.persist, { discard: true });
      return { context: "", delivered: Effect.void, unsent: Effect.void };
    }
    return {
      context: renderHistory(selected.messages, selected.context),
      delivered: persist("inline"),
      unsent: Effect.forEach(pending, input.persist, { discard: true }),
    };
  },
);

export class ContextHandoffDeliveryUncertainError extends Schema.TaggedError<ContextHandoffDeliveryUncertainError>()(
  "ContextHandoffDeliveryUncertainError",
  {},
) {
  override get message() {
    return "Historical context delivery is uncertain; replace the native thread before retrying.";
  }
}
