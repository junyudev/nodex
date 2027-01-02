import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mergeProjectSessionChanges } from "../../shared/project-session-invalidation";
import type { ProjectSessionsChangeEvent } from "../../shared/ipc-api";
import { CoreApplicationProjectionRuntime } from "../core-runtime/CoreApplicationProjectionRuntime";
import {
  planCoreWorkspaceNotifications,
  allProjectSessionInvalidation,
} from "../core-client/core-project-workspace-invalidation";
import { projectCoreApplicationEvent } from "../core-runtime/CoreApplicationEventProjection";
import { DatabaseNotifierRuntime } from "../host-runtime/DatabaseNotifierRuntime";

/** Read-model fanout only: no Agent Runtime, scheduler or Source producer.
 * A Space rename on the host rereads the name for this desktop's switcher and Home title. */
export const live = (spaceRenamed: Effect.Effect<void>) =>
  Layer.effect(
    CoreApplicationProjectionRuntime,
    Effect.gen(function* () {
      const notifier = yield* DatabaseNotifierRuntime;
      const scope = yield* Effect.scope;
      const sessions = new Map<
        NonNullable<ProjectSessionsChangeEvent["catalog"]>["kind"],
        ProjectSessionsChangeEvent
      >();
      let inbox = false;
      // Host execution emits bursts of metadata commits. One bounded repair per second
      // keeps the remote Desktop within Core's request budget without delaying commit delivery.
      yield* Effect.forever(
        Effect.sleep("1 second").pipe(
          Effect.andThen(
            Effect.gen(function* () {
              const pendingSessions = [...sessions.values()];
              const pendingInbox = inbox;
              sessions.clear();
              inbox = false;
              for (const change of pendingSessions) {
                yield* notifier.notifyProjectSessionInvalidation(change);
              }
              if (pendingInbox) yield* notifier.notifyInboxChanged({ reason: "content" });
            }),
          ),
        ),
      ).pipe(Effect.forkScoped);
      return CoreApplicationProjectionRuntime.of({
        publish: (envelope, atom, libraryId) =>
          Effect.gen(function* () {
            const projected = projectCoreApplicationEvent(envelope, atom, libraryId);
            if (!projected) return;
            if (projected.kind === "store-administration") {
              if (projected.value.operation === "rename_space")
                yield* spaceRenamed.pipe(Effect.forkIn(scope, { startImmediately: true }));
              return;
            }
            if (projected.kind === "database")
              return yield* notifier.notifyDatabaseChanged(projected.value);
            if (projected.kind === "library-navigation") {
              yield* notifier.notifyLibraryNavigationChanged(projected.value);
              if (projected.value.affectedPageIds.length > 0) inbox = true;
              return;
            }
            if (projected.kind === "automation") {
              if (projected.value.automationIds.length === 0 && projected.value.runIds.length === 0)
                return;
              inbox = true;
              return;
            }
            if (projected.kind !== "project-workspace") return;
            // Holds are rare and decide whether this desktop's Composers may send.
            if (
              atom.payload.module === "project_workspace" &&
              atom.payload.event.execution_hold_invalidation
            )
              return yield* notifier.notifyExecutionHoldInvalidation(
                atom.payload.event.execution_hold_invalidation,
              );
            if (projected.value.operationKind === "execution_hold")
              yield* notifier.notifyExecutionHoldPolicyChanged();
            const planned = planCoreWorkspaceNotifications(projected.value);
            if (planned.sessions) {
              const kind = planned.sessions.catalog?.kind ?? "structure";
              const previous = sessions.get(kind);
              sessions.set(
                kind,
                previous
                  ? mergeProjectSessionChanges([previous, planned.sessions])
                  : planned.sessions,
              );
            }
            if (planned.project)
              yield* notifier.notifyProjectsChanged(
                planned.project.changeType,
                planned.project.projectId,
              );
            if (projected.value.inboxChanged || planned.sessions) inbox = true;
          }),
        publishDocument: (documentId, pageId) =>
          notifier.notifyPageContentChanged({ kind: "document", documentId, pageId }),
        publishResync: ({ commitSeq }) =>
          notifier.notifyProjectsChanged("update").pipe(
            Effect.andThen(notifier.notifyPageContentChanged({ kind: "all" })),
            Effect.andThen(notifier.notifyExecutionHoldPolicyChanged()),
            Effect.andThen(
              Effect.sync(() => {
                // A full refresh replaces pending reads, but cannot tell a window which chats were deleted.
                const deletedSessionIds = sessions.get("structure")?.deletedSessionIds;
                sessions.clear();
                sessions.set("structure", {
                  ...allProjectSessionInvalidation(commitSeq),
                  ...(deletedSessionIds && { deletedSessionIds }),
                });
                inbox = true;
              }),
            ),
          ),
      });
    }),
  );
