import { describe } from "vite-plus/test";
import type { Thread, Turn } from "@nodex/codex-app-server-protocol/v2";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { CoreModuleResponseError } from "../core-client/core-client";
import type { ProjectWorkspaceReadSnapshot } from "../core-client/types";
import { CoreModules, type CoreModuleClients } from "../core-runtime/CoreModules";
import { CoreRuntimeError, coreRuntimeError } from "../core-runtime/CoreRuntimeError";
import type { CodexCanonicalConversationState } from "../../shared/codex-conversation-state/codex-conversation-state";
import { CodexApplicationEventHub, type CodexApplicationEvent } from "./CodexApplicationEventHub";
import { CodexAutoThreadTitle } from "./CodexAutoThreadTitle";
import {
  CodexConversationProjection,
  type CodexConversationProjectionService,
} from "./CodexConversationProjection";
import {
  CodexSidebarSyncRuntime,
  type CodexSidebarSyncNotification,
} from "./CodexSidebarSyncRuntime";
import { make, resolveCodexThreadAddedTitlePrompt } from "./CodexThreadDurableProjection";
import { ConversationEntityMap } from "./internal/ConversationEntityMap";

import { CodexGateway } from "../codex-runtime/CodexGateway";
import { CodexRuntimeError, codexRuntimeError } from "../codex-runtime/CodexRuntimeError";
import { ExecutionHostRuntime } from "./ExecutionHostRuntime";
import { CodexThreadCatalog } from "./CodexThreadCatalog";
import { CodexThreadDirectory } from "./CodexThreadDirectory";
import {
  CODEX_PINNED_THREAD_SECTION_ID,
  make as makeCodexSidebarSectionSync,
} from "./CodexSidebarSectionSync";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { DEFAULT_CODEX_HOST_ID } from "../../shared/codex-host";
import { codexHostMessageParts } from "../../shared/codex-host-chunked-message";
import type { CodexConversationSnapshot } from "../../shared/types";
import { make as makeCodexThreadTitlePersistence } from "./CodexThreadTitlePersistence";

describe("CodexThreadDurableProjection", () => {
  type CoreThread = Extract<
    ProjectWorkspaceReadSnapshot["value"],
    { readonly kind: "thread" }
  >["thread"];

  const coreThread = (overrides: Partial<CoreThread> = {}): CoreThread =>
    ({
      thread_id: "thread-a",
      project_id: "project-a",
      session_id: null,
      forked_from_id: null,
      parent_thread_id: null,
      thread_source: null,
      service_name: null,
      agent_nickname: null,
      agent_role: null,
      agent_path: null,
      thread_name: "Thread A",
      thread_preview: "",
      backend_binding: { driver: "codex", instanceId: "codex" },
      model_id: "gpt-test",
      reasoning_effort: "high",
      service_tier: null,
      execution_host_id: "local",
      cwd: "/repo",
      writable_roots: ["/repo"],
      managed_worktree_path: null,
      projectless_output_directory: null,
      projectless_workspace_browser_root: null,
      status: { status_type: "idle", active_flags: [] },
      archived: false,
      pinned_order: null,
      has_unread_turn: false,
      dynamic_tool_catalogs: [],
      created_at: 1,
      updated_at: 1,
      recency_at: 1,
      linked_at: "2026-08-24T00:00:00.000Z",
      ...overrides,
    }) satisfies CoreThread;

  const appThread = (turns: readonly Turn[], overrides: Partial<Thread> = {}): Thread => ({
    model: null,
    reasoningEffort: null,
    id: "thread-a",
    environments: null,
    extra: null,
    sessionId: "session-a",
    forkedFromId: null,
    attachedToThreadId: null,
    parentThreadId: null,
    preview: "notification preview",
    ephemeral: false,
    section: null,
    sectionEnteredAt: null,
    projectId: null,
    historyMode: "paginated",
    modelProvider: "openai",
    createdAt: 1,
    updatedAt: 2,
    recencyAt: 2,
    status: { type: "idle" },
    path: null,
    cwd: "/repo",
    cliVersion: "test",
    originator: null,
    source: "unknown",
    canAcceptDirectInput: true,
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: "Thread A",
    daybreakEnabled: null,
    daybreakProgramPropagationEnrolled: null,
    ...overrides,
    turns: [...turns],
  });

  const missingThread = (threadId: string) =>
    new CoreRuntimeError({
      message: "Native Core workspace.read failed",
      operation: "workspace.read",
      reason: "operation",
      retryable: false,
      cause: new CoreModuleResponseError({
        code: "not_found",
        message: `Missing ${threadId}`,
        retryable: false,
        recovery: { kind: "none" },
      }),
    });

  const noOpAutoTitle = CodexAutoThreadTitle.of({
    schedule: () => Effect.void,
  });

  it("uses a child spawn prompt and never guesses from an unavailable parent", () => {
    const child = appThread([], {
      id: "child-thread",
      parentThreadId: "parent-thread",
      preview: "child preview",
    });
    const parentCanonical = {
      turns: [
        {
          items: [
            {
              type: "collabAgentToolCall",
              receiverThreadIds: ["child-thread"],
              prompt: "Investigate the parser regression",
            },
          ],
        },
      ],
    } as unknown as CodexCanonicalConversationState;

    assert.strictEqual(
      resolveCodexThreadAddedTitlePrompt(child, parentCanonical),
      "Investigate the parser regression",
    );
    assert.strictEqual(resolveCodexThreadAddedTitlePrompt(child, null), "");
  });

  it.effect(
    "accepts status that arrives before Thread identity without issuing a partial update",
    () =>
      Effect.gen(function* () {
        let applyCount = 0;
        let sidebarCount = 0;
        const workspace: CoreModuleClients["workspace"] = {
          admitToolOperation: () => Effect.die("Unexpected application tool admission"),
          recordAgentRun: () => Effect.die("Unexpected Agent attribution"),
          read: (input) =>
            input.kind === "thread"
              ? Effect.fail(missingThread(input.thread_id) as never)
              : Effect.die(`Unexpected read ${input.kind}`),
          apply: () =>
            Effect.sync(() => {
              applyCount += 1;
              return {} as never;
            }),
        };
        const service = yield* make.pipe(
          Effect.provideService(
            CodexApplicationEventHub,
            CodexApplicationEventHub.of({ events: Stream.empty, publish: () => undefined }),
          ),
          Effect.provideService(CodexAutoThreadTitle, noOpAutoTitle),
          Effect.provideService(
            CodexConversationProjection,
            CodexConversationProjection.of({} as CodexConversationProjection["Service"]),
          ),
          Effect.provideService(
            CodexSidebarSyncRuntime,
            CodexSidebarSyncRuntime.of({
              scheduleNotification: () => {
                sidebarCount += 1;
              },
            } as unknown as CodexSidebarSyncRuntime["Service"]),
          ),
          Effect.provideService(
            ConversationEntityMap,
            ConversationEntityMap.of({
              registerThreadMetadata: () => {},
              readThreadMetadata: () => null,
              current: () => null,
            } as unknown as ConversationEntityMap["Service"]),
          ),
          Effect.provideService(
            CoreModules,
            CoreModules.of({ workspace } as unknown as CoreModuleClients),
          ),
        );

        yield* service.observe({
          hostId: "local",
          generation: 1,
          occurrenceId: "local:1:inbox-a:40",
          occurrenceToken: 40,
          notification: {
            method: "thread/status/changed",
            params: {
              threadId: "child-before-identity",
              status: { type: "active", activeFlags: [] },
            },
          },
        });

        assert.strictEqual(applyCount, 0);
        assert.strictEqual(sidebarCount, 0);
      }),
  );

  it.effect(
    "serially commits archive and delete observations before scheduling sidebar repair",
    () =>
      Effect.gen(function* () {
        let stored: CoreThread | null = coreThread();
        const operations: string[] = [];
        const sidebar: string[] = [];
        const events: unknown[] = [];
        const workspace: CoreModuleClients["workspace"] = {
          admitToolOperation: () => Effect.die("Unexpected application tool admission"),
          recordAgentRun: () => Effect.die("Unexpected Agent attribution"),
          read: () =>
            Effect.suspend(() =>
              stored
                ? Effect.succeed({ value: { kind: "thread", thread: stored } } as never)
                : Effect.fail(missingThread("thread-a") as never),
            ),
          apply: (input) =>
            Effect.sync(() => {
              operations.push(input.operationId);
              if (input.intent.kind === "set_thread_archived" && stored) {
                stored = { ...stored, archived: input.intent.archived };
              }
              if (input.intent.kind === "delete_thread") stored = null;
              return {} as never;
            }),
        };
        const service = yield* make.pipe(
          Effect.provideService(
            CodexApplicationEventHub,
            CodexApplicationEventHub.of({
              events: Stream.empty,
              publish: (event) => events.push(event),
            }),
          ),
          Effect.provideService(CodexAutoThreadTitle, noOpAutoTitle),
          Effect.provideService(
            CodexConversationProjection,
            CodexConversationProjection.of({} as CodexConversationProjection["Service"]),
          ),
          Effect.provideService(
            CodexSidebarSyncRuntime,
            CodexSidebarSyncRuntime.of({
              scheduleNotification: ({ notificationMethod }: CodexSidebarSyncNotification) => {
                sidebar.push(notificationMethod);
              },
            } as unknown as CodexSidebarSyncRuntime["Service"]),
          ),
          Effect.provideService(
            ConversationEntityMap,
            ConversationEntityMap.of({
              registerThreadMetadata: () => {},
              readThreadMetadata: () => null,
              current: () => null,
            } as unknown as ConversationEntityMap["Service"]),
          ),
          Effect.provideService(
            CoreModules,
            CoreModules.of({ workspace } as unknown as CoreModuleClients),
          ),
        );

        // A terminal notification from another execution host cannot mutate this durable Thread.
        const foreignBefore = stored;
        assert.isFalse(
          yield* service.acceptsTerminalObservation({ hostId: "remote", threadId: "thread-a" }),
        );
        assert.isTrue(
          yield* service.acceptsTerminalObservation({ hostId: "local", threadId: "thread-a" }),
        );
        for (const method of ["thread/archived", "thread/deleted"] as const) {
          yield* service.observe({
            hostId: "remote",
            generation: 1,
            occurrenceId: `remote:1:${method}`,
            occurrenceToken: 40,
            notification: { method, params: { threadId: "thread-a" } },
          });
        }
        assert.strictEqual(stored, foreignBefore);
        assert.deepEqual(operations, []);
        assert.deepEqual(sidebar, []);
        assert.deepEqual(events, []);

        yield* service.observe({
          hostId: "local",
          generation: 1,
          occurrenceId: "local:1:inbox-a:41",
          occurrenceToken: 41,
          notification: { method: "thread/archived", params: { threadId: "thread-a" } },
        });
        yield* service.observe({
          hostId: "local",
          generation: 1,
          occurrenceId: "local:1:inbox-a:42",
          occurrenceToken: 42,
          notification: { method: "thread/deleted", params: { threadId: "thread-a" } },
        });

        assert.deepEqual(operations, [
          "codex:notification:thread/archived:thread-a:local:1:inbox-a:41",
          "codex:notification:thread/deleted:thread-a:local:1:inbox-a:42",
        ]);
        assert.deepEqual(sidebar, ["thread/archived", "thread/deleted"]);
        assert.isNull(stored);
        assert.deepEqual(events.slice(-2), [
          {
            kind: "codex",
            value: { type: "threadArchivedState", threadId: "thread-a", archived: true },
          },
          {
            kind: "codex",
            value: { type: "threadDeleted", hostId: "local", threadId: "thread-a" },
          },
        ]);
        assert.isTrue(
          yield* service.acceptsTerminalObservation({ hostId: "local", threadId: "thread-a" }),
        );
        stored = coreThread({ backend_binding: { driver: "claudeAgent", instanceId: "claude-a" } });
        const otherBackend = stored;
        assert.isFalse(
          yield* service.acceptsTerminalObservation({ hostId: "local", threadId: "thread-a" }),
        );
        yield* service.observe({
          hostId: "local",
          generation: 1,
          occurrenceId: "local:1:other-backend:43",
          occurrenceToken: 43,
          notification: { method: "thread/deleted", params: { threadId: "thread-a" } },
        });
        assert.strictEqual(stored, otherBackend);
        assert.strictEqual(operations.length, 2);
      }),
  );

  it.effect("invalidates the durable root after deleting a nested Subagent", () =>
    Effect.gen(function* () {
      const threads = new Map<string, CoreThread>([
        ["root-a", coreThread({ thread_id: "root-a", thread_name: "Root" })],
        [
          "child-a",
          coreThread({
            thread_id: "child-a",
            parent_thread_id: "root-a",
            thread_source: "subAgentThreadSpawn",
          }),
        ],
        [
          "grandchild-a",
          coreThread({
            thread_id: "grandchild-a",
            parent_thread_id: "child-a",
            thread_source: "subAgentThreadSpawn",
          }),
        ],
      ]);
      const events: unknown[] = [];
      const workspace: CoreModuleClients["workspace"] = {
        admitToolOperation: () => Effect.die("Unexpected application tool admission"),
        recordAgentRun: () => Effect.die("Unexpected Agent attribution"),
        read: (input) =>
          Effect.sync(() => {
            if (input.kind !== "thread") throw new Error(`Unexpected read ${input.kind}`);
            const thread = threads.get(input.thread_id);
            if (!thread) throw new Error(`Missing fixture Thread ${input.thread_id}`);
            return { value: { kind: "thread", thread } } as never;
          }),
        apply: (input) =>
          Effect.sync(() => {
            if (input.intent.kind === "delete_thread") threads.delete(input.intent.thread_id);
            return {} as never;
          }),
      };
      const service = yield* make.pipe(
        Effect.provideService(
          CodexApplicationEventHub,
          CodexApplicationEventHub.of({
            events: Stream.empty,
            publish: (event) => events.push(event),
          }),
        ),
        Effect.provideService(CodexAutoThreadTitle, noOpAutoTitle),
        Effect.provideService(
          CodexConversationProjection,
          CodexConversationProjection.of({} as CodexConversationProjection["Service"]),
        ),
        Effect.provideService(
          CodexSidebarSyncRuntime,
          CodexSidebarSyncRuntime.of({
            scheduleNotification: () => undefined,
          } as unknown as CodexSidebarSyncRuntime["Service"]),
        ),
        Effect.provideService(
          ConversationEntityMap,
          ConversationEntityMap.of({
            registerThreadMetadata: () => {},
            readThreadMetadata: () => null,
            current: () => null,
          } as unknown as ConversationEntityMap["Service"]),
        ),
        Effect.provideService(
          CoreModules,
          CoreModules.of({ workspace } as unknown as CoreModuleClients),
        ),
      );

      yield* service.observe({
        hostId: "local",
        generation: 1,
        occurrenceId: "local:1:inbox-a:43",
        occurrenceToken: 43,
        notification: { method: "thread/deleted", params: { threadId: "grandchild-a" } },
      });

      assert.isFalse(threads.has("grandchild-a"));
      assert.deepEqual(
        events.filter((event) => (event as { kind?: unknown }).kind === "codex").slice(-2),
        [
          {
            kind: "codex",
            value: { type: "threadDeleted", hostId: "local", threadId: "grandchild-a" },
          },
          {
            kind: "codex",
            value: { type: "subagentOverviewInvalidated", rootThreadId: "root-a" },
          },
        ],
      );
    }),
  );

  it.effect("never treats thread/started as a history transport", () =>
    Effect.gen(function* () {
      const stored = coreThread();
      const hydrated: Array<Parameters<CodexConversationProjection["Service"]["hydrate"]>[0]> = [];
      const addedTitleInputs: Array<Parameters<CodexAutoThreadTitle["Service"]["schedule"]>[0]> =
        [];
      const workspace: CoreModuleClients["workspace"] = {
        admitToolOperation: () => Effect.die("Unexpected application tool admission"),
        recordAgentRun: () => Effect.die("Unexpected Agent attribution"),
        read: () => Effect.succeed({ value: { kind: "thread", thread: stored } } as never),
        apply: () => Effect.succeed({} as never),
      };
      const service = yield* make.pipe(
        Effect.provideService(
          CodexApplicationEventHub,
          CodexApplicationEventHub.of({ events: Stream.empty, publish: () => undefined }),
        ),
        Effect.provideService(
          CodexAutoThreadTitle,
          CodexAutoThreadTitle.of({
            schedule: (input) => Effect.sync(() => addedTitleInputs.push(input)),
          }),
        ),
        Effect.provideService(
          CodexConversationProjection,
          CodexConversationProjection.of({
            hydrate: (input: Parameters<CodexConversationProjection["Service"]["hydrate"]>[0]) =>
              Effect.sync(() => {
                hydrated.push(input);
              }),
          } as unknown as CodexConversationProjection["Service"]),
        ),
        Effect.provideService(
          CodexSidebarSyncRuntime,
          CodexSidebarSyncRuntime.of({
            scheduleNotification: () => undefined,
          } as unknown as CodexSidebarSyncRuntime["Service"]),
        ),
        Effect.provideService(
          ConversationEntityMap,
          ConversationEntityMap.of({
            registerThreadMetadata: () => {},
            readThreadMetadata: () => null,
            current: () => null,
          } as unknown as ConversationEntityMap["Service"]),
        ),
        Effect.provideService(
          CoreModules,
          CoreModules.of({ workspace } as unknown as CoreModuleClients),
        ),
      );
      const poisonTurn: Turn = {
        clientTurnId: null,
        rootTurnId: null,
        id: "turn-poison",
        items: Array.from({ length: 1_000 }, (_, index) => ({
          questions: null,
          type: "agentMessage",
          moderation: null,
          id: `poison-${index}`,
          text: "must not become resident",
          phase: null,
          memoryCitation: null,
          delivery: null,
        })),
        status: "completed",
        error: null,
        itemsView: "full",
        startedAt: 1,
        completedAt: 2,
        durationMs: 1_000,
      };

      yield* service.observe({
        hostId: "local",
        generation: 1,
        occurrenceId: "local:1:inbox-a:43",
        occurrenceToken: 43,
        notification: {
          method: "thread/started",
          params: { thread: appThread([poisonTurn]) },
        },
      });

      assert.lengthOf(hydrated, 1);
      assert.deepEqual(hydrated[0]?.canonical.turns, []);
      assert.strictEqual(hydrated[0]?.pagination.loadedTurnCount, 0);
      assert.isFalse(hydrated[0]?.pagination.hasLoadedOldest);
      assert.strictEqual(hydrated[0]?.pagination.itemsView, "notLoaded");
      assert.deepEqual(addedTitleInputs, [
        { threadId: "thread-a", prompt: "notification preview" },
      ]);
    }),
  );
});

describe("CodexSidebarSectionSync", () => {
  type HostLink = Extract<
    ProjectWorkspaceReadSnapshot["value"],
    { readonly kind: "sidebar_section_host_link_window" }
  >["links"]["items"][number];
  type Intent = Parameters<CoreModuleClients["workspace"]["apply"]>[0]["intent"];
  interface Lanes {
    readonly pinned?: readonly string[];
    readonly work?: readonly string[];
  }

  const PINNED = "sidebar:pinned";
  const WORK = "section:work";
  const REMOTE_WORK = "remote:work";
  const sessionIdOf = (threadId: string) => `session:${threadId}`;

  /**
   * Both sides as they behave: Core marks a lane's host link when the lane changes here, and the
   * host pages its Sections and refuses to be asked for every unsectioned chat.
   */
  const harness = (input: {
    readonly local?: Lanes;
    readonly remote?: Lanes;
    /** Chats the host keeps outside every Section. */
    readonly unsectioned?: readonly string[];
    /** Chats the host does not know yet. */
    readonly unsaved?: readonly string[];
    readonly linked?: "ready" | "pending";
    readonly driver?: "codex" | "acpRegistry";
    readonly sectionDeleted?: boolean;
    readonly remoteName?: string;
    readonly connected?: boolean;
    readonly onMove?: (threadId: string, pin: (threadId: string) => void) => void;
  }) => {
    const local = new Map([
      [PINNED, [...(input.local?.pinned ?? [])]],
      [WORK, [...(input.local?.work ?? [])]],
    ]);
    const remote = new Map([
      [CODEX_PINNED_THREAD_SECTION_ID, [...(input.remote?.pinned ?? [])]],
      [REMOTE_WORK, [...(input.remote?.work ?? [])]],
    ]);
    const unsectioned = new Set(input.unsectioned);
    const unsaved = new Set(input.unsaved);
    const remoteSections = new Map([[REMOTE_WORK, input.remoteName ?? "Work"]]);
    let section = {
      name: "Work",
      revision: 1,
      lifecycle: (input.sectionDeleted ? "deleted" : "active") as "active" | "deleted",
    };
    let links: HostLink[] = input.linked
      ? [
          [PINNED, CODEX_PINNED_THREAD_SECTION_ID],
          [WORK, REMOTE_WORK],
        ].map(([sectionId, remoteId]) => ({
          section_id: sectionId!,
          host_id: "local",
          remote_section_id: remoteId!,
          sync_state: input.linked!,
          observed_generation: 7,
          last_error: null,
          updated_at: "2026-01-01T00:00:00.000Z",
          local_revision: 0,
        }))
      : [];
    const applied: Intent[] = [];
    const requests: Array<{ method: string; params: unknown }> = [];
    let beforeRename: (() => void) | null = null;

    const changedHere = (sectionId: string) => {
      links = links.map((link) =>
        link.section_id === sectionId
          ? { ...link, sync_state: "pending", local_revision: link.local_revision + 1 }
          : link,
      );
    };
    const placeHere = (threadId: string, sectionId: string | null) => {
      for (const [id, threadIds] of local) {
        if (!threadIds.includes(threadId)) continue;
        local.set(
          id,
          threadIds.filter((candidate) => candidate !== threadId),
        );
        changedHere(id);
      }
      if (!sectionId) return;
      local.get(sectionId)?.push(threadId);
      changedHere(sectionId);
    };
    const taskOf = (threadId: string) => ({
      session: { id: sessionIdOf(threadId), pinned: local.get(PINNED)!.includes(threadId) },
      thread: {
        thread_id: threadId,
        execution_host_id: "local",
        backend_binding: { driver: input.driver ?? "codex", instanceId: "test" },
      },
    });
    const page = <Item>(items: readonly Item[]) => ({ items, next_cursor: null });

    const readValue = (request: { readonly kind: string }): unknown => {
      switch (request.kind) {
        case "sidebar_section_window":
          return {
            sections: page([
              { section_id: PINNED, kind: "pinned", name: null, revision: 1, lifecycle: "active" },
              { section_id: WORK, kind: "custom", ...section },
            ]),
          };
        case "sidebar_section_host_link_window":
          return { links: page(links) };
        case "sidebar_section_item_window":
          return {
            items: page(
              local.get(WORK)!.map((threadId) => ({
                value: { kind: "session", task: taskOf(threadId) },
              })),
            ),
          };
        case "sidebar_overview":
          return { pinned_tasks: page(local.get(PINNED)!.map(taskOf)) };
        case "project_window":
          return { projects: page([]) };
        default:
          throw new Error(`Unexpected Core read: ${request.kind}`);
      }
    };
    const applyIntent = (intent: Intent) => {
      if (intent.kind === "upsert_sidebar_section_host_link") {
        const current = links.find((link) => link.section_id === intent.link.section_id);
        const stale =
          current &&
          intent.link.sync_state === "ready" &&
          intent.link.local_revision !== current.local_revision;
        links = [
          ...links.filter((link) => link !== current),
          {
            ...intent.link,
            sync_state: stale ? current.sync_state : intent.link.sync_state,
            local_revision: current?.local_revision ?? 0,
          },
        ];
      } else if (intent.kind === "delete_sidebar_section_host_link") {
        links = links.filter((link) => link.section_id !== intent.section_id);
      } else if (intent.kind === "rename_sidebar_section") {
        section = { ...section, name: intent.name, revision: section.revision + 1 };
        changedHere(WORK);
      } else if (intent.kind === "move_sidebar_section_item" && intent.item.kind === "session") {
        placeHere(intent.item.session_id.replace("session:", ""), intent.section_id ?? null);
      }
    };
    const workspace = {
      read: (request: { readonly kind: string }) =>
        Effect.sync(() => ({ value: { kind: request.kind, ...(readValue(request) as object) } })),
      apply: ({ intent }: { readonly intent: Intent }) =>
        Effect.suspend(() => {
          applied.push(intent);
          if (intent.kind === "rename_sidebar_section" && beforeRename) {
            beforeRename();
            beforeRename = null;
          }
          if (
            intent.kind === "rename_sidebar_section" &&
            intent.expected_revision !== section.revision
          ) {
            return Effect.fail(
              coreRuntimeError({
                operation: "workspace.apply",
                reason: "operation",
                retryable: false,
                cause: new CoreModuleResponseError({
                  code: "revision_conflict",
                  message: "Sidebar Section revision changed",
                  retryable: true,
                } as never),
              }),
            );
          }
          applyIntent(intent);
          return Effect.succeed({ status: "committed" });
        }),
    };

    const answer = (method: string, params: Record<string, unknown>): unknown => {
      switch (method) {
        case "threadSection/list":
          return {
            data: [...remoteSections].map(([id, name]) => ({ id, name, appearance: null })),
            nextCursor: null,
          };
        case "threadSection/delete":
          remoteSections.delete(params.sectionId as string);
          return {};
        case "thread/list": {
          const included = params.includedThreadIds as readonly string[] | undefined;
          if (!params.sectionId && !included) {
            throw new Error("Every unsectioned chat was listed");
          }
          const matching = params.sectionId
            ? (remote.get(params.sectionId as string) ?? [])
            : [...unsectioned].filter((threadId) => included!.includes(threadId));
          const start = Number(params.cursor ?? 0);
          const end = start + (params.limit as number);
          return {
            data: matching.slice(start, end).map((id) => ({ id })),
            nextCursor: end < matching.length ? String(end) : null,
          };
        }
        case "thread/section/move": {
          const threadId = params.threadId as string;
          if (unsaved.has(threadId)) {
            throw codexRuntimeError({
              operation: "gateway.request",
              reason: "request",
              retryable: false,
              hostId: "local",
              method,
              cause: new Error("thread not found"),
            });
          }
          input.onMove?.(threadId, (pinned) => placeHere(pinned, PINNED));
          for (const [id, threadIds] of remote) {
            remote.set(
              id,
              threadIds.filter((candidate) => candidate !== threadId),
            );
          }
          unsectioned.delete(threadId);
          const target = params.sectionId ? remote.get(params.sectionId as string) : undefined;
          if (!target) unsectioned.add(threadId);
          const before = params.beforeThreadId as string | null;
          target?.splice(before ? target.indexOf(before) : target.length, 0, threadId);
          return {};
        }
        default:
          throw new Error(`Unexpected gateway request: ${method}`);
      }
    };
    const gateway = CodexGateway.of({
      localHostId: "local",
      events: Stream.empty,
      connection: () =>
        input.connected === false
          ? Effect.fail(
              codexRuntimeError({
                operation: "gateway.connection",
                reason: "host-unavailable",
                retryable: true,
                hostId: "local",
                cause: new Error("Host is stopped"),
              }),
            )
          : Effect.succeed({ kind: "ready" as const, hostId: "local", generation: 7 }),
      requestOnHost: (_hostId: string, method: string, params: Record<string, unknown>) =>
        Effect.try({
          try: () => {
            requests.push({ method, params });
            return answer(method, params);
          },
          catch: (error) => {
            if (error instanceof CodexRuntimeError) return error;
            throw error;
          },
        }),
    } as unknown as CodexGateway["Service"]);
    const directory = CodexThreadDirectory.of({
      resolve: () => Effect.succeed({ durable: { executionHostId: "local" } } as never),
    } as unknown as CodexThreadDirectory["Service"]);
    const catalog = CodexThreadCatalog.of({
      ensureSession: (threadId: string) =>
        Effect.sync(() => ({
          id: sessionIdOf(threadId),
          archived: false,
          pinned: local.get(PINNED)!.includes(threadId),
        })),
      setPinned: (threadId: string, pinned: boolean) =>
        Effect.sync(() => placeHere(threadId, pinned ? PINNED : null)),
    } as unknown as CodexThreadCatalog["Service"]);
    const runtime = makeCodexSidebarSectionSync.pipe(
      Effect.provideService(CodexGateway, gateway),
      Effect.provideService(CodexThreadCatalog, catalog),
      Effect.provideService(CodexThreadDirectory, directory),
      Effect.provideService(
        CoreModules,
        CoreModules.of({ workspace } as unknown as CoreModules["Service"]),
      ),
      Effect.provideService(
        ExecutionHostRuntime,
        ExecutionHostRuntime.of({
          hosts: () => Effect.succeed([]),
        } as unknown as ExecutionHostRuntime["Service"]),
      ),
    );
    return {
      applied,
      requests,
      runtime,
      sync: Effect.scoped(runtime.pipe(Effect.flatMap((service) => service.syncHost("local")))),
      placeHere,
      placeOnHost: (threadId: string, sectionId: string | null) =>
        answer("thread/section/move", { threadId, sectionId, beforeThreadId: null }),
      saveOnHost: (threadId: string) => {
        unsaved.delete(threadId);
        unsectioned.add(threadId);
      },
      archiveOnHost: (threadId: string) => {
        for (const [id, threadIds] of remote) {
          remote.set(
            id,
            threadIds.filter((candidate) => candidate !== threadId),
          );
        }
      },
      renameHereDuringNextRename: (name: string) => {
        beforeRename = () => {
          section = { ...section, name, revision: section.revision + 1 };
        };
      },
      lanes: () => ({
        local: { pinned: local.get(PINNED), work: local.get(WORK) },
        remote: {
          pinned: remote.get(CODEX_PINNED_THREAD_SECTION_ID),
          work: remote.get(REMOTE_WORK),
        },
      }),
      readLinks: () => links,
    };
  };

  it.effect("restarts reconciliation from fresh Core state after a Section revision conflict", () =>
    Effect.gen(function* () {
      const test = harness({ linked: "ready", remoteName: "Remote Work" });
      test.renameHereDuringNextRename("Concurrent Work");

      const result = yield* test.sync;

      assert.strictEqual(result.capability, "supported");
      assert.deepEqual(
        test.applied.flatMap((intent) =>
          intent.kind === "rename_sidebar_section" ? [intent.expected_revision] : [],
        ),
        [1, 2],
      );
    }),
  );

  it.effect("a Section deleted here is deleted on the host and does not come back", () =>
    Effect.gen(function* () {
      const test = harness({ linked: "ready", sectionDeleted: true });

      const result = yield* test.sync;

      assert.strictEqual(result.importedSections, 0);
      assert.deepEqual(
        test.requests.flatMap(({ method, params }) =>
          method === "threadSection/delete" ? [params] : [],
        ),
        [{ sectionId: REMOTE_WORK }],
      );
      assert.isFalse(test.applied.some(({ kind }) => kind === "create_sidebar_section"));
      assert.isFalse(test.readLinks().some(({ section_id }) => section_id === WORK));
    }),
  );

  it.effect("never projects an ACP Thread into Codex-owned remote Sections", () =>
    Effect.gen(function* () {
      const test = harness({ linked: "pending", driver: "acpRegistry", local: { work: ["a"] } });

      yield* test.sync;

      assert.isFalse(test.requests.some(({ method }) => method === "thread/section/move"));
    }),
  );

  it.effect("syncs Sections of any length without listing the chats outside them", () =>
    Effect.gen(function* () {
      const many = Array.from({ length: 2_500 }, (_, index) => `chat-${index}`);
      const test = harness({
        linked: "ready",
        local: { work: many },
        remote: { work: many },
        unsectioned: ["new"],
      });
      test.placeHere("new", WORK);

      const result = yield* test.sync;

      assert.strictEqual(result.projectedThreads, 1);
      assert.deepEqual(test.lanes().remote.work, [...many, "new"]);
    }),
  );

  it.effect("keeps the pins of both sides the first time they meet", () =>
    Effect.gen(function* () {
      const test = harness({
        local: { pinned: ["here"] },
        remote: { pinned: ["there"] },
        unsectioned: ["here"],
      });

      yield* test.sync;

      const { local, remote } = test.lanes();
      assert.sameMembers(local.pinned!, ["here", "there"]);
      assert.deepEqual(remote.pinned, local.pinned);
      assert.isTrue(test.readLinks().every(({ sync_state }) => sync_state === "ready"));
    }),
  );

  it.effect("carries an unpin to the other side, whichever side made it", () =>
    Effect.gen(function* () {
      const pinned = ["here", "there", "archived", "kept"];
      const test = harness({ linked: "ready", local: { pinned }, remote: { pinned } });

      test.placeHere("here", null);
      yield* test.sync;
      assert.deepEqual(test.lanes().remote.pinned, ["there", "archived", "kept"]);
      assert.deepEqual(test.lanes().local.pinned, ["there", "archived", "kept"]);

      // A chat the host no longer lists was not unpinned there.
      test.placeOnHost("there", null);
      test.archiveOnHost("archived");
      yield* test.sync;
      assert.deepEqual(test.lanes().local.pinned, ["archived", "kept"]);
    }),
  );

  it.effect("keeps a pin that was made while a sync was running", () =>
    Effect.gen(function* () {
      let pinDuringSync = true;
      const test = harness({
        linked: "ready",
        unsectioned: ["first", "second"],
        onMove: (_threadId, pin) => {
          if (!pinDuringSync) return;
          pinDuringSync = false;
          pin("second");
        },
      });
      test.placeHere("first", PINNED);

      yield* test.sync;
      yield* test.sync;

      assert.deepEqual(test.lanes().local.pinned, ["first", "second"]);
      assert.deepEqual(test.lanes().remote.pinned, ["first", "second"]);
    }),
  );

  it.effect("keeps a pin whose chat the host had not saved yet", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const test = harness({ linked: "ready", unsaved: ["new"] });
        const service = yield* test.runtime;
        test.placeHere("new", PINNED);
        yield* service.syncHost("local");

        test.saveOnHost("new");
        yield* service.syncHost("local");

        assert.deepEqual(test.lanes().local.pinned, ["new"]);
        assert.deepEqual(test.lanes().remote.pinned, ["new"]);
      }),
    ),
  );

  it.effect("asks nothing of a host that is not running", () =>
    Effect.gen(function* () {
      const test = harness({ connected: false, local: { pinned: ["a"] } });

      const result = yield* test.sync;

      assert.strictEqual(result.capability, "unavailable");
      assert.deepEqual(test.requests, []);
    }),
  );
});

describe("CodexThreadTitlePersistence", () => {
  const make = makeCodexThreadTitlePersistence;
  type CoreThread = Extract<
    ProjectWorkspaceReadSnapshot["value"],
    { readonly kind: "thread" }
  >["thread"];

  const coreThread = (
    threadId: string,
    name: string,
    backendKind: "codex" | "acp" = "codex",
    executionHostId = "local",
  ): CoreThread =>
    ({
      thread_id: threadId,
      project_id: "project-a",
      session_id: null,
      forked_from_id: null,
      parent_thread_id: null,
      thread_source: null,
      service_name: null,
      agent_nickname: null,
      agent_role: null,
      agent_path: null,
      thread_name: name,
      thread_preview: "",
      backend_binding:
        backendKind === "codex"
          ? { driver: "codex", instanceId: "codex" }
          : { driver: "acpRegistry", instanceId: "claude-local" },
      model_id: "gpt-test",
      reasoning_effort: "high",
      service_tier: null,
      execution_host_id: executionHostId,
      cwd: "/repo",
      writable_roots: ["/repo"],
      managed_worktree_path: null,
      projectless_output_directory: null,
      projectless_workspace_browser_root: null,
      status: { status_type: "idle", active_flags: [] },
      archived: false,
      pinned_order: null,
      has_unread_turn: false,
      dynamic_tool_catalogs: [],
      created_at: 1,
      updated_at: 1,
      recency_at: 1,
      linked_at: "2026-08-24T00:00:00.000Z",
    }) satisfies CoreThread;

  const gateway = (
    request: CodexGateway["Service"]["requestForThread"],
  ): CodexGateway["Service"] => {
    const unsupported = () => Effect.die(new Error("Unsupported test operation"));
    return CodexGateway.of({
      promoteQueuedCatalogPage: Effect.succeed(false),
      localHostId: "local",
      requestRawOnHost: () => Effect.die(new Error("Unsupported raw host request")),
      requestRawForThread: () => Effect.die(new Error("Unsupported raw request")),
      events: Stream.empty,
      requestLocal: unsupported as CodexGateway["Service"]["requestLocal"],
      requestOnHost: unsupported as CodexGateway["Service"]["requestOnHost"],
      requestForThread: request,
      notifyLocal: unsupported,
      connection: unsupported,
      connectionChanges: () => Stream.empty,
      awaitReady: unsupported,
      reconcileHost: unsupported,
      removeHost: unsupported,
      restartHost: unsupported,
    });
  };

  const harness = (input: {
    readonly request: CodexGateway["Service"]["requestForThread"];
    readonly onProject?: (threadId: string, name: string) => void;
    readonly onCoreApply?: (threadId: string, name: string) => void;
    readonly backendKind?: "codex" | "acp";
    readonly executionHostId?: string;
    readonly committedTitle?: string;
    readonly publish?: (event: CodexApplicationEvent) => void;
  }) => {
    const names = new Map<string, string>();
    const projection = CodexConversationProjection.of({
      renameThread: ({ threadId, name }: { readonly threadId: string; readonly name: string }) =>
        Effect.sync(() => {
          names.set(threadId, name);
          input.onProject?.(threadId, name);
        }),
      read: (threadId: string) =>
        Effect.succeed({
          canonical: {} as never,
          snapshot: {
            threadId,
            threadName: names.get(threadId) ?? null,
            ephemeral: false,
            canonicalState: { turns: [{ params: undefined }] },
          } as unknown as CodexConversationSnapshot,
        }),
    } as unknown as CodexConversationProjectionService);
    const workspace: CoreModuleClients["workspace"] = {
      admitToolOperation: () => Effect.die("Unexpected application tool admission"),
      recordAgentRun: () => Effect.die("Unexpected Agent attribution"),
      apply: (operation) =>
        Effect.sync(() => {
          if (operation.intent.kind !== "update_thread") return {} as never;
          const name = operation.intent.patch.thread_name ?? "";
          names.set(operation.intent.thread_id, name);
          input.onCoreApply?.(operation.intent.thread_id, name);
          return {} as never;
        }),
      read: (read) => {
        const id = read.kind === "thread" ? read.thread_id : "unexpected";
        return Effect.succeed({
          value: {
            kind: "thread",
            thread: coreThread(
              id,
              input.committedTitle ?? names.get(id) ?? "",
              input.backendKind,
              input.executionHostId,
            ),
          },
        } as ProjectWorkspaceReadSnapshot);
      },
    };
    return make.pipe(
      Effect.provideService(
        CodexApplicationEventHub,
        CodexApplicationEventHub.of({
          events: Stream.empty,
          publish: input.publish ?? (() => undefined),
        }),
      ),
      Effect.provideService(CodexConversationProjection, projection),
      Effect.provideService(CodexGateway, gateway(input.request)),
      Effect.provideService(
        CodexSidebarSyncRuntime,
        CodexSidebarSyncRuntime.of({
          scheduleNotification: (_notification: CodexSidebarSyncNotification) => undefined,
        } as unknown as CodexSidebarSyncRuntime["Service"]),
      ),
      Effect.provideService(
        CoreModules,
        CoreModules.of({ workspace } as unknown as CoreModuleClients),
      ),
    );
  };

  it.effect("rejects ACP titles before mutating projection, app-server, or Core", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const persistence = yield* harness({
        backendKind: "acp",
        onProject: () => calls.push("project"),
        onCoreApply: () => calls.push("workspace"),
        request: (() => Effect.sync(() => calls.push("remote"))) as never,
      });

      yield* persistence
        .setRequired({ threadId: "thread-acp", name: "ACP", normalization: "trim" })
        .pipe(Effect.flip);
      assert.deepEqual(calls, []);
    }),
  );

  it.effect("serializes the complete title transaction per Thread", () =>
    Effect.gen(function* () {
      const firstRemote = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const calls: string[] = [];
      const persistence = yield* harness({
        request: ((_threadId, _method, params) => {
          const name = (params as { name: string }).name;
          return Effect.sync(() => void calls.push(`remote:${name}`)).pipe(
            Effect.andThen(
              name === "first"
                ? Deferred.succeed(firstRemote, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseFirst)),
                    Effect.as({}),
                  )
                : Effect.succeed({}),
            ),
          );
        }) as CodexGateway["Service"]["requestForThread"],
        onCoreApply: (_threadId, name) => calls.push(`workspace:${name}`),
      });

      const first = yield* Effect.forkChild(
        persistence.setRequired({ threadId: "thread-1", name: "first", normalization: "trim" }),
      );
      yield* Deferred.await(firstRemote);
      const second = yield* Effect.forkChild(
        persistence.setRequired({ threadId: "thread-1", name: "second", normalization: "trim" }),
      );
      yield* Effect.yieldNow;
      assert.deepEqual(calls, ["remote:first"]);
      yield* Deferred.succeed(releaseFirst, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      assert.deepEqual(calls, [
        "remote:first",
        "workspace:first",
        "remote:second",
        "workspace:second",
      ]);
    }),
  );

  it.effect("an automatic title names only an untitled Thread", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const request = ((_threadId, _method, params) =>
        Effect.sync(() =>
          calls.push(`remote:${(params as { name: string }).name}`),
        )) as CodexGateway["Service"]["requestForThread"];
      const automatic = {
        threadId: "thread-1",
        name: "Prompt preview",
        normalization: "trim",
        onlyIfUntitled: true,
      } as const;

      const untitled = yield* harness({ committedTitle: "", request });
      assert.isTrue(yield* untitled.set(automatic));
      assert.deepEqual(calls, ["remote:Prompt preview"]);

      const named = yield* harness({ committedTitle: "Manual title", request });
      assert.isFalse(yield* named.set(automatic));
      assert.deepEqual(calls, ["remote:Prompt preview"]);
    }),
  );

  it.effect("delivers titles and durable summaries without exporting conversation internals", () =>
    Effect.gen(function* () {
      const delivered: CodexApplicationEvent[] = [];
      const persistence = yield* harness({
        request: (() => Effect.succeed({})) as CodexGateway["Service"]["requestForThread"],
        publish: (event) => {
          Array.from(codexHostMessageParts(event, { transferId: `title-${delivered.length}` }));
          delivered.push(event);
        },
      });
      yield* persistence.setRequired({
        threadId: "fork-child",
        name: "Research (2)",
        normalization: "manual",
      });
      assert.deepInclude(delivered, {
        kind: "hostMessage",
        value: {
          type: "threadTitleUpdated",
          hostId: DEFAULT_CODEX_HOST_ID,
          conversationId: "fork-child",
          title: "Research (2)",
        },
      });
      const summary = delivered.find(
        (event) => event.kind === "codex" && event.value.type === "threadSummary",
      );
      assert.isDefined(summary);
      if (summary?.kind !== "codex" || summary.value.type !== "threadSummary") return;
      assert.strictEqual(summary.value.thread.threadName, "Research (2)");
      assert.notProperty(summary.value.thread, "canonicalState");
    }),
  );

  it.effect("routes remote title updates to the Thread execution host", () =>
    Effect.gen(function* () {
      const delivered: CodexApplicationEvent[] = [];
      const persistence = yield* harness({
        executionHostId: "ssh:builder",
        request: (() => Effect.succeed({})) as CodexGateway["Service"]["requestForThread"],
        publish: (event) => delivered.push(event),
      });

      yield* persistence.setRequired({
        threadId: "remote-thread",
        name: "Remote title",
        normalization: "manual",
      });

      assert.deepInclude(delivered, {
        kind: "hostMessage",
        value: {
          type: "threadTitleUpdated",
          hostId: "ssh:builder",
          conversationId: "remote-thread",
          title: "Remote title",
        },
      });
    }),
  );
});
