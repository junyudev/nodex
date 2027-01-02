import { describe, vi } from "vite-plus/test";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { AgentBackendBinding } from "../../shared/agent-backend";
import { DEFAULT_PROJECT_APPEARANCE } from "../../shared/project-appearance";
import type {
  Project,
  ProjectArchiveBlocker,
  ProjectSessionSummary,
  ProjectSession,
} from "../../shared/types";
import {
  AgentRuntimeApplication,
  AgentRuntimeApplicationError,
} from "../agent-runtime/AgentRuntimeApplication";
import { BrowserApplication } from "../browser-application/BrowserApplication";
import { live as projectRuntimeLifecycleLive } from "../host-runtime/ProjectRuntimeLifecycleRuntime";
import { TerminalSessions } from "../terminal-runtime/TerminalSessions";
import type { ProjectWorkspaceApplyResult } from "../core-client/types";
import { ProjectArchiveBlockers } from "./ProjectArchiveBlockers";
import { ProjectLifecycleCommands, live as productionLive } from "./ProjectLifecycleCommands";
import { ProjectWorkspace, type ProjectWorkspaceService } from "./ProjectWorkspace";
import { CodexSidebarSectionSync } from "../codex-application/CodexSidebarSectionSync";
import { ProjectSessionCommands } from "./ProjectSessionCommands";
import { live } from "./ProjectSessionCommandsLive";

describe("ProjectLifecycleCommands", () => {
  const live = productionLive;

  const makeProject = (lifecycle: Project["lifecycle"] = "active"): Project => ({
    id: "project-1",
    libraryId: "library-1",
    databaseId: "database-1",
    defaultDatabaseViewId: "view-1",
    lifecycle,
    bindingRevision: 1,
    name: "Alpha",
    description: "",
    appearance: DEFAULT_PROJECT_APPEARANCE,
    sources: [{ kind: "directory" as const, path: "/workspace/alpha", order: 0 }],
    primaryWorkspaceRoot: "/workspace/alpha",
    pinned: false,
    pinnedOrder: null,
    created: new Date("2026-01-01T00:00:00.000Z"),
    updated: new Date("2026-01-01T00:00:00.000Z"),
  });

  const session = (
    _backendBinding: AgentBackendBinding = { driver: "codex", instanceId: "codex" },
    identity: { readonly sessionId: string; readonly threadId: string } = {
      sessionId: "session-1",
      threadId: "thread-1",
    },
  ): ProjectSessionSummary => ({
    id: identity.sessionId,
    projectId: "project-1",
    noThreadFallbackTitle: "Alpha chat",
    displayTitle: "Alpha chat",
    activityAt: 0,
    managed: false,
    pinned: false,
    pinnedOrder: null,
    archived: false,
    archivedAt: null,
    snooze: null,
    wokeAt: null,
    pageTurn: null,
    canManage: true,
    canStop: true,
    unread: false,
    executionRef: { runtimeId: "engine", threadId: identity.threadId },
    thread: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  const committed = (commitSeq: number, operationId: string): ProjectWorkspaceApplyResult =>
    ({
      status: "committed",
      outcome: {
        affected_project_ids: ["project-1"],
        affected_session_ids: [],
        affected_thread_ids: [],
      },
      receipt: {
        operation_id: operationId,
        duplicate: false,
        affected_project_ids: ["project-1"],
        affected_session_ids: [],
      },
      commit: {
        store_epoch: "epoch:test",
        commit_seq: commitSeq,
        manifest_hash: "f".repeat(64),
      },
    }) as ProjectWorkspaceApplyResult;

  const lifecycleCommand = (lifecycle: "active" | "archived") => ({
    operationId: `operation:${lifecycle}`,
    payload: { projectId: "project-1", lifecycle },
  });

  const testRuntime = (
    blockers: readonly (readonly ProjectArchiveBlocker[])[],
    sessions: readonly ProjectSessionSummary[] = [session()],
  ) => {
    let project = makeProject();
    let blockerRead = 0;
    const setProjectLifecycle = vi.fn((command: ReturnType<typeof lifecycleCommand>) =>
      Effect.sync(() => {
        const lifecycle = command.payload.lifecycle;
        project = { ...project, lifecycle, bindingRevision: project.bindingRevision + 1 };
        return {
          value: project,
          apply: committed(project.bindingRevision, command.operationId),
        };
      }),
    );
    const closeBrowserConversation = vi.fn(() => Effect.void);
    const closeBrowserProject = vi.fn(() => Effect.void);
    const discardExitedSessionsForOwners = vi.fn(() => Effect.succeed<readonly string[]>([]));
    const closeAgentSession = vi.fn(() => Effect.succeed({ closedBindings: 2 }));
    const workspace = ProjectWorkspace.of({
      getProject: () => Effect.succeed(project),
      listProjectSessionSummaryWindow: () =>
        Effect.succeed({
          items: [...sessions],
          nextCursor: null,
          hasMore: false,
          projectionRevision: 1,
          totalCount: sessions.length,
        }),
      setProjectLifecycle,
    } as unknown as ProjectWorkspaceService);
    const lifecycleLayer = live.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            AgentRuntimeApplication,
            AgentRuntimeApplication.of({
              closeProjectExecution: closeAgentSession,
            } as unknown as AgentRuntimeApplication["Service"]),
          ),
          Layer.succeed(
            BrowserApplication,
            BrowserApplication.of({
              closeConversation: closeBrowserConversation,
              localServers: { closeProject: closeBrowserProject },
            } as unknown as BrowserApplication["Service"]),
          ),
          Layer.succeed(
            ProjectArchiveBlockers,
            ProjectArchiveBlockers.of({
              list: () => Effect.succeed(blockers[blockerRead++] ?? []),
            }),
          ),
          projectRuntimeLifecycleLive,
          Layer.succeed(ProjectWorkspace, workspace),
          Layer.succeed(
            TerminalSessions,
            TerminalSessions.of({
              discardExitedSessionsForOwners,
            } as unknown as TerminalSessions["Service"]),
          ),
        ),
      ),
    );
    return {
      layer: lifecycleLayer,
      setProjectLifecycle,
      closeBrowserConversation,
      closeBrowserProject,
      discardExitedSessionsForOwners,
      closeAgentSession,
      blockerReads: () => blockerRead,
    };
  };

  it.effect("blocks archive before durable mutation or runtime cleanup", () => {
    const blocker: ProjectArchiveBlocker = {
      kind: "active-turn",
      threadId: "thread-1",
      label: "Alpha chat",
    };
    const runtime = testRuntime([[blocker]]);
    return Effect.gen(function* () {
      const commands = yield* ProjectLifecycleCommands;
      const result = yield* commands.setLifecycle(lifecycleCommand("archived"));
      assert.strictEqual(result.kind, "rejected");
      if (result.kind !== "rejected") return;
      assert.strictEqual(result.result.outcome.kind, "blocked");
      assert.strictEqual(runtime.setProjectLifecycle.mock.calls.length, 0);
      assert.strictEqual(runtime.closeBrowserConversation.mock.calls.length, 0);
      assert.strictEqual(runtime.closeBrowserProject.mock.calls.length, 0);
      // this test owns the complete ProjectLifecycleCommands application layer.
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect("a silent execution process cannot hold the Project gate after archive commits", () => {
    const runtime = testRuntime([[], []]);
    runtime.closeAgentSession.mockReturnValue(Effect.never as never);
    return Effect.gen(function* () {
      const commands = yield* ProjectLifecycleCommands;
      const archiving = yield* commands
        .setLifecycle(lifecycleCommand("archived"))
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.strictEqual(runtime.closeAgentSession.mock.calls.length, 1);
      yield* TestClock.adjust("30 seconds");
      assert.strictEqual((yield* Fiber.join(archiving)).kind, "committed");
      // A later operation can take the gate the archive released.
      const restored = yield* commands.setLifecycle(lifecycleCommand("active"));
      assert.strictEqual(restored.kind, "committed");
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect("rechecks blockers under the Project gate immediately before commit", () => {
    const blocker: ProjectArchiveBlocker = {
      kind: "pending-request",
      threadId: "thread-1",
      label: null,
    };
    const runtime = testRuntime([[], [blocker]]);
    return Effect.gen(function* () {
      const commands = yield* ProjectLifecycleCommands;
      const result = yield* commands.setLifecycle(lifecycleCommand("archived"));
      assert.strictEqual(result.kind, "rejected");
      if (result.kind !== "rejected") return;
      assert.strictEqual(result.result.outcome.kind, "blocked");
      assert.strictEqual(runtime.blockerReads(), 2);
      assert.strictEqual(runtime.setProjectLifecycle.mock.calls.length, 0);
      // this test owns the complete ProjectLifecycleCommands application layer.
    }).pipe(Effect.provide(runtime.layer));
  });

  it.effect(
    "archives, cleans Project-owned runtimes, and restores through one command owner",
    () => {
      const runtime = testRuntime(
        [[], []],
        [
          session(),
          session(
            { driver: "acpRegistry", instanceId: "claude-local" },
            { sessionId: "session-2", threadId: "thread-2" },
          ),
        ],
      );
      return Effect.gen(function* () {
        const commands = yield* ProjectLifecycleCommands;
        const archived = yield* commands.setLifecycle(lifecycleCommand("archived"));
        assert.strictEqual(archived.kind, "committed");
        if (archived.kind !== "committed") return;
        assert.deepStrictEqual(archived.result.value, {
          kind: "updated",
          project: { ...makeProject(), lifecycle: "archived", bindingRevision: 2 },
          changed: true,
        });
        assert.strictEqual(archived.result.apply.receipt.operation_id, "operation:archived");
        assert.sameMembers(runtime.closeBrowserConversation.mock.calls.flat(), [
          "project:project-1",
          "session-1",
          "session-2",
        ]);
        assert.strictEqual(runtime.closeBrowserProject.mock.calls.length, 1);
        assert.strictEqual(runtime.discardExitedSessionsForOwners.mock.calls.length, 1);
        assert.deepStrictEqual(runtime.closeAgentSession.mock.calls, [["project-1"]]);

        const restored = yield* commands.setLifecycle(lifecycleCommand("active"));
        assert.strictEqual(restored.kind, "committed");
        if (restored.kind !== "committed") return;
        assert.strictEqual(restored.result.value.changed, true);
        assert.strictEqual(restored.result.value.project.lifecycle, "active");
        assert.strictEqual(runtime.setProjectLifecycle.mock.calls.length, 2);
        // this test owns the complete ProjectLifecycleCommands application layer.
      }).pipe(Effect.provide(runtime.layer));
    },
  );

  it.effect("archives an empty Project without activating execution", () => {
    const runtime = testRuntime([[], []], []);
    return Effect.gen(function* () {
      const commands = yield* ProjectLifecycleCommands;
      assert.equal((yield* commands.setLifecycle(lifecycleCommand("archived"))).kind, "committed");
      assert.equal(runtime.closeAgentSession.mock.calls.length, 0);
    }).pipe(Effect.provide(runtime.layer));
  });
});

describe("ProjectSessionCommands", () => {
  const fixture = () => {
    const calls: Array<{ method: string; command: unknown }> = [];
    const browsers: string[] = [];
    const sections: string[] = [];
    let denied = false;
    let committed = false;
    const mutation = (method: string) => (command: unknown) =>
      Effect.gen(function* () {
        calls.push({ method, command });
        if (denied)
          return yield* new AgentRuntimeApplicationError({
            operation: method,
            message: "Scope denied",
            ...(committed ? { committedOperationId: "operation" } : {}),
          });
        return {
          value: {
            id: "session",
            thread: null,
            executionRef: { runtimeId: "runtime", threadId: "engine" },
          } as ProjectSession,
          apply: {} as never,
        };
      });
    const layer = live.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(AgentRuntimeApplication, {
            renameSession: mutation("rename"),
            archiveSession: mutation("archive"),
            unarchiveSession: mutation("unarchive"),
            setPinnedSession: mutation("pin"),
            deleteSession: (command: unknown) =>
              mutation("delete")(command).pipe(Effect.map(({ apply }) => ({ value: true, apply }))),
          } as unknown as AgentRuntimeApplication["Service"]),
          Layer.succeed(BrowserApplication, {
            closeConversation: (id: string) =>
              Effect.sync(() => browsers.push(id)).pipe(Effect.asVoid),
          } as unknown as BrowserApplication["Service"]),
          Layer.succeed(CodexSidebarSectionSync, {
            request: (reason: string) =>
              Effect.sync(() => {
                sections.push(reason);
              }),
          } as unknown as CodexSidebarSectionSync["Service"]),
        ),
      ),
    );
    return {
      calls,
      browsers,
      sections,
      layer,
      deny: () => {
        denied = true;
      },
      committedFailure: () => {
        denied = true;
        committed = true;
      },
    };
  };
  it.effect(
    "Session organization uses one semantic execution owner and closes browser resources after accepted deletion",
    () => {
      const f = fixture();
      return Effect.gen(function* () {
        const commands = yield* ProjectSessionCommands;
        const target = { operationId: "operation", payload: { sessionId: "session" } };
        yield* commands.rename({
          ...target,
          payload: { ...target.payload, input: { title: "Named" } },
        });
        yield* commands.archive(target);
        yield* commands.unarchive(target);
        yield* commands.setPinned({ ...target, payload: { ...target.payload, pinned: true } });
        yield* commands.delete({ ...target, payload: { ...target.payload, keepFiles: false } });
        assert.deepEqual(
          f.calls.map(({ method }) => method),
          ["rename", "archive", "unarchive", "pin", "delete"],
        );
        assert.deepEqual(f.browsers, ["session"]);
        assert.equal(f.sections.length, 5);
      }).pipe(Effect.provide(f.layer));
    },
  );

  it.effect(
    "accepted deletion closes product resources even when durable execution cleanup needs retry",
    () => {
      const f = fixture();
      f.committedFailure();
      return Effect.gen(function* () {
        const commands = yield* ProjectSessionCommands;
        const result = yield* commands
          .delete({
            operationId: "operation",
            payload: { sessionId: "session", keepFiles: false },
          })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure")
          assert.equal(result.failure.committedOperationId, "operation");
        assert.deepEqual(f.browsers, ["session"]);
        assert.deepEqual(f.sections, ["local-mutation"]);
      }).pipe(Effect.provide(f.layer));
    },
  );
  it.effect(
    "a rejected Session command does not close its browser or publish a catalog mutation",
    () => {
      const f = fixture();
      f.deny();
      return Effect.gen(function* () {
        const commands = yield* ProjectSessionCommands;
        const result = yield* commands
          .delete({
            operationId: "operation",
            payload: { sessionId: "session", keepFiles: false },
          })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        assert.deepEqual(f.browsers, []);
        assert.deepEqual(f.sections, []);
      }).pipe(Effect.provide(f.layer));
    },
  );
});
