import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { assert, it } from "@effect/vitest";
import type { AutomationRead, AutomationReadSnapshot } from "../core-client/types";
import { AutomationRoutingIndex, type AutomationRoutingRun, live } from "./AutomationRoutingIndex";
import { CoreModules, type CoreModuleClients } from "./CoreModules";

const run = (input: {
  readonly automationId: string;
  readonly runId: string;
}): AutomationRoutingRun => ({
  run_id: input.runId,
  session_id: "session:admitted",
  automation_id: input.automationId,
  run_revision: 1,
  state: "running",
  notification_policy: "when_reported",
  summary: null,
  settled_at_ms: null,
  read_at_ms: null,
  session_title: null,
  source_cwd: null,

  created_at_ms: 1,
  updated_at_ms: 1,
});

const snapshot = (value: AutomationReadSnapshot["value"]): AutomationReadSnapshot => ({
  contract_version: 9,
  store_epoch: "epoch:test",
  commit_head: 1,
  value,
});

const runsSnapshot = (
  items: readonly AutomationRoutingRun[],
  nextCursor: string | null = null,
): AutomationReadSnapshot =>
  snapshot({
    kind: "runs",
    window: {
      items,
      next_cursor: nextCursor,
      authority: { projection_revision: 1 },
    },
  });

it.effect("owns run routing and fences a stale rebuild behind a committed mutation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const staleRuns = yield* Deferred.make<AutomationReadSnapshot>();
      const staleReadStarted = yield* Deferred.make<void>();
      let reads = 0;
      let staleReads = 0;
      let phase: "initial" | "stale" = "initial";
      const committedRun = run({
        automationId: "heartbeat:new",
        runId: "run:new",
      });

      const read = (request: AutomationRead): Effect.Effect<AutomationReadSnapshot> =>
        Effect.suspend(() => {
          reads += 1;
          if (request.kind !== "runs") {
            return Effect.die(new Error(`Unexpected Automation read: ${request.kind}`));
          }
          if (phase === "initial") {
            return Effect.succeed(
              request.window.after === null
                ? runsSnapshot([], "runs:2")
                : runsSnapshot([run({ automationId: "heartbeat:old", runId: "run:old" })]),
            );
          }
          if (staleReads < 1) {
            staleReads += 1;
            Deferred.doneUnsafe(staleReadStarted, Effect.void);
            return Deferred.await(staleRuns);
          }
          return Effect.succeed(runsSnapshot([committedRun]));
        });
      const core = CoreModules.of({
        automation: { read },
      } as unknown as CoreModuleClients);
      const context = yield* Layer.build(
        live.pipe(Layer.provide(Layer.succeed(CoreModules, core))),
      );
      const routing = Context.get(context, AutomationRoutingIndex);

      yield* routing.synchronize;
      assert.strictEqual(routing.runAutomationId("run:old"), "heartbeat:old");

      phase = "stale";
      const rebuilding = yield* Effect.forkChild(routing.synchronize);
      yield* Deferred.await(staleReadStarted);
      routing.commit({ runs: { upsert: [committedRun] } });
      yield* Deferred.succeed(staleRuns, runsSnapshot([]));
      yield* Fiber.join(rebuilding);

      assert.strictEqual(routing.runAutomationId("run:new"), "heartbeat:new");
      assert.strictEqual(reads, 4);
      routing.commit({ runs: { removeRunIds: ["run:new"] } });
      assert.strictEqual(routing.runAutomationId("run:new"), null);
    }),
  ),
);
