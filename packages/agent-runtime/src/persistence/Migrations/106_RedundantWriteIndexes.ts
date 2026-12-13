import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Every insert writes every index of its table; these serve no query.
  // Agent events no longer copy their command id into correlation_id, and no query looks an
  // event up by it.
  yield* sql`DROP INDEX IF EXISTS idx_orch_events_correlation_id`;
  // idx_orchestration_events_agent_stream_sequence orders each agent thread's events; a project
  // stream's few events are found through its stream_version key.
  yield* sql`DROP INDEX IF EXISTS idx_orch_events_stream_sequence`;
  // Handoff history reads also take tool items with images, which this index leaves out, so no
  // query can use it.
  yield* sql`DROP INDEX IF EXISTS orchestration_v2_historical_role_ordinal_idx`;
});
