import * as DateTime from "effect/DateTime";

import type { ProviderAdapterV2ModelRequest } from "./ProviderAdapter.ts";

export interface ModelRequestMeasure {
  readonly timing: NonNullable<ProviderAdapterV2ModelRequest["timing"]>;
  readonly completedAt: DateTime.Utc;
}

/** A tool that starts this soon after another ended was waiting for it, not for the model. */
const QUEUED_TOOL_MS = 100;

/**
 * Times one turn's model requests for an Agent that says neither when a request began nor when its
 * response ended, only what each response used once its tools have finished too. Within a turn the
 * next request goes out as soon as the last one is done and its tools have finished, so that moment
 * is the beginning; the end is the last thing the model said or asked for.
 */
export class ModelRequestClock {
  #startedAt: DateTime.Utc;
  #firstOutputAt: DateTime.Utc | null = null;
  /** Once the model answers something, a tool that ends is not what its request waited for. */
  #lastOutputAt: DateTime.Utc | null = null;
  #toolEndedAt: DateTime.Utc | null = null;
  /** Every tool seen this turn: an Agent can report one as running many times over. */
  readonly #tools = new Set<string>();

  constructor(startedAt: DateTime.Utc) {
    this.#startedAt = startedAt;
  }

  begin(now: DateTime.Utc): void {
    this.#startedAt = now;
    this.#firstOutputAt = null;
    this.#lastOutputAt = null;
  }

  /** Words or thoughts arrived. */
  spoke(now: DateTime.Utc): void {
    this.#firstOutputAt ??= now;
    this.#lastOutputAt = now;
  }

  /** A tool is running. Agents start tools the moment a response asks, often before it ends. */
  toolRuns(id: string, now: DateTime.Utc): void {
    if (this.#tools.has(id)) return;
    this.#tools.add(id);
    const queued =
      this.#lastOutputAt !== null &&
      this.#toolEndedAt !== null &&
      DateTime.toEpochMillis(now) - DateTime.toEpochMillis(this.#toolEndedAt) < QUEUED_TOOL_MS;
    if (!queued) this.#lastOutputAt = now;
  }

  toolEnded(now: DateTime.Utc): void {
    this.#toolEndedAt = now;
    if (this.#lastOutputAt === null) this.#startedAt = now;
  }

  /** The Agent says the response and its tools are done, and the turn's next request begins. */
  finish(now: DateTime.Utc): ModelRequestMeasure {
    const measured = {
      timing: { startedAt: this.#startedAt, firstOutputAt: this.#firstOutputAt },
      completedAt: this.#lastOutputAt ?? now,
    };
    this.begin(now);
    return measured;
  }
}
