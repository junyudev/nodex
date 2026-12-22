import { describe, expect, test, vi } from "vite-plus/test";
import * as rendererSpace from "./renderer-space";
import { plainTextToPortableRichText } from "../../shared/block-documents/portable-rich-text";
import type { DatabasePageSummary } from "./types";
import { CoreApiError } from "./api";
import { testPropertySemantics } from "../../shared/testing/database-property-record";
import {
  createDatabaseViewWindowStoreRegistry,
  type DatabaseViewWindowStoreDependencies,
} from "./database-view-window-store";
import type {
  DatabaseViewGroupsInput,
  DatabaseViewGroupsSnapshot,
  DatabaseViewWindowInput,
} from "../../shared/database-views";
import type { ProjectionStreamMessage } from "../../shared/projection-stream";
import type { DatabaseViewWindowSnapshot } from "../../shared/database-views";
import {
  type DatabaseViewRecordV2,
  type DatabaseViewQueryResultV2,
} from "../../shared/database-module-v2";
import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
  parseDataSourcePropertyId,
} from "../../shared/database-identities";
import {
  ProjectionInvalidationRegistry,
  type ProjectionRegistration,
} from "./projection-invalidation-registry";
import { upgradeDatabaseViewConfigV2 } from "../../shared/database-view-presentation";
import { UNGROUPED_SCOPE_KEY, groupScopeKeyForColumn } from "./database-view-render-model";

test("Views with identical resource IDs keep a separate window in each Space", () => {
  const namespace = vi.spyOn(rendererSpace, "rendererSpaceId");
  try {
    const registry = createDatabaseViewWindowStoreRegistry();
    namespace.mockReturnValue("space-a");
    const first = registry.getStore("same-project", "same-view");
    namespace.mockReturnValue("space-b");
    expect(registry.getStore("same-project", "same-view")).not.toBe(first);
    namespace.mockReturnValue("space-a");
    expect(registry.getStore("same-project", "same-view")).toBe(first);
  } finally {
    namespace.mockRestore();
  }
});

const rankKeyAt = (index: number) => `a${String(index).padStart(3, "0")}`;

function createDatabaseViewQuery(
  viewId: string,
  pages: readonly DatabasePageSummary[],
): DatabaseViewQueryResultV2 {
  const isPrimary = viewId === "view-primary";
  const libraryId = "library-1";
  const databaseId = parseDatabaseId("database-1");
  const dataSourceId = parseDataSourceId("source-1");
  const statusPropertyId = parseDataSourcePropertyId("status");
  const view: DatabaseViewRecordV2 = {
    viewId: parseDatabaseViewId(viewId),
    databaseId,
    dataSourceId,
    name: isPrimary ? "Primary" : "Focused",
    layout: "board" as const,
    config: upgradeDatabaseViewConfigV2({
      schemaKey: "nodex.database-view",
      schemaVersion: 2,
      filter: { kind: "group", operator: "and", children: [] },
      sort: [
        {
          field: { kind: "manual" },
          direction: "asc",
          nulls: "last",
        },
      ],
      group: { propertyId: statusPropertyId },
      display: { propertyIds: [statusPropertyId], showTitle: true },
    }),
    isDefault: isPrimary,
    revision: 1,
    rankKey: "a",
    lifecycle: "active",
    createdAt: "2026-07-12T00:00:00.000Z",
    updatedAt: "2026-07-12T00:00:00.000Z",
  };
  const database = {
    databaseId,
    libraryId,
    name: "Tasks",
    lifecycle: "active" as const,
    defaultViewId: parseDatabaseViewId("view-primary"),
    metadataRevision: 1,
    createdAt: "2026-07-12T00:00:00.000Z",
    updatedAt: "2026-07-12T00:00:00.000Z",
  };
  const dataSource = {
    dataSourceId,
    libraryId,
    homeDatabaseId: databaseId,
    name: "Pages",
    schemaKey: "nodex.pages",
    schemaRevision: 1,
    lifecycle: "active" as const,
    rankKey: "a",
    createdAt: "2026-07-12T00:00:00.000Z",
    updatedAt: "2026-07-12T00:00:00.000Z",
  };
  const statusProperty = {
    propertyId: statusPropertyId,
    dataSourceId,
    name: "Status",
    ...testPropertySemantics("select"),
    valueType: "select" as const,
    config: {},
    rankKey: "a",
    lifecycle: "active" as const,
    revision: 1,
    createdAt: "2026-07-12T00:00:00.000Z",
    updatedAt: "2026-07-12T00:00:00.000Z",
  };
  return {
    database,
    dataSource,
    properties: [statusProperty],
    view,
    rows: pages.map((page, index) => ({
      pageKey: null,
      membership: {
        membershipId: `membership-${page.id}`,
        dataSourceId,
        revision: 1,
        createdAt: "2026-07-12T00:00:00.000Z",
      },
      page: {
        pageId: page.id,
        libraryId,
        parent: { kind: "data_source" as const, dataSourceId },
        lifecycle: "active" as const,
        parentRevision: 1,
        metadataRevision: 1,
        documentId: `document-${page.id}`,
        documentGeneration: 1,
        documentHeadSeq: 1,
        title: page.title,
        richTitle: page.richTitle,
        preview: page.descriptionPreview,
        plainText: page.descriptionPreview,
        createdAt: "2026-07-12T00:00:00.000Z",
        updatedAt: "2026-07-12T00:00:00.000Z",
      },
      values: {
        [statusPropertyId]: {
          propertyId: statusPropertyId,
          valueType: "select" as const,
          value: page.status,
          revision: 1,
        },
      },
      work: { unsatisfiedCount: 0, blockers: [], owner: null, assignee: null, autoStart: false },
      taskParent: { parentPageId: null, siblingRank: null, valueRevision: 1 },
      position: { rankKey: rankKeyAt(index), revision: 1 },
      effectiveGroupKey: page.status,
      effectiveSubgroupKey: null,
    })),
  };
}

function createPageSummary(title = "Initial title"): DatabasePageSummary {
  return {
    id: "card-1",
    pageKey: null,
    status: "triage",
    archived: false,
    title,
    richTitle: plainTextToPortableRichText(title),
    descriptionPreview: "Initial description",
    descriptionLength: "Initial description".length,
    hasDescription: true,
    priority: "p2-medium",
    estimate: "m",
    tags: [],
    revision: 1,
    created: new Date("2026-02-16T00:00:00.000Z"),
    order: 0,
  };
}

/** One read window: the given Pages in order, or a single Page with the given title. */
function createWindow(
  content: string | readonly DatabasePageSummary[] = "Initial title",
  {
    viewId = "view-primary",
    revision = 1,
    commitSeq = revision,
  }: { viewId?: string; revision?: number; commitSeq?: number } = {},
): DatabaseViewWindowSnapshot {
  const pages = typeof content === "string" ? [createPageSummary(content)] : content;
  const query = createDatabaseViewQuery(viewId, pages);
  return {
    projectId: "project-1",
    libraryId: "library-1",
    databaseId: "database-1",
    dataSourceId: "source-1",
    viewId,
    storeEpoch: "epoch-1",
    commitSeq,
    projection: {
      scopeKey: `scope:${viewId}`,
      schemaVersion: 1,
      revision,
      coveredCommitSeq: commitSeq,
      effectHash: String(revision).padStart(64, "a").slice(-64),
    },
    nextCursor: null,
    rows: pages.map((page, index) => ({
      page,
      groupKey: page.status,
      subgroupKey: null,
      rankKey: rankKeyAt(index),
    })),
    query,
    view: {
      id: viewId,
      databaseBlockId: "database-1",
      projectId: "project-1",
      name: query.view.name,
      layout: query.view.layout,
      config: query.view.config as never,
      isPrimary: query.view.isDefault,
      createdAt: query.view.createdAt,
      updatedAt: query.view.updatedAt,
    },
  };
}

function createGroupsSnapshot(
  overrides: Partial<DatabaseViewGroupsSnapshot> = {},
): DatabaseViewGroupsSnapshot {
  const snapshot = {
    projectId: "project-1",
    libraryId: "library-1",
    databaseId: "database-1",
    dataSourceId: "source-1",
    viewId: "view-primary",
    storeEpoch: "epoch-1",
    commitSeq: 1,
    projection: {
      scopeKey: "scope:view-primary",
      schemaVersion: 1,
      revision: 1,
      coveredCommitSeq: 1,
      effectHash: "1".padStart(64, "a"),
    },
    grouped: false,
    subgrouped: false,
    totalRows: 1,
    totalGroups: 0,
    groupLimit: 200,
    truncated: false,
    groups: [],
    ...overrides,
  };
  return {
    ...snapshot,
  };
}

/**
 * Test registry with an ungrouped groups read by default, which keeps the
 * store on the single flat window path most tests exercise.
 */
function createTestRegistry(dependencies: Partial<DatabaseViewWindowStoreDependencies> = {}) {
  return createDatabaseViewWindowStoreRegistry({
    getProjectionInvalidationRegistry: () => null,
    readViewGroups: async (_projectId, input) => {
      const viewId = input.databaseViewId ?? "view-primary";
      const revision = input.minimumCommitCursor?.commitSeq ?? input.minimumCommitSeq ?? 1;
      return createGroupsSnapshot({
        viewId,
        storeEpoch: input.minimumCommitCursor?.storeEpoch ?? "epoch-1",
        commitSeq: revision,
        projection: {
          scopeKey: `scope:${viewId}`,
          schemaVersion: 1,
          revision,
          coveredCommitSeq: revision,
          effectHash: String(revision).padStart(64, "a").slice(-64),
        },
      });
    },
    ...dependencies,
  });
}

function createProjectionHarness() {
  const projectionListeners = new Set<(message: ProjectionStreamMessage) => void>();
  let latestMessage: ProjectionStreamMessage | null = null;
  const registry = new ProjectionInvalidationRegistry({
    subscribeProjection: (scope, listener) => {
      projectionListeners.add(listener);
      if (latestMessage) {
        listener({
          version: 2,
          kind: "checkpoint",
          scope,
          stream: latestMessage.stream,
        });
      }
      return () => projectionListeners.delete(listener);
    },
  });
  const registrations: ProjectionRegistration[] = [];
  const register = registry.register.bind(registry);
  registry.register = (registration) => {
    registrations.push(registration);
    return register(registration);
  };
  return {
    getRegistry: () => registry,
    registrations,
    publish: (message: ProjectionStreamMessage) => {
      latestMessage = message;
      for (const listener of projectionListeners) listener(message);
    },
  };
}

function pageChanged(
  commitSeq: number,
  pageId = "card-1",
  viewId = "view-primary",
): ProjectionStreamMessage {
  return {
    version: 2,
    kind: "effect",
    scope: {
      kind: "project",
      libraryId: "library-1",
      projectId: "project-1",
    },
    stream: { storeEpoch: "epoch-1", commitSeq },
    delivery: {
      storeEpoch: "epoch-1",
      commitSeq,
      manifestHash: String(commitSeq).padStart(64, "b").slice(-64),
      operationId: `operation-${commitSeq}`,
      committedAt: "2026-08-06T00:00:00.000Z",
      impact: {
        kind: "resources",
        page_ids: [pageId],
        database_ids: ["database-1"],
        data_source_ids: ["source-1"],
        view_ids: ["view-focused", "view-primary"],
        document_heads: [
          {
            page_id: pageId,
            document_id: "document-1",
            generation: 1,
            head_seq: commitSeq,
          },
        ],
      },
      effect: {
        scope: {
          schema_version: 1,
          canonical_key: `scope:${viewId}`,
          scope: {
            kind: "database_view",
            project_id: "project-1",
            database_id: "database-1",
            data_source_id: "source-1",
            view_id: viewId,
          },
        },
        baseRevision: Math.max(0, commitSeq - 1),
        resultRevision: commitSeq,
        coveredCommitSeq: commitSeq,
        patch: null,
        requiresReadAtLeast: true,
        effectHash: String(commitSeq).padStart(64, "a").slice(-64),
      },
    },
  };
}

function pageRemoved(commitSeq: number, pageId: string): ProjectionStreamMessage {
  const message = pageChanged(commitSeq, pageId);
  if (message.kind !== "effect") throw new Error("Projection fixture is invalid");
  return {
    ...message,
    delivery: {
      ...message.delivery,
      effect: {
        ...message.delivery.effect,
        patch: {
          kind: "database_row_remove",
          projectId: "project-1",
          databaseId: "database-1",
          dataSourceId: "source-1",
          viewId: "view-primary",
          pageId,
          totalRows: 0,
          groupKey: "triage",
          subgroupKey: null,
          groupTotal: 0,
        },
      },
    },
  };
}

function pageUpserted(
  commitSeq: number,
  page: DatabasePageSummary,
  rankKey = "b",
): ProjectionStreamMessage {
  const message = pageChanged(commitSeq, page.id);
  if (message.kind !== "effect") throw new Error("Projection fixture is invalid");
  return {
    ...message,
    delivery: {
      ...message.delivery,
      effect: {
        ...message.delivery.effect,
        patch: {
          kind: "database_row_upsert",
          projectId: "project-1",
          databaseId: "database-1",
          dataSourceId: "source-1",
          viewId: "view-primary",
          row: page,
          sourceRow: {
            page_id: page.id,
            lifecycle: "active",
            title: page.title,
            rich_title: page.richTitle,
            description_preview: page.descriptionPreview,
            description_length: page.descriptionPreview.length,
            has_description: page.descriptionPreview.length > 0,
            database_values: { status: page.status },
            work: {
              unsatisfied_count: 0,
              blockers: [],
              owner: null,
              assignee: null,
              auto_start: false,
            },
            intrinsic_properties: {},
            database_value_revisions: { status: 1 },
            task_parent_page_id: null,
            task_sibling_rank: null,
            task_parent_value_revision: 1,
            metadata_revision: page.revision ?? 1,
            parent_revision: 1,
            document_id: `document:${page.id}`,
            document_generation: 1,
            document_head_seq: 1,
            membership_id: `membership:${page.id}`,
            membership_revision: 1,
            membership_created_at: "2026-08-06T00:00:00.000Z",
            created_at: "2026-08-06T00:00:00.000Z",
            updated_at: "2026-08-06T00:00:00.000Z",
            effective_group_key: page.status,
            effective_subgroup_key: null,
            rank_key: rankKey,
            position_revision: 1,
          },
          effectiveGroupKey: page.status,
          effectiveSubgroupKey: null,
          rankKey,
          totalRows: 2,
          groupTotal: 2,
        },
      },
    },
  };
}

type DatabaseViewWindowStore = ReturnType<
  ReturnType<typeof createDatabaseViewWindowStoreRegistry>["getStore"]
>;

const shownRows = (store: DatabaseViewWindowStore) =>
  store.getSnapshot().databaseView?.columns.flatMap((column) => column.rows) ?? [];
const shownTitles = (store: DatabaseViewWindowStore) => shownRows(store).map((row) => row.title);
const shownPageIds = (store: DatabaseViewWindowStore) => shownRows(store).map((row) => row.pageId);

function waitForMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(), 0);
  });
}

function waitForProjectionRepair(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(), 350);
  });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolveFn, rejectFn) => {
    resolve = resolveFn;
    reject = rejectFn;
  });
  return {
    promise,
    resolve,
    reject,
  };
}

describe("Database View window store", () => {
  test("re-reads group and row windows with the current personal presentation", async () => {
    const windowInputs: DatabaseViewWindowInput[] = [];
    const groupInputs: DatabaseViewGroupsInput[] = [];
    const registry = createTestRegistry({
      readViewWindow: async (_projectId, input) => {
        windowInputs.push(input);
        return createWindow(undefined, { viewId: "view-focused", revision: windowInputs.length });
      },
      readViewGroups: async (_projectId, input) => {
        groupInputs.push(input);
        return createGroupsSnapshot({
          viewId: "view-focused",
          commitSeq: groupInputs.length,
          projection: {
            scopeKey: "scope:view-focused",
            schemaVersion: 1,
            revision: groupInputs.length,
            coveredCommitSeq: groupInputs.length,
            effectHash: String(groupInputs.length).padStart(64, "a").slice(-64),
          },
        });
      },
    });
    const store = registry.getStore("project-1", "view-focused");
    await store.fetch();

    store.setPreferencesOverride({ rulesOverride: {}, presentationOverride: { group: null } });
    await store.fetch();

    expect(groupInputs.at(-1)?.preferencesOverride?.presentationOverride).toEqual({
      group: null,
    });
    expect(windowInputs.at(-1)?.preferencesOverride?.presentationOverride).toEqual({
      group: null,
    });
  });

  test("keeps rows already read when the person's settings change nothing", async () => {
    let reads = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        reads += 1;
        return createWindow();
      },
    });
    const store = registry.getStore("project-1", "view-primary");
    await store.fetch();

    store.setPreferencesOverride({ rulesOverride: {}, presentationOverride: {} });
    const release = store.subscribe(() => {});
    await waitForMicrotasks();

    expect(reads).toBe(1);
    release();
  });

  test("keeps the last readable projection until a presentation refresh replaces it", async () => {
    const replacement = createDeferred<DatabaseViewWindowSnapshot>();
    let readGeneration = 0;
    const registry = createTestRegistry({
      readViewGroups: async () => {
        readGeneration += 1;
        return createGroupsSnapshot({
          viewId: "view-focused",
          commitSeq: readGeneration,
          projection: {
            scopeKey: "scope:view-focused",
            schemaVersion: 1,
            revision: readGeneration,
            coveredCommitSeq: readGeneration,
            effectHash: String(readGeneration).padStart(64, "a").slice(-64),
          },
        });
      },
      readViewWindow: async () =>
        readGeneration === 1
          ? createWindow("Visible before refresh", { viewId: "view-focused" })
          : await replacement.promise,
    });
    const store = registry.getStore("project-1", "view-focused");
    await store.fetch();

    store.setPreferencesOverride({ rulesOverride: {}, presentationOverride: { group: null } });
    const refresh = store.fetch();
    await waitForMicrotasks();

    expect(store.getSnapshot().loading).toBe(false);
    expect(store.getSnapshot().error).toBe(null);
    expect(shownTitles(store)).toContain("Visible before refresh");
    // The rows still have the groups they were read with, so a Board draws those.
    expect(store.getSnapshot().rowsPreferencesOverride).toBeNull();

    replacement.resolve(
      createWindow("Atomically replaced", { viewId: "view-focused", revision: 2 }),
    );
    await refresh;
    expect(store.getSnapshot().rowsPreferencesOverride?.presentationOverride).toEqual({
      group: null,
    });

    expect(store.getSnapshot().loading).toBe(false);
    expect(store.getSnapshot().error).toBe(null);
    expect(shownTitles(store)).toContain("Atomically replaced");
  });

  test("ignores a released projection fence from the previous presentation", async () => {
    const projection = createProjectionHarness();
    const replacement = createDeferred<DatabaseViewWindowSnapshot>();
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        return readCount === 1
          ? createWindow("Visible during handoff", { viewId: "view-focused" })
          : replacement.promise;
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-focused");
    const unsubscribe = store.subscribe(() => {});
    await waitForMicrotasks();
    const releasedRegistration = projection.registrations.at(-1);
    if (!releasedRegistration) throw new Error("View projection was not registered");

    store.setPreferencesOverride({ rulesOverride: {}, presentationOverride: { group: null } });
    releasedRegistration.fence?.({
      version: 2,
      kind: "checkpoint",
      scope: {
        kind: "project",
        libraryId: "library-1",
        projectId: "project-1",
      },
      stream: { storeEpoch: "epoch-1", commitSeq: 2 },
    });

    expect(store.getSnapshot().loading).toBe(false);
    expect(shownTitles(store)).toContain("Visible during handoff");
    replacement.resolve(createWindow("Replacement", { viewId: "view-focused", revision: 2 }));
    await waitForMicrotasks();
    unsubscribe();
  });

  test("keeps the last readable projection when a presentation refresh fails", async () => {
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        if (readCount > 1) throw new Error("refresh unavailable");
        return createWindow("Still visible", { viewId: "view-focused" });
      },
    });
    const store = registry.getStore("project-1", "view-focused");
    await store.fetch();

    store.setPreferencesOverride({ rulesOverride: {}, presentationOverride: { group: null } });
    await store.fetch();

    expect(store.getSnapshot().loading).toBe(false);
    expect(store.getSnapshot().error).toBe("refresh unavailable");
    expect(shownTitles(store)).toContain("Still visible");
  });

  test("isolates View stores and reads only the View each one shows", async () => {
    const calls: string[] = [];
    const registry = createTestRegistry({
      readViewWindow: async (projectId, input) => {
        const viewId = input.databaseViewId ?? "view-primary";
        calls.push(`database:view-window:get:${projectId}:${viewId}`);
        return createWindow(
          viewId === "view-focused" ? "Focused query row" : "Full primary Card summary",
          { viewId: viewId },
        );
      },
    });
    const primary = registry.getStore("project-1", "view-primary");
    const focused = registry.getStore("project-1", "view-focused");

    await Promise.all([primary.fetch(), focused.fetch()]);

    expect(primary === focused).toBe(false);
    expect(primary.getSnapshot().databaseView?.databaseViewId).toBe("view-primary");
    expect(shownTitles(primary)).toEqual(["Full primary Card summary"]);
    expect(focused.getSnapshot().databaseView?.databaseViewId).toBe("view-focused");
    expect(shownTitles(focused)).toEqual(["Focused query row"]);
    expect(focused.getSnapshot().databaseView).not.toBe(null);
    expect(calls.filter((call) => call.startsWith("database:view-window:get")).length).toBe(2);
    const callsBeforeFreshEnsure = calls.length;
    await focused.ensureFresh();
    expect(calls.length).toBe(callsBeforeFreshEnsure);
    expect(focused.getSnapshot().loading).toBe(false);
  });

  test("repairs each independent consumer of one View from one effect", async () => {
    const projection = createProjectionHarness();
    let fetchCount = 0;
    const makeRegistry = () =>
      createTestRegistry({
        readViewWindow: async () => {
          fetchCount += 1;
          const revision = fetchCount <= 2 ? 1 : 8;
          return createWindow(undefined, { revision });
        },
        getProjectionInvalidationRegistry: projection.getRegistry,
      });
    const firstStore = makeRegistry().getStore("project-1", "view-primary");
    const secondStore = makeRegistry().getStore("project-1", "view-primary");
    const unsubscribeFirst = firstStore.subscribe(() => {});
    const unsubscribeSecond = secondStore.subscribe(() => {});
    await waitForMicrotasks();
    expect(fetchCount).toBe(2);

    projection.publish(pageChanged(8));
    await waitForMicrotasks();
    await waitForMicrotasks();

    expect(fetchCount).toBe(4);
    unsubscribeFirst();
    unsubscribeSecond();
  });

  test("refreshes a durable Database View from a matching Page Document event", async () => {
    const projection = createProjectionHarness();
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        return createWindow(readCount === 1 ? "Before Document edit" : "After Document edit", {
          viewId: "view-focused",
          revision: readCount === 1 ? 1 : 9,
        });
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-focused");
    const unsubscribe = store.subscribe(() => {});
    await waitForMicrotasks();
    expect(shownTitles(store)).toEqual(["Before Document edit"]);

    projection.publish(pageChanged(9, "card-filtered-out-before-title-change", "view-focused"));
    await waitForMicrotasks();

    expect(readCount).toBe(2);
    expect(shownTitles(store)).toEqual(["After Document edit"]);
    unsubscribe();
  });

  test("keeps already covered rows visible for subscription checkpoints but fences recovery resets", async () => {
    const projection = createProjectionHarness();
    const recovery = createDeferred<DatabaseViewWindowSnapshot>();
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        return readCount === 1
          ? createWindow("Already current", { viewId: "view-focused" })
          : recovery.promise;
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-focused");
    const release = store.subscribe(() => {});
    try {
      await waitForMicrotasks();
      const initial = store.getSnapshot();
      expect(initial.databaseView?.columns[0]?.rows[0]?.title).toBe("Already current");
      const checkpoint = {
        version: 2,
        kind: "checkpoint",
        scope: { kind: "project", libraryId: "library-1", projectId: "project-1" },
        stream: { storeEpoch: "epoch-1", commitSeq: 1 },
      } as const;

      projection.publish(checkpoint);
      expect(store.getSnapshot()).toBe(initial);
      await waitForMicrotasks();
      expect(readCount).toBe(1);
      expect(store.getSnapshot()).toBe(initial);

      projection.publish({ ...checkpoint, kind: "reset", reason: "event_gap" });
      expect(store.getSnapshot().databaseView).toBeNull();
      expect(store.getSnapshot().loading).toBe(true);
      await waitForMicrotasks();
      recovery.resolve(createWindow("Recovered", { viewId: "view-focused" }));
      await waitForMicrotasks();
      expect(readCount).toBe(2);
      expect(shownTitles(store)).toEqual(["Recovered"]);
    } finally {
      recovery.resolve(createWindow(undefined, { viewId: "view-focused" }));
      release();
    }
  });

  test("rejects a read started before a same-floor recovery reset", async () => {
    const projection = createProjectionHarness();
    const staleRead = createDeferred<DatabaseViewWindowSnapshot>();
    const recoveryRead = createDeferred<DatabaseViewWindowSnapshot>();
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        if (readCount === 1) return createWindow("Initial", { viewId: "view-focused" });
        return readCount === 2 ? staleRead.promise : recoveryRead.promise;
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-focused");
    const observedTitles: (string | undefined)[] = [];
    const release = store.subscribe(() => {
      observedTitles.push(store.getSnapshot().databaseView?.columns[0]?.rows[0]?.title);
    });
    let refresh: Promise<boolean> | undefined;
    try {
      await waitForMicrotasks();
      refresh = store.fetch();
      await waitForMicrotasks();
      expect(readCount).toBe(2);
      projection.publish({
        version: 2,
        kind: "reset",
        scope: { kind: "project", libraryId: "library-1", projectId: "project-1" },
        stream: { storeEpoch: "epoch-1", commitSeq: 1 },
        reason: "event_gap",
      });
      expect(store.getSnapshot().databaseView).toBeNull();

      staleRead.resolve(createWindow("Stale response", { viewId: "view-focused" }));
      await waitForMicrotasks();
      expect(readCount).toBe(3);
      expect(store.getSnapshot().databaseView).toBeNull();
      expect(observedTitles).not.toContain("Stale response");

      recoveryRead.resolve(createWindow("Recovered", { viewId: "view-focused" }));
      await refresh;
      expect(shownTitles(store)).toEqual(["Recovered"]);
    } finally {
      const fallback = createWindow(undefined, { viewId: "view-focused" });
      staleRead.resolve(fallback);
      recoveryRead.resolve(fallback);
      await refresh;
      release();
    }
  });

  test("keeps receiving Page Document effects after an initial checkpoint repair", async () => {
    const projection = createProjectionHarness();
    const readFloors: number[] = [];
    const registry = createTestRegistry({
      readViewWindow: async (_projectId, input) => {
        const floor = input.minimumCommitCursor?.commitSeq ?? input.minimumCommitSeq ?? 1;
        readFloors.push(floor);
        return createWindow(`Revision ${floor}`, { viewId: "view-focused", revision: floor });
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-focused");

    projection.publish(pageChanged(2, "card-1", "view-focused"));
    const unsubscribe = store.subscribe(() => {});
    await waitForMicrotasks();
    await waitForMicrotasks();

    expect(readFloors).toContain(2);
    expect(shownTitles(store)).toEqual(["Revision 2"]);

    projection.publish(pageChanged(3, "card-1", "view-focused"));
    await waitForProjectionRepair();

    expect(readFloors).toContain(3);
    expect(shownTitles(store)).toEqual(["Revision 3"]);
    unsubscribe();
  });

  test("runs one trailing read when a Page invalidation arrives during a fetch", async () => {
    const firstRead = createDeferred<DatabaseViewWindowSnapshot>();
    const projection = createProjectionHarness();
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        if (readCount === 1) return await firstRead.promise;
        return createWindow("Latest head", { viewId: "view-focused", revision: 10 });
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-focused");
    const unsubscribe = store.subscribe(() => {});

    projection.publish(pageChanged(10, "card-1", "view-focused"));
    firstRead.resolve(createWindow("Stale in-flight head", { viewId: "view-focused" }));
    await waitForMicrotasks();
    await waitForMicrotasks();

    expect(readCount).toBe(2);
    expect(shownTitles(store)).toEqual(["Latest head"]);
    unsubscribe();
  });

  test("dedupes in-flight fetches", async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let groupsReads = 0;
    let windowReads = 0;

    const registry = createTestRegistry({
      readViewGroups: async () => {
        groupsReads += 1;
        await released;
        return createGroupsSnapshot();
      },
      readViewWindow: async () => {
        windowReads += 1;
        return createWindow();
      },
    });

    const store = registry.getStore("project-1", "view-primary");
    const firstFetch = store.fetch();
    const secondFetch = store.fetch();

    expect(groupsReads).toBe(1);

    release();
    await Promise.all([firstFetch, secondFetch]);
    expect(groupsReads).toBe(1);
    expect(windowReads).toBe(1);
  });

  test("a refresh fetches again after an in-flight fetch settles", async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let windowReads = 0;

    const registry = createTestRegistry({
      readViewWindow: async () => {
        windowReads += 1;
        if (windowReads === 1) {
          await released;
          return createWindow("Initial");
        }
        return createWindow("Refreshed", { commitSeq: 2 });
      },
    });

    const store = registry.getStore("project-1", "view-primary");
    const firstFetch = store.fetch();
    const refreshPromise = store.refreshAtLeast();

    release();
    await Promise.all([firstFetch, refreshPromise]);

    expect(windowReads).toBe(2);
    expect(shownTitles(store)).toEqual(["Refreshed"]);
  });

  test("bounds group-window read concurrency for high-cardinality Views", async () => {
    const release = createDeferred<void>();
    const groups = Array.from({ length: 24 }, (_, index) => ({
      groupKey: `group-${index}`,
      subgroupKey: null,
      totalRows: 1,
    }));
    let windowReads = 0;
    let activeReads = 0;
    let maxActiveReads = 0;
    const registry = createTestRegistry({
      readViewGroups: async () =>
        createGroupsSnapshot({
          grouped: true,
          totalRows: groups.length,
          totalGroups: groups.length,
          groups,
        }),
      readViewWindow: async () => {
        windowReads += 1;
        activeReads += 1;
        maxActiveReads = Math.max(maxActiveReads, activeReads);
        await release.promise;
        activeReads -= 1;
        return createWindow();
      },
    });
    const store = registry.getStore("project-1", "view-primary");
    const fetching = store.fetch();
    await waitForMicrotasks();

    expect(windowReads).toBe(8);
    expect(maxActiveReads).toBe(8);

    release.resolve(undefined);
    await fetching;

    expect(windowReads).toBe(24);
    expect(maxActiveReads).toBe(8);
  });

  test("retries instead of composing groups and windows from different projection revisions", async () => {
    let groupReads = 0;
    let windowReads = 0;
    const authority = (revision: number) => ({
      scopeKey: "scope:view-primary",
      schemaVersion: 1,
      revision,
      coveredCommitSeq: revision,
      effectHash: String(revision).padStart(64, "a").slice(-64),
    });
    const registry = createTestRegistry({
      readViewGroups: async () => {
        groupReads += 1;
        const revision = groupReads === 1 ? 1 : 2;
        return createGroupsSnapshot({
          commitSeq: revision,
          projection: authority(revision),
        });
      },
      readViewWindow: async () => {
        windowReads += 1;
        return createWindow("Consistent head", { revision: 2 });
      },
    });

    const store = registry.getStore("project-1", "view-primary");
    await store.fetch();

    expect(groupReads).toBe(2);
    expect(windowReads).toBe(2);
    expect(shownTitles(store)).toEqual(["Consistent head"]);
  });

  test("appends a real continuation window without duplicating loaded rows", async () => {
    const first = {
      ...createWindow("First"),
      nextCursor: "cursor-1",
    };
    const secondCard = {
      ...createPageSummary("Second"),
      id: "card-2",
      order: 1,
    };
    const second = createWindow([secondCard]);
    const requests: unknown[] = [];
    const registry = createTestRegistry({
      readViewWindow: async (_projectId, request) => {
        requests.push(request);
        return requests.length === 1 ? first : second;
      },
    });
    const store = registry.getStore("project-1", "view-primary");

    await store.fetch();
    expect(store.getSnapshot().groupPagination.get(UNGROUPED_SCOPE_KEY)?.hasMore).toBe(true);
    await store.loadMoreGroup(UNGROUPED_SCOPE_KEY);

    expect(requests).toEqual([
      { databaseViewId: "view-primary", first: 50 },
      {
        databaseViewId: "view-primary",
        after: "cursor-1",
        first: 50,
        minimumCommitCursor: { storeEpoch: "epoch-1", commitSeq: 1 },
      },
    ]);
    expect(shownPageIds(store)).toEqual(["card-1", "card-2"]);
    expect(store.getSnapshot().groupPagination.get(UNGROUPED_SCOPE_KEY)?.hasMore).toBe(false);
  });

  test("a rejected continuation converges silently from the first window", async () => {
    const first = {
      ...createWindow("First"),
      nextCursor: "cursor-1",
    };
    const recovered = createWindow("Recovered", { commitSeq: 2 });
    const requests: unknown[] = [];
    const registry = createTestRegistry({
      readViewWindow: async (_projectId, request) => {
        requests.push(request);
        if (requests.length === 2) {
          throw new CoreApiError({
            code: "stale_store_epoch",
            message: "Collection cursor belongs to another Store epoch",
            retryable: false,
            recovery: { kind: "none" },
          });
        }
        return requests.length === 1 ? first : recovered;
      },
    });
    const store = registry.getStore("project-1", "view-primary");

    await store.fetch();
    expect(store.getSnapshot().groupPagination.get(UNGROUPED_SCOPE_KEY)?.hasMore).toBe(true);
    await store.loadMoreGroup(UNGROUPED_SCOPE_KEY);

    expect(requests).toEqual([
      { databaseViewId: "view-primary", first: 50 },
      {
        databaseViewId: "view-primary",
        after: "cursor-1",
        first: 50,
        minimumCommitCursor: { storeEpoch: "epoch-1", commitSeq: 1 },
      },
      {
        databaseViewId: "view-primary",
        first: 50,
        minimumCommitCursor: { storeEpoch: "epoch-1", commitSeq: 1 },
      },
    ]);
    expect(store.getSnapshot().error).toBe(null);
    expect(store.getSnapshot().groupPagination.get(UNGROUPED_SCOPE_KEY)?.loadingMore).toBe(false);
    expect(store.getSnapshot().groupPagination.get(UNGROUPED_SCOPE_KEY)?.hasMore).toBe(false);
    expect(shownTitles(store)).toEqual(["Recovered"]);
  });

  test("a grouped View pages each column independently with scoped continuations", async () => {
    const triageCards = [0, 1].map((index) => ({
      ...createPageSummary(`Triage ${index}`),
      id: `triage-${index}`,
      order: index,
    }));
    const shipCard = {
      ...createPageSummary("Done 0"),
      id: "done-0",
      status: "done" as const,
      order: 0,
    };
    const windowFor = (
      cards: readonly DatabasePageSummary[],
      nextCursor: string | null,
    ): DatabaseViewWindowSnapshot => ({ ...createWindow(cards), nextCursor });
    const requests: Array<{ groupScope?: unknown; after?: string; first?: number }> = [];
    const registry = createTestRegistry({
      readViewGroups: async () =>
        createGroupsSnapshot({
          grouped: true,
          totalRows: 4,
          groups: [
            { groupKey: "done", subgroupKey: null, totalRows: 1 },
            { groupKey: "triage", subgroupKey: null, totalRows: 3 },
          ],
        }),
      readViewWindow: async (_projectId, request) => {
        requests.push(request);
        const key = request.groupScope?.groupKey ?? "unassigned";
        if (key === "done") return windowFor([shipCard], null);
        if (request.after === "triage-cursor") {
          return windowFor([{ ...createPageSummary("Triage 2"), id: "triage-2", order: 2 }], null);
        }
        return windowFor(triageCards, "triage-cursor");
      },
    });
    const store = registry.getStore("project-1", "view-primary");

    await store.fetch();

    const triageScopeKey = groupScopeKeyForColumn("triage");
    const doneScopeKey = groupScopeKeyForColumn("done");
    const triagePagination = store.getSnapshot().groupPagination.get(triageScopeKey);
    expect(triagePagination).toMatchObject({
      loadedRows: 2,
      totalRows: 3,
      hasMore: true,
      loadingMore: false,
    });
    expect(store.getSnapshot().groupPagination.get(doneScopeKey)).toMatchObject({
      loadedRows: 1,
      totalRows: 1,
      hasMore: false,
    });

    await store.loadMoreGroup(triageScopeKey);

    expect(requests.filter((request) => request.after).length).toBe(1);
    expect(requests.find((request) => request.after)).toMatchObject({
      after: "triage-cursor",
      groupScope: { kind: "path", groupKey: "triage", subgroupKey: null },
    });
    expect(shownPageIds(store).sort()).toEqual(["done-0", "triage-0", "triage-1", "triage-2"]);
    expect(store.getSnapshot().groupPagination.get(triageScopeKey)?.hasMore).toBe(false);
  });

  test("a refresh re-reads the loaded span instead of resetting to one window", async () => {
    const cards = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...createPageSummary(`Card ${index}`),
        id: `card-${index}`,
        order: index,
      }));
    const windowOf = (
      loaded: DatabasePageSummary[],
      nextCursor: string | null,
      commitSeq = 1,
    ): DatabaseViewWindowSnapshot => ({ ...createWindow(loaded, { commitSeq }), nextCursor });
    const requests: Array<{ after?: string; first?: number }> = [];
    const all = cards(80);
    const registry = createTestRegistry({
      readViewWindow: async (_projectId, request) => {
        requests.push(request);
        if (request.after === "cursor-50") {
          return windowOf(all.slice(50, 80), null);
        }
        const first = request.first ?? 50;
        return windowOf(
          all.slice(0, Math.min(first, all.length)),
          first < 80 ? "cursor-50" : null,
          requests.length,
        );
      },
    });
    const store = registry.getStore("project-1", "view-primary");

    await store.fetch();
    await store.loadMoreGroup(UNGROUPED_SCOPE_KEY);
    expect(shownRows(store)).toHaveLength(80);

    await store.refreshAtLeast();

    expect(requests.at(-1)).toMatchObject({ first: 80 });
    expect(shownRows(store)).toHaveLength(80);
  });

  test("a transport failure keeps the rows and reports an inline group error", async () => {
    const first = {
      ...createWindow("First"),
      nextCursor: "cursor-1",
    };
    let windowReads = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        windowReads += 1;
        if (windowReads === 2) {
          throw new Error("Core is unavailable");
        }
        return first;
      },
    });
    const store = registry.getStore("project-1", "view-primary");

    await store.fetch();
    await store.loadMoreGroup(UNGROUPED_SCOPE_KEY);

    expect(windowReads).toBe(2);
    expect(store.getSnapshot().error).toBe(null);
    expect(store.getSnapshot().databaseView).not.toBe(null);
    const pagination = store.getSnapshot().groupPagination.get(UNGROUPED_SCOPE_KEY);
    expect(pagination?.error).toBe("Core is unavailable");
    // The continuation is retained so the user can retry the same group.
    expect(pagination?.hasMore).toBe(true);
  });

  test("first subscribe with fresh rows does not refetch", async () => {
    let invokeCalls = 0;
    let currentTime = 1_000;

    const registry = createTestRegistry({
      readViewWindow: async () => {
        invokeCalls += 1;
        return createWindow();
      },
      now: () => currentTime,
    });

    const store = registry.getStore("project-1", "view-primary");
    await store.fetch();
    expect(invokeCalls).toBe(1);

    currentTime = 2_000;
    const unsubscribe = store.subscribe(() => {});
    await waitForMicrotasks();

    expect(invokeCalls).toBe(1);
    unsubscribe();
  });

  test("stale subscribe refreshes in the background without clearing the current rows", async () => {
    const titles = ["Initial", "Refreshed"];
    let invokeCalls = 0;
    let currentTime = 1_000;

    const registry = createTestRegistry({
      readViewWindow: async () => {
        const title = titles[invokeCalls] ?? titles.at(-1)!;
        invokeCalls += 1;
        return createWindow(title, { commitSeq: invokeCalls });
      },
      now: () => currentTime,
    });

    const store = registry.getStore("project-1", "view-primary");
    await store.fetch();
    expect(shownTitles(store)).toEqual(["Initial"]);

    currentTime = 32_000;
    const unsubscribe = store.subscribe(() => {});
    expect(shownTitles(store)).toEqual(["Initial"]);

    await waitForMicrotasks();
    expect(invokeCalls).toBe(2);
    expect(shownTitles(store)).toEqual(["Refreshed"]);
    unsubscribe();
  });

  test("applies a promoted Page effect before a delayed canonical repair", async () => {
    const projection = createProjectionHarness();
    const delayedRepair = createDeferred<DatabaseViewWindowSnapshot>();
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        if (readCount === 1) return createWindow();
        return await delayedRepair.promise;
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-primary");
    const release = store.subscribe(() => {});
    await waitForMicrotasks();
    const promoted = {
      ...createPageSummary("Promoted immediately"),
      id: "page-promoted",
      order: 1,
    };

    projection.publish(pageUpserted(2, promoted));

    expect(shownTitles(store)).toEqual(["Initial title", "Promoted immediately"]);
    await waitForProjectionRepair();
    expect(readCount).toBe(2);
    delayedRepair.resolve(createWindow([createPageSummary(), promoted], { revision: 2 }));
    await waitForMicrotasks();
    release();
  });

  // Core describes a changed Page by its group in the View as saved. These rows
  // have no place for that group, and dropping the Page would blink it off the Board.
  test.each([
    ["grouped by the person's own choice", "p1-high", { group: { propertyId: "priority" } }],
    ["whose new group has no Pages yet", "triage", null],
  ] as const)(
    "keeps a changed Page in view until the next read on a Board %s",
    async (_board, groupKey, presentationOverride) => {
      const projection = createProjectionHarness();
      const repair = createDeferred<DatabaseViewWindowSnapshot>();
      const windowWith = (snapshot: DatabaseViewWindowSnapshot, key: string) => ({
        ...snapshot,
        rows: snapshot.rows.map((row) => ({ ...row, groupKey: key })),
      });
      const groups = (key: string, revision: number) =>
        createGroupsSnapshot({
          grouped: true,
          totalRows: 1,
          groups: [{ groupKey: key, subgroupKey: null, totalRows: 1 }],
          commitSeq: revision,
          projection: createWindow(undefined, { revision }).projection,
        });
      let reads = 0;
      const registry = createTestRegistry({
        readViewGroups: async () => groups(reads === 0 ? groupKey : "done", reads === 0 ? 1 : 2),
        readViewWindow: async () => {
          reads += 1;
          return reads === 1 ? windowWith(createWindow(), groupKey) : await repair.promise;
        },
        getProjectionInvalidationRegistry: projection.getRegistry,
      });
      const store = registry.getStore("project-1", "view-primary");
      if (presentationOverride)
        store.setPreferencesOverride({ rulesOverride: {}, presentationOverride });
      const release = store.subscribe(() => {});
      await waitForMicrotasks();

      const done = { ...createPageSummary("Finished"), status: "done" as const, order: 0 };
      projection.publish(pageUpserted(2, done));
      await waitForMicrotasks();

      const shownPages = () =>
        store.getSnapshot().databaseView?.query.rows.map((row) => row.page.pageId);
      expect(shownPages()).toEqual(["card-1"]);

      await waitForProjectionRepair();
      expect(reads).toBe(2);
      repair.resolve(windowWith(createWindow("Finished", { revision: 2 }), "done"));
      await waitForMicrotasks();
      expect(shownPages()).toEqual(["card-1"]);
      expect(store.getSnapshot().databaseView?.query.rows[0]?.page.title).toBe("Finished");
      release();
    },
  );

  test("does not replace a Property-sorted window with fractional order before repair", async () => {
    const projection = createProjectionHarness();
    const repair = createDeferred<DatabaseViewWindowSnapshot>();
    const initial = createWindow([
      { ...createPageSummary("Second"), id: "card-2" },
      { ...createPageSummary("First"), order: 1 },
    ]);
    const rankByPageId = new Map([
      ["card-1", "a"],
      ["card-2", "z"],
    ]);
    const propertySorted = {
      ...initial,
      rows: initial.rows.map((row) => ({
        ...row,
        rankKey: rankByPageId.get(row.page.id) ?? row.rankKey,
      })),
      query: {
        ...initial.query,
        rows: initial.query.rows.map((row) => {
          if (!row.position) {
            throw new Error("Expected the sorted Board fixture to have positions");
          }
          return {
            ...row,
            position: {
              ...row.position,
              rankKey: rankByPageId.get(row.page.pageId) ?? row.position.rankKey,
            },
          };
        }),
      },
    } satisfies DatabaseViewWindowSnapshot;
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        return readCount === 1 ? propertySorted : await repair.promise;
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-primary");
    store.setPreferencesOverride({
      rulesOverride: {
        sorts: [
          {
            field: { kind: "property", propertyId: "priority" },
            direction: "asc",
            nulls: "last",
          },
        ],
      },
      presentationOverride: {},
    });
    const release = store.subscribe(() => {});
    await waitForMicrotasks();

    const updated = {
      ...propertySorted.rows[0]!.page,
      title: "Updated without manual reorder",
      richTitle: plainTextToPortableRichText("Updated without manual reorder"),
    };
    projection.publish(pageUpserted(2, updated, "z"));
    await waitForMicrotasks();

    expect(store.getSnapshot().databaseView?.query.rows.map((row) => row.page.pageId)).toEqual([
      "card-2",
      "card-1",
    ]);
    expect(store.getSnapshot().databaseView?.query.rows[0]?.page.title).toBe(
      "Updated without manual reorder",
    );

    repair.resolve({
      ...propertySorted,
      commitSeq: 2,
      projection: {
        ...propertySorted.projection,
        revision: 2,
        coveredCommitSeq: 2,
        effectHash: "2".padStart(64, "a"),
      },
    });
    await waitForProjectionRepair();
    release();
  });

  test("does not inject an exact tail upsert beyond a bounded loaded window", async () => {
    const projection = createProjectionHarness();
    const repair = createDeferred<DatabaseViewWindowSnapshot>();
    const initial = { ...createWindow(), nextCursor: "cursor-1" };
    const tailCard = {
      ...createPageSummary("Remote tail create"),
      id: "019fe620-0000-7000-8000-000000000005",
      order: 1,
    };
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        if (readCount === 1) return initial;
        return await repair.promise;
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-primary");
    const unsubscribe = store.subscribe(() => {});
    await waitForMicrotasks();

    projection.publish(pageUpserted(2, tailCard, "z"));
    await waitForMicrotasks();

    expect(shownPageIds(store)).toEqual(["card-1"]);
    repair.resolve({
      ...createWindow(undefined, { revision: 2 }),
      nextCursor: "cursor-2",
    });
    await waitForMicrotasks();
    expect(shownPageIds(store)).toEqual(["card-1"]);
    unsubscribe();
  });

  test("does not let a late older read overwrite a cursor-fenced patch", async () => {
    const lateRead = createDeferred<DatabaseViewWindowSnapshot>();
    const projection = createProjectionHarness();
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        if (readCount === 1) return createWindow();
        return await lateRead.promise;
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-primary");
    const unsubscribe = store.subscribe(() => {});
    await waitForMicrotasks();

    const refresh = store.refreshAtLeast();
    await waitForMicrotasks();
    projection.publish(pageRemoved(2, "card-1"));
    lateRead.resolve(createWindow());
    await refresh;
    await waitForMicrotasks();

    expect(shownPageIds(store)).toEqual([]);
    unsubscribe();
  });

  // Commit sequences restart in a replacement Store, so its lower sequence still satisfies
  // a read that asks for a commit of the previous one.
  test.each([
    ["rows of the previous Store are shown", true],
    ["nothing is loaded yet", false],
  ])("accepts a replacement Store with a lower commit when %s", async (_state, loaded) => {
    let storeEpoch = "epoch:old";
    let revision = 100;
    const inputs: DatabaseViewWindowInput[] = [];
    const current = (title: string) => ({ ...createWindow(title, { revision }), storeEpoch });
    const registry = createTestRegistry({
      readViewWindow: async (_projectId, input) => {
        inputs.push(input);
        return current(storeEpoch);
      },
      readViewGroups: async () => {
        const { commitSeq, projection } = current(storeEpoch);
        return createGroupsSnapshot({ storeEpoch, commitSeq, projection });
      },
    });
    const store = registry.getStore("project-1", "view-primary");
    if (loaded) {
      await store.fetch();
      expect(shownTitles(store)).toEqual(["epoch:old"]);
    }

    storeEpoch = "epoch:new";
    revision = 1;
    expect(await store.refreshAtLeast({ storeEpoch: "epoch:old", commitSeq: 101 })).toBe(true);

    expect(inputs.map((input) => input.minimumCommitCursor)).toContainEqual({
      storeEpoch: "epoch:old",
      commitSeq: 101,
    });
    expect(shownTitles(store)).toEqual(["epoch:new"]);
  });

  test("keeps a View warm across unsubscribe/resubscribe", async () => {
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        return createWindow();
      },
    });

    const first = registry.getStore("project-1", "view-primary");
    const unsubscribe = first.subscribe(() => {});
    await waitForMicrotasks();
    expect(readCount).toBe(1);
    expect(first.getSnapshot().databaseView).not.toBe(null);
    unsubscribe();

    const second = registry.getStore("project-1", "view-primary");
    expect(second).toBe(first);
    expect(second.getSnapshot().databaseView).not.toBe(null);
    const unsubscribeAgain = second.subscribe(() => {});
    await waitForMicrotasks();
    expect(readCount).toBe(1);
    expect(second.getSnapshot().loading).toBe(false);
    unsubscribeAgain();
  });

  test("keeps outdated retained rows on screen until its replacement arrives", async () => {
    const projection = createProjectionHarness();
    let readCount = 0;
    const registry = createTestRegistry({
      readViewWindow: async () => {
        readCount += 1;
        return createWindow(readCount === 1 ? "Warm" : "Repaired", {
          viewId: "view-focused",
          revision: readCount,
        });
      },
      getProjectionInvalidationRegistry: projection.getRegistry,
    });
    const store = registry.getStore("project-1", "view-focused");
    const unsubscribe = store.subscribe(() => {});
    await waitForMicrotasks();
    unsubscribe();
    expect(store.getSnapshot().databaseView).not.toBe(null);

    projection.publish(pageChanged(2, "card-1", "view-focused"));
    await waitForMicrotasks();

    expect(readCount).toBe(1);
    expect(shownTitles(store)).toEqual(["Warm"]);
    const unsubscribeAgain = store.subscribe(() => {});
    expect(shownTitles(store)).toEqual(["Warm"]);
    await waitForMicrotasks();
    expect(readCount).toBe(2);
    expect(shownTitles(store)).toEqual(["Repaired"]);
    unsubscribeAgain();
  });

  test("evicts the least-recent inactive View after the retained capacity", async () => {
    const registry = createTestRegistry({
      readViewWindow: async (_projectId, input) =>
        createWindow(input.databaseViewId ?? "primary", {
          viewId: input.databaseViewId ?? "view-primary",
        }),
    });
    let firstStore: ReturnType<typeof registry.getStore> | null = null;
    let lastStore: ReturnType<typeof registry.getStore> | null = null;
    for (let index = 0; index < 33; index += 1) {
      const store = registry.getStore("project-1", `view-${index}`);
      firstStore ??= store;
      lastStore = store;
      const unsubscribe = store.subscribe(() => {});
      await waitForMicrotasks();
      unsubscribe();
    }

    expect(firstStore?.getSnapshot().databaseView).toBe(null);
    expect(lastStore?.getSnapshot().databaseView).not.toBe(null);
    expect(registry.getStore("project-1", "view-0")).not.toBe(firstStore);
  });

  test("fences an evicted inactive read before its late response arrives", async () => {
    const firstRead = createDeferred<DatabaseViewWindowSnapshot>();
    const registry = createTestRegistry({
      readViewWindow: async (_projectId, input) =>
        input.databaseViewId === "view-0"
          ? await firstRead.promise
          : createWindow(input.databaseViewId ?? "primary", {
              viewId: input.databaseViewId ?? "view-primary",
            }),
    });
    const firstStore = registry.getStore("project-1", "view-0");
    const unsubscribeFirst = firstStore.subscribe(() => {});
    await waitForMicrotasks();
    unsubscribeFirst();

    for (let index = 1; index < 33; index += 1) {
      const store = registry.getStore("project-1", `view-${index}`);
      const unsubscribe = store.subscribe(() => {});
      await waitForMicrotasks();
      unsubscribe();
    }

    expect(firstStore.getSnapshot().databaseView).toBe(null);
    firstRead.resolve(createWindow("Late", { viewId: "view-0" }));
    await waitForMicrotasks();
    expect(firstStore.getSnapshot().databaseView).toBe(null);
    expect(registry.getStore("project-1", "view-0")).not.toBe(firstStore);
  });
});
