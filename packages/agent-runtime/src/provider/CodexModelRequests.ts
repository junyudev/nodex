import type {
  ProviderAdapterV2ModelRequest,
  ProviderAdapterV2ModelRequestTokens,
} from "@nodex/provider-core/server/ProviderAdapter";
import { ModelRequestClock } from "@nodex/provider-core/server/ModelRequestClock";
import type * as DateTime from "effect/DateTime";

import type { UsageSpeed } from "../usage/UsageRecord.ts";

interface CodexFrame {
  readonly turnId?: string;
  readonly turn?: { readonly id: string };
  readonly item?: { readonly id?: string; readonly type?: string };
}

const SPOKEN_ITEMS: ReadonlySet<string> = new Set(["agentMessage", "reasoning", "plan"]);
const STREAMED_TEXT: ReadonlySet<string> = new Set([
  "item/agentMessage/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/plan/delta",
]);

/** Codex reports each response's tokens only after its tools, and never when its request began. */
export class CodexRequestClock {
  readonly #turns = new Map<string, ModelRequestClock>();

  observe(method: string, frame: CodexFrame, now: DateTime.Utc): void {
    const turnId = frame.turnId ?? frame.turn?.id;
    if (turnId === undefined) return;
    if (method === "turn/started") {
      this.#turns.set(turnId, new ModelRequestClock(now));
      return;
    }
    if (method === "turn/completed") {
      this.#turns.delete(turnId);
      return;
    }
    const clock = this.#turns.get(turnId);
    const itemType = frame.item?.type;
    if (clock === undefined || itemType === "userMessage") return;
    if (itemType === undefined) {
      if (STREAMED_TEXT.has(method)) clock.spoke(now);
    } else if (SPOKEN_ITEMS.has(itemType)) clock.spoke(now);
    else if (method === "item/started") clock.toolRuns(frame.item?.id ?? "", now);
    else if (method === "item/completed") clock.toolEnded(now);
  }

  /** A response's tokens arrived. Untimed when its turn was running before this clock saw it. */
  finish(
    turnId: string,
    now: DateTime.Utc,
  ): Pick<ProviderAdapterV2ModelRequest, "timing" | "completedAt"> {
    return this.#turns.get(turnId)?.finish(now) ?? { timing: null, completedAt: now };
  }
}

/** Missing, default and standard tiers bill as standard; fast aliases priority. */
export function codexSpeed(serviceTier: unknown): UsageSpeed {
  if (serviceTier === "priority" || serviceTier === "fast") return "fast";
  if (serviceTier === "ultrafast") return "ultrafast";
  return "standard";
}

/** Codex counts cache reads and writes inside its input. */
export function codexRequestTokens(usage: {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens?: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
}): ProviderAdapterV2ModelRequestTokens {
  const cachedInput = Math.min(usage.inputTokens, usage.cachedInputTokens);
  const cacheCreation = Math.min(usage.inputTokens - cachedInput, usage.cacheCreationTokens ?? 0);
  return {
    uncachedInput: usage.inputTokens - cachedInput - cacheCreation,
    cachedInput,
    cacheCreation,
    output: usage.outputTokens,
    reasoning: Math.min(usage.outputTokens, usage.reasoningTokens),
  };
}
