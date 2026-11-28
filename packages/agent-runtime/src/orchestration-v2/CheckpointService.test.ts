import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it, vi } from "@effect/vitest";
import {
  CheckpointScopeId,
  NodeId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2CheckpointScope,
  VcsProcessTimeoutError,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";

const scope: OrchestrationV2CheckpointScope = {
  id: CheckpointScopeId.make("checkpoint-scope:materialize-baseline"),
  threadId: ThreadId.make("thread:materialize-baseline"),
  runId: RunId.make("run:materialize-baseline:3"),
  nodeId: NodeId.make("node:materialize-baseline:3"),
  parentScopeId: null,
  providerThreadId: ProviderThreadId.make("provider-thread:materialize-baseline"),
  kind: "root_run",
  ordinalWithinParent: 0,
  advancesAppRunCount: true,
  cwd: "/repo",
  createdAt: DateTime.makeUnsafe("2026-07-28T00:00:00.000Z"),
};
it.effect.each([false, true, "interrupt"] as const)(
  "materializes baseline, lookup fails=%s",
  (lookupFails) => {
    const hasCheckpointRef = vi.fn((_input: CheckpointStore.RestoreCheckpointInput) =>
      lookupFails === "interrupt"
        ? Effect.interrupt
        : lookupFails
          ? Effect.fail(
              new VcsProcessTimeoutError({
                operation: "test.ref",
                command: "git",
                cwd: "/repo",
                timeoutMs: 30000,
              }),
            )
          : Effect.succeed(true),
    );
    const layerTest = CheckpointService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          IdAllocator.layer,
          Layer.mock(CheckpointStore.CheckpointStore)({
            isGitRepository: () => Effect.succeed(true),
            hasCheckpointRef,
            captureCheckpoint: () => Effect.void,
          }),
        ),
      ),
      Layer.provideMerge(NodeCrypto.layer),
    );

    return Effect.gen(function* () {
      const checkpoints = yield* CheckpointService.CheckpointServiceV2;
      if (lookupFails === "interrupt") {
        const exit = yield* Effect.exit(
          checkpoints.materializeBaselineCheckpoint({ scope, ordinalWithinScope: 2 }),
        );
        assert.isTrue(Exit.hasInterrupts(exit));
        const captureExit = yield* Effect.exit(
          checkpoints.capture({
            scope,
            ordinalWithinScope: 1,
            runId: scope.runId!,
            nodeId: scope.nodeId!,
            appRunOrdinal: 1,
            capturedAt: scope.createdAt,
          }),
        );
        assert.isTrue(Exit.hasInterrupts(captureExit));
        return;
      }
      const baseline = yield* checkpoints.materializeBaselineCheckpoint({
        scope,
        ordinalWithinScope: 2,
      });

      assert.equal(baseline.ordinalWithinScope, 2);
      assert.equal(
        baseline.ref,
        yield* CheckpointService.checkpointRefForScopeOrdinal({
          scopeId: scope.id,
          ordinalWithinScope: 2,
        }),
      );
      assert.equal(baseline.status, lookupFails ? "missing" : "ready");
      assert.deepEqual(hasCheckpointRef.mock.calls[0]?.[0], {
        cwd: scope.cwd,
        checkpointRef: baseline.ref,
      });
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect("reads an existing baseline while a snapshot holds the workspace lock", () =>
  Effect.gen(function* () {
    const capturing = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const readyRef = yield* CheckpointService.checkpointRefForScopeOrdinal({
      scopeId: scope.id,
      ordinalWithinScope: 0,
    });
    const checkpoints = yield* CheckpointService.CheckpointServiceV2.pipe(
      Effect.provide(
        CheckpointService.layer.pipe(
          Layer.provide(IdAllocator.layer),
          Layer.provide(
            Layer.mock(CheckpointStore.CheckpointStore)({
              isGitRepository: () => Effect.succeed(true),
              hasCheckpointRef: ({ checkpointRef }) => Effect.succeed(checkpointRef === readyRef),
              captureCheckpoint: () =>
                Deferred.succeed(capturing, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                ),
            }),
          ),
        ),
      ),
    );
    const capture = yield* checkpoints
      .captureBaseline({ scope, ordinalWithinScope: 1 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(capturing);
    yield* checkpoints.captureBaseline({ scope, ordinalWithinScope: 0 });
    assert.isUndefined(capture.pollUnsafe());
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(capture);
  }).pipe(Effect.provide(NodeCrypto.layer)),
);
