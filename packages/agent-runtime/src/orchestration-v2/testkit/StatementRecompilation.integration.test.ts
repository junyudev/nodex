import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, DatabaseSync, type SQLInputValue } from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import { checkpointWorkspace } from "@nodex/provider-testing/replayWorkspace";
import {
  materializeReplayTranscriptWorkspace,
  readProviderReplayTranscript,
} from "@nodex/provider-testing/replayTranscript";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import { ThreadId } from "@nodex/runtime-contracts";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { readRootActivity } from "../ExecutionActivity.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import { readSessionCatalog } from "../SessionCatalog.ts";
import {
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "../threadHistoryPaging.ts";
import { CodexOrchestratorReplayHarness } from "../Adapters/CodexAdapterV2.testkit.ts";
import { provideDeterministicTestRuntime } from "./DeterministicRuntime.ts";
import { ORCHESTRATOR_REPLAY_FIXTURES } from "./fixtures/index.ts";
import { materializeFixtureInput } from "./fixtures/shared.ts";
import { runOrchestratorV2ProviderReplayScenario } from "./ProviderReplayHarness.ts";
import { materializeReplayMessageIdentities } from "./ReplayMessageIdentities.ts";
import { materializeReplayTranscriptRuntimeInstructions } from "./ReplayRuntimeInstructions.ts";

/**
 * SQLite compiles a cached statement again before each run when it binds a value the planner
 * reads, such as a LIMIT or a value compared with a column a partial index restricts to a literal.
 * Under streaming work that recompilation dominated the writer. These Turns drive the real
 * write and projection paths; every statement they run must reuse its compiled program.
 */
const WORKLOAD_FIXTURES = ["multi_turn", "queued_turn", "tool_call_workspace_never"] as const;

const NOT_CACHED =
  /^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|PRAGMA|CREATE|DROP|ALTER|VACUUM)\b/i;

/** Each distinct statement the Runtime runs once its store is ready, with its first parameters. */
const makeCapture = () => {
  const statements = new Map<string, ReadonlyArray<unknown>>();
  let ready = false;
  const transformer: Statement.Transformer = (statement) =>
    Effect.sync(() => {
      if (!ready) return statement;
      const [text, params] = statement.compile();
      if (!statements.has(text)) statements.set(text, params);
      return statement;
    });
  return { statements, transformer, ready: Effect.sync(() => void (ready = true)) };
};

type Capture = ReturnType<typeof makeCapture>;

/** The reads a person's open windows repeat while Agents work. */
const readLikeAWindow = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* sql<{ readonly thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads`;
  for (const { thread_id } of threads) {
    const threadId = ThreadId.make(thread_id);
    yield* projections.getThreadSnapshotWindow(threadId, {
      rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
      userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
    });
    yield* projections.getThreadSubagentOverview({ threadId });
  }
  yield* readRootActivity({});
  yield* readSessionCatalog({});
}).pipe(Effect.provide(ProjectionStore.layer));

/**
 * The migrated in-memory store. Statements are captured from here on, and the store is copied to
 * `file` as the Runtime closes it, after the reads a person's windows make.
 */
const capturedStore = (file: string, capture: Capture) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* capture.ready;
      yield* Effect.addFinalizer(() =>
        readLikeAWindow.pipe(
          Effect.andThen(sql`VACUUM INTO ${file}`),
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(Statement.CurrentTransformer, capture.transformer),
          Effect.orDie,
        ),
      );
    }),
  ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const runFixture = Effect.fn("runStatementRecompilationFixture")(function* (
  name: (typeof WORKLOAD_FIXTURES)[number],
  databaseFile: string,
  capture: Capture,
) {
  const fixture = ORCHESTRATOR_REPLAY_FIXTURES.find((candidate) => candidate.name === name);
  const driver = fixture?.providers.find((provider) => provider.driver === "codex");
  assert.isDefined(fixture);
  assert.isDefined(driver);
  const recorded = yield* readProviderReplayTranscript(driver.transcriptFile).pipe(
    Effect.provide(NodeServices.layer),
  );
  const fixtureInput = fixture.buildInput();
  const workspace = yield* checkpointWorkspace(name, fixtureInput.workspaceFiles);
  const materialized = yield* materializeFixtureInput({
    scenario: name,
    fixtureInput,
    driver: driver.driver,
    modelSelection: driver.modelSelection,
  }).pipe(Effect.provide(IdAllocator.layer), provideDeterministicTestRuntime);
  const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
    materializeReplayMessageIdentities(
      materializeReplayTranscriptWorkspace(
        materializeReplayTranscriptRuntimeInstructions(recorded, {
          driver: driver.driver,
          model: driver.modelSelection.model,
        }),
        workspace,
      ),
      materialized.commands,
    ),
  );
  return yield* runOrchestratorV2ProviderReplayScenario(
    {
      name: `${name}/statement-recompilation`,
      transcript,
      commands: materialized.commands,
      steps: materialized.steps,
      projectionThreadIds: materialized.projectionThreadIds,
      runtimePolicyOverride: { ...driver.runtimePolicyOverride, cwd: workspace },
    },
    CodexOrchestratorReplayHarness,
    { databaseLayer: capturedStore(databaseFile, capture) },
  ).pipe(
    Effect.provideService(Statement.CurrentTransformer, capture.transformer),
    provideDeterministicTestRuntime,
  );
});

/**
 * Runs each statement twice on a copy of the store and returns those SQLite compiled again for
 * the second run. The authorizer runs only while SQLite compiles; the first run may also compile
 * a virtual table's own statements once.
 */
function recompiledStatements(
  databaseFile: string,
  statements: ReadonlyMap<string, ReadonlyArray<unknown>>,
): ReadonlyArray<string> {
  const db = new DatabaseSync(databaseFile);
  try {
    db.function("zstd_text", (value) => value);
    let compilations = 0;
    db.setAuthorizer(() => {
      compilations += 1;
      return constants.SQLITE_OK;
    });
    const recompiled: Array<string> = [];
    for (const [text, params] of statements) {
      if (NOT_CACHED.test(text)) continue;
      db.exec("SAVEPOINT recompilation");
      try {
        const statement = db.prepare(text);
        const run = () => {
          try {
            statement.all(...(params as ReadonlyArray<SQLInputValue>));
          } catch {
            // A constraint failure still follows any recompilation, which is all this measures.
          }
        };
        run();
        const before = compilations;
        run();
        if (compilations !== before) recompiled.push(text.replace(/\s+/g, " ").trim());
      } catch {
        // Statements on connection-local temporary tables cannot be prepared on the copy.
      } finally {
        db.exec("ROLLBACK TO recompilation; RELEASE recompilation");
      }
    }
    return recompiled;
  } finally {
    db.close();
  }
}

describe("Runtime statements", () => {
  it.effect("reuse their compiled programs across runs", () =>
    Effect.gen(function* () {
      const directory = mkdtempSync(join(tmpdir(), "nodex-statement-recompilation-"));
      try {
        for (const name of WORKLOAD_FIXTURES) {
          const capture = makeCapture();
          const databaseFile = join(directory, `${name}.sqlite`);
          yield* runFixture(name, databaseFile, capture);
          assert.isAbove(capture.statements.size, 100, `${name} must exercise the Runtime`);
          assert.deepStrictEqual(recompiledStatements(databaseFile, capture.statements), [], name);
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }),
  );
});
