import type { ProviderAdapterV2Event } from "@nodex/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

export type ModelRequestReport = Extract<
  ProviderAdapterV2Event,
  { type: "model_request.reported" }
>;

/** A reply that took less to write arrived in too few pieces to say how fast its model writes. */
export const TIMEABLE_WRITING_MS = 1_000;

/** Keeps what each model request processed, beside the conversation that made it. */
export class ModelRequestLog extends Context.Service<
  ModelRequestLog,
  {
    /** A measurement that cannot be kept is logged: it never costs the reply it measures. */
    readonly record: (report: ModelRequestReport) => Effect.Effect<void>;
  }
>()("nodex/runtime/usage/ModelRequestLog") {}

const epochMs = (time: DateTime.Utc | null | undefined) =>
  time === null || time === undefined ? null : DateTime.toEpochMillis(time);

export const layer = Layer.effect(
  ModelRequestLog,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return ModelRequestLog.of({
      record: ({ driver, threadId, providerTurnId, rootProviderTurnId, request }) =>
        sql`INSERT OR REPLACE INTO orchestration_v2_model_requests ${sql.insert({
          provider_turn_id: providerTurnId,
          request_key: request.key,
          thread_id: threadId,
          root_provider_turn_id: rootProviderTurnId,
          driver,
          kind: request.kind,
          subagent: request.subagent ? 1 : 0,
          model: request.model,
          speed: request.speed,
          complete: request.complete ? 1 : 0,
          uncached_input_tokens: request.tokens.uncachedInput,
          cached_input_tokens: request.tokens.cachedInput,
          cache_creation_tokens: request.tokens.cacheCreation,
          output_tokens: request.tokens.output,
          reasoning_tokens: request.tokens.reasoning,
          started_ms: epochMs(request.timing?.startedAt),
          first_output_ms: epochMs(request.timing?.firstOutputAt),
          completed_ms: DateTime.toEpochMillis(request.completedAt),
        })}`.pipe(
          Effect.asVoid,
          Effect.catch((cause) =>
            Effect.logWarning("Could not record a model request", {
              threadId,
              providerTurnId,
              cause,
            }),
          ),
        ),
    });
  }),
);
