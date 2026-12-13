import type { ReadFileBytesInput } from "../../shared/library-files";
import type { components } from "@nodex/core-protocol";
import type { LocalCommitApply } from "../../shared/local-commit-delivery";
import type { ProjectionScope } from "../../shared/projection-stream";
import type {
  DocumentAwarenessPublishAck,
  DocumentAwarenessPublishRequest,
  DocumentSyncApplyAck,
  DocumentSyncApplyRequest,
  DocumentSyncRealtimeEvent,
  DocumentSyncRequest,
  DocumentSyncResponse,
} from "../../shared/block-documents/document-sync";
import type {
  CanvasSceneSyncRequest,
  CanvasSceneSyncResponse,
} from "../../shared/block-documents/canvas-scene-sync";

export type CoreRuntimeDescriptor = components["schemas"]["RuntimeDescriptor"];
export type CoreHandshakeResponse = components["schemas"]["HandshakeResponse"];
export type CoreEventEnvelope = components["schemas"]["EventEnvelope"];
export type CoreAuthorizedDeliveryPacket = CoreEventEnvelope["packet"];
export type CoreAuthorizedDeliveryAtom = CoreAuthorizedDeliveryPacket["atoms"][number];
export type CoreModuleEventPayload = CoreAuthorizedDeliveryAtom["payload"];
export type CoreEventReplayRequired = components["schemas"]["EventReplayRequired"];
export type CoreStreamCheckpoint = components["schemas"]["StreamCheckpoint"];
export type CoreModuleError = components["schemas"]["CoreError"];
export type AppToolOperationRequest = components["schemas"]["AppToolOperationRequest"];
export type RecordAgentRunRequest = components["schemas"]["RecordAgentRunRequest"];
export type AgentAttributionRequest = components["schemas"]["AgentAttributionRequest"];
export type AppToolOperationIdentity = components["schemas"]["AppToolOperationIdentity"];
export type CoreLocalMutationResolveRequest = components["schemas"]["LocalMutationResolveRequest"];
export type CoreLocalMutationResolveResponse =
  components["schemas"]["LocalMutationResolveResponse"];

export type CoreApplyCoordinate =
  | {
      readonly status: "committed";
      readonly commit: components["schemas"]["CommitIdentity"];
      readonly delivery?: null | CoreAuthorizedDeliveryPacket;
    }
  | {
      readonly status: "no_op";
      readonly observed: components["schemas"]["StoreObservation"];
    };

/** Semantic commit cursor, or the exact store cursor observed by a no-op. */
export const applyResultCursor = (result: CoreApplyCoordinate): number =>
  result.status === "committed" ? result.commit.commit_seq : result.observed.commit_head;

export const applyResultStoreEpoch = (result: CoreApplyCoordinate): string =>
  result.status === "committed" ? result.commit.store_epoch : result.observed.store_epoch;

/** Post-state-authorized fast-path packet. No-op commands never fabricate one. */
export const applyResultDelivery = (
  result: CoreApplyCoordinate,
): CoreAuthorizedDeliveryPacket | undefined =>
  result.status === "committed" ? (result.delivery ?? undefined) : undefined;

/** Projects a Core command response into renderer-safe causal evidence. */
export const rendererLocalCommitApply = (result: CoreApplyCoordinate): LocalCommitApply =>
  result.status === "committed"
    ? {
        status: "committed",
        commit: result.commit,
        delivery: result.delivery ?? null,
      }
    : {
        status: "no_op",
        observed: result.observed,
      };

export const findCoreModulePayload = (
  envelope: CoreEventEnvelope,
  module: CoreModuleEventPayload["module"],
): CoreModuleEventPayload | undefined =>
  envelope.packet.atoms.find((atom) => atom.payload.module === module)?.payload;

export type LibraryReadRequest = components["schemas"]["LibraryReadRequest"];
export type LibraryRead = LibraryReadRequest["read"];
export type LibraryReadResponse = components["schemas"]["LibraryReadResponse"];
export type LibraryApplyRequest = components["schemas"]["LibraryApplyRequest"];
export type LibraryIntent = LibraryApplyRequest["intent"];
export type LibraryApplyResponse = components["schemas"]["LibraryApplyResponse"];

type SuccessfulPayload<Response> = Response extends {
  readonly status: "ok";
  readonly payload: infer Payload;
}
  ? Payload
  : never;

export type LibraryReadSnapshot = SuccessfulPayload<LibraryReadResponse>;
export type LibraryApplyResult = SuccessfulPayload<LibraryApplyResponse>;
type ImportReadKind = "import_preview" | "imports" | "import";
export type LibraryImportRead = Extract<LibraryRead, { kind: ImportReadKind }>;
export type LibraryImportReadValue = Extract<
  LibraryReadSnapshot["value"],
  { kind: ImportReadKind }
>;
export type LibraryImportIntent = Extract<
  LibraryIntent,
  { kind: "start_import" | "cancel_import" | "retry_import" }
>;
export type PreparedBlobReceipt = components["schemas"]["PreparedBlobReceipt"];

export interface ManagedBlobBytes {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly etag: string;
}

export type DatabaseReadRequest = components["schemas"]["DatabaseReadRequest"];
export type QueryRead = components["schemas"]["QueryReadRequest"]["read"];
export type QueryReadResponse = components["schemas"]["QueryReadResponse"];
export type QueryReadSnapshot = SuccessfulPayload<QueryReadResponse>;
export type DatabaseRead = DatabaseReadRequest["read"];
export type DatabaseReadResponse = components["schemas"]["DatabaseReadResponse"];
export type DatabaseApplyRequest = components["schemas"]["DatabaseApplyRequest"];
export type DatabaseIntent = DatabaseApplyRequest["intent"];
export type DatabaseApplyResponse = components["schemas"]["DatabaseApplyResponse"];
export type DatabaseReadSnapshot = SuccessfulPayload<DatabaseReadResponse>;
export type DatabaseApplyResult = SuccessfulPayload<DatabaseApplyResponse>;
export type CoreDatabaseRowSummary = components["schemas"]["DatabaseRowSummary"];
export type CoreDatabaseRowDetail = components["schemas"]["DatabaseRowDetail"];
export type CoreDatabaseViewWindow = components["schemas"]["DatabaseViewWindow"];

export type ProjectWorkspaceReadRequest = components["schemas"]["ProjectWorkspaceReadRequest"];
export type ProjectWorkspaceRead = ProjectWorkspaceReadRequest["read"];
export type ProjectWorkspaceReadResponse = components["schemas"]["ProjectWorkspaceReadResponse"];
export type ProjectWorkspaceReadSnapshot = SuccessfulPayload<ProjectWorkspaceReadResponse>;
export type ProjectWorkspaceApplyRequest = components["schemas"]["ProjectWorkspaceApplyRequest"];
export type ProjectWorkspaceIntent = ProjectWorkspaceApplyRequest["intent"];
export type ProjectWorkspaceApplyResponse = components["schemas"]["ProjectWorkspaceApplyResponse"];
export type ProjectWorkspaceApplyResult = SuccessfulPayload<ProjectWorkspaceApplyResponse>;

export type AutomationInput = components["schemas"]["AutomationInput"];
export type AutomationInitialStatus = components["schemas"]["AutomationInitialStatus"];
export type AutomationImportOrigin = components["schemas"]["AutomationImportOrigin"];
export type AutomationHistoricalRunInput = components["schemas"]["AutomationHistoricalRunInput"];
export type AutomationReadRequest = components["schemas"]["AutomationReadRequest"];
export type AutomationRead = AutomationReadRequest["read"];
export type AutomationReadResponse = components["schemas"]["AutomationReadResponse"];
export type AutomationReadSnapshot = SuccessfulPayload<AutomationReadResponse>;
export type AutomationApplyRequest = components["schemas"]["AutomationApplyRequest"];
export type AutomationIntent = AutomationApplyRequest["intent"];
export type AutomationApplyResponse = components["schemas"]["AutomationApplyResponse"];
export type AutomationApplyResult = SuccessfulPayload<AutomationApplyResponse>;

export type StoreAdministrationReadRequest =
  components["schemas"]["StoreAdministrationReadRequest"];
export type StoreAdministrationRead = StoreAdministrationReadRequest["read"];
export type StoreAdministrationReadResponse =
  components["schemas"]["StoreAdministrationReadResponse"];
export type StoreAdministrationReadSnapshot = SuccessfulPayload<StoreAdministrationReadResponse>;
export type StoreAdministrationApplyRequest =
  components["schemas"]["StoreAdministrationApplyRequest"];
export type StoreAdministrationIntent = StoreAdministrationApplyRequest["intent"];
export type StoreAdministrationApplyResponse =
  components["schemas"]["StoreAdministrationApplyResponse"];
export type StoreAdministrationApplyResult = SuccessfulPayload<StoreAdministrationApplyResponse>;

export interface ProjectWorkspaceApplyInput {
  readonly operationId: string;
  readonly intent: ProjectWorkspaceIntent;
}

export interface AutomationApplyInput {
  readonly operationId: string;
  readonly intent: AutomationIntent;
}

export interface StoreAdministrationApplyInput {
  readonly operationId: string;
  readonly intent: StoreAdministrationIntent;
}

export type OwnedDocumentReadRequest = components["schemas"]["OwnedDocumentReadRequest"];
export type OwnedDocumentRead = OwnedDocumentReadRequest["read"];
export type OwnedDocumentReadResponse = components["schemas"]["OwnedDocumentReadResponse"];
export type OwnedDocumentApplyRequest = components["schemas"]["OwnedDocumentApplyRequest"];
export type OwnedDocumentIntent = OwnedDocumentApplyRequest["intent"];
export type OwnedDocumentApplyResponse = components["schemas"]["OwnedDocumentApplyResponse"];
export type OwnedDocumentReadSnapshot = SuccessfulPayload<OwnedDocumentReadResponse>;
export type OwnedDocumentApplyResult = SuccessfulPayload<OwnedDocumentApplyResponse>;

export interface LibraryApplyInput {
  readonly operationId: string;
  readonly intent: LibraryIntent;
}

export interface DatabaseApplyInput {
  readonly operationId: string;
  readonly intent: DatabaseIntent;
}

export interface RecoveryCaptureInput {
  readonly operationId: string;
  readonly clientSessionId: string;
  readonly bundle: import("../../shared/block-documents/recovery-bundle").FrozenRecoveryBundle;
}

export interface OwnedDocumentApplyInput {
  readonly operationId: string;
  readonly clientSessionId: string;
  readonly intent: OwnedDocumentIntent;
}

export interface DocumentLiveBarrier {
  readonly store_epoch: string;
  readonly core_generation: string;
  readonly document_id: string;
  readonly document_generation: number;
  readonly head_seq: number;
  readonly commit_head: number;
  readonly engine: "yjs" | "canvas_scene";
}

export interface DocumentLiveRepair {
  readonly document_id: string;
  readonly store_epoch: string;
  readonly document_generation: number;
  readonly head_seq: number;
  readonly commit_head: number;
  readonly reason: "receiver_lagged" | "payload_unavailable" | "identity_changed" | "event_gap";
}

export interface CoreEventStreamOpenOptions {
  /** How long a busy Core may take to accept the stream before this attempt is abandoned. */
  readonly openingDeadlineMs?: number;
}

export interface CoreEventSubscription {
  readonly done: Promise<void>;
  close(): void;
}

export interface CoreDocumentEventSubscription extends CoreEventSubscription {
  readonly barrier: DocumentLiveBarrier;
}

export interface ProjectionLiveBarrier {
  readonly store_epoch: string;
  readonly core_generation: string;
  readonly commit_head: number;
  readonly recipient_leases: readonly components["schemas"]["AuthorizedRecipientLease"][];
}

export interface ProjectionLiveRepair {
  readonly store_epoch: string;
  readonly commit_head: number;
  readonly reason: "receiver_lagged" | "payload_unavailable" | "identity_changed";
}

export interface CoreProjectionEventSubscription extends CoreEventSubscription {
  readonly barrier: ProjectionLiveBarrier;
}

export type CoreRequestClass = components["schemas"]["CoreRequestClass"];

export interface CoreRequestOptions {
  readonly class?: CoreRequestClass;
  readonly deadlineMs?: number;
  readonly signal?: AbortSignal;
  /** Main-owned lifetime, carried in an authenticated header, never command JSON. */
  readonly editorHistoryOwnerId?: string;
  /** A Core-issued credential naming the Agent this change is made for. */
  readonly agentAttribution?: string;
  /** A short-lived Core relay proof; only the local execution owner may present it. */
  readonly hostInvocation?: string;
}

export interface CoreClientPort {
  spaceMembers?(options?: CoreRequestOptions): Promise<readonly components["schemas"]["Member"][]>;
  spaceDevices?(
    options?: CoreRequestOptions,
  ): Promise<readonly components["schemas"]["MemberDevice"][]>;
  spaceInvite?(
    input: components["schemas"]["InviteRequest"],
    options?: CoreRequestOptions,
  ): Promise<components["schemas"]["InviteResponse"]>;
  spaceLinkDevice?(options?: CoreRequestOptions): Promise<components["schemas"]["DeviceLinkOffer"]>;
  spaceRevokeDevice?(
    input: components["schemas"]["RevokeDeviceRequest"],
    options?: CoreRequestOptions,
  ): Promise<boolean>;
  spaceRemoveMember?(
    input: components["schemas"]["RemoveMemberRequest"],
    options?: CoreRequestOptions,
  ): Promise<boolean>;
  spaceRename?(
    input: components["schemas"]["RenameSpaceRequest"],
    options?: CoreRequestOptions,
  ): Promise<components["schemas"]["SpaceName"]>;
  /** The requesting Member chooses the name other Members see. */
  spaceRenameMember?(
    input: components["schemas"]["RenameMemberRequest"],
    options?: CoreRequestOptions,
  ): Promise<components["schemas"]["Member"]>;
  /** The Space's one name, as Core shows it to every Member and Device. */
  spaceInfo?(options?: CoreRequestOptions): Promise<components["schemas"]["RemoteCoreInfo"]>;
  spaceRemoteAccess?(
    options?: CoreRequestOptions,
  ): Promise<components["schemas"]["RemoteAccessState"]>;
  spaceRemoteAccessOn?(
    input: { readonly address: string },
    options?: CoreRequestOptions,
  ): Promise<components["schemas"]["ListenerInfo"]>;
  spaceRemoteAccessOff?(
    options?: CoreRequestOptions,
  ): Promise<components["schemas"]["RemoteAccessState"]>;

  /** Execution-owner access is optional for content-only test/transport implementations. */
  hostCall?(
    input: components["schemas"]["HostCall"],
    options?: CoreRequestOptions,
  ): Promise<components["schemas"]["HostCallResult"]>;
  hostAvailability?(
    options?: CoreRequestOptions,
  ): Promise<components["schemas"]["HostAvailability"]>;
  /** A Member's Device tells the Space whether its person is at it. */
  reportPresence?(
    input: components["schemas"]["MemberPresenceReport"],
    options?: CoreRequestOptions,
  ): Promise<boolean>;
  readFileBlob(input: ReadFileBytesInput, options?: CoreRequestOptions): Promise<ManagedBlobBytes>;
  prepareBlob(
    input: {
      readonly operationId: string;
      readonly idempotencySlot?: string;
      readonly bytes: Uint8Array;
    },
    options?: CoreRequestOptions,
  ): Promise<PreparedBlobReceipt>;
  readThreadAssetBlob(
    input: { readonly threadId: string; readonly contentHash: string },
    options?: CoreRequestOptions,
  ): Promise<ManagedBlobBytes>;
  admitAppToolOperation(
    input: AppToolOperationRequest,
    options?: CoreRequestOptions,
  ): Promise<AppToolOperationIdentity>;
  issueAgentAttribution(
    input: AgentAttributionRequest,
    options?: CoreRequestOptions,
  ): Promise<string>;
  recordAgentRun(input: RecordAgentRunRequest, options?: CoreRequestOptions): Promise<void>;
  resolveLocalMutation(
    input: CoreLocalMutationResolveRequest,
  ): Promise<CoreLocalMutationResolveResponse>;
  libraryRead(read: LibraryRead, options?: CoreRequestOptions): Promise<LibraryReadSnapshot>;
  libraryApply(input: LibraryApplyInput, options?: CoreRequestOptions): Promise<LibraryApplyResult>;
  prepareFileBlob(
    input: {
      readonly operationId: string;
      readonly idempotencySlot?: string;
      readonly bytes: Uint8Array;
    },
    options?: CoreRequestOptions,
  ): Promise<PreparedBlobReceipt>;
  databaseRead(read: DatabaseRead, options?: CoreRequestOptions): Promise<DatabaseReadSnapshot>;
  queryRead(read: QueryRead, options?: CoreRequestOptions): Promise<QueryReadSnapshot>;
  databaseApply(
    input: DatabaseApplyInput,
    options?: CoreRequestOptions,
  ): Promise<DatabaseApplyResult>;
  workspaceRead(
    read: ProjectWorkspaceRead,
    options?: CoreRequestOptions,
  ): Promise<ProjectWorkspaceReadSnapshot>;
  workspaceApply(
    input: ProjectWorkspaceApplyInput,
    options?: CoreRequestOptions,
  ): Promise<ProjectWorkspaceApplyResult>;
  automationRead(
    read: AutomationRead,
    options?: CoreRequestOptions,
  ): Promise<AutomationReadSnapshot>;
  automationApply(
    input: AutomationApplyInput,
    options?: CoreRequestOptions,
  ): Promise<AutomationApplyResult>;
  administrationRead(read: StoreAdministrationRead): Promise<StoreAdministrationReadSnapshot>;
  administrationApply(
    input: StoreAdministrationApplyInput,
  ): Promise<StoreAdministrationApplyResult>;
  documentRead(
    clientSessionId: string,
    read: OwnedDocumentRead,
    options?: CoreRequestOptions,
  ): Promise<OwnedDocumentReadSnapshot>;
  documentCaptureRecovery(
    input: RecoveryCaptureInput,
    options?: CoreRequestOptions,
  ): Promise<OwnedDocumentApplyResult>;
  documentExportRecovery(draftId: string, options?: CoreRequestOptions): Promise<Uint8Array>;
  documentApply(
    input: OwnedDocumentApplyInput,
    options?: CoreRequestOptions,
  ): Promise<OwnedDocumentApplyResult>;
  documentSync(
    input: DocumentSyncRequest,
    options?: CoreRequestOptions,
  ): Promise<DocumentSyncResponse>;
  documentCanvasSync(
    input: CanvasSceneSyncRequest,
    options?: CoreRequestOptions,
  ): Promise<CanvasSceneSyncResponse>;
  documentApplyUpdate(
    input: DocumentSyncApplyRequest,
    options?: CoreRequestOptions,
  ): Promise<DocumentSyncApplyAck>;
  documentPublishAwareness(
    input: DocumentAwarenessPublishRequest,
    options?: CoreRequestOptions,
  ): Promise<DocumentAwarenessPublishAck>;
  openDocumentEventStream(
    input: {
      readonly documentId: string;
      readonly clientSessionId: string;
      readonly signal?: AbortSignal;
    },
    onEvent: (event: CoreEventEnvelope) => void,
    onRepair: (repair: DocumentLiveRepair) => void,
    onRealtimeEvent: (event: DocumentSyncRealtimeEvent) => void,
  ): Promise<CoreDocumentEventSubscription>;
  openEventStream(
    after: number,
    onEvent: (event: CoreEventEnvelope) => void,
    onCheckpoint: (checkpoint: CoreStreamCheckpoint) => void,
    onResyncRequired?: (event: CoreEventReplayRequired) => void,
    signal?: AbortSignal,
    options?: CoreEventStreamOpenOptions,
  ): Promise<CoreEventSubscription>;
  openProjectionEventStream(
    scopes: readonly ProjectionScope[],
    onEvent: (event: CoreEventEnvelope) => void,
    onRepair: (repair: ProjectionLiveRepair) => void,
    signal?: AbortSignal,
  ): Promise<CoreProjectionEventSubscription>;
}
