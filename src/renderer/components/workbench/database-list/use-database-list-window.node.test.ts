import { describe, expect, test, vi } from "vite-plus/test";

import type { EffectiveDatabaseView } from "../../../../shared/database-kernel";
import type { MoveDatabaseListOccurrencesOperationV2 } from "../../../../shared/database-module-v2";
import type {
  DatabaseListWindowInput,
  DatabaseListWindowSnapshot,
} from "../../../../shared/database-views";
import type { DatabaseViewRenderModel } from "@/lib/database-view-render-model";
import { databasePromotionReadIdentity } from "@/lib/database-promotion-read-evidence";
import { DatabaseViewMutationError } from "@/lib/database-view-row-mutations";
import {
  LocalDatabaseEdits,
  type LocalDatabaseEdit,
  type LocalDatabaseEditReceipt,
} from "@/lib/local-database-edits";
import { parseDatabaseViewId } from "../../../../shared/database-identities";
import type {
  DatabaseListProjectionRow,
  DatabaseListValueEchoContext,
} from "./database-list-model";
import {
  createDatabaseListWindowStoreRegistry,
  mergeDatabaseListWindow,
  type DatabaseListWindowState,
} from "./use-database-list-window";

const snapshot = (input: {
  readonly rows: readonly { readonly occurrenceKey: string }[];
  readonly windowStart: number;
  readonly commitSeq?: number;
  readonly storeEpoch?: string;
}): DatabaseListWindowSnapshot => ({
  projectId: "project-1",
  libraryId: "library-1",
  databaseId: "database-1",
  dataSourceId: "source-1",
  viewId: "view-1",
  storeEpoch: input.storeEpoch ?? "epoch-1",
  commitSeq: input.commitSeq ?? 4,
  projection: {
    scopeKey: "scope-1",
    schemaVersion: 1,
    revision: input.commitSeq ?? 4,
    coveredCommitSeq: input.commitSeq ?? 4,
    effectHash: null,
  },
  nextCursor: "next",
  rows: input.rows.map((row) => ({
    kind: "group" as const,
    occurrenceKey: row.occurrenceKey,
    groupKey: row.occurrenceKey,
    totalOccurrenceCount: 1,
  })),
  groups: [],
  totalProjectionRowCount: 3,
  totalOccurrenceCount: 2,
  totalModelCount: 2,
  windowStart: input.windowStart,
  windowEnd: input.windowStart + input.rows.length,
  isComplete: false,
});

const state = (first: DatabaseListWindowSnapshot): DatabaseListWindowState => ({
  active: true,
  storeEpoch: first.storeEpoch,
  commitSeq: first.commitSeq,
  projection: first.projection,
  rows: first.rows,
  groups: first.groups,
  totalProjectionRowCount: first.totalProjectionRowCount,
  totalOccurrenceCount: first.totalOccurrenceCount,
  totalModelCount: first.totalModelCount,
  nextCursor: first.nextCursor,
  isComplete: first.isComplete,
  loading: false,
  loadingMore: true,
  error: null,
});

const effective: EffectiveDatabaseView = {
  layout: "list",
  rules: {
    propertyFilters: [],
    advancedFilter: null,
    sorts: [{ field: { kind: "manual" }, direction: "asc", nulls: "last" }],
  },
  presentation: {
    conditionalColors: [],
    calendar: { placeBy: "schedule" },
    group: null,
    subgroup: null,
    groupDirection: "asc",
    completion: { range: "all", orderByRecency: false },
    hierarchy: { showSubPages: true, nestedSubPages: true },
    display: { fields: [], propertyOrder: [], showEmptyGroups: false },
  },
};

const model = (commitSeq: number, storeEpoch = "epoch-1"): DatabaseViewRenderModel => {
  const canonical = {
    libraryId: "library-1",
    routingContext: { kind: "project", projectId: "project-1" },
    databaseViewId: "view-1",
    databaseId: "database-1",
    dataSourceId: "source-1",
    storeEpoch,
    commitSeq,
  } as unknown as DatabaseViewRenderModel;
  return {
    ...canonical,
    boundedRead: {
      identity: databasePromotionReadIdentity(canonical, effective),
      windowKey: "first:50",
      storeEpoch,
      commitSeq,
      scopeKey: "scope-1",
      pageIds: [],
    },
  };
};

const waitForStore = async (): Promise<void> => {
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0));
};

const statusId = "p_STATUS01";

/** A window of Pages in reading order, with the revision each status was read at. */
const pageWindow = (
  pages: readonly { readonly pageId: string; readonly status?: string; readonly key?: string }[],
  commitSeq: number,
): DatabaseListWindowSnapshot => ({
  ...snapshot({ rows: [], windowStart: 0, commitSeq }),
  rows: pages.map(({ pageId, status = "todo", key = pageId }) => ({
    kind: "page",
    occurrenceKey: key,
    transientKind: "none",
    groupPath: [],
    row: {
      page: { pageId },
      membership: { dataSourceId: "source-1", membershipId: `membership:${pageId}` },
      position: { rankKey: pageId, revision: 1 },
      values: {
        [statusId]: { propertyId: statusId, valueType: "select", value: status, revision: 1 },
      },
    },
  })) as unknown as DatabaseListWindowSnapshot["rows"],
});

const statusEdit = (operationId: string, optionId: string): LocalDatabaseEdit =>
  ({
    operationId,
    storeEpoch: "epoch-1",
    change: {
      kind: "write",
      fields: [],
      operations: [
        {
          kind: "edit_property_values",
          edits: [
            {
              pageId: "page-1",
              dataSourceId: "source-1",
              propertyId: statusId,
              edit: {
                kind: "replace",
                expectedValueRevision: 1,
                value: { kind: "select", optionId },
              },
            },
          ],
        },
      ],
    },
  }) as unknown as LocalDatabaseEdit;

const editReceipt = (commitSeq: number): LocalDatabaseEditReceipt => ({
  storeEpoch: "epoch-1",
  commitSeq,
  committedRevisions: {},
});

/** One List a person sees, over the ledger its edits go through. */
const openList = async (
  readWindow: (request: {
    readonly input: DatabaseListWindowInput;
  }) => Promise<DatabaseListWindowSnapshot>,
  commitSeq = 4,
) => {
  const edits = new LocalDatabaseEdits();
  const registry = createDatabaseListWindowStoreRegistry({ edits, readWindow });
  const store = registry.getStore(model(commitSeq));
  store.setPresentationContext({
    properties: [{ propertyId: statusId, valueType: "select", lifecycle: "active" }],
    groupPropertyId: null,
    subgroupPropertyId: null,
    manualDirection: "asc",
    rules: { propertyFilters: [], advancedFilter: null, sorts: [] },
    projectRow: () => ({}),
  } as unknown as DatabaseListValueEchoContext);
  const unsubscribe = store.subscribe(() => undefined);
  const detach = store.attach();
  store.setRequest(model(commitSeq), effective);
  await waitForStore();
  return {
    edits,
    store,
    submit: (
      edit: LocalDatabaseEdit,
      send: () => Promise<LocalDatabaseEditReceipt | null>,
    ): Promise<LocalDatabaseEditReceipt | null> => {
      store.present(edit);
      return edits.submit(edit, { send, receiptOf: (value) => value, isUnconfirmed: () => true });
    },
    statusOf: (pageId: string) => {
      const row = store
        .projectRows([], store.getSnapshot().rows)
        .receiptRows.find((item) => item.kind === "page" && item.row.page.pageId === pageId);
      return row?.kind === "page" ? row.row.values[statusId]?.value : undefined;
    },
    close: () => {
      detach();
      unsubscribe();
      registry.reset();
    },
  };
};

describe("List edit presentation", () => {
  test("shows an edit before Core answers and keeps it until its own read is rendered", async () => {
    let finishRead!: (value: DatabaseListWindowSnapshot) => void;
    const floors: number[] = [];
    const list = await openList(async (request) => {
      floors.push(request.input.minimumCommitCursor?.commitSeq ?? 0);
      if (floors.length === 1) return pageWindow([{ pageId: "page-1" }], 4);
      return new Promise((resolve) => {
        finishRead = resolve;
      });
    });
    let answer!: () => void;
    const saving = list.submit(
      statusEdit("edit", "doing"),
      () =>
        new Promise((resolve) => {
          answer = () => resolve(editReceipt(5));
        }),
    );
    expect(list.statusOf("page-1")).toBe("doing");
    await waitForStore();
    answer();
    await expect(saving).resolves.toMatchObject({ commitSeq: 5 });
    expect(list.store.getActivity()).toMatchObject({ acknowledged: 1 });
    expect(floors).toEqual([4, 5]);
    const staleRows = list.store.getSnapshot().rows;
    expect(list.store.projectRows([], staleRows).renderToken).toBeNull();

    finishRead(pageWindow([{ pageId: "page-1", status: "doing" }], 5));
    await waitForStore();
    // Rows projected from the replaced window prove nothing about the new one.
    expect(list.store.projectRows([], staleRows).renderToken).toBeNull();
    const presented = list.store.projectRows([], list.store.getSnapshot().rows);
    expect(presented.renderToken).not.toBeNull();
    list.store.markRendered(presented.renderToken!);
    expect(list.store.hasPendingPresentation()).toBe(false);
    expect(list.statusOf("page-1")).toBe("doing");
    list.close();
  });

  test("keeps an edit shown when the read after it fails, however new the rows already are", async () => {
    let reads = 0;
    const list = await openList(async () => {
      reads += 1;
      if (reads > 1) throw new Error("Read interrupted");
      return pageWindow([{ pageId: "page-1" }], 9);
    }, 9);
    await list.submit(statusEdit("edit", "doing"), async () => editReceipt(8));
    await waitForStore();
    expect(list.store.getSnapshot().error).not.toBeNull();
    expect(list.store.projectRows([], list.store.getSnapshot().rows).renderToken).toBeNull();
    expect(list.statusOf("page-1")).toBe("doing");
    list.close();
  });

  test("keeps what its rows were read with while Core arranges them for new settings", async () => {
    const grouped: EffectiveDatabaseView = {
      ...effective,
      presentation: { ...effective.presentation, group: { propertyId: statusId } as never },
    };
    const answers: (() => void)[] = [];
    const list = await openList(async ({ input }) => {
      const pages = pageWindow([{ pageId: "page-1" }], 4);
      if (!input.preferencesOverride?.presentationOverride.group) return pages;
      return new Promise((resolve) => answers.push(() => resolve(pages)));
    });
    const { rows } = list.store.getSnapshot();
    list.store.setRequest(model(4), grouped);
    expect(list.store.getSnapshot()).toMatchObject({ loading: true, arrangedFor: effective });
    expect(list.store.getSnapshot().rows).toBe(rows);
    await waitForStore();
    answers[0]!();
    await waitForStore();
    expect(list.store.getSnapshot()).toMatchObject({ loading: false, arrangedFor: grouped });
    list.close();
  });

  test("takes back an edit that committed nothing, and a closed List shows none", async () => {
    const readWindow = vi.fn(async () => pageWindow([{ pageId: "page-1" }], 4));
    const list = await openList(readWindow);
    await list.submit(statusEdit("noop", "doing"), async () => null);
    expect(readWindow).toHaveBeenCalledOnce();
    expect(list.statusOf("page-1")).toBe("todo");
    list.close();
    await list.submit(statusEdit("after-close", "done"), async () => editReceipt(5));
    expect(list.store.hasPendingPresentation()).toBe(false);
  });

  const move = (coveredCommitSeq: number): MoveDatabaseListOccurrencesOperationV2 => ({
    kind: "move_list_occurrences",
    viewId: parseDatabaseViewId("view-1"),
    preferencesOverride: { rulesOverride: null, presentationOverride: {} } as never,
    expectedProjection: {
      scopeKey: "scope-1",
      schemaVersion: 1,
      revision: coveredCommitSeq,
      coveredCommitSeq,
      effectHash: null,
    },
    initiatorOccurrenceKey: "todo/page-1",
    selection: { kind: "explicit", occurrenceKeys: ["todo/page-1"] },
    target: { kind: "page", occurrenceKey: "page-2", edge: "before" },
  });
  /** The rows on screen: `page-1` in the group the person's own edit put it in. */
  const seen = (group: string) =>
    [
      { key: "todo/page-1", pageId: "page-1", groupKey: group },
      { key: "page-2", pageId: "page-2", groupKey: "doing" },
    ].map((row) => ({
      ...row,
      kind: "page",
      transientKind: "none",
      subgroupKey: null,
      ancestorPageIds: [],
    })) as unknown as readonly DatabaseListProjectionRow[];
  const groupedWindow = (groups: Readonly<Record<string, string>>, commitSeq: number) => {
    const window = pageWindow(
      Object.entries(groups).map(([pageId, group]) => ({ pageId, key: `${group}/${pageId}` })),
      commitSeq,
    );
    return {
      ...window,
      isComplete: true,
      nextCursor: null,
      rows: window.rows.map((row) =>
        row.kind === "page"
          ? { ...row, ancestorPageIds: [], groupPath: [groups[row.row.page.pageId]!] }
          : row,
      ),
    };
  };

  test("restates a move over the occurrences the preceding edit left behind", async () => {
    const floors: number[] = [];
    let groups: Readonly<Record<string, string>> = { "page-1": "todo", "page-2": "doing" };
    const list = await openList(async ({ input }) => {
      const floor = input.minimumCommitCursor?.commitSeq ?? 0;
      floors.push(floor);
      return groupedWindow(groups, floor);
    });
    const prepare = list.store.prepareMove(seen("doing"));
    groups = { "page-1": "doing", "page-2": "doing" };
    // The person may have closed the List by the time the move is sent.
    list.close();
    const [restated] = await prepare([move(4)], editReceipt(5));
    expect(restated).toMatchObject({
      expectedProjection: { coveredCommitSeq: 5 },
      initiatorOccurrenceKey: "doing/page-1",
      selection: { occurrenceKeys: ["doing/page-1"] },
      target: { occurrenceKey: "doing/page-2" },
    });
    expect(floors).toEqual([4, 5]);
    // A move already made over that edit is sent as it was made.
    const current = [move(5)];
    expect(await prepare(current, editReceipt(5))).toBe(current);
  });

  test("refuses a move of a Page someone else has moved since", async () => {
    const list = await openList(async ({ input }) =>
      groupedWindow(
        { "page-1": "done", "page-2": "doing" },
        input.minimumCommitCursor?.commitSeq ?? 0,
      ),
    );
    const prepare = list.store.prepareMove(seen("doing"));
    await expect(prepare([move(4)], editReceipt(5))).rejects.toMatchObject({
      commandError: { code: "revision_conflict" },
    });
    list.close();
  });

  test("a move of everything takes only the Pages the person saw", async () => {
    let groups: Readonly<Record<string, string>> = { "page-1": "todo", "page-2": "doing" };
    const list = await openList(async ({ input }) =>
      groupedWindow(groups, input.minimumCommitCursor?.commitSeq ?? 0),
    );
    const prepare = list.store.prepareMove(seen("doing"));
    const everything: MoveDatabaseListOccurrencesOperationV2 = {
      ...move(4),
      selection: { kind: "all_matching", excludedOccurrenceKeys: [] },
    };
    groups = { "page-1": "doing", "page-2": "doing" };
    await expect(prepare([everything], editReceipt(5))).resolves.toHaveLength(1);
    groups = { ...groups, "page-3": "doing" };
    await expect(prepare([everything], editReceipt(5))).rejects.toBeInstanceOf(
      DatabaseViewMutationError,
    );
    list.close();
  });

  test("refuses a move whose List cannot load the preceding edit", async () => {
    let reads = 0;
    const list = await openList(async () => {
      reads += 1;
      if (reads > 1) throw new Error("Read interrupted");
      return pageWindow([{ pageId: "page-1", key: "todo/page-1" }], 4);
    });
    await expect(
      list.store.prepareMove(seen("todo"))([move(4)], editReceipt(5)),
    ).rejects.toBeInstanceOf(DatabaseViewMutationError);
    list.close();
  });
});

describe("Database List window stitching", () => {
  test("appends a continuous same-revision window", () => {
    const first = snapshot({ rows: [{ occurrenceKey: "one" }], windowStart: 0 });
    const next = snapshot({ rows: [{ occurrenceKey: "two" }], windowStart: 1 });

    expect(mergeDatabaseListWindow(state(first), first, next)).toMatchObject({
      kind: "merged",
      state: {
        rows: [{ occurrenceKey: "one" }, { occurrenceKey: "two" }],
        loadingMore: false,
      },
    });
  });

  test("requests a clean restart for gaps, duplicates, or projection changes", () => {
    const first = snapshot({ rows: [{ occurrenceKey: "one" }], windowStart: 0 });
    expect(
      mergeDatabaseListWindow(
        state(first),
        first,
        snapshot({ rows: [{ occurrenceKey: "two" }], windowStart: 2 }),
      ),
    ).toEqual({ kind: "restart" });
    expect(
      mergeDatabaseListWindow(
        state(first),
        first,
        snapshot({ rows: [{ occurrenceKey: "one" }], windowStart: 1 }),
      ),
    ).toEqual({ kind: "restart" });
    expect(
      mergeDatabaseListWindow(
        state(first),
        first,
        snapshot({ rows: [{ occurrenceKey: "two" }], windowStart: 1, commitSeq: 5 }),
      ),
    ).toEqual({ kind: "restart" });
  });

  test("atomically replaces retained rows when an active List advances", async () => {
    let resolveReplacement!: (value: DatabaseListWindowSnapshot) => void;
    const replacement = new Promise<DatabaseListWindowSnapshot>((resolve) => {
      resolveReplacement = resolve;
    });
    const requestOverridesHaveLayout: boolean[] = [];
    const registry = createDatabaseListWindowStoreRegistry({
      readWindow: async (request) => {
        requestOverridesHaveLayout.push(
          request.input.preferencesOverride !== undefined &&
            request.input.preferencesOverride !== null &&
            "layout" in request.input.preferencesOverride.presentationOverride,
        );
        if (requestOverridesHaveLayout.length === 1) {
          return snapshot({
            rows: [{ occurrenceKey: "stable-old-order" }],
            windowStart: 0,
            commitSeq: 4,
          });
        }
        return await replacement;
      },
    });
    const store = registry.getStore(model(4));
    const unsubscribe = store.subscribe(() => undefined);
    store.setRequest(model(4), effective);
    await waitForStore();

    expect(store.getSnapshot()).toMatchObject({
      active: true,
      loading: false,
      rows: [{ occurrenceKey: "stable-old-order" }],
    });

    const sameStore = registry.getStore(model(5));
    expect(sameStore).toBe(store);
    sameStore.setRequest(model(5), effective);

    expect(sameStore.getSnapshot()).toMatchObject({
      active: true,
      loading: true,
      rows: [{ occurrenceKey: "stable-old-order" }],
    });
    expect(requestOverridesHaveLayout.at(-1)).toBe(false);

    resolveReplacement(
      snapshot({
        rows: [{ occurrenceKey: "stable-new-order" }],
        windowStart: 0,
        commitSeq: 5,
      }),
    );
    await waitForStore();

    expect(sameStore.getSnapshot()).toMatchObject({
      active: true,
      loading: false,
      rows: [{ occurrenceKey: "stable-new-order" }],
    });

    sameStore.setRequest(model(4), effective);
    expect(requestOverridesHaveLayout).toHaveLength(2);
    expect(sameStore.getSnapshot().rows).toMatchObject([{ occurrenceKey: "stable-new-order" }]);
    unsubscribe();
  });

  test("retains the accepted List order when a background replacement fails", async () => {
    let requestCount = 0;
    const registry = createDatabaseListWindowStoreRegistry({
      readWindow: async () => {
        requestCount += 1;
        if (requestCount > 1) throw new Error("unavailable");
        return snapshot({
          rows: [{ occurrenceKey: "accepted-order" }],
          windowStart: 0,
          commitSeq: 4,
        });
      },
    });
    const store = registry.getStore(model(4));
    const unsubscribe = store.subscribe(() => undefined);
    store.setRequest(model(4), effective);
    await waitForStore();

    store.setRequest(model(5), effective);
    await waitForStore();

    expect(store.getSnapshot()).toMatchObject({
      active: true,
      loading: false,
      error: "Couldn’t load the authoritative List window.",
      rows: [{ occurrenceKey: "accepted-order" }],
    });
    unsubscribe();
  });

  test("revalidates the first window before a semantic conflict retry", async () => {
    let requestCount = 0;
    const registry = createDatabaseListWindowStoreRegistry({
      readWindow: async () => {
        requestCount += 1;
        return snapshot({
          rows: [{ occurrenceKey: requestCount === 1 ? "stale" : "rebased" }],
          windowStart: 0,
          commitSeq: requestCount === 1 ? 4 : 5,
        });
      },
    });
    const store = registry.getStore(model(4));
    const unsubscribe = store.subscribe(() => undefined);
    store.setRequest(model(4), effective);
    await waitForStore();

    await expect(store.refresh()).resolves.toMatchObject({
      active: true,
      loading: false,
      commitSeq: 5,
      rows: [{ occurrenceKey: "rebased" }],
    });
    expect(requestCount).toBe(2);
    unsubscribe();
  });

  test("does not read an inactive List and activates only its latest coordinate", async () => {
    const requestCommitSeqs: number[] = [];
    const registry = createDatabaseListWindowStoreRegistry({
      readWindow: async (request) => {
        const commitSeq = request.input.minimumCommitCursor?.commitSeq ?? -1;
        requestCommitSeqs.push(commitSeq);
        return snapshot({
          rows: [{ occurrenceKey: "latest" }],
          windowStart: 0,
          commitSeq,
        });
      },
    });
    const store = registry.getStore(model(1));
    for (let commitSeq = 1; commitSeq <= 100; commitSeq += 1) {
      store.setRequest(model(commitSeq), effective);
    }
    await waitForStore();
    expect(requestCommitSeqs).toEqual([]);

    const unsubscribe = store.subscribe(() => undefined);
    await waitForStore();

    expect(requestCommitSeqs).toEqual([100]);
    expect(store.getSnapshot().rows).toMatchObject([{ occurrenceKey: "latest" }]);
    unsubscribe();
  });

  test("keeps rapid first-window replacements single-flight and reads only the latest target", async () => {
    const pending: Array<(value: DatabaseListWindowSnapshot) => void> = [];
    let requestCount = 0;
    let activeReads = 0;
    let maxActiveReads = 0;
    const registry = createDatabaseListWindowStoreRegistry({
      readWindow: async () => {
        requestCount += 1;
        activeReads += 1;
        maxActiveReads = Math.max(maxActiveReads, activeReads);
        return await new Promise<DatabaseListWindowSnapshot>((resolve) => {
          pending.push((value) => {
            activeReads -= 1;
            resolve(value);
          });
        });
      },
    });
    const store = registry.getStore(model(1));
    const unsubscribe = store.subscribe(() => undefined);
    store.setRequest(model(1), effective);
    await Promise.resolve();

    for (let commitSeq = 2; commitSeq <= 100; commitSeq += 1) {
      store.setRequest(model(commitSeq), effective);
    }
    expect(requestCount).toBe(1);
    expect(maxActiveReads).toBe(1);

    pending.shift()?.(
      snapshot({
        rows: [{ occurrenceKey: "obsolete" }],
        windowStart: 0,
        commitSeq: 1,
      }),
    );
    await waitForStore();
    expect(requestCount).toBe(2);
    expect(maxActiveReads).toBe(1);

    pending.shift()?.(
      snapshot({
        rows: [{ occurrenceKey: "latest" }],
        windowStart: 0,
        commitSeq: 100,
      }),
    );
    await waitForStore();

    expect(requestCount).toBe(2);
    expect(maxActiveReads).toBe(1);
    expect(store.getSnapshot()).toMatchObject({
      loading: false,
      rows: [{ occurrenceKey: "latest" }],
    });
    unsubscribe();
  });

  test("hard-fences retained List rows across a Store epoch replacement", async () => {
    let resolveReplacement!: (value: DatabaseListWindowSnapshot) => void;
    const replacement = new Promise<DatabaseListWindowSnapshot>((resolve) => {
      resolveReplacement = resolve;
    });
    let requestCount = 0;
    const registry = createDatabaseListWindowStoreRegistry({
      readWindow: async () => {
        requestCount += 1;
        if (requestCount === 1) {
          return snapshot({
            rows: [{ occurrenceKey: "old-epoch-row" }],
            windowStart: 0,
          });
        }
        return await replacement;
      },
    });
    const store = registry.getStore(model(4));
    const unsubscribe = store.subscribe(() => undefined);
    store.setRequest(model(4), effective);
    await waitForStore();

    store.setRequest(model(1, "epoch-2"), effective);

    expect(store.getSnapshot()).toMatchObject({
      active: false,
      loading: true,
      rows: [],
    });

    resolveReplacement(
      snapshot({
        rows: [{ occurrenceKey: "new-epoch-row" }],
        windowStart: 0,
        commitSeq: 1,
        storeEpoch: "epoch-2",
      }),
    );
    await waitForStore();

    expect(store.getSnapshot()).toMatchObject({
      active: true,
      loading: false,
      rows: [{ occurrenceKey: "new-epoch-row" }],
    });
    unsubscribe();
  });
});
