import { renderWithAppMaitai as render } from "@/test/app-maitai";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";

import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
} from "../../../shared/database-identities";
import type {
  DatabaseViewGroupsSnapshot,
  DatabaseViewWindowSnapshot,
} from "../../../shared/database-views";
import { TestQueryProvider } from "../../test/query";
import { upgradeDatabaseViewConfigV2 } from "../../../shared/database-view-presentation";
import { WorkbenchDatabaseViewSurface } from "./workbench-database-view-surface";
import type { DatabaseViewMutationHistory } from "./database-view-mutation-history";
import {
  buildDatabaseViewWindowRenderModel,
  type DatabaseViewRenderModel,
} from "@/lib/database-view-render-model";
import { useDatabaseViewPresentation } from "@/lib/database-view-presentation";
import { localDatabaseEdits, type LocalDatabaseEdit } from "@/lib/local-database-edits";
import { useDatabaseViewWindow, warmDatabaseView } from "@/lib/use-database-view-window";
import { useDatabaseViewPersonalPreference } from "@/lib/database-view-personal-preferences";
import { createDatabaseViewWindowStoreRegistry } from "@/lib/database-view-window-store";
import { databaseViewHistoryScopeKey } from "./database-view-mutation-history";
import { mountedDatabaseViewHistory } from "./database-view-mutation-history.test-support";
import { committedLocalCommit } from "../../../shared/testing/local-commit";
import {
  ApplicationReadinessRoot,
  createApplicationReadiness,
  useApplicationReady,
} from "@/bootstrap/application-surface";

const api = vi.hoisted(() => ({
  applyDatabaseModule: vi.fn<(typeof import("../../lib/api"))["applyDatabaseModule"]>(),
  applyLibraryDatabaseModule: vi.fn(),
  transferBlocks: vi.fn(),
  undoBlockTransfer: vi.fn(),
  readDatabaseModule: vi.fn(),
  readDatabaseViewGroups: vi.fn(),
  readDatabaseViewWindow: vi.fn(),
  readLibraryDatabaseViewGroups: vi.fn(),
  readLibraryDatabaseViewWindow: vi.fn(),
}));

const lifecycle = vi.hoisted(() => ({ commitPageLifecycleIntent: vi.fn() }));

const presenter = vi.hoisted(() => ({
  props: null as Record<string, unknown> | null,
  store: null as ReturnType<
    ReturnType<typeof createDatabaseViewWindowStoreRegistry>["getStore"]
  > | null,
}));

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  ...api,
}));
vi.mock("../../lib/page-lifecycle-runtime", () => lifecycle);
vi.mock("../../lib/database-view-window-store", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/database-view-window-store")>();
  return {
    ...original,
    getDatabaseViewWindowStore: (...args: Parameters<typeof original.getDatabaseViewWindowStore>) =>
      presenter.store ?? original.getDatabaseViewWindowStore(...args),
  };
});
vi.mock("./workbench-db-view-panel", () => ({
  DatabaseViewTabSurface: ({ children }: { children: import("react").ReactNode }) => children,
  DatabaseViewTabContent: (props: Record<string, unknown>) => {
    presenter.props = props;
    return (
      <button
        type="button"
        onClick={() => {
          const open = props.onOpenPage as (
            pageId: string,
            title: string,
            openMode: "preview" | "durable",
          ) => void;
          open("page-from-database", "From Database", "preview");
        }}
      >
        Shared Database View
      </button>
    );
  },
}));

const timestamp = "2026-08-03T00:00:00.000Z";
function ReadyWorkbench({ children }: { readonly children: import("react").ReactNode }) {
  useApplicationReady(true);
  return children;
}
const databaseId = parseDatabaseId("database:standalone");
const dataSourceId = parseDataSourceId("data-source:standalone");
const viewId = parseDatabaseViewId("database-view:standalone");

const makeWindow = <ProjectScope extends string | null>(
  projectId: ProjectScope,
): DatabaseViewWindowSnapshot<ProjectScope> => ({
  projectId,
  libraryId: "library:test",
  databaseId,
  dataSourceId,
  viewId,
  storeEpoch: "epoch:test",
  commitSeq: 1,
  projection: {
    scopeKey: `scope:${String(viewId)}`,
    schemaVersion: 1,
    revision: 1,
    coveredCommitSeq: 1,
    effectHash: "a".repeat(64),
  },
  nextCursor: null,
  rows: [],
  view: {
    id: viewId,
    databaseBlockId: databaseId,
    projectId,
    name: "Board",
    layout: "board",
    config: {},
    isPrimary: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  },
  query: {
    database: {
      databaseId,
      libraryId: "library:test",
      name: "Tasks",
      lifecycle: "active",
      defaultViewId: viewId,
      metadataRevision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    dataSource: {
      dataSourceId,
      libraryId: "library:test",
      homeDatabaseId: databaseId,
      name: "Pages",
      schemaKey: "nodex.page",
      schemaRevision: 1,
      lifecycle: "active",
      rankKey: "a",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    view: {
      viewId,
      databaseId,
      dataSourceId,
      name: "Board",
      layout: "board",
      config: upgradeDatabaseViewConfigV2({
        schemaKey: "nodex.database-view",
        schemaVersion: 2,
        filter: { kind: "group", operator: "and", children: [] },
        sort: [],
        group: null,
        display: { propertyIds: [], showTitle: true },
      }),
      isDefault: true,
      revision: 1,
      rankKey: "a",
      lifecycle: "active",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    properties: [],
    rows: [],
  },
});

const makeGroups = <ProjectScope extends string | null>(
  projectId: ProjectScope,
): DatabaseViewGroupsSnapshot<ProjectScope> => ({
  projectId,
  libraryId: "library:test",
  databaseId,
  dataSourceId,
  viewId,
  storeEpoch: "epoch:test",
  commitSeq: 1,
  projection: {
    scopeKey: `database_view:library:test:${projectId ?? "library"}:${databaseId}:${dataSourceId}:${viewId}`,
    schemaVersion: 1,
    revision: 1,
    coveredCommitSeq: 1,
    effectHash: "a".repeat(64),
  },
  grouped: false,
  subgrouped: false,
  totalRows: 0,
  totalGroups: 0,
  groupLimit: 200,
  truncated: false,
  groups: [],
});

beforeEach(() => {
  vi.clearAllMocks();
  presenter.props = null;
  presenter.store = null;
  api.readLibraryDatabaseViewGroups.mockResolvedValue(makeGroups(null));
  api.readLibraryDatabaseViewWindow.mockResolvedValue(makeWindow(null));
  api.readDatabaseViewGroups.mockResolvedValue(makeGroups("project-alpha"));
  api.readDatabaseViewWindow.mockResolvedValue(makeWindow("project-alpha"));
  lifecycle.commitPageLifecycleIntent.mockResolvedValue({
    lifecycle: "deleted",
    storeEpoch: "epoch:test",
    commitSeq: 2,
  });
});

describe("WorkbenchDatabaseViewSurface", () => {
  test("independent read sources retire only their own rendered presentation", async () => {
    const window = buildDatabaseViewWindowRenderModel(makeWindow(null));
    const pageId = "page-deleted";
    const canonical = {
      ...window,
      query: {
        ...window.query,
        rows: [
          {
            page: { pageId },
            membership: { membershipId: "membership", dataSourceId },
            position: { rankKey: "a", revision: 1 },
            values: {},
          },
        ],
      },
    } as unknown as DatabaseViewRenderModel;
    const refreshFirst = vi.fn();
    const refreshSecond = vi.fn();
    const hook = renderHook(
      ({ first, second }) => ({
        first: useDatabaseViewPresentation(first, refreshFirst),
        second: useDatabaseViewPresentation(second, refreshSecond),
      }),
      { initialProps: { first: canonical, second: canonical } },
    );
    try {
      // One surface makes the edit; the other shows it too and settles by its own read.
      await act(async () => {
        const edit: LocalDatabaseEdit = {
          operationId: "delete",
          storeEpoch: canonical.storeEpoch,
          change: { kind: "remove_pages", pageIds: [pageId] },
        };
        hook.result.current.first.owner.present(edit);
        await localDatabaseEdits.submit(edit, {
          send: async () => ({
            storeEpoch: canonical.storeEpoch,
            commitSeq: 2,
            committedRevisions: {},
          }),
          receiptOf: (receipt) => receipt,
          isUnconfirmed: () => true,
        });
      });
      expect(refreshFirst).toHaveBeenCalledOnce();
      expect(refreshSecond).not.toHaveBeenCalled();
      await act(async () => {
        hook.rerender({ first: canonical, second: { ...canonical, commitSeq: 2 } });
      });
      await waitFor(() =>
        expect(hook.result.current.second.owner.getActivity().acknowledged).toBe(0),
      );
      expect(hook.result.current.first.owner.getActivity().acknowledged).toBe(1);
      await act(async () => {
        hook.rerender({
          first: { ...canonical, commitSeq: 2 },
          second: { ...canonical, commitSeq: 2 },
        });
      });
      await waitFor(() =>
        expect(hook.result.current.first.owner.getActivity().acknowledged).toBe(0),
      );
    } finally {
      hook.unmount();
    }
  });

  test("the retained View presentation carries each receipt and inverse through the content owner", async () => {
    let commitSeq = 1;
    const window = makeWindow("project-alpha");
    const registry = createDatabaseViewWindowStoreRegistry({
      readViewWindow: async () => ({
        ...window,
        commitSeq,
        projection: { ...window.projection, coveredCommitSeq: commitSeq },
      }),
      readViewGroups: async () => ({
        ...makeGroups("project-alpha"),
        commitSeq,
        projection: { ...window.projection, coveredCommitSeq: commitSeq },
      }),
      getProjectionInvalidationRegistry: () => null,
    });
    presenter.store = registry.getStore("project-alpha", viewId);
    await presenter.store.fetch();
    const initialModel = buildDatabaseViewWindowRenderModel(window);
    const hook = renderHook(() => {
      const board = useDatabaseViewWindow({
        projectId: "project-alpha",
        databaseViewId: viewId,
        enabled: true,
        presentationOverride: null,
        rulesOverride: null,
      });
      const presentation = useDatabaseViewPresentation(
        board.databaseView ?? initialModel,
        board.refresh,
        board.canonicalDatabaseView ?? initialModel,
        board.canonicalReadGeneration,
      );
      return { ...board, presentation };
    });
    await waitFor(() =>
      expect(
        hook.result.current.databaseView,
        JSON.stringify(presenter.store?.getSnapshot()),
      ).not.toBeNull(),
    );
    const model = hook.result.current.databaseView!;
    const { history, timeline, undo } = mountedDatabaseViewHistory(
      databaseViewHistoryScopeKey(model),
    );
    api.applyDatabaseModule.mockImplementation(async (_projectId, request) => {
      commitSeq++;
      const pageId =
        request.operations[0]?.kind === "position_pages"
          ? request.operations[0].pages[0]!.pageId
          : "inverse";
      return {
        ok: true,
        localCommit: committedLocalCommit(model.storeEpoch, commitSeq),
        value: {
          operationId: request.operationId,
          projectId: "project-alpha",
          libraryId: model.libraryId,
          storeEpoch: model.storeEpoch,
          duplicate: false,
          operationKinds: request.operations.map((operation) => operation.kind),
          operationOutcomes: [
            {
              kind: "data_edit",
              operationIndex: 0,
              operationCount: 1,
              undoRecipe: {
                propertyStates: [],
                positionStates: [
                  {
                    viewId,
                    dataSourceId,
                    direction: "asc",
                    beforeRuns: [{ pageIds: [pageId], beforePageId: "previous-neighbor" }],
                    afterRuns: [{ pageIds: [pageId], beforePageId: null }],
                  },
                ],
              },
            },
          ],
          affectedDatabaseIds: [],
          affectedDataSourceIds: [],
          affectedPageIds: [pageId],
          affectedViewIds: [viewId],
          committedRevisions: {},
          commitSeq,
          committedAt: timestamp,
        },
      };
    });
    const drop = (pageId: string) =>
      history.executeOperations({
        model,
        operations: [
          { kind: "position_pages", viewId, pages: [{ pageId, expectedPositionRevision: 0 }] },
        ],
        present: hook.result.current.presentation.owner.present,
      });
    try {
      await act(async () => {
        await drop("older");
      });
      await waitFor(() => expect(hook.result.current.databaseView?.commitSeq).toBe(2));
      await act(async () => {
        await drop("newer");
      });
      await waitFor(() => expect(hook.result.current.databaseView?.commitSeq).toBe(3));
      await act(async () => {
        expect(await undo()).toBe("committed");
      });
      expect(api.applyDatabaseModule.mock.calls.at(-1)?.[1].operations).toEqual([
        {
          kind: "reverse_data_edit",
          recipe: {
            propertyStates: [],
            positionStates: [
              {
                viewId,
                dataSourceId,
                direction: "asc",
                beforeRuns: [{ pageIds: ["newer"], beforePageId: "previous-neighbor" }],
                afterRuns: [{ pageIds: ["newer"], beforePageId: null }],
              },
            ],
          },
        },
      ]);
      expect(history.snapshot().undo.status).toBe("ready");
    } finally {
      hook.unmount();
      timeline.close();
      presenter.store = null;
    }
  });

  test("a View read ahead of its first use opens at once, with the person's own settings", async () => {
    const projectId = "project-warmed";
    presenter.store = null;
    api.readDatabaseModule.mockImplementation(async (_projectId, { read }) => ({
      ok: true,
      value: {
        storeEpoch: "epoch:test",
        commitSeq: 1,
        value:
          read.mode === "view_personal_preferences"
            ? {
                kind: read.mode,
                value: { rulesOverride: {}, presentationOverride: { group: null }, revision: 1 },
              }
            : { kind: "view_collapsed_occurrences", value: { targets: [] } },
      },
    }));
    const window = makeWindow(projectId);
    api.readDatabaseViewWindow.mockResolvedValue(window);
    api.readDatabaseViewGroups.mockResolvedValue({
      ...makeGroups(projectId),
      projection: window.projection,
    });

    await warmDatabaseView(projectId, viewId);
    const { result } = renderHook(() => {
      const personal = useDatabaseViewPersonalPreference(projectId, viewId);
      return useDatabaseViewWindow({
        projectId,
        databaseViewId: viewId,
        enabled: !personal.loading,
        presentationOverride: personal.presentationOverride ?? null,
        rulesOverride: personal.rulesOverride ?? null,
      });
    });

    expect(result.current.databaseView).not.toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(api.readDatabaseViewWindow).toHaveBeenCalledTimes(1);
    expect(api.readDatabaseViewWindow.mock.calls[0]?.[1]).toMatchObject({
      preferencesOverride: { presentationOverride: { group: null } },
    });
  });

  test("routes a Project Board through the shared Database View presenter", async () => {
    const onOpenPageInNewChat = vi.fn();
    const onSendPageToChat = vi.fn();
    render(
      <TestQueryProvider>
        <WorkbenchDatabaseViewSurface
          routingContext={{ kind: "project", projectId: "project-alpha" }}
          target={{ kind: "database-view", databaseViewId: viewId }}
          onOpenPage={() => undefined}
          onOpenPageInNewChat={onOpenPageInNewChat}
          onSendPageToChat={onSendPageToChat}
        />
      </TestQueryProvider>,
    );

    await waitFor(() => expect(presenter.props?.model).toBeTruthy());
    expect(presenter.props).not.toHaveProperty("boardSurface");
    const pageActionPort = presenter.props?.pageActionPort as {
      readonly openInNewChat: typeof onOpenPageInNewChat;
      readonly sendToChat: typeof onSendPageToChat;
      readonly deletePage: (input: { readonly pageId: string }) => Promise<void>;
    };
    expect(pageActionPort.openInNewChat).toBe(onOpenPageInNewChat);
    expect(pageActionPort.sendToChat).toBe(onSendPageToChat);
    expect(pageActionPort.deletePage).toEqual(expect.any(Function));
  });

  test.each([true, false])(
    "waits for initial Database data only when visible=%s",
    async (visible) => {
      let resolveWindow = (_window: DatabaseViewWindowSnapshot<null>): void => undefined;
      api.readLibraryDatabaseViewWindow.mockImplementation(
        () =>
          new Promise<DatabaseViewWindowSnapshot<null>>((resolve) => {
            resolveWindow = resolve;
          }),
      );
      const readiness = createApplicationReadiness();
      const ready = vi.fn();
      void readiness.ready.then(ready);
      render(
        <TestQueryProvider>
          <ApplicationReadinessRoot readiness={readiness}>
            <ReadyWorkbench>
              <WorkbenchDatabaseViewSurface
                isActivePanelTab={visible}
                routingContext={{ kind: "library" }}
                target={{ kind: "database-view", databaseViewId: viewId }}
                onOpenPage={() => undefined}
              />
            </ReadyWorkbench>
          </ApplicationReadinessRoot>
        </TestQueryProvider>,
      );
      await waitFor(() => expect(api.readLibraryDatabaseViewWindow).toHaveBeenCalled());
      expect(screen.getByRole("status").textContent).toBe("Opening Database…");
      if (visible) expect(ready).not.toHaveBeenCalled();
      else await waitFor(() => expect(ready).toHaveBeenCalledOnce());

      await act(async () => resolveWindow(makeWindow(null)));
      await screen.findByRole("button", { name: "Shared Database View" });
      await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    },
  );

  test("finishes initial Database loading at a recoverable error and keeps Retry operable", async () => {
    const error = new Error("Database temporarily unavailable");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    api.readLibraryDatabaseViewWindow.mockRejectedValueOnce(error);
    const readiness = createApplicationReadiness();
    const ready = vi.fn();
    void readiness.ready.then(ready);
    try {
      render(
        <TestQueryProvider>
          <ApplicationReadinessRoot readiness={readiness}>
            <ReadyWorkbench>
              <WorkbenchDatabaseViewSurface
                routingContext={{ kind: "library" }}
                target={{ kind: "database-view", databaseViewId: viewId }}
                onOpenPage={() => undefined}
              />
            </ReadyWorkbench>
          </ApplicationReadinessRoot>
        </TestQueryProvider>,
      );
      await screen.findByRole("alert");
      await waitFor(() => expect(ready).toHaveBeenCalledOnce());
      await act(async () => screen.getByRole("button", { name: "Retry" }).click());
      await screen.findByRole("button", { name: "Shared Database View" });
      expect(ready).toHaveBeenCalledOnce();
      expect(
        logged.mock.calls.flat().some((entry) => String(entry).includes("not wrapped in act")),
      ).toBe(false);
    } finally {
      logged.mockRestore();
    }
  });

  test.each([
    {
      route: "Project",
      routingContext: { kind: "project" as const, projectId: "project-alpha" },
      projectId: "project-alpha",
    },
    { route: "Library", routingContext: { kind: "library" as const }, projectId: null },
  ])(
    "deletes a Page from its $route presentation through the canonical lifecycle",
    async ({ routingContext, projectId }) => {
      render(
        <TestQueryProvider>
          <WorkbenchDatabaseViewSurface
            routingContext={routingContext}
            target={{ kind: "database-view", databaseViewId: viewId }}
            onOpenPage={() => undefined}
          />
        </TestQueryProvider>,
      );

      await waitFor(() => expect(presenter.props?.model).toBeTruthy());
      const pageActionPort = presenter.props?.pageActionPort as {
        readonly deletePage: (input: { readonly pageId: string }) => Promise<void>;
      };

      await act(async () => {
        await pageActionPort.deletePage({ pageId: "page-from-database" });
        await Promise.resolve();
      });

      expect(lifecycle.commitPageLifecycleIntent).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "delete",
          projectId,
          pageId: "page-from-database",
          operationId: expect.any(String),
        }),
      );
    },
  );

  test("keeps the View's history across equivalent presentation rerenders", async () => {
    const content = () => (
      <TestQueryProvider>
        <WorkbenchDatabaseViewSurface
          routingContext={{ kind: "library" }}
          target={{ kind: "database-default", databaseId }}
          onOpenPage={() => undefined}
        />
      </TestQueryProvider>
    );
    const view = render(content());
    await waitFor(() => expect(presenter.props?.model).toBeTruthy());
    const history = presenter.props?.mutationHistory as DatabaseViewMutationHistory;
    await history.executeOperations({
      model: presenter.props?.model as DatabaseViewRenderModel,
      operations: [{ kind: "position_pages", viewId, pages: [] }],
      sendOperations: async () => ({
        operationId: "operation",
        routingContext: { kind: "library" },
        libraryId: "library:test",
        storeEpoch: "epoch:test",
        duplicate: false,
        operationKinds: ["position_pages"],
        operationOutcomes: [],
        affectedDatabaseIds: [],
        affectedDataSourceIds: [],
        affectedPageIds: [],
        affectedViewIds: [viewId],
        committedRevisions: {},
        commitSeq: 2,
        committedAt: timestamp,
      }),
    });
    await act(async () => {
      view.rerender(content());
      await Promise.resolve();
    });
    expect(presenter.props?.mutationHistory).toBe(history);
    expect(history.snapshot().undo.status).toBe("blocked");
  });

  test("uses Library reads and the shared Database View presenter", async () => {
    const onOpenPage = vi.fn();
    const onPresentationChange = vi.fn();
    render(
      <TestQueryProvider>
        <WorkbenchDatabaseViewSurface
          routingContext={{ kind: "library" }}
          target={{ kind: "database-default", databaseId }}
          onOpenPage={onOpenPage}
          onPresentationChange={onPresentationChange}
        />
      </TestQueryProvider>,
    );

    const sharedView = await screen.findByRole("button", {
      name: "Shared Database View",
    });
    expect(api.readLibraryDatabaseViewGroups).toHaveBeenCalledWith({
      databaseId,
    });
    expect(api.readLibraryDatabaseViewWindow).toHaveBeenCalledWith({
      databaseId,
      first: 50,
    });
    expect(api.readDatabaseViewGroups).not.toHaveBeenCalled();
    expect(onPresentationChange).toHaveBeenCalledWith({
      databaseName: "Tasks",
      viewName: "Board",
    });

    fireEvent.click(sharedView);
    expect(onOpenPage).toHaveBeenCalledWith("page-from-database", "From Database", "preview");
  });

  test("switches only the transport boundary for Project authority", async () => {
    render(
      <TestQueryProvider>
        <WorkbenchDatabaseViewSurface
          routingContext={{ kind: "project", projectId: "project-alpha" }}
          target={{ kind: "database-view", databaseViewId: viewId }}
          onOpenPage={vi.fn()}
        />
      </TestQueryProvider>,
    );

    await waitFor(() => {
      expect(presenter.props).not.toBeNull();
    });
    expect(api.readDatabaseViewGroups).toHaveBeenCalledWith("project-alpha", {
      databaseViewId: viewId,
    });
    expect(api.readDatabaseViewWindow).toHaveBeenCalledWith("project-alpha", {
      databaseViewId: viewId,
      first: 50,
    });
    expect(api.readLibraryDatabaseViewGroups).not.toHaveBeenCalled();
  });

  test("bounds grouped window reads for high-cardinality Views", async () => {
    const groups = Array.from({ length: 24 }, (_, index) => ({
      groupKey: `group-${index}`,
      subgroupKey: null,
      totalRows: 1,
    }));
    let activeReads = 0;
    let maxActiveReads = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.readLibraryDatabaseViewGroups.mockResolvedValue({
      ...makeGroups(null),
      grouped: true,
      totalRows: groups.length,
      totalGroups: groups.length,
      groups,
    });
    api.readLibraryDatabaseViewWindow.mockImplementation(async () => {
      activeReads += 1;
      maxActiveReads = Math.max(maxActiveReads, activeReads);
      await gate;
      activeReads -= 1;
      return makeWindow(null);
    });

    render(
      <TestQueryProvider>
        <WorkbenchDatabaseViewSurface
          routingContext={{ kind: "library" }}
          target={{ kind: "database-default", databaseId }}
          onOpenPage={vi.fn()}
        />
      </TestQueryProvider>,
    );

    await waitFor(() => {
      expect(api.readLibraryDatabaseViewWindow).toHaveBeenCalledTimes(8);
    });
    expect(maxActiveReads).toBe(8);

    release();
    await waitFor(() => {
      expect(api.readLibraryDatabaseViewWindow).toHaveBeenCalledTimes(24);
    });
    expect(maxActiveReads).toBe(8);
  });

  test("hides read transport details behind a recoverable database error", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    api.readLibraryDatabaseViewGroups.mockRejectedValueOnce(
      new Error("databaseModuleReadV2 leaked detail"),
    );
    try {
      render(
        <TestQueryProvider>
          <WorkbenchDatabaseViewSurface
            routingContext={{ kind: "library" }}
            target={{ kind: "database-default", databaseId }}
            onOpenPage={vi.fn()}
          />
        </TestQueryProvider>,
      );
      expect(await screen.findByText("Couldn’t open this database")).toBeTruthy();
      expect(screen.queryByText(/databaseModuleReadV2/)).toBeNull();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    } finally {
      consoleError.mockRestore();
    }
  });
});
