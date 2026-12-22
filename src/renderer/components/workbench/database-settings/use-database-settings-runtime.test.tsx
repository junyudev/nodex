import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { emptyDatabaseViewConfig } from "@/lib/database-view-authoring";
import type { DatabaseSettingsAuthority } from "@/lib/database-settings-runtime";
import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
} from "../../../../shared/database-identities";
import type {
  DatabaseApplyResultV2,
  DatabaseContainerDescriptorV2,
  DatabaseModuleReadSnapshotV2,
  DataSourceRecordV2,
} from "../../../../shared/database-module-v2";
import { localDatabaseEdits } from "@/lib/local-database-edits";
import { deferred } from "../agent-instance-settings.test-fixtures";
import { useDatabaseSettingsRuntime } from "./use-database-settings-runtime";

const reads = vi.hoisted(() => ({ authority: vi.fn(), layout: vi.fn(), apply: vi.fn() }));
vi.mock("@/lib/database-settings-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/database-settings-runtime")>()),
  readDatabaseSettingsAuthority: reads.authority,
  readDatabasePageLayout: reads.layout,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  applyDatabaseSettingsModule: (...request: unknown[]) => reads.apply(...request),
}));
vi.mock("@/lib/projection-invalidation-context", () => ({
  useProjectionRegistration: () => undefined,
}));

beforeEach(() => {
  vi.resetAllMocks();
  localDatabaseEdits.reset();
});
const input = { projectId: "project", databaseId: "database", activeViewId: "view" };
const databaseId = parseDatabaseId(input.databaseId);
const defaultViewId = parseDatabaseViewId(input.activeViewId);
const timestamp = "2026-01-01T00:00:00.000Z";
const dataSource: DataSourceRecordV2 = {
  dataSourceId: parseDataSourceId("source"),
  libraryId: "library",
  homeDatabaseId: databaseId,
  name: "Tasks",
  schemaKey: "nodex.pages",
  schemaRevision: 1,
  lifecycle: "active",
  rankKey: "a",
  createdAt: timestamp,
  updatedAt: timestamp,
};
const descriptor: DatabaseContainerDescriptorV2 = {
  database: {
    databaseId,
    libraryId: "library",
    name: "Tasks",
    lifecycle: "active",
    defaultViewId,
    metadataRevision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  },
  dataSources: [dataSource],
  views: [defaultViewId, parseDatabaseViewId("sibling")].map((viewId) => ({
    viewId,
    databaseId,
    dataSourceId: dataSource.dataSourceId,
    name: viewId,
    lifecycle: "active",
    layout: "list",
    config: emptyDatabaseViewConfig(),
    isDefault: viewId === defaultViewId,
    revision: 1,
    rankKey: viewId,
    createdAt: timestamp,
    updatedAt: timestamp,
  })),
};
const snapshot: DatabaseModuleReadSnapshotV2 = {
  projectId: input.projectId,
  libraryId: descriptor.database.libraryId,
  storeEpoch: "epoch",
  commitSeq: 1,
  value: { kind: "database", value: descriptor },
};

test("keeps the Database's View list during a sibling switch, even before its settings load", () => {
  const first = deferred<DatabaseSettingsAuthority>();
  const sibling = deferred<DatabaseSettingsAuthority>();
  reads.authority
    .mockImplementationOnce(({ onReadDatabase }) => {
      onReadDatabase(descriptor, snapshot);
      return first.promise;
    })
    .mockReturnValueOnce(sibling.promise);
  const { result, rerender } = renderHook(useDatabaseSettingsRuntime, {
    initialProps: { ...input, databaseId: input.databaseId as string | null },
  });
  expect(result.current.database).toBe(descriptor);
  expect(result.current.authority).toBeNull();

  // On a cold switch the View body has not resolved its Database yet.
  rerender({ ...input, databaseId: null, activeViewId: "sibling" });
  expect(result.current.database).toBe(descriptor);
  expect(result.current.authority).toBeNull();
  expect(reads.authority).toHaveBeenLastCalledWith(
    expect.objectContaining({ databaseId, preferredViewId: "sibling" }),
  );

  rerender({ ...input, databaseId: null, activeViewId: "unrelated-view" });
  expect(result.current.database).toBeNull();
  rerender({ ...input, databaseId: null, activeViewId: "sibling", projectId: "other-project" });
  expect(result.current.database).toBeNull();
});

test("an older read cannot release the loading state of a newer refresh", async () => {
  const first = deferred<DatabaseSettingsAuthority>();
  const second = deferred<DatabaseSettingsAuthority>();
  reads.authority.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { result } = renderHook(() => useDatabaseSettingsRuntime(input));
  await waitFor(() => expect(reads.authority).toHaveBeenCalledOnce());
  let refresh!: Promise<DatabaseSettingsAuthority | null>;
  await act(async () => {
    refresh = result.current.refresh();
    await Promise.resolve();
  });
  await act(async () => {
    first.reject(new Error("Stale request"));
    await Promise.resolve();
  });
  expect(result.current.loading).toBe(true);
  expect(result.current.error).toBeNull();
  await act(async () => {
    second.reject(new Error("Current request"));
    expect(await refresh).toBeNull();
  });
  expect(result.current.loading).toBe(false);
  expect(result.current.error).toBe("Couldn’t save database settings.");
});

test("shows changes as they are made, and takes back the one Core refuses", async () => {
  reads.authority.mockImplementation(async ({ onReadDatabase }) => {
    onReadDatabase(descriptor, snapshot);
    return {
      snapshot,
      database: descriptor,
      view: descriptor.views[0]!,
      dataSource,
      source: { dataSource, properties: [] },
    } satisfies DatabaseSettingsAuthority;
  });
  const answer = deferred<DatabaseApplyResultV2>();
  reads.apply.mockReturnValueOnce(answer.promise);
  const { result } = renderHook(() => useDatabaseSettingsRuntime(input));
  await waitFor(() => expect(result.current.authority).not.toBeNull());
  const names = () => result.current.database?.views.map((view) => view.name);

  const onError = vi.fn();
  let mutation!: Promise<DatabaseSettingsAuthority | null>;
  await act(async () => {
    mutation = result.current.mutate({
      buildOperations: ({ view }) => [
        {
          kind: "put_view",
          databaseId,
          viewId: view.viewId,
          dataSourceId: view.dataSourceId,
          name: "Renamed",
          layout: view.layout,
          config: view.config,
          isDefault: view.isDefault,
          expectedRevision: view.revision,
        },
      ],
      onError,
    });
    await Promise.resolve();
  });
  expect(names()).toEqual(["Renamed", "sibling"]);
  expect(result.current.authority?.view.name).toBe("Renamed");
  expect(result.current.loading).toBe(false);

  await act(async () => {
    answer.resolve({
      ok: false,
      error: { code: "invalid_request", message: "That name is taken", retryable: false },
    });
    expect(await mutation).toBeNull();
  });
  expect(names()).toEqual(["view", "sibling"]);
  expect(onError).toHaveBeenCalledExactlyOnceWith("That name is taken");
  expect(result.current.error).toBeNull();
});
