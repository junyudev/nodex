import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * What each model request processed and when. Measurements stay out of the event log: nothing in a
 * conversation depends on them, and a chat reads them only when someone opens its usage.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_model_requests (
    provider_turn_id TEXT NOT NULL,
    request_key TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    root_provider_turn_id TEXT NOT NULL,
    driver TEXT NOT NULL,
    kind TEXT NOT NULL,
    subagent INTEGER NOT NULL,
    model TEXT NOT NULL,
    speed TEXT NOT NULL,
    complete INTEGER NOT NULL,
    uncached_input_tokens INTEGER NOT NULL,
    cached_input_tokens INTEGER NOT NULL,
    cache_creation_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    reasoning_tokens INTEGER NOT NULL,
    started_ms INTEGER,
    first_output_ms INTEGER,
    completed_ms INTEGER NOT NULL,
    PRIMARY KEY (provider_turn_id, request_key)
  ) WITHOUT ROWID`;
  yield* sql`CREATE INDEX orchestration_v2_model_requests_thread_idx
    ON orchestration_v2_model_requests(thread_id)`;
  yield* sql`CREATE INDEX orchestration_v2_model_requests_root_turn_idx
    ON orchestration_v2_model_requests(root_provider_turn_id)`;
});
