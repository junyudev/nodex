import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
} from "../../shared/database-identities";
import type {
  DatabaseApplyOperationV2,
  DatabaseApplyResultV2,
  DatabaseContainerDescriptorV2,
  DatabaseViewRecordV2,
} from "../../shared/database-module-v2";

const traceMocks = vi.hoisted(() => ({ events: [] as unknown[] }));

vi.mock("./renderer-causal-trace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./renderer-causal-trace")>()),
  beginRendererOwnerTrace: () => ({
    semanticKey: "database.settings.apply",
    operationIdentityHash: "f".repeat(64),
    owner: "DatabaseSettingsRuntime",
    protocol: "pending_operation",
    scopeKind: "database",
  }),
  recordRendererOwnerTrace: (_context: unknown, event: unknown) => {
    traceMocks.events.push(event);
    return true;
  },
}));

import {
  commitDatabaseSettingsOperations,
  DatabaseSettingsMutationError,
  DatabaseSettingsReadError,
  type DatabaseSettingsAuthority,
} from "./database-settings-runtime";
import { localDatabaseEdits } from "./local-database-edits";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const projectId = "project:test";
const libraryId = "library:test";
const storeEpoch = "epoch:test";
const databaseId = parseDatabaseId("database:test");
const dataSourceId = parseDataSourceId("data-source:test");
const viewId = parseDatabaseViewId("view:test");

const dataSource = {
  dataSourceId,
  libraryId,
  homeDatabaseId: databaseId,
  name: "Tasks",
  schemaKey: "tasks",
  schemaRevision: 1,
  lifecycle: "active",
  rankKey: "a",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as const;

const descriptor = {
  database: {
    databaseId,
    libraryId,
    name: "Tasks",
    lifecycle: "active",
    defaultViewId: viewId,
    metadataRevision: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  dataSources: [dataSource],
  views: [
    {
      viewId,
      databaseId,
      dataSourceId,
      name: "All tasks",
      layout: "list",
      config: {},
      isDefault: true,
      revision: 1,
      rankKey: "a",
      lifecycle: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
} as unknown as DatabaseContainerDescriptorV2;

const applied = (operationId: string, commitSeq: number, viewRevision: number) =>
  ({
    ok: true,
    value: {
      operationId,
      storeEpoch,
      commitSeq,
      committedRevisions: { [`view:${viewId}`]: viewRevision },
    },
    localCommit: {
      status: "committed",
      commit: { store_epoch: storeEpoch, commit_seq: commitSeq, manifest_hash: "f".repeat(64) },
      delivery: null,
    },
  }) as unknown as DatabaseApplyResultV2;

const authority = (commitSeq: number, view: Partial<DatabaseViewRecordV2> = {}) => {
  const database = { ...descriptor, views: [{ ...descriptor.views[0]!, ...view }] };
  return {
    snapshot: {
      projectId,
      libraryId,
      storeEpoch,
      commitSeq,
      value: { kind: "database", value: database },
    },
    database,
    view: database.views[0]!,
    dataSource,
    source: { dataSource, properties: [] },
  } satisfies DatabaseSettingsAuthority;
};

/** Renames the View from whatever name the settings on screen show. */
const append =
  (suffix: string) =>
  ({ view }: DatabaseSettingsAuthority): readonly DatabaseApplyOperationV2[] => [
    {
      kind: "put_view",
      databaseId,
      viewId,
      dataSourceId,
      name: `${view.name}${suffix}`,
      layout: view.layout,
      config: view.config,
      isDefault: view.isDefault,
      expectedRevision: view.revision,
    },
  ];

type Apply = NonNullable<Parameters<typeof commitDatabaseSettingsOperations>[0]["apply"]>;
const renames = (apply: ReturnType<typeof vi.fn<Apply>>) =>
  apply.mock.calls.map(([, { operations }]) =>
    operations.map((operation) =>
      operation.kind === "put_view" ? [operation.name, operation.expectedRevision] : null,
    ),
  );

describe("committing Database settings", () => {
  beforeEach(() => {
    traceMocks.events.length = 0;
    localDatabaseEdits.reset();
  });

  it("repeats one exact request when its answer is lost, and settles once a read contains it", async () => {
    const reread = deferred<DatabaseSettingsAuthority>();
    const apply = vi
      .fn<Apply>()
      .mockRejectedValueOnce(new Error("response lost"))
      .mockImplementation(async (_project, request) => applied(request.operationId, 2, 2));
    const refresh = vi.fn(() => reread.promise);
    const mutation = commitDatabaseSettingsOperations({
      projectId,
      authority: authority(1),
      buildOperations: append("!"),
      refresh,
      apply,
    });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledExactlyOnceWith(2));
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[0]![1]).toBe(apply.mock.calls[1]![1]);
    expect(traceMocks.events).toEqual([{ kind: "local_intent", reason: "local_intent" }]);

    const covering = authority(2, { name: "All tasks!", revision: 2 });
    reread.resolve(covering);
    await expect(mutation).resolves.toBe(covering);
    expect(traceMocks.events).toEqual([
      { kind: "local_intent", reason: "local_intent" },
      { kind: "result", reason: "terminal_result" },
      { kind: "settled", reason: "proof_complete" },
    ]);
  });

  it("does not report a terminal result when the read that should contain it fails", async () => {
    await expect(
      commitDatabaseSettingsOperations({
        projectId,
        authority: authority(1),
        buildOperations: append("!"),
        refresh: async () => {
          throw new DatabaseSettingsReadError("unavailable", true);
        },
        apply: async (_project, request) => applied(request.operationId, 2, 2),
      }),
    ).rejects.toBeInstanceOf(DatabaseSettingsReadError);
    expect(traceMocks.events).toEqual([{ kind: "local_intent", reason: "local_intent" }]);
  });

  it("builds a change over the one still on its way, without waiting for a read", async () => {
    let revision = 1;
    const apply = vi.fn<Apply>(async (_project, request) => {
      revision += 1;
      return applied(request.operationId, revision, revision);
    });
    const change = (suffix: string) =>
      commitDatabaseSettingsOperations({
        projectId,
        // Neither change has been read back when the other is made.
        authority: authority(1),
        buildOperations: append(suffix),
        refresh: async () => authority(3),
        apply,
      });
    await Promise.all([change("!"), change("?")]);
    expect(renames(apply)).toEqual([[["All tasks!", 1]], [["All tasks!?", 2]]]);
  });

  it("builds a change once more from the latest settings when someone else changed them first", async () => {
    const conflict = {
      ok: false,
      error: { code: "revision_conflict", message: "changed", retryable: false },
    } as const;
    const latest = authority(5, { name: "Theirs", revision: 7 });
    const apply = vi
      .fn<Apply>()
      .mockResolvedValueOnce(conflict)
      .mockImplementationOnce(async (_project, request) => applied(request.operationId, 6, 8))
      .mockResolvedValue(conflict);
    const change = () =>
      commitDatabaseSettingsOperations({
        projectId,
        authority: authority(1),
        buildOperations: append("!"),
        refresh: async () => latest,
        apply,
      });
    await change();
    expect(renames(apply)).toEqual([[["All tasks!", 1]], [["Theirs!", 7]]]);
    localDatabaseEdits.reset();
    await expect(change()).rejects.toBeInstanceOf(DatabaseSettingsMutationError);
    expect(apply).toHaveBeenCalledTimes(4);
    // A refused change leaves nothing on screen.
    expect(localDatabaseEdits.getDefinitionWrites()).toEqual([]);
  });
});
