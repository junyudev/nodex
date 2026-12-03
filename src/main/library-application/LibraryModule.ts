import type { ReadFileBytesInput } from "../../shared/library-files";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { ContentRoutingContext } from "../../shared/content-routing-context";
import type { LibraryImportSummary } from "../../shared/library-import";
import type {
  LibraryModuleApplyRequest,
  LibraryModuleApplyResult,
  LibraryModuleReadRequest,
  LibraryModuleReadResult,
  LibraryRouteTarget,
} from "../../shared/library-module";
import type { LibraryPageDetailResult, PageDetailResult } from "../../shared/page-detail";
import type { ListPageHistoryRequest } from "../../shared/page-history";
import type { PageHistoryCommandResult } from "../../shared/page-history-transport";
import type {
  BlockPropertyMutationCommandResultV2,
  BlockPropertyMutationRequestV2,
  LibraryBlockPropertyMutationCommandResultV2,
  LibraryBlockPropertyMutationRequestV2,
} from "../../shared/block-property-mutations-v2";
import type {
  PageLifecycleMutationCommandResultV2,
  PageLifecycleMutationRequestV2,
} from "../../shared/page-lifecycle-v2";
import type { PageLifecyclePreflightResultV2 } from "../../shared/page-lifecycle-v2-runtime";
import type { ResourceLocationReadModel } from "../../shared/resource-locations";
import type { PageTargetReadModel, ResolvePageTargetInput } from "../../shared/page-targets";
import type {
  PageSearchInput,
  PageSearchMetadataSnapshot,
  PageSearchSnapshot,
} from "../../shared/types";
import {
  createCoreLibraryModuleAdapter,
  type CoreLibraryModuleAdapter,
} from "../core-client/library-module-adapter";
import type {
  CoreClientPort,
  LibraryImportIntent,
  LibraryImportRead,
  ManagedBlobBytes,
  PreparedBlobReceipt,
} from "../core-client/types";
import { CoreModuleResponseError } from "../core-client/core-client";
import type { LibraryImportReadResult } from "../core-client/library-import-mapping";
import { CoreAuthority, CoreSessionAccess } from "../core-runtime/CoreAuthority";
import {
  type CoreMinimumCommitTimeout,
  type CoreStoreEpochMismatch,
  readCoreProjectionAtLeast,
} from "../core-runtime/CoreMinimumCommit";

export class LibraryModuleError extends Schema.TaggedError<LibraryModuleError>()(
  "LibraryModuleError",
  {
    operation: Schema.String,
    projectId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {}

type LibraryEffect<A> = Effect.Effect<
  A,
  LibraryModuleError | CoreStoreEpochMismatch | CoreMinimumCommitTimeout
>;

export class LibraryModule extends Context.Service<
  LibraryModule,
  {
    readonly readImport: (read: LibraryImportRead) => LibraryEffect<LibraryImportReadResult>;
    readonly applyImport: (
      operationId: string,
      intent: LibraryImportIntent,
    ) => LibraryEffect<LibraryImportSummary>;
    readonly read: (
      routingContext: ContentRoutingContext,
      request: LibraryModuleReadRequest,
    ) => LibraryEffect<LibraryModuleReadResult>;
    readonly apply: (
      routingContext: ContentRoutingContext,
      request: LibraryModuleApplyRequest,
      editorHistoryOwnerId?: string,
    ) => LibraryEffect<LibraryModuleApplyResult>;
    readonly closeEditorHistoryOwner: (
      ownerId: string,
      operationId: string,
    ) => LibraryEffect<void | "identity_expired">;
    readonly prepareFileBlob: (
      routingContext: ContentRoutingContext,
      operationId: string,
      idempotencySlot: string,
      bytes: Uint8Array,
    ) => LibraryEffect<PreparedBlobReceipt>;
    readonly readFileBlob: (
      routingContext: ContentRoutingContext,
      input: ReadFileBytesInput,
    ) => LibraryEffect<ManagedBlobBytes>;
    readonly readProjectPageDetail: (
      projectId: string,
      pageId: string,
      minimumCommitSeq?: number,
    ) => LibraryEffect<PageDetailResult>;
    readonly readLibraryPageDetail: (
      pageId: string,
      accessActor?: "app_window" | "http_loopback",
      minimumCommitSeq?: number,
    ) => LibraryEffect<LibraryPageDetailResult>;
    readonly listPageHistory: (
      request: ListPageHistoryRequest,
    ) => LibraryEffect<PageHistoryCommandResult>;
    readonly searchPages: (input: PageSearchInput) => LibraryEffect<PageSearchSnapshot>;
    readonly pageSearchMetadata: (
      projectFilterIds: string[] | undefined,
      pageIds?: string[],
    ) => LibraryEffect<PageSearchMetadataSnapshot>;
    readonly resolvePageTarget: (
      input: ResolvePageTargetInput,
    ) => LibraryEffect<PageTargetReadModel | null>;
    readonly resolveResourceLocation: (
      target: LibraryRouteTarget,
    ) => LibraryEffect<ResourceLocationReadModel | null>;
    readonly findPageLocation: (
      pageId: string,
    ) => LibraryEffect<{ readonly pageId: string; readonly projectId: string | null } | null>;
    readonly findViewLocation: (viewId: string) => LibraryEffect<{
      readonly viewId: string;
      readonly dataSourceId: string;
      readonly databaseId: string;
      readonly projectId: string | null;
    } | null>;
    readonly readPageLifecyclePreflight: (
      projectId: string | null,
      pageId: string,
    ) => LibraryEffect<PageLifecyclePreflightResultV2>;
    readonly applyPageLifecycleMutation: (
      request: PageLifecycleMutationRequestV2,
    ) => LibraryEffect<PageLifecycleMutationCommandResultV2>;
    readonly applyBlockPropertyMutation: (
      request: BlockPropertyMutationRequestV2,
    ) => LibraryEffect<BlockPropertyMutationCommandResultV2>;
    readonly applyLibraryBlockPropertyMutation: (input: {
      readonly request: LibraryBlockPropertyMutationRequestV2;
      readonly actor: BlockPropertyMutationRequestV2["actor"];
      readonly accessActor?: "app_window" | "http_loopback";
    }) => LibraryEffect<LibraryBlockPropertyMutationCommandResultV2>;
  }
>()("nodex/main/library-application/LibraryModule") {}

export const live: Layer.Layer<LibraryModule, never, CoreAuthority | CoreSessionAccess> =
  Layer.effect(
    LibraryModule,
    Effect.gen(function* () {
      const authority = yield* CoreAuthority;
      const sessions = yield* CoreSessionAccess;
      const adapter = (
        client: CoreClientPort,
        editorHistoryOwnerId?: string,
      ): CoreLibraryModuleAdapter =>
        createCoreLibraryModuleAdapter({
          client,
          libraryId: authority.identity.libraryId,
          profileId: authority.identity.profileId,
          storeEpoch: authority.identity.storeEpoch,
          ...(authority.initialLaunch !== null && editorHistoryOwnerId
            ? { editorHistoryOwnerId }
            : {}),
        });
      const useClient = <A>(
        operation: string,
        projectId: string | undefined,
        run: (client: CoreClientPort, signal: AbortSignal) => Promise<A>,
      ): LibraryEffect<A> =>
        sessions
          .use(operation, run, {
            ...(projectId ? { projectId } : {}),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new LibraryModuleError({ operation, ...(projectId ? { projectId } : {}), cause }),
            ),
          );
      const use = <A>(
        operation: string,
        projectId: string | undefined,
        run: (adapter: CoreLibraryModuleAdapter, signal: AbortSignal) => Promise<A>,
      ): LibraryEffect<A> =>
        useClient(operation, projectId, (client, signal) => run(adapter(client), signal));
      const projectIdForAccess = (access: ContentRoutingContext): string | undefined =>
        access.kind === "project" ? access.projectId : undefined;
      const readPageDetailAtLeast = <A extends PageDetailResult | LibraryPageDetailResult>(
        read: LibraryEffect<A>,
        minimumCommitSeq = 0,
      ): LibraryEffect<A> =>
        readCoreProjectionAtLeast(read, authority.identity.storeEpoch, minimumCommitSeq, (result) =>
          result.ok
            ? {
                store_epoch: result.value.storeEpoch,
                commit_head: result.value.commitSeq,
              }
            : null,
        );

      return LibraryModule.of({
        readImport: (read) =>
          use("library.readImport", undefined, (core, signal) => core.readImport(read, signal)),
        applyImport: (operationId, intent) =>
          use("library.applyImport", undefined, (core, signal) =>
            core.applyImport(operationId, intent, signal),
          ),
        read: (routingContext, request) =>
          use("library.read", projectIdForAccess(routingContext), (core) => core.read(request)),
        apply: (routingContext, request, editorHistoryOwnerId) =>
          useClient("library.apply", projectIdForAccess(routingContext), (client) =>
            adapter(client, editorHistoryOwnerId).apply(request),
          ),
        closeEditorHistoryOwner: (ownerId, operationId) =>
          authority.initialLaunch === null
            ? Effect.void
            : useClient("library.closeEditorHistoryOwner", undefined, async (client, signal) => {
                try {
                  await client.libraryApply(
                    { operationId, intent: { kind: "close_editor_history_owner" } },
                    { signal, editorHistoryOwnerId: ownerId },
                  );
                } catch (error) {
                  if (
                    error instanceof CoreModuleResponseError &&
                    error.coreError.code === "idempotency_window_expired"
                  )
                    return "identity_expired" as const;
                  throw error;
                }
              }),
        prepareFileBlob: (routingContext, operationId, idempotencySlot, bytes) =>
          useClient(
            "library.prepareFileBlob",
            projectIdForAccess(routingContext),
            (client, signal) =>
              client.prepareFileBlob({ operationId, idempotencySlot, bytes }, { signal }),
          ),
        readFileBlob: (routingContext, input) =>
          useClient("library.readFileBlob", projectIdForAccess(routingContext), (client, signal) =>
            client.readFileBlob(input, { signal }),
          ),
        readProjectPageDetail: (projectId, pageId, minimumCommitSeq) =>
          readPageDetailAtLeast(
            use("library.readProjectPageDetail", projectId, (core) =>
              core.readProjectPageDetail(projectId, pageId),
            ),
            minimumCommitSeq,
          ),
        readLibraryPageDetail: (pageId, _accessActor, minimumCommitSeq) =>
          readPageDetailAtLeast(
            use("library.readLibraryPageDetail", undefined, (core) =>
              core.readLibraryPageDetail(pageId),
            ),
            minimumCommitSeq,
          ),
        listPageHistory: (request) =>
          use("library.listPageHistory", undefined, (core) => core.listPageHistory(request)),
        searchPages: (input) =>
          use("library.searchPages", undefined, (core, signal) => core.searchPages(input, signal)),
        pageSearchMetadata: (projectFilterIds, pageIds) =>
          use("library.pageSearchMetadata", undefined, (core) =>
            core.pageSearchMetadata(projectFilterIds, pageIds),
          ),
        resolvePageTarget: (input) =>
          use("library.resolvePageTarget", projectIdForAccess(input.routingContext), (core) =>
            core.resolvePageTarget(input),
          ),
        resolveResourceLocation: (target) =>
          use("library.resolveResourceLocation", undefined, (core) =>
            core.resolveResourceLocation(target),
          ),
        findPageLocation: (pageId) =>
          use("library.findPageLocation", undefined, (core) => core.findPageLocation(pageId)),
        findViewLocation: (viewId) =>
          use("library.findViewLocation", undefined, (core) => core.findViewLocation(viewId)),
        readPageLifecyclePreflight: (projectId, pageId) =>
          use("library.readPageLifecyclePreflight", projectId ?? undefined, (core) =>
            core.readPageLifecyclePreflight(projectId, pageId),
          ),
        applyPageLifecycleMutation: (request) =>
          use("library.applyPageLifecycleMutation", request.projectId ?? undefined, (core) =>
            core.applyPageLifecycleMutation(request),
          ),
        applyBlockPropertyMutation: (request) =>
          use("library.applyBlockPropertyMutation", request.projectId, (core) =>
            core.applyBlockPropertyMutation(request),
          ),
        applyLibraryBlockPropertyMutation: ({ request, actor }) =>
          use("library.applyLibraryBlockPropertyMutation", undefined, (core) =>
            core.applyLibraryBlockPropertyMutation({ request, actor }),
          ),
      });
    }),
  );
