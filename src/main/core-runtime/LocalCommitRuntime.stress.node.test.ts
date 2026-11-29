import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { assert, it } from "@effect/vitest";
import { createCoreLocalCommitFixture } from "../core-client/testing/local-commit-fixture";
import { make } from "./LocalCommitRuntime";

const packet = (commitSeq: number) =>
  createCoreLocalCommitFixture({
    commitSeq,
    canonicalHash: String(commitSeq).padStart(64, "0"),
    payload: {
      module: "project_workspace",
      library_id: "library-1",
      event: {
        kind: "workspace_changed",
        project_ids: [],
        session_ids: [],
        thread_ids: [],
        session_summary_scopes: [],
        session_detail_ids: [],
      },
    },
  });

it.effect("bounds and evicts the completed replay window with 100,000 real admissions", () =>
  Effect.gen(function* () {
    const block = yield* Deferred.make<void>();
    const runtime = yield* make({
      expectedLibraryId: "library-1",
      expectedStoreEpoch: "epoch-1",
      onDocument: () => Effect.void,
      onProjection: () => Effect.void,
      onNotification: (commit) =>
        commit.manifest.identity.commit_seq === 1 ? Deferred.await(block) : Effect.void,
    });
    yield* runtime.admit(packet(1), "projection_live");
    const waiter = yield* Effect.forkChild(runtime.admitAndWait(packet(1), "tailer"));
    for (let sequence = 2; sequence <= 100_128; sequence += 1) {
      yield* runtime.admitAndWait(packet(sequence), "tailer");
    }

    assert.deepInclude(yield* runtime.diagnostics, {
      rememberedCommits: 100_000,
      pendingDeliveries: 1,
    });
    assert.strictEqual((yield* runtime.admit(packet(1), "tailer")).kind, "duplicate");
    assert.strictEqual((yield* runtime.admitAndWait(packet(100_128), "tailer")).kind, "duplicate");
    assert.strictEqual((yield* runtime.admitAndWait(packet(2), "tailer")).kind, "accepted");
    yield* Deferred.succeed(block, undefined);
    assert.strictEqual((yield* Fiber.join(waiter)).kind, "duplicate");
    assert.deepInclude(yield* runtime.diagnostics, {
      rememberedCommits: 100_000,
      pendingDeliveries: 0,
    });
  }).pipe(Effect.scoped),
);
