import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { ContentRoutingContext } from "../../shared/content-routing-context";
import type {
  DatabaseApplyResultV2,
  DatabaseApplyV2,
  DatabaseModuleReadRequestV2,
  DatabaseModuleReadResultV2,
  DataSourcePropertyRecordV2,
  LibraryDatabaseApplyResultV2,
  LibraryDatabaseApplyV2,
  LibraryDatabaseModuleReadRequestV2,
  LibraryDatabaseModuleReadResultV2,
  LibraryDatabaseReadV2,
} from "../../shared/database-module-v2";
import type {
  DatabaseListWindowInput,
  DatabaseListWindowSnapshot,
  DatabaseViewGroupsInput,
  DatabaseViewGroupsSnapshot,
  DatabaseViewReadModel,
  DatabaseViewWindowInput,
  DatabaseViewWindowSnapshot,
  ReadDatabaseViewReferenceInput,
} from "../../shared/database-views";
import type { DatabasePropertyOption } from "../../shared/database-kernel";
import { MAX_DATA_SOURCE_PROPERTY_OPTIONS } from "../../shared/data-source-option-registry";
import type { ProjectionCursor } from "../../shared/projection-stream";
import type { DatabasePage } from "../../shared/types";
import { parseDatabaseViewId } from "../../shared/database-identities";
import {
  projectCoreDatabaseRowDetail,
  projectDatabaseViewReference,
} from "../../shared/database-page-projection";
import {
  createCoreDatabaseModuleAdapter,
  createCoreLibraryDatabaseModuleAdapter,
} from "../core-client/database-module-adapter";
import { CoreModuleResponseError } from "../core-client/core-client";
import type { CoreClientPort, DatabaseRead, DatabaseReadSnapshot } from "../core-client/types";
import { CoreAuthority, CoreSessionAccess } from "../core-runtime/CoreAuthority";
import { CoreRuntimeError } from "../core-runtime/CoreRuntimeError";
import {
  type CoreMinimumCommitTimeout,
  type CoreStoreEpochMismatch,
  readCoreProjectionAtLeast,
  readCoreSnapshotAtLeast,
} from "../core-runtime/CoreMinimumCommit";
import {
  databaseListWindowRead,
  databaseViewGroupsRead,
  databaseViewWindowRead,
  groupOptionProperties,
  DatabaseProjectionDescriptorError,
  listDescriptorRead,
  minimumCommitSeqForDatabaseProjection,
  projectDatabaseListWindow,
  projectDatabaseViewGroups,
  projectDatabaseViewWindow,
  viewDescriptorReads,
} from "./DatabaseProjection";

const MAX_CACHED_OPTION_REGISTRIES = 64;

export class DatabaseModuleError extends Schema.TaggedError<DatabaseModuleError>()(
  "DatabaseModuleError",
  {
    operation: Schema.String,
    projectId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {}

type DatabaseEffect<A> = Effect.Effect<
  A,
  DatabaseModuleError | CoreStoreEpochMismatch | CoreMinimumCommitTimeout
>;

type ProjectScope<Access extends ContentRoutingContext> = Access extends {
  readonly kind: "project";
}
  ? string
  : null;
type ConcreteProjectionTarget =
  | { readonly databaseViewId: string }
  | { readonly databaseId: string };
type ProjectionInput<Access extends ContentRoutingContext, Input> = Access extends {
  readonly kind: "library";
}
  ? Input & ConcreteProjectionTarget
  : Input;

export class DatabaseModule extends Context.Service<
  DatabaseModule,
  {
    readonly read: (
      request: DatabaseModuleReadRequestV2,
    ) => DatabaseEffect<DatabaseModuleReadResultV2>;
    readonly apply: (request: DatabaseApplyV2) => DatabaseEffect<DatabaseApplyResultV2>;
    readonly readLibrary: (
      request: LibraryDatabaseModuleReadRequestV2,
    ) => DatabaseEffect<LibraryDatabaseModuleReadResultV2>;
    readonly applyLibrary: (
      request: LibraryDatabaseApplyV2,
    ) => DatabaseEffect<LibraryDatabaseApplyResultV2>;
    readonly viewWindow: <Access extends ContentRoutingContext>(
      access: Access,
      input: ProjectionInput<Access, DatabaseViewWindowInput>,
    ) => DatabaseEffect<DatabaseViewWindowSnapshot<ProjectScope<Access>>>;
    readonly listWindow: <Access extends ContentRoutingContext>(
      access: Access,
      input: ProjectionInput<Access, DatabaseListWindowInput>,
    ) => DatabaseEffect<DatabaseListWindowSnapshot<ProjectScope<Access>>>;
    readonly viewGroups: <Access extends ContentRoutingContext>(
      access: Access,
      input: ProjectionInput<Access, DatabaseViewGroupsInput>,
    ) => DatabaseEffect<DatabaseViewGroupsSnapshot<ProjectScope<Access>>>;
    readonly resolveDatabaseViewReference: (
      input: ReadDatabaseViewReferenceInput,
    ) => DatabaseEffect<DatabaseViewReadModel | null>;
    readonly readRowPage: (input: {
      readonly projectId: string;
      readonly pageId: string;
      readonly status?: DatabasePage["status"];
      readonly minimumCommitCursor?: ProjectionCursor;
    }) => DatabaseEffect<DatabasePage | null>;
  }
>()("nodex/main/database-application/DatabaseModule") {}

export const live: Layer.Layer<DatabaseModule, never, CoreAuthority | CoreSessionAccess> =
  Layer.effect(
    DatabaseModule,
    Effect.gen(function* () {
      const authority = yield* CoreAuthority;
      const sessions = yield* CoreSessionAccess;
      const identity = authority.identity;
      const use = <A>(
        operation: string,
        projectId: string | undefined,
        run: (client: CoreClientPort, signal: AbortSignal) => Promise<A>,
      ): DatabaseEffect<A> =>
        sessions.use(operation, run, { ...(projectId ? { projectId } : {}) }).pipe(
          Effect.mapError(
            (cause) =>
              new DatabaseModuleError({
                operation,
                ...(projectId ? { projectId } : {}),
                cause,
              }),
          ),
        );
      const projectIdForAccess = (access: ContentRoutingContext): string | undefined =>
        access.kind === "project" ? access.projectId : undefined;
      const projectScopeForAccess = <Access extends ContentRoutingContext>(
        access: Access,
      ): ProjectScope<Access> =>
        (access.kind === "project" ? access.projectId : null) as ProjectScope<Access>;
      const projectAdapter = (client: CoreClientPort, projectId: string, signal: AbortSignal) =>
        createCoreDatabaseModuleAdapter({
          client,
          projectId,
          libraryId: identity.libraryId,
          storeEpoch: identity.storeEpoch,
          requestOptions: { signal },
        });
      const libraryAdapter = (client: CoreClientPort, signal: AbortSignal) =>
        createCoreLibraryDatabaseModuleAdapter({
          client,
          libraryId: identity.libraryId,
          storeEpoch: identity.storeEpoch,
          requestOptions: { signal },
        });
      const read = (
        request: DatabaseModuleReadRequestV2,
      ): DatabaseEffect<DatabaseModuleReadResultV2> => {
        const minimumCommitSeq = request.read.minimumCommitSeq ?? 0;
        const attempt = use("database.read", request.projectId, (client, signal) =>
          projectAdapter(client, request.projectId, signal).read({
            ...request,
            read: { ...request.read, minimumCommitSeq: 0 },
          }),
        );
        return readCoreProjectionAtLeast(attempt, identity.storeEpoch, minimumCommitSeq, (result) =>
          result.ok
            ? {
                store_epoch: result.value.storeEpoch,
                commit_head: result.value.commitSeq,
              }
            : null,
        );
      };
      const readLibrary = (
        request: LibraryDatabaseModuleReadRequestV2,
      ): DatabaseEffect<LibraryDatabaseModuleReadResultV2> => {
        const minimumCommitSeq = request.read.minimumCommitSeq ?? 0;
        const attempt = use("database.readLibrary", undefined, (client, signal) =>
          libraryAdapter(client, signal).read({
            read: { ...request.read, minimumCommitSeq: 0 } as LibraryDatabaseReadV2,
          }),
        );
        return readCoreProjectionAtLeast(attempt, identity.storeEpoch, minimumCommitSeq, (result) =>
          result.ok
            ? {
                store_epoch: result.value.storeEpoch,
                commit_head: result.value.commitSeq,
              }
            : null,
        );
      };
      const readProjection = (
        access: ContentRoutingContext,
        operation: string,
        coreRead: DatabaseRead,
        minimumCommitSeq: number,
      ): DatabaseEffect<DatabaseReadSnapshot> => {
        const projectId = projectIdForAccess(access);
        return readCoreSnapshotAtLeast(
          use(operation, projectId, (client, signal) => client.databaseRead(coreRead, { signal })),
          identity.storeEpoch,
          minimumCommitSeq,
        );
      };
      const descriptor = (
        access: ContentRoutingContext,
        descriptorRead: Parameters<typeof read>[0]["read"],
      ) =>
        access.kind === "project"
          ? read({ projectId: access.projectId, read: descriptorRead })
          : readLibrary({ read: descriptorRead as LibraryDatabaseReadV2 });
      // Core raises a Property's revision with every option it changes, so options
      // are read once for each revision rather than once for each window.
      const optionsByRevision = new Map<string, readonly DatabasePropertyOption[]>();
      const readGroupOptions = (
        access: ContentRoutingContext,
        property: DataSourcePropertyRecordV2,
        minimumCommitSeq: number,
      ): DatabaseEffect<readonly DatabasePropertyOption[]> =>
        Effect.gen(function* () {
          const { dataSourceId, propertyId, revision } = property;
          const key = JSON.stringify([dataSourceId, propertyId, revision]);
          const known = optionsByRevision.get(key);
          if (known) return known;
          const result = yield* descriptor(access, {
            target: { kind: "property", dataSourceId, propertyId },
            mode: "option_window",
            window: { first: MAX_DATA_SOURCE_PROPERTY_OPTIONS },
            minimumCommitSeq,
          });
          // Without its options a group still shows, under its own key.
          if (!result.ok || result.value.value.kind !== "option_window") return [];
          const options = result.value.value.value.options.map(({ id, name, color }) => ({
            id,
            name,
            ...(color === undefined ? {} : { color }),
          }));
          if (optionsByRevision.size >= MAX_CACHED_OPTION_REGISTRIES) optionsByRevision.clear();
          optionsByRevision.set(key, options);
          return options;
        });
      const evaluate = <A>(operation: string, run: () => A): DatabaseEffect<A> =>
        Effect.try({
          try: run,
          catch: (cause) => new DatabaseModuleError({ operation, cause }),
        });
      const validateProjectionAccess = (
        access: ContentRoutingContext,
        input: DatabaseViewWindowInput | DatabaseListWindowInput | DatabaseViewGroupsInput,
      ): DatabaseEffect<void> => {
        if (access.kind === "project" || input.databaseViewId || input.databaseId) {
          return Effect.void;
        }
        return Effect.fail(
          new DatabaseModuleError({
            operation: "database.projection.resolve",
            cause: new Error("Library Database projections require a concrete Database or View"),
          }),
        );
      };
      const isUnavailableReference = (cause: unknown): boolean => {
        if (cause instanceof DatabaseProjectionDescriptorError) {
          return cause.code === "resource_not_found";
        }
        if (cause instanceof CoreModuleResponseError) {
          return cause.coreError.code === "not_found";
        }
        if (cause instanceof DatabaseModuleError || cause instanceof CoreRuntimeError) {
          return isUnavailableReference(cause.cause);
        }
        return false;
      };
      const viewWindow = <Access extends ContentRoutingContext>(
        access: Access,
        input: ProjectionInput<Access, DatabaseViewWindowInput>,
      ): DatabaseEffect<DatabaseViewWindowSnapshot<ProjectScope<Access>>> =>
        Effect.gen(function* () {
          yield* validateProjectionAccess(access, input);
          const minimumCommitSeq = minimumCommitSeqForDatabaseProjection(
            input,
            identity.storeEpoch,
          );
          const coreRead = yield* evaluate("database.viewWindow.request", () =>
            databaseViewWindowRead(input),
          );
          const snapshot = yield* readProjection(
            access,
            "database.viewWindow",
            coreRead,
            minimumCommitSeq,
          );
          const reads = yield* evaluate("database.viewWindow.descriptors", () =>
            viewDescriptorReads(snapshot),
          );
          const [view, database, dataSource] = yield* Effect.all([
            descriptor(access, reads.view),
            descriptor(access, reads.database),
            descriptor(access, reads.dataSource),
          ]);
          const grouped = yield* evaluate("database.viewWindow.groups", () =>
            groupOptionProperties(input, view, dataSource),
          );
          const groupOptions = yield* Effect.forEach(
            grouped,
            (property) => readGroupOptions(access, property, reads.dataSource.minimumCommitSeq),
            { concurrency: "unbounded" },
          );
          return yield* evaluate("database.viewWindow.project", () =>
            projectDatabaseViewWindow({
              projectId: projectScopeForAccess(access),
              libraryId: identity.libraryId,
              snapshot,
              view,
              database,
              dataSource,
              groupOptions: new Map(
                grouped.map((property, index) => [property.propertyId, groupOptions[index] ?? []]),
              ),
            }),
          );
        });

      return DatabaseModule.of({
        read,
        apply: (request) =>
          use("database.apply", request.projectId, (client, signal) =>
            projectAdapter(client, request.projectId, signal).apply(request),
          ),
        readLibrary,
        applyLibrary: (request) =>
          use("database.applyLibrary", undefined, (client, signal) =>
            libraryAdapter(client, signal).apply(request),
          ),
        viewWindow,
        listWindow: (access, input) =>
          Effect.gen(function* () {
            yield* validateProjectionAccess(access, input);
            const minimumCommitSeq = minimumCommitSeqForDatabaseProjection(
              input,
              identity.storeEpoch,
            );
            const coreRead = yield* evaluate("database.listWindow.request", () =>
              databaseListWindowRead(input),
            );
            const snapshot = yield* readProjection(
              access,
              "database.listWindow",
              coreRead,
              minimumCommitSeq,
            );
            const dataSourceRead = yield* evaluate("database.listWindow.descriptor", () =>
              listDescriptorRead(snapshot),
            );
            const dataSource = yield* descriptor(access, dataSourceRead);
            return yield* evaluate("database.listWindow.project", () =>
              projectDatabaseListWindow({
                projectId: projectScopeForAccess(access),
                libraryId: identity.libraryId,
                snapshot,
                dataSource,
              }),
            );
          }),
        viewGroups: (access, input) =>
          Effect.gen(function* () {
            yield* validateProjectionAccess(access, input);
            const coreRead = yield* evaluate("database.viewGroups.request", () =>
              databaseViewGroupsRead(input),
            );
            const snapshot = yield* readProjection(
              access,
              "database.viewGroups",
              coreRead,
              minimumCommitSeqForDatabaseProjection(input, identity.storeEpoch),
            );
            return yield* evaluate("database.viewGroups.project", () =>
              projectDatabaseViewGroups({
                projectId: projectScopeForAccess(access),
                libraryId: identity.libraryId,
                snapshot,
              }),
            );
          }),
        resolveDatabaseViewReference: (input) => {
          let viewId: ReturnType<typeof parseDatabaseViewId>;
          try {
            viewId = parseDatabaseViewId(input.databaseViewId);
          } catch {
            return Effect.succeed(null);
          }
          return viewWindow(input.routingContext, { databaseViewId: viewId, first: 50 }).pipe(
            Effect.flatMap((window) =>
              evaluate("database.resolveDatabaseViewReference.project", () =>
                projectDatabaseViewReference(window, input),
              ),
            ),
            Effect.catch((error) =>
              isUnavailableReference(error) ? Effect.succeed(null) : Effect.fail(error),
            ),
          );
        },
        readRowPage: ({ projectId, pageId, status, minimumCommitCursor }) => {
          const minimumCommitSeq =
            minimumCommitCursor?.storeEpoch === identity.storeEpoch
              ? minimumCommitCursor.commitSeq
              : 0;
          return readProjection(
            { kind: "project", projectId },
            "database.rowPage",
            { kind: "row_detail", page_id: pageId },
            minimumCommitSeq,
          ).pipe(
            Effect.flatMap((snapshot) =>
              evaluate("database.rowPage.project", () => {
                if (snapshot.value.kind !== "row_detail") {
                  throw new Error("Database Core returned a non-detail Page snapshot");
                }
                const page = projectCoreDatabaseRowDetail(snapshot.value.value);
                return status && page.status !== status ? null : page;
              }),
            ),
            Effect.catch((error) =>
              isUnavailableReference(error) ? Effect.succeed(null) : Effect.fail(error),
            ),
          );
        },
      });
    }),
  );
