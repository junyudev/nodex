import { assert, it } from "@effect/vitest";
import { CORE_CLIENT_REQUIREMENTS } from "@nodex/core-protocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";

import { CoreModuleResponseError } from "../core-client/core-client";
import type {
  ProjectWorkspaceApplyInput,
  ProjectWorkspaceApplyResult,
  ProjectWorkspaceReadSnapshot,
} from "../core-client/types";
import { CoreModules, type CoreModuleClients } from "../core-runtime/CoreModules";
import { CoreRuntimeError } from "../core-runtime/CoreRuntimeError";
import { make, ProjectWorkspaceError } from "./ProjectWorkspace";

type CoreProject = Extract<
  ProjectWorkspaceReadSnapshot["value"],
  { readonly kind: "project" }
>["project"];
type CoreSession = Extract<
  ProjectWorkspaceReadSnapshot["value"],
  { readonly kind: "session" }
>["session"];
type CoreThread = Extract<
  ProjectWorkspaceReadSnapshot["value"],
  { readonly kind: "thread" }
>["thread"];

const project = (id: string, overrides: Partial<CoreProject> = {}): CoreProject => ({
  id,
  library_id: "library:test",
  database_id: `database:${id}`,
  default_database_view_id: null,
  lifecycle: "active",
  binding_revision: 4,
  name: `Project ${id}`,
  description: "Mapped from Core",
  appearance: { color: "blue", marker: { kind: "emoji", emoji: "📘" } },
  sources: [{ kind: "directory" as const, path: `/workspace/${id}`, order: 0 }],
  primary_workspace_root: `/workspace/${id}`,
  pinned: false,
  pinned_order: null,
  created_at: "2026-08-20T08:00:00.000Z",
  updated_at: "2026-08-20T09:00:00.000Z",
  ...overrides,
});

const session = (overrides: Partial<CoreSession> = {}): CoreSession => ({
  id: "session:one",
  project_id: "project:one",
  no_thread_fallback_title: "New chat",
  display_title: "Mapped session",
  activity_at: 2,
  attention_at: 2,
  page_turn: null,
  managed: false,
  pinned: true,
  pinned_order: 1,
  archived: false,
  archived_at: null,
  unread: true,
  unread_from_side_chat: false,
  snooze: null,
  can_manage: true,
  can_stop: true,
  thread_id: "thread:one",
  created_at: "2026-08-20T08:00:00.000Z",
  updated_at: "2026-08-20T09:00:00.000Z",
  ...overrides,
});

const thread = (overrides: Partial<CoreThread> = {}): CoreThread =>
  ({
    thread_id: "thread:one",
    project_id: "project:one",
    session_id: "session:one",
    forked_from_id: null,
    parent_thread_id: null,
    thread_source: null,
    service_name: null,
    agent_nickname: null,
    agent_role: null,
    agent_path: null,
    thread_name: "Mapped thread",
    thread_preview: "Preview",
    backend_binding: { driver: "codex", instanceId: "codex" },
    model_id: "gpt-test",
    reasoning_effort: "high",
    service_tier: null,
    execution_host_id: "local",
    cwd: "/workspace/project:one",
    writable_roots: ["/workspace/project:one"],
    managed_worktree_path: null,
    projectless_output_directory: null,
    projectless_workspace_browser_root: null,
    status: { status_type: "idle", active_flags: [] },
    archived: false,
    pinned_order: null,
    has_unread_turn: true,
    dynamic_tool_catalogs: [],
    created_at: 100,
    updated_at: 200,
    recency_at: 200,
    linked_at: "2026-08-20T08:00:00.000Z",
    ...overrides,
  }) as CoreThread;

const notFound = (id: string) =>
  new CoreRuntimeError({
    message: `Missing ${id}`,
    operation: "workspace.read",
    reason: "operation",
    retryable: false,
    cause: new CoreModuleResponseError({
      code: "not_found",
      message: `Missing ${id}`,
      retryable: false,
      recovery: { kind: "none" },
    }),
  });

const committed = (commitSeq = 7): ProjectWorkspaceApplyResult =>
  ({
    status: "committed",
    outcome: {
      affected_project_ids: [],
      affected_session_ids: [],
      affected_thread_ids: [],
    },
    receipt: {
      operation_id: "operation:test",
      duplicate: false,
      affected_project_ids: [],
      affected_session_ids: [],
    },
    commit: {
      store_epoch: "epoch:test",
      commit_seq: commitSeq,
      manifest_hash: "f".repeat(64),
    },
  }) as ProjectWorkspaceApplyResult;

const core = (
  read: CoreModuleClients["workspace"]["read"],
  apply: CoreModuleClients["workspace"]["apply"] = () => Effect.succeed(committed()),
): CoreModules["Service"] =>
  CoreModules.of({ workspace: { read, apply } } as unknown as CoreModuleClients);

const open = (modules: CoreModules["Service"]) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const workspace = yield* make.pipe(
      Effect.provideService(CoreModules, modules),
      Effect.provideService(Scope.Scope, scope),
    );
    return { scope, workspace };
  });

it.effect("keeps Session directories complete and scopes sidebar pages explicitly", () =>
  Effect.gen(function* () {
    const contract = CORE_CLIENT_REQUIREMENTS.modules.find(
      (entry) => entry.module === "project_workspace",
    );
    if (!contract) throw new Error("Workspace contract is missing");
    const observed: Array<Parameters<CoreModuleClients["workspace"]["read"]>[0]> = [];
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "task_window") return Effect.die("Unexpected Core read");
      observed.push(input);
      return Effect.succeed({
        contract_version: contract.contract_version,
        store_epoch: "epoch:catalog",
        commit_head: 7,
        value: {
          kind: "task_window",
          tasks: {
            items: [],
            next_cursor: "next",
            authority: { projection_revision: 7 },
            total_count: 51,
          },
        },
      } satisfies ProjectWorkspaceReadSnapshot);
    };
    const { scope, workspace } = yield* open(core(reads));
    yield* workspace.listProjectSessionSummaryWindow("project:one");
    const sidebar = yield* workspace.listProjectSessionSummaryWindow(null, {
      placementScope: "builtin",
      after: "sidebar-cursor",
      first: 50,
      query: "  roadmap ",
    });
    // A selection's open chats, ordered by when each came back to a person.
    yield* workspace.listProjectSessionSummaryWindow(null, {
      libraryScope: {
        kind: "chosen",
        projectIds: ["project:two", "project:one"],
        projectless: true,
      },
      lifecycle: "open",
      order: "attention",
      first: 50,
    });
    yield* workspace.listProjectSessionSummaryWindow(null, {
      libraryScope: {
        kind: "except",
        projectIds: ["project:two", "project:one"],
        projectless: true,
      },
      lifecycle: "settled",
      order: "settlement",
    });
    assert.deepEqual(observed, [
      {
        kind: "task_window",
        project_id: "project:one",
        library_scope: null,
        include_archived: false,
        placement_scope: "all",
        lifecycle: "all",
        order: "activity",
        window: { after: null },
      },
      {
        kind: "task_window",
        project_id: null,
        library_scope: null,
        include_archived: false,
        placement_scope: "builtin",
        lifecycle: "all",
        order: "activity",
        query: "roadmap",
        window: { after: "sidebar-cursor", first: 50 },
      },
      {
        kind: "task_window",
        project_id: null,
        library_scope: {
          kind: "chosen",
          project_ids: ["project:one", "project:two"],
          projectless: true,
        },
        include_archived: false,
        placement_scope: "all",
        lifecycle: "open",
        order: "attention",
        window: { after: null, first: 50 },
      },
      {
        kind: "task_window",
        project_id: null,
        library_scope: {
          kind: "except",
          project_ids: ["project:one", "project:two"],
          projectless: true,
        },
        include_archived: false,
        placement_scope: "all",
        lifecycle: "settled",
        order: "settlement",
        window: { after: null },
      },
    ]);
    // A Library selection cannot be combined with a separate Project coordinate.
    const scoped = yield* workspace
      .listProjectSessionSummaryWindow("project:one", { libraryScope: { kind: "all" } })
      .pipe(Effect.flip);
    assert.equal(scoped._tag, "ProjectWorkspaceError");
    assert.equal(observed.length, 4);
    assert.equal(sidebar.projectionRevision, 7);
    assert.equal(sidebar.totalCount, 51);
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("reads several lanes of one scope's chat list from one Core read", () =>
  Effect.gen(function* () {
    const observed: Array<Parameters<CoreModuleClients["workspace"]["read"]>[0]> = [];
    const window = (projectionRevision: number) => ({
      items: [],
      next_cursor: null,
      authority: { projection_revision: projectionRevision },
      total_count: projectionRevision + 50,
    });
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "task_windows") return Effect.die("Unexpected Core read");
      observed.push(input);
      return Effect.succeed({
        value: { kind: "task_windows", lanes: input.lanes.map((_, index) => window(index + 1)) },
      } as unknown as ProjectWorkspaceReadSnapshot);
    };
    const { scope, workspace } = yield* open(core(reads));

    const lanes = yield* workspace.listProjectSessionSummaryLanes("project:one", [
      { first: 50 },
      { first: 50, placementScope: "builtin", order: "manual", query: "  road " },
    ]);
    assert.deepEqual(
      lanes.map((lane) => lane.projectionRevision),
      [1, 2],
    );
    assert.deepEqual(
      lanes.map((lane) => lane.totalCount),
      [51, 52],
    );
    assert.deepEqual(observed, [
      {
        kind: "task_windows",
        project_id: "project:one",
        library_scope: null,
        lanes: [
          {
            include_archived: false,
            placement_scope: "all",
            lifecycle: "all",
            order: "activity",
            window: { after: null, first: 50 },
          },
          {
            include_archived: false,
            placement_scope: "builtin",
            lifecycle: "all",
            order: "manual",
            query: "road",
            window: { after: null, first: 50 },
          },
        ],
      },
    ]);
    // Core accepts at most four lanes; a larger read fails before reaching it.
    const oversized = yield* workspace
      .listProjectSessionSummaryLanes(
        null,
        Array.from({ length: 5 }, () => ({ first: 50 })),
      )
      .pipe(Effect.exit);
    assert.isTrue(Exit.isFailure(oversized));
    assert.strictEqual(observed.length, 1);
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect(
  "Thread admission distinguishes Core rejection, lost replies, and committed readback failure",
  () =>
    Effect.gen(function* () {
      for (const outcome of ["rejected", "uncertain", "committed", "relinked"] as const) {
        let applied = false;
        const transportFailure = new CoreRuntimeError({
          operation: "workspace.apply",
          message: "Core connection lost",
          reason: "operation",
          retryable: false,
          cause: new Error("Connection lost"),
        });
        const rejection = new CoreRuntimeError({
          operation: "workspace.apply",
          message: "Session already owns a Thread",
          reason: "operation",
          retryable: false,
          cause: new CoreModuleResponseError({
            code: "conflict",
            message: "Session already owns a Thread",
            retryable: false,
            recovery: { kind: "none" },
          }),
        });
        const reads: CoreModuleClients["workspace"]["read"] = (input) => {
          if (applied && outcome === "relinked") {
            const relinked = thread({ thread_id: "thread:other" });
            return Effect.succeed({
              value:
                input.kind === "session_detail"
                  ? {
                      kind: "session_detail",
                      session: session({ thread_id: "thread:other" }),
                      thread: relinked,
                    }
                  : { kind: "thread", thread: relinked },
            } as ProjectWorkspaceReadSnapshot);
          }
          if (input.kind === "thread") return Effect.fail(notFound(input.thread_id));
          if (input.kind !== "session_detail") return Effect.die("Unexpected read");
          if (applied) return Effect.fail(transportFailure);
          return Effect.succeed({
            value: { kind: "session_detail", session: session({ thread_id: null }), thread: null },
          } as ProjectWorkspaceReadSnapshot);
        };
        const apply: CoreModuleClients["workspace"]["apply"] = () =>
          Effect.gen(function* () {
            if (outcome === "rejected") return yield* rejection;
            if (outcome === "uncertain") return yield* transportFailure;
            applied = true;
            return committed();
          });
        const { scope, workspace } = yield* open(core(reads, apply));
        const failure = yield* workspace
          .upsertProjectSessionThreadLink({
            sessionId: "session:one",
            projectId: "project:one",
            threadId: "thread:new",
            backendBinding: { driver: "claudeAgent", instanceId: "work" },
            cwd: "/managed/work",
            managedWorktreePath: "/managed/work",
            runtimeWorkspaceRoots: ["/managed/work"],
          })
          .pipe(Effect.flip);
        assert.equal(
          failure.threadAdmissionOutcome,
          outcome === "relinked" ? "committed" : outcome,
        );
        yield* Scope.close(scope, Exit.void);
      }
    }),
);

it.effect("maps Core products and treats not-found as an optional domain result", () =>
  Effect.gen(function* () {
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "project") return Effect.die(new Error("Unexpected Core read"));
      return input.project_id === "project:missing"
        ? Effect.fail(notFound(input.project_id))
        : Effect.succeed({
            value: { kind: "project", project: project(input.project_id) },
          } as ProjectWorkspaceReadSnapshot);
    };
    const { scope, workspace } = yield* open(core(reads));

    const selected = yield* workspace.getProject("project:one");
    assert.deepEqual(selected, {
      id: "project:one",
      libraryId: "library:test",
      databaseId: "database:project:one",
      defaultDatabaseViewId: null,
      lifecycle: "active",
      bindingRevision: 4,
      name: "Project project:one",
      description: "Mapped from Core",
      appearance: { color: "blue", marker: { kind: "emoji", emoji: "📘" } },
      sources: [{ kind: "directory" as const, path: "/workspace/project:one", order: 0 }],
      primaryWorkspaceRoot: "/workspace/project:one",
      pinned: false,
      pinnedOrder: null,
      created: new Date("2026-08-20T08:00:00.000Z"),
      updated: new Date("2026-08-20T09:00:00.000Z"),
    });
    assert.isNull(yield* workspace.getProject("project:missing"));
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("maps the Project window with its Store epoch and projection revision", () =>
  Effect.gen(function* () {
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "project_window") return Effect.die(new Error("Unexpected Core read"));
      return Effect.succeed({
        store_epoch: "epoch:catalog",
        commit_head: 23,
        value: {
          kind: "project_window",
          projects: {
            items: [project("project:one")],
            next_cursor: null,
            authority: { projection_revision: 23 },
          },
        },
      } as unknown as ProjectWorkspaceReadSnapshot);
    };
    const { scope, workspace } = yield* open(core(reads));

    const window = yield* workspace.listProjectWindow();

    assert.strictEqual(window.storeEpoch, "epoch:catalog");
    assert.strictEqual(window.projectionRevision, 23);
    assert.strictEqual(window.items[0]?.id, "project:one");
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("preserves the caller operation identity and returns the exact Core apply evidence", () =>
  Effect.gen(function* () {
    const applied = committed(19);
    const inputs: ProjectWorkspaceApplyInput[] = [];
    let readCount = 0;
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "project") return Effect.die(new Error("Unexpected Core read"));
      readCount += 1;
      return Effect.succeed({
        value: {
          kind: "project",
          project: project(input.project_id, {
            name: readCount === 1 ? "Before" : "After",
            binding_revision: readCount === 1 ? 4 : 5,
          }),
        },
      } as ProjectWorkspaceReadSnapshot);
    };
    const apply: CoreModuleClients["workspace"]["apply"] = (input) =>
      Effect.sync(() => {
        inputs.push(input);
        return applied;
      });
    const { scope, workspace } = yield* open(core(reads, apply));

    const result = yield* workspace.updateProject({
      operationId: "operation:caller",
      projectId: "project:one",
      updates: { name: "After", expectedBindingRevision: 4 },
    });

    assert.strictEqual(inputs[0]?.operationId, "operation:caller");
    assert.deepEqual(inputs[0]?.intent, {
      kind: "update_project",
      project_id: "project:one",
      expected_binding_revision: 4,
      name: "After",
    });
    assert.strictEqual(result.apply, applied);
    assert.strictEqual(result.value.name, "After");
    assert.strictEqual(result.value.bindingRevision, 5);
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("fails a missing Project through the typed Core error path without applying", () =>
  Effect.gen(function* () {
    let applyCalls = 0;
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "project") return Effect.die(new Error("Unexpected Core read"));
      return Effect.fail(notFound(input.project_id));
    };
    const apply: CoreModuleClients["workspace"]["apply"] = () => {
      applyCalls += 1;
      return Effect.succeed(committed());
    };
    const { scope, workspace } = yield* open(core(reads, apply));

    const failure = yield* workspace
      .updateProject({
        operationId: "operation:missing",
        projectId: "project:missing",
        updates: { name: "Missing", expectedBindingRevision: 1 },
      })
      .pipe(Effect.flip);

    assert.instanceOf(failure, ProjectWorkspaceError);
    const runtimeCause = failure.cause;
    assert.instanceOf(runtimeCause, CoreRuntimeError);
    const responseCause = runtimeCause instanceof CoreRuntimeError ? runtimeCause.cause : null;
    assert.instanceOf(responseCause, CoreModuleResponseError);
    assert.strictEqual(
      responseCause instanceof CoreModuleResponseError ? responseCause.coreError.code : null,
      "not_found",
    );
    assert.strictEqual(applyCalls, 0);
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("moves a Thread as one typed Core intent and returns its commit cursor", () =>
  Effect.gen(function* () {
    const applies: ProjectWorkspaceApplyInput[] = [];
    let persisted = thread();
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "thread") return Effect.die(new Error("Unexpected Core read"));
      return Effect.succeed({
        value: { kind: "thread", thread: persisted },
      } as ProjectWorkspaceReadSnapshot);
    };
    const apply: CoreModuleClients["workspace"]["apply"] = (input) =>
      Effect.sync(() => {
        applies.push(input);
        persisted = thread({
          project_id: "project:two",
          cwd: "/workspace/two",
          execution_host_id: "ssh:builder",
        });
        return committed(13);
      });
    const { scope, workspace } = yield* open(core(reads, apply));

    const moved = yield* workspace.moveThread({
      threadId: "thread:one",
      sourceProjectId: "project:one",
      targetProjectId: "project:two",
      afterThreadId: "thread:anchor",
      runtimeWorkspaceRoots: ["/workspace/two"],
      metadata: { executionHostId: "ssh:builder", cwd: "/workspace/two" },
    });

    assert.strictEqual(moved.projectionRevision, 13);
    assert.strictEqual(moved.thread.projectId, "project:two");
    assert.deepEqual(applies[0]?.intent, {
      kind: "move_thread",
      thread_id: "thread:one",
      source: { kind: "project", project_id: "project:one" },
      target: { kind: "project", project_id: "project:two" },
      placement: { kind: "after", thread_id: "thread:anchor" },
      metadata: { execution_host_id: "ssh:builder", cwd: "/workspace/two" },
      runtime_workspace_roots: ["/workspace/two"],
    });
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("serializes pending workspace transitions and accepted commits through Core", () =>
  Effect.gen(function* () {
    const applies: ProjectWorkspaceApplyInput[] = [];
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "thread") return Effect.die(new Error("Unexpected Core read"));
      return Effect.succeed({
        value: {
          kind: "thread",
          thread: thread({ project_id: "project:two", cwd: "/workspace/old" }),
        },
      } as ProjectWorkspaceReadSnapshot);
    };
    const apply: CoreModuleClients["workspace"]["apply"] = (input) =>
      Effect.sync(() => {
        applies.push(input);
        return committed(17 + applies.length);
      });
    const { scope, workspace } = yield* open(core(reads, apply));
    const pending = {
      projectSources: ["/workspace/two"],
      cwd: "/workspace/two/worktree",
      runtimeWorkspaceRoots: ["/workspace/two/worktree", "/workspace/two"],
    };

    yield* workspace.moveThread({
      threadId: "thread:one",
      sourceProjectId: "project:one",
      targetProjectId: "project:two",
      workspaceTransition: { revision: "workspace:r1", pending },
    });
    yield* workspace.commitThreadWorkspaceTransition("thread:one", "workspace:r1", pending);

    assert.deepEqual(
      applies.map(({ intent }) => intent),
      [
        {
          kind: "move_thread",
          thread_id: "thread:one",
          source: { kind: "project", project_id: "project:one" },
          target: { kind: "project", project_id: "project:two" },
          placement: { kind: "start" },
          metadata: {},
          workspace_transition: {
            revision: "workspace:r1",
            pending: {
              project_sources: ["/workspace/two"],
              cwd: "/workspace/two/worktree",
              runtime_workspace_roots: ["/workspace/two/worktree", "/workspace/two"],
            },
          },
        },
        {
          kind: "commit_thread_workspace_transition",
          thread_id: "thread:one",
          revision: "workspace:r1",
          workspace: {
            project_sources: ["/workspace/two"],
            cwd: "/workspace/two/worktree",
            runtime_workspace_roots: ["/workspace/two/worktree", "/workspace/two"],
          },
        },
      ],
    );
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("hydrates a Session and its linked Thread from one Core read", () =>
  Effect.gen(function* () {
    const readKinds: string[] = [];
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      readKinds.push(input.kind);
      if (input.kind === "session_detail") {
        return Effect.succeed({
          value: { kind: "session_detail", session: session(), thread: thread() },
        } as unknown as ProjectWorkspaceReadSnapshot);
      }
      return Effect.die(new Error("Unexpected Core read"));
    };
    const { scope, workspace } = yield* open(core(reads));

    const selected = yield* workspace.getProjectSession("session:one");
    // The Session and its Thread arrive together; no separate Thread read follows.
    assert.deepEqual(
      readKinds.filter((kind) => kind.startsWith("session") || kind === "thread"),
      ["session_detail"],
    );

    assert.strictEqual(selected?.displayTitle, "Mapped session");
    assert.deepEqual(selected?.thread, {
      sessionId: "session:one",
      projectId: "project:one",
      threadId: "thread:one",
      forkedFromId: null,
      parentThreadId: undefined,
      threadSource: null,
      serviceName: null,
      agentNickname: null,
      agentRole: null,
      agentPath: null,
      threadName: "Mapped thread",
      threadPreview: "Preview",
      executionProfile: {
        modelId: "gpt-test",
        reasoningEffort: "high",
        serviceTier: null,
      },
      backendBinding: { driver: "codex", instanceId: "codex" },
      executionHostId: "local",
      cwd: "/workspace/project:one",
      managedWorktreePath: null,
      projectlessOutputDirectory: null,
      projectlessWorkspaceBrowserRoot: null,
      statusType: "idle",
      statusActiveFlags: [],
      archived: false,
      createdAt: 100,
      updatedAt: 200,
      recencyAt: 200,
      linkedAt: "2026-08-20T08:00:00.000Z",
    });
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("serializes updates per Project while allowing independent Projects to proceed", () =>
  Effect.gen(function* () {
    const starts: string[] = [];
    const operationIds: string[] = [];
    const firstAStarted = yield* Deferred.make<void>();
    const bStarted = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "project") return Effect.die(new Error("Unexpected Core read"));
      return Effect.succeed({
        value: { kind: "project", project: project(input.project_id) },
      } as ProjectWorkspaceReadSnapshot);
    };
    const apply: CoreModuleClients["workspace"]["apply"] = (input) => {
      if (input.intent.kind !== "update_project") {
        return Effect.die(new Error("Unexpected Core apply"));
      }
      const projectId = input.intent.project_id;
      return Effect.sync(() => {
        starts.push(projectId);
        operationIds.push(input.operationId);
      }).pipe(
        Effect.andThen(
          projectId === "project:a"
            ? Deferred.succeed(firstAStarted, undefined)
            : Deferred.succeed(bStarted, undefined),
        ),
        Effect.andThen(Deferred.await(release)),
        Effect.as(committed()),
      );
    };
    const { scope, workspace } = yield* open(core(reads, apply));

    const firstA = yield* workspace
      .updateProject({
        operationId: "operation:a1",
        projectId: "project:a",
        updates: { name: "A1", expectedBindingRevision: 1 },
      })
      .pipe(Effect.forkChild);
    yield* Deferred.await(firstAStarted);
    const secondA = yield* workspace
      .updateProject({
        operationId: "operation:a2",
        projectId: "project:a",
        updates: { name: "A2", expectedBindingRevision: 2 },
      })
      .pipe(Effect.forkChild);
    const firstB = yield* workspace
      .updateProject({
        operationId: "operation:b1",
        projectId: "project:b",
        updates: { name: "B1", expectedBindingRevision: 1 },
      })
      .pipe(Effect.forkChild);
    yield* Deferred.await(bStarted);
    assert.deepEqual(starts, ["project:a", "project:b"]);

    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(firstA);
    yield* Fiber.join(secondA);
    yield* Fiber.join(firstB);
    assert.deepEqual(starts, ["project:a", "project:b", "project:a"]);
    assert.deepEqual(operationIds, ["operation:a1", "operation:b1", "operation:a2"]);
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("interrupts an in-flight serialized update when its owner Scope closes", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "project") return Effect.die(new Error("Unexpected Core read"));
      return Effect.succeed({
        value: { kind: "project", project: project(input.project_id) },
      } as ProjectWorkspaceReadSnapshot);
    };
    const apply: CoreModuleClients["workspace"]["apply"] = () =>
      Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
      );
    const { scope, workspace } = yield* open(core(reads, apply));
    const update = yield* workspace
      .updateProject({
        operationId: "operation:a1",
        projectId: "project:a",
        updates: { name: "A1", expectedBindingRevision: 1 },
      })
      .pipe(Effect.forkChild);
    yield* Deferred.await(entered);

    yield* Scope.close(scope, Exit.void);
    yield* Deferred.await(interrupted);

    assert.isTrue(Exit.isFailure(yield* Fiber.await(update)));
  }),
);

it.effect("maps bounded Page Chat activity and threadless related Chat windows", () =>
  Effect.gen(function* () {
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind === "page_chat_activity_summaries") {
        assert.deepEqual(input, {
          kind: "page_chat_activity_summaries",
          page_ids: ["page:one"],
        });
        return Effect.succeed({
          value: {
            kind: "page_chat_activity_summaries",
            summaries: [
              {
                page_id: "page:one",
                related_count: 2,
                working_count: 1,
                waiting_on_approval_count: 1,
                waiting_on_user_input_count: 0,
                error_count: 0,
                unread_count: 1,
                sole_session_id: null,
                runtime_session_ids: [],
                work: {
                  active_chat: null,
                  latest_report: null,
                  managed_session_count: 0,
                  effective_hold: [],
                },
              },
            ],
            projection_revision: 41,
          },
        } as unknown as ProjectWorkspaceReadSnapshot);
      }
      if (input.kind === "page_chat_window") {
        assert.deepEqual(input, {
          kind: "page_chat_window",
          page_id: "page:one",
          include_archived: false,
          window: { after: null, first: 20 },
        });
        return Effect.succeed({
          value: {
            kind: "page_chat_window",
            chats: {
              items: [
                {
                  session_id: "session:threadless",
                  project_id: null,
                  project_name: null,
                  display_title: "Threadless chat",
                  thread_id: null,
                  thread_preview: "",
                  status: null,
                  thread_archived: false,
                  unread: true,
                  session_archived: false,
                  conversation_recency_at: null,
                  linked_at: "2026-08-24T08:00:00.000Z",
                },
              ],
              next_cursor: null,
              authority: { projection_revision: 42 },
            },
          },
        } as unknown as ProjectWorkspaceReadSnapshot);
      }
      return Effect.die(new Error("Unexpected Core read"));
    };
    const { scope, workspace } = yield* open(core(reads));

    const activity = yield* workspace.readPageChatActivitySummaries({
      pageIds: ["page:one"],
    });
    assert.deepEqual(activity, {
      summaries: [
        {
          pageId: "page:one",
          relatedCount: 2,
          workingCount: 1,
          waitingOnApprovalCount: 1,
          waitingOnUserInputCount: 0,
          errorCount: 0,
          unreadCount: 1,
          soleSessionId: null,
          work: {
            activeChat: null,
            latestReport: null,
            managedSessionCount: 0,
            effectiveHold: [],
          },
          runtimeSessionIds: [],
        },
      ],
      projectionRevision: 41,
    });
    const window = yield* workspace.listPageChatWindow({
      pageId: "page:one",
      first: 20,
    });
    assert.deepEqual(window, {
      items: [
        {
          sessionId: "session:threadless",
          projectId: null,
          projectName: null,
          displayTitle: "Threadless chat",
          threadId: null,
          executionRef: null,
          threadPreview: "",
          threadStatus: null,
          threadArchived: false,
          unread: true,
          report: null,
          sessionArchived: false,
          conversationRecencyAt: null,
          linkedAt: "2026-08-24T08:00:00.000Z",
        },
      ],
      nextCursor: null,
      hasMore: false,
      projectionRevision: 42,
    });
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("creates and mutates Page Chat relations through typed Core intents", () =>
  Effect.gen(function* () {
    const applies: ProjectWorkspaceApplyInput[] = [];
    let createdSessionId = "";
    const apply: CoreModuleClients["workspace"]["apply"] = (input) =>
      Effect.sync(() => {
        applies.push(input);
        if (input.intent.kind === "create_session") createdSessionId = input.intent.session_id;
        return committed();
      });
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "session_detail") return Effect.die(new Error("Unexpected Core read"));
      return Effect.succeed({
        value: {
          kind: "session_detail",
          session: session({ id: input.session_id, project_id: "project:one", thread_id: null }),
          thread: null,
        },
      } as ProjectWorkspaceReadSnapshot);
    };
    const { scope, workspace } = yield* open(core(reads, apply));

    const { value: created } = yield* workspace.createProjectSession({
      operationId: "operation:session-create",
      payload: {
        sessionId: "session:created",
        input: {
          projectId: "project:one",
          noThreadFallbackTitle: "Page chat",
          initialPageIds: ["page:one"],
        },
      },
    });
    yield* workspace.linkPageToProjectSession(created.id, {
      pageId: "page:two",
    });
    yield* workspace.handOffPageToProjectSession(created.id, {
      pageId: "page:two",
    });
    yield* workspace.unlinkPageFromProjectSession(created.id, {
      pageId: "page:one",
    });

    assert.strictEqual(created.id, createdSessionId);
    assert.deepEqual(
      applies.map((input) => input.intent),
      [
        {
          kind: "create_session",
          session_id: createdSessionId,
          project_id: "project:one",
          title: "Page chat",
          initial_page_ids: ["page:one"],
        },
        {
          kind: "mutate_session",
          session_id: createdSessionId,
          intent: {
            kind: "link_page",
            page_id: "page:two",
          },
        },
        {
          kind: "mutate_session",
          session_id: createdSessionId,
          intent: {
            kind: "hand_off_page",
            page_id: "page:two",
          },
        },
        {
          kind: "mutate_session",
          session_id: createdSessionId,
          intent: {
            kind: "unlink_page",
            page_id: "page:one",
          },
        },
      ],
    );
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("replays a Session delete through Core operation identity without a stale pre-read", () =>
  Effect.gen(function* () {
    let reads = 0;
    const applies: ProjectWorkspaceApplyInput[] = [];
    const { scope, workspace } = yield* open(
      core(
        () => {
          reads += 1;
          return Effect.die(new Error("Session delete must not read before the idempotent apply"));
        },
        (input) =>
          Effect.sync(() => {
            applies.push(input);
            return committed();
          }),
      ),
    );
    const command = {
      operationId: "operation:session-delete",
      payload: { sessionId: "session:one" },
    } as const;
    const readsBeforeDelete = reads;

    const first = yield* workspace.deleteProjectSession(command);
    const replay = yield* workspace.deleteProjectSession(command);

    assert.strictEqual(first.value, true);
    assert.strictEqual(replay.value, true);
    assert.strictEqual(reads, readsBeforeDelete);
    assert.deepEqual(
      applies.map(({ operationId }) => operationId),
      [command.operationId, command.operationId],
    );
    assert.deepEqual(applies[0]?.intent, {
      kind: "delete_session",
      session_id: command.payload.sessionId,
    });
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect("fails invalid Page Chat input before I/O and propagates caller interruption", () =>
  Effect.gen(function* () {
    let readCount = 0;
    const entered = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    const reads: CoreModuleClients["workspace"]["read"] = () => {
      readCount += 1;
      return Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
      );
    };
    const { scope, workspace } = yield* open(core(reads));
    const readsBeforeInvalidInput = readCount;

    const invalid = yield* Effect.result(
      workspace.readPageChatActivitySummaries({
        pageIds: ["page:one", "page:one"],
      }),
    );
    assert.strictEqual(invalid._tag, "Failure");
    assert.strictEqual(readCount, readsBeforeInvalidInput);

    const pending = yield* workspace
      .readPageChatActivitySummaries({
        pageIds: ["page:one"],
      })
      .pipe(Effect.forkChild);
    yield* Deferred.await(entered);
    yield* Fiber.interrupt(pending);
    yield* Deferred.await(interrupted);

    assert.isTrue(Exit.isFailure(yield* Fiber.await(pending)));
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect(
  "reads earliest linked Pages with current Status labels and rejects oversized Session batches",
  () =>
    Effect.gen(function* () {
      let readCount = 0;
      const reads: CoreModuleClients["workspace"]["read"] = (input) => {
        if (input.kind !== "session_linked_page_summaries") return Effect.die("Unexpected read");
        readCount += 1;
        assert.deepEqual(input, {
          kind: "session_linked_page_summaries",
          session_ids: ["session:one"],
        });
        return Effect.succeed({
          contract_version: CORE_CLIENT_REQUIREMENTS.modules.find(
            (entry) => entry.module === "project_workspace",
          )!.contract_version,
          store_epoch: "epoch:one",
          commit_head: 42,
          value: {
            kind: "session_linked_page_summaries",
            library_id: "library:one",
            projection_revision: 42,
            summaries: [
              {
                session_id: "session:one",
                page: {
                  page_id: "page:one",
                  page_key: "LAB-13",
                  title: "Current title",
                  status: { option_id: "doing", label: "In progress" },
                },
              },
            ],
          },
        });
      };
      const { scope, workspace } = yield* open(core(reads));
      const result = yield* workspace.readSessionLinkedPageSummaries({
        sessionIds: ["session:one"],
      });
      assert.deepEqual(result, {
        summaries: [
          {
            sessionId: "session:one",
            page: {
              pageId: "page:one",
              pageKey: "LAB-13",
              title: "Current title",
              status: { optionId: "doing", label: "In progress" },
            },
          },
        ],
        libraryId: "library:one",
        storeEpoch: "epoch:one",
        projectionRevision: 42,
      });
      const beforeInvalid = readCount;
      for (const sessionIds of [
        ["session:one", "session:one"],
        Array.from({ length: 201 }, (_, i) => `session:${i}`),
      ]) {
        const invalid = yield* Effect.result(
          workspace.readSessionLinkedPageSummaries({ sessionIds }),
        );
        assert.strictEqual(invalid._tag, "Failure");
      }
      assert.strictEqual(readCount, beforeInvalid);
      yield* Scope.close(scope, Exit.void);
    }),
);

it.effect("reads a bounded source side-chat window and validates pagination before Core", () =>
  Effect.gen(function* () {
    const observed: Array<Parameters<CoreModuleClients["workspace"]["read"]>[0]> = [];
    const reads: CoreModuleClients["workspace"]["read"] = (input) => {
      if (input.kind !== "session_side_chats") return Effect.die("Unexpected Core read");
      observed.push(input);
      return Effect.succeed({
        contract_version: CORE_CLIENT_REQUIREMENTS.modules.find(
          (entry) => entry.module === "project_workspace",
        )!.contract_version,
        store_epoch: "epoch:test",
        commit_head: 12,
        value: {
          kind: "session_side_chats",
          side_chats: {
            items: [
              {
                session_id: "side:one",
                display_title: "Investigation",
                archived: true,
                unread: true,
                created_at: "2026-11-09T00:00:00.000Z",
                updated_at: "2026-11-09T01:00:00.000Z",
              },
            ],
            next_cursor: "next",
            authority: { projection_revision: 12 },
          },
        },
      } satisfies ProjectWorkspaceReadSnapshot);
    };
    const { scope, workspace } = yield* open(core(reads));
    const window = yield* workspace.listSessionSideChats("source", { after: "cursor", first: 1 });
    assert.deepEqual(observed, [
      {
        kind: "session_side_chats",
        source_session_id: "source",
        window: { after: "cursor", first: 1 },
      },
    ]);
    assert.deepEqual(window, {
      items: [
        {
          sessionId: "side:one",
          displayTitle: "Investigation",
          archived: true,
          unread: true,
          createdAt: "2026-11-09T00:00:00.000Z",
          updatedAt: "2026-11-09T01:00:00.000Z",
        },
      ],
      nextCursor: "next",
      projectionRevision: 12,
    });
    assert.isTrue(
      Exit.isFailure(yield* Effect.exit(workspace.listSessionSideChats("source", { first: 201 }))),
    );
    assert.equal(observed.length, 1);
    yield* Scope.close(scope, Exit.void);
  }),
);

it.effect(
  "three windows share one Core row read and its bounded response for a catalog revision",
  () =>
    Effect.gen(function* () {
      const requested: string[][] = [];
      let returnedBytes = 0;
      const firstRead = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const row = {
        task: { session: session({ thread_id: null }), thread: null, manual_rank: null },
        listed: true,
        builtin: true,
        side_chat_source_id: null,
        side_chat_title: null,
        page_ids: [],
        has_more_pages: false,
      };
      const read: CoreModuleClients["workspace"]["read"] = (input) =>
        Effect.gen(function* () {
          if (input.kind !== "task_rows") return yield* Effect.die("Unexpected catalog read");
          requested.push([...input.session_ids]);
          yield* Deferred.succeed(firstRead, undefined);
          yield* Deferred.await(release);
          const value = { kind: "task_rows" as const, rows: [row], projection_revision: 71 };
          returnedBytes += Buffer.byteLength(JSON.stringify(value));
          return { contract_version: 1, commit_head: 71, store_epoch: "epoch", value };
        });
      const { scope, workspace } = yield* open(core(read));

      const arrivals = yield* Effect.all(
        Array.from({ length: 3 }, () =>
          workspace.readProjectSessionCatalogRows(["session:one"], 71),
        ),
        { concurrency: "unbounded" },
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(firstRead);
      yield* Deferred.succeed(release, undefined);
      const windows = yield* Fiber.join(arrivals);
      assert.deepEqual(requested, [["session:one"]]);
      assert.isBelow(returnedBytes, 1_200);
      assert.isTrue(
        windows.every(({ rows }) => rows.length === 1 && rows[0]?.summary.id === "session:one"),
      );

      // A later commit cannot reuse an earlier result.
      yield* workspace.readProjectSessionCatalogRows(["session:one"], 72);
      assert.strictEqual(requested.length, 2);
      yield* Scope.close(scope, Exit.void);
    }),
);
