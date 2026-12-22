import {
  type DatabaseApplyOperationV2,
  type DatabaseApplyResultV2,
  type DatabaseApplyV2,
  type DatabaseContainerDescriptorV2,
  type DatabaseModuleErrorV2,
  type DatabaseModuleReadRequestV2,
  type DatabaseModuleReadResultV2,
  type DatabaseModuleReadSnapshotV2,
  type DataSourceDescriptorV2,
  type DataSourceRecordV2,
  type DatabaseViewRecordV2,
  type DatabasePageLayoutV2,
} from "../../shared/database-module-v2";
import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
} from "../../shared/database-identities";
import { createUuidV7 } from "../../shared/uuid-v7";
import { applyDatabaseSettingsModule, readDatabaseModule } from "./api";
import { databaseSettingsApplyCommand } from "./core-projection-commands";
import {
  projectDatabaseDescriptor,
  projectDataSourceProperties,
} from "./database-definition-projection";
import { localDatabaseEdits, uncoveredDefinitionOperations } from "./local-database-edits";
import { beginRendererOwnerTrace, recordRendererOwnerTrace } from "./renderer-causal-trace";

export interface DatabaseSettingsAuthority {
  readonly snapshot: DatabaseModuleReadSnapshotV2;
  readonly database: DatabaseContainerDescriptorV2;
  readonly view: DatabaseViewRecordV2;
  readonly dataSource: DataSourceRecordV2;
  readonly source: DataSourceDescriptorV2;
}

export interface DatabaseSettingsRuntimeDependencies {
  readonly read: (
    projectId: string,
    request: DatabaseModuleReadRequestV2,
  ) => Promise<DatabaseModuleReadResultV2>;
  readonly apply: (projectId: string, request: DatabaseApplyV2) => Promise<DatabaseApplyResultV2>;
}

export class DatabaseSettingsReadError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "DatabaseSettingsReadError";
  }
}

export class DatabaseSettingsMutationError extends Error {
  constructor(readonly commandError: DatabaseModuleErrorV2) {
    super(commandError.message);
    this.name = "DatabaseSettingsMutationError";
  }
}

const defaultDependencies: DatabaseSettingsRuntimeDependencies = {
  read: readDatabaseModule,
  apply: applyDatabaseSettingsModule,
};

const readSnapshot = async (
  projectId: string,
  read: DatabaseModuleReadRequestV2["read"],
  dependencies: DatabaseSettingsRuntimeDependencies,
): Promise<DatabaseModuleReadSnapshotV2> => {
  const result = await dependencies.read(projectId, { projectId, read });
  if (!result.ok) throw new DatabaseSettingsReadError(result.error.message, result.error.retryable);
  if (result.value.projectId === projectId) return result.value;
  throw new DatabaseSettingsReadError("Database settings crossed their Project authority", false);
};

/**
 * Reads only the Database and Source owned by the mounted Database surface.
 * Naming the expected Source reads both at once. Its cursor is the older of the
 * two, so a change that lands between them still causes another read.
 */
export const readDatabaseSettingsAuthority = async (input: {
  readonly projectId: string;
  readonly databaseId: string;
  readonly dataSourceId?: string | null;
  readonly preferredViewId?: string | null;
  readonly minimumCommitSeq?: number;
  readonly onReadDatabase?: (
    database: DatabaseContainerDescriptorV2,
    snapshot: DatabaseModuleReadSnapshotV2,
  ) => void;
  readonly dependencies?: DatabaseSettingsRuntimeDependencies;
}): Promise<DatabaseSettingsAuthority> => {
  const dependencies = input.dependencies ?? defaultDependencies;
  const readSource = (dataSourceId: string, minimumCommitSeq: number | undefined) =>
    readSnapshot(
      input.projectId,
      {
        target: { kind: "data_source", dataSourceId: parseDataSourceId(dataSourceId) },
        mode: "data_source",
        ...(minimumCommitSeq === undefined ? {} : { minimumCommitSeq }),
      },
      dependencies,
    );
  const expectedSource = input.dataSourceId
    ? readSource(input.dataSourceId, input.minimumCommitSeq)
    : null;
  // The Database read decides whether this Source is the one to show.
  expectedSource?.catch(() => undefined);
  const databaseSnapshot = await readSnapshot(
    input.projectId,
    {
      target: { kind: "database", databaseId: parseDatabaseId(input.databaseId) },
      mode: "database",
      ...(input.minimumCommitSeq === undefined ? {} : { minimumCommitSeq: input.minimumCommitSeq }),
    },
    dependencies,
  );
  if (databaseSnapshot.value.kind !== "database") {
    throw new DatabaseSettingsReadError("Database settings returned the wrong descriptor", false);
  }
  const database = databaseSnapshot.value.value;
  input.onReadDatabase?.(database, databaseSnapshot);
  const activeViews = database.views.filter((view) => view.lifecycle === "active");
  const preferredView = input.preferredViewId
    ? activeViews.find((view) => view.viewId === parseDatabaseViewId(input.preferredViewId))
    : undefined;
  const selectedView =
    preferredView ??
    activeViews.find((view) => view.viewId === database.database.defaultViewId) ??
    activeViews[0];
  if (!selectedView) {
    throw new DatabaseSettingsReadError("Database has no active View", false);
  }
  const dataSource = database.dataSources.find(
    (source) => source.lifecycle === "active" && source.dataSourceId === selectedView.dataSourceId,
  );
  if (!dataSource) {
    throw new DatabaseSettingsReadError("Active View has no active Data Source", false);
  }
  const sourceSnapshot = await (expectedSource && input.dataSourceId === dataSource.dataSourceId
    ? expectedSource
    : readSource(dataSource.dataSourceId, databaseSnapshot.commitSeq));
  if (
    sourceSnapshot.storeEpoch !== databaseSnapshot.storeEpoch ||
    sourceSnapshot.value.kind !== "data_source" ||
    sourceSnapshot.value.value.dataSource.dataSourceId !== dataSource.dataSourceId
  ) {
    throw new DatabaseSettingsReadError("Database and Source settings did not converge", true);
  }
  return {
    snapshot: {
      ...databaseSnapshot,
      commitSeq: Math.min(databaseSnapshot.commitSeq, sourceSnapshot.commitSeq),
    },
    database,
    view: selectedView,
    dataSource,
    source: sourceSnapshot.value.value,
  };
};

/** Settings as this window's own changes leave them, before a read contains those changes. */
export const presentDatabaseSettings = (
  authority: DatabaseSettingsAuthority,
  operations: readonly DatabaseApplyOperationV2[],
): DatabaseSettingsAuthority => {
  const database = projectDatabaseDescriptor(authority.database, operations);
  const properties = projectDataSourceProperties(authority.source.properties, operations);
  if (database === authority.database && properties === authority.source.properties)
    return authority;
  return {
    ...authority,
    database,
    view: database.views.find((view) => view.viewId === authority.view.viewId) ?? authority.view,
    source: { ...authority.source, properties },
  };
};

/** Reads the Source-owned Page layout only when its dedicated route/consumer opens. */
export const readDatabasePageLayout = async (input: {
  readonly projectId: string;
  readonly dataSourceId: string;
  readonly minimumCommitSeq?: number;
  readonly dependencies?: DatabaseSettingsRuntimeDependencies;
}): Promise<{
  readonly snapshot: DatabaseModuleReadSnapshotV2;
  readonly layout: DatabasePageLayoutV2;
}> => {
  const dependencies = input.dependencies ?? defaultDependencies;
  const snapshot = await readSnapshot(
    input.projectId,
    {
      target: { kind: "data_source", dataSourceId: parseDataSourceId(input.dataSourceId) },
      mode: "page_layout",
      ...(input.minimumCommitSeq === undefined ? {} : { minimumCommitSeq: input.minimumCommitSeq }),
    },
    dependencies,
  );
  if (snapshot.value.kind === "page_layout") return { snapshot, layout: snapshot.value.value };
  throw new DatabaseSettingsReadError("Page layout returned the wrong projection", false);
};

const applyExactRequest = async (
  projectId: string,
  request: DatabaseApplyV2,
  apply: DatabaseSettingsRuntimeDependencies["apply"],
): Promise<DatabaseApplyResultV2> => {
  let retried = false;
  let result: DatabaseApplyResultV2;
  try {
    result = await apply(projectId, request);
  } catch {
    retried = true;
    result = await apply(projectId, request);
  }
  if (!result.ok && result.error.retryable && !retried) {
    result = await apply(projectId, request);
  }
  return result;
};

/**
 * Commits one settings change in its turn among this window's Database edits,
 * then returns settings that contain it. Every open surface shows the change
 * from the moment it is made.
 *
 * The change is built from what the person sees, including their own changes
 * that are still on the way. When someone else changed the same thing first, it
 * is built once more from the latest settings.
 */
export const commitDatabaseSettingsOperations = async (input: {
  readonly projectId: string;
  readonly authority: DatabaseSettingsAuthority;
  readonly buildOperations: (
    authority: DatabaseSettingsAuthority,
  ) => readonly DatabaseApplyOperationV2[];
  /** Reads settings again, no older than the given commit. */
  readonly refresh: (minimumCommitSeq?: number) => Promise<DatabaseSettingsAuthority>;
  readonly apply?: DatabaseSettingsRuntimeDependencies["apply"];
}): Promise<DatabaseSettingsAuthority> => {
  const { apply = defaultDependencies.apply, projectId } = input;
  const commit = async (canonical: DatabaseSettingsAuthority) => {
    const { storeEpoch } = canonical.snapshot;
    const operations = input.buildOperations(
      presentDatabaseSettings(
        canonical,
        uncoveredDefinitionOperations(localDatabaseEdits.getDefinitionWrites(), canonical.snapshot),
      ),
    );
    if (operations.length === 0) return null;
    const operationId = createUuidV7();
    const trace = beginRendererOwnerTrace({
      semanticKey: databaseSettingsApplyCommand.key,
      operationIdentity: operationId,
      owner: databaseSettingsApplyCommand.owner,
      protocol: databaseSettingsApplyCommand.protocol.kind,
      scopeKind: "database",
    });
    recordRendererOwnerTrace(trace, { kind: "local_intent", reason: "local_intent" });
    try {
      const { commitSeq } = await localDatabaseEdits.submit(
        { operationId, storeEpoch, change: { kind: "write", operations, fields: [] } },
        {
          send: async (writes) => {
            const result = await applyExactRequest(
              projectId,
              {
                operationId,
                projectId,
                storeEpoch,
                actor: { kind: "renderer_database_management" },
                operations: writes.operations,
              },
              apply,
            );
            if (!result.ok) throw new DatabaseSettingsMutationError(result.error);
            return result.value;
          },
          receiptOf: (receipt) => receipt,
          isUnconfirmed: (error) => !(error instanceof DatabaseSettingsMutationError),
        },
      );
      return { commitSeq, trace };
    } catch (error) {
      // Settings read themselves again after a failure, which shows what Core holds.
      localDatabaseEdits.forsake(operationId);
      throw error;
    }
  };
  const committed = await commit(input.authority).catch(async (error: unknown) => {
    if (
      error instanceof DatabaseSettingsMutationError &&
      error.commandError.code === "revision_conflict"
    )
      return commit(await input.refresh());
    throw error;
  });
  if (!committed) return input.authority;
  const refreshed = await input.refresh(committed.commitSeq);
  recordRendererOwnerTrace(committed.trace, { kind: "result", reason: "terminal_result" });
  recordRendererOwnerTrace(committed.trace, { kind: "settled", reason: "proof_complete" });
  return refreshed;
};
