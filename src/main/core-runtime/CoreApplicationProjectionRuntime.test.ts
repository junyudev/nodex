import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { assert, it } from "@effect/vitest";
import { CodexApplicationEventHub } from "../codex-application/CodexApplicationEventHub";
import { createCoreLocalCommitFixture } from "../core-client/testing/local-commit-fixture";
import { DatabaseNotifierRuntime } from "../host-runtime/DatabaseNotifierRuntime";
import type { AutomationChangedEvent } from "../../shared/types";
import { AutomationRoutingIndex } from "./AutomationRoutingIndex";
import { CoreApplicationProjectionRuntime, live } from "./CoreApplicationProjectionRuntime";

it.effect(
  "projects Automation, Page, and resynchronization changes through owning capabilities",
  () =>
    Effect.gen(function* () {
      const scheduledEvents: AutomationChangedEvent[] = [];
      const runEvents: unknown[] = [];
      const libraryEvents: unknown[] = [];
      const inboxEvents: unknown[] = [];
      const projectEvents: unknown[] = [];
      const sessionEvents: unknown[] = [];
      let synchronizeCount = 0;
      const notifications = DatabaseNotifierRuntime.of({
        notifyDatabaseChanged: () => Effect.void,
        notifyLibraryNavigationChanged: (event) =>
          Effect.sync(() => {
            libraryEvents.push(event);
          }),
        notifyProjectsChanged: (changeType, projectId) =>
          Effect.sync(() => {
            projectEvents.push({ changeType, projectId });
          }),
        notifyProjectSessionInvalidation: (event) =>
          Effect.sync(() => {
            sessionEvents.push(event);
          }),
        notifyInboxChanged: (event) =>
          Effect.sync(() => {
            inboxEvents.push(event);
          }),
        notifyExecutionHoldInvalidation: () => Effect.void,
        notifyExecutionHoldPolicyChanged: () => Effect.void,
        notifyPageContentChanged: () => Effect.void,
        pageContentInvalidations: Stream.empty,
        executionHoldInvalidations: Stream.empty,
        projectSessionInvalidations: Stream.empty,
        inboxInvalidations: Stream.empty,
        workInvalidations: Stream.empty,
        projectInvalidations: Stream.empty,
      });
      const automationRouting = AutomationRoutingIndex.of({
        commit: () => undefined,
        runAutomationId: (runId) =>
          runId === "bound-automation-run" ? "observe-automation" : null,
        synchronize: Effect.sync(() => {
          synchronizeCount += 1;
        }),
      });
      const codexEvents = CodexApplicationEventHub.of({
        events: Stream.empty,
        publish: (event) => {
          if (event.kind !== "codex") return;
          if (event.value.type === "automationChanged") {
            scheduledEvents.push(event.value.event);
          }
          if (event.value.type === "automationRunsUpdated") runEvents.push(event.value.event);
        },
      });

      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        live.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(AutomationRoutingIndex, automationRouting),
              Layer.succeed(CodexApplicationEventHub, codexEvents),
              Layer.succeed(DatabaseNotifierRuntime, notifications),
            ),
          ),
        ),
        scope,
      );
      const runtime = Context.get(context, CoreApplicationProjectionRuntime);
      const packet = createCoreLocalCommitFixture({
        commitSeq: 8,
        storeEpoch: "epoch:test",
        payload: {
          module: "automation",
          library_id: "library-1",
          project_id: "project-1",
          event: {
            kind: "automation_changed",
            automation_ids: ["daily-report"],
            lease_ids: [],
            run_ids: ["thread:daily-report"],
            reminder_lease_ids: [],
            snooze_ids: [],
            page_ids: [],
            document_ids: [],
            database_ids: [],
          },
        },
      });

      yield* runtime.publish({ transport_version: 4, packet }, packet.atoms[0]!, "library-1");

      assert.strictEqual(synchronizeCount, 1);
      assert.deepEqual(scheduledEvents, [
        { automationId: "daily-report", sessionId: null, reason: "upsert" },
      ]);
      assert.deepEqual(runEvents, [
        { automationId: "daily-report", runId: "thread:daily-report", reason: "settle" },
      ]);
      assert.deepEqual(inboxEvents, [{ reason: "inbox" }]);

      const pageChange = createCoreLocalCommitFixture({
        commitSeq: 9,
        storeEpoch: "epoch:test",
        payload: {
          module: "library",
          library_id: "library-1",
          event: {
            kind: "library_changed",
            page_ids: ["page-1"],
            database_ids: [],
            view_ids: [],
            parent_keys: [],
            file_revisions: {},
            page_file_manifest_invalidations: {},
            page_file_body_usage_revisions: {},
            page_file_content_invalidations: {},
          },
        },
      });
      yield* runtime.publish(
        { transport_version: 4, packet: pageChange },
        pageChange.atoms[0]!,
        "library-1",
      );
      assert.deepEqual(inboxEvents, [{ reason: "inbox" }, { reason: "content" }]);
      assert.lengthOf(libraryEvents, 1);

      yield* runtime.publishResync({
        commitSeq: 10,
        libraryId: "library-1",
        storeEpoch: "epoch:test",
      });
      assert.deepEqual(libraryEvents.slice(1), [
        {
          version: 1,
          libraryId: "library-1",
          storeEpoch: "epoch:test",
          commitSeq: 10,
          changeKind: "content",
          affectedParentKeys: ["library", "catalog"],
          affectedPageIds: [],
          affectedDatabaseIds: [],
          affectedViewIds: [],
        },
      ]);
      assert.deepEqual(projectEvents, [{ changeType: "update", projectId: undefined }]);
      assert.strictEqual(sessionEvents.length, 1);

      const previousInboxCount = inboxEvents.length;
      for (const [offset, ids] of [
        { automation_ids: ["observe-automation"], run_ids: [] },
        { automation_ids: [], run_ids: ["bound-automation-run"] },
      ].entries()) {
        const change = createCoreLocalCommitFixture({
          commitSeq: 11 + offset,
          storeEpoch: "epoch:test",
          payload: {
            module: "automation",
            library_id: "library-1",
            project_id: null,
            event: {
              kind: "automation_changed",
              ...ids,
              lease_ids: [],
              reminder_lease_ids: [],
              snooze_ids: [],
              page_ids: [],
              document_ids: [],
              database_ids: [],
            },
          },
        });
        yield* runtime.publish(
          { transport_version: 4, packet: change },
          change.atoms[0]!,
          "library-1",
        );
      }
      assert.deepEqual(
        scheduledEvents.slice(-2).map((event) => event.automationId),
        ["observe-automation", "observe-automation"],
      );
      assert.deepEqual(runEvents.at(-1), {
        automationId: "observe-automation",
        runId: "bound-automation-run",
        reason: "settle",
      });
      assert.deepEqual(inboxEvents.slice(previousInboxCount), [
        { reason: "inbox" },
        { reason: "inbox" },
      ]);

      yield* Scope.close(scope, Exit.void);
    }),
);
