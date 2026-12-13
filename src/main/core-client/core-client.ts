import { SpaceNameSchema } from "../../shared/space-connection";
import {
  isBinaryDocumentRead,
  isBinaryDocumentIntent,
  encodeDocumentModuleRead,
  encodeDocumentModuleApply,
  decodeDocumentModuleRead,
  decodeDocumentModuleApply,
} from "../../shared/block-documents/module-http-contract";
import { encodeRecoveryBundle } from "../../shared/block-documents/recovery-bundle";
import type { ReadFileBytesInput } from "../../shared/library-files";
import { readFileBytesSchema } from "../../shared/library-files-transport";
import { randomUUID } from "node:crypto";

import { CORE_CLIENT_REQUIREMENTS, CORE_TRANSPORT_BUDGETS } from "@nodex/core-protocol";
import type { components } from "@nodex/core-protocol";
import type { ProjectionScope } from "../../shared/projection-stream";
import {
  decodeCanvasSceneSyncHttpResponse,
  decodeDocumentApplyHttpAck,
  decodeDocumentSyncHttpResponse,
  encodeCanvasSceneSyncHttpRequest,
  encodeDocumentApplyHttpRequest,
  encodeDocumentAwarenessHttpRequest,
  encodeDocumentSyncHttpRequest,
} from "../../shared/block-documents/http-contract";
import {
  MAX_CANVAS_SCENE_SNAPSHOT_BYTES,
  type CanvasSceneSyncRequest,
  type CanvasSceneSyncResponse,
} from "../../shared/block-documents/canvas-scene-sync";
import { MAX_PAGE_DOCUMENT_STATE_BYTES } from "../../shared/block-documents/contracts";
import {
  MAX_DOCUMENT_AWARENESS_UPDATE_BYTES,
  type DocumentAwarenessPublishAck,
  type DocumentAwarenessPublishRequest,
  type DocumentSyncApplyAck,
  type DocumentSyncApplyRequest,
  type DocumentSyncRealtimeEvent,
  type DocumentSyncRequest,
  type DocumentSyncResponse,
} from "../../shared/block-documents/document-sync";
import { MAX_DOCUMENT_HTTP_METADATA_BYTES } from "../../shared/block-documents/http-wire";

import { CoreResponseError } from "./core-response-error";
import { readCoreRuntimeConnection } from "./runtime-descriptor";
import { decodeBoundedJson } from "./codec";
import type {
  AgentAttributionRequest,
  RecordAgentRunRequest,
  AppToolOperationRequest,
  AppToolOperationIdentity,
  CoreClientPort,
  CoreEventEnvelope,
  CoreEventReplayRequired,
  CoreEventStreamOpenOptions,
  CoreEventSubscription,
  CoreProjectionEventSubscription,
  CoreDocumentEventSubscription,
  CoreStreamCheckpoint,
  CoreHandshakeResponse,
  CoreLocalMutationResolveRequest,
  CoreLocalMutationResolveResponse,
  CoreModuleError,
  CoreRequestClass,
  CoreRequestOptions,
  AutomationApplyInput,
  AutomationApplyResponse,
  AutomationApplyResult,
  AutomationRead,
  AutomationReadResponse,
  AutomationReadSnapshot,
  DatabaseApplyInput,
  DatabaseApplyResponse,
  DatabaseApplyResult,
  DatabaseRead,
  DatabaseReadResponse,
  DatabaseReadSnapshot,
  QueryRead,
  QueryReadResponse,
  QueryReadSnapshot,
  LibraryApplyInput,
  LibraryApplyResponse,
  LibraryApplyResult,
  LibraryRead,
  LibraryReadResponse,
  LibraryReadSnapshot,
  ManagedBlobBytes,
  PreparedBlobReceipt,
  DocumentLiveRepair,
  ProjectionLiveRepair,
  OwnedDocumentApplyInput,
  OwnedDocumentApplyResponse,
  OwnedDocumentApplyResult,
  OwnedDocumentRead,
  OwnedDocumentReadResponse,
  OwnedDocumentReadSnapshot,
  ProjectWorkspaceRead,
  ProjectWorkspaceApplyInput,
  ProjectWorkspaceApplyResponse,
  ProjectWorkspaceApplyResult,
  ProjectWorkspaceReadResponse,
  ProjectWorkspaceReadSnapshot,
  StoreAdministrationApplyInput,
  StoreAdministrationApplyResponse,
  StoreAdministrationApplyResult,
  StoreAdministrationRead,
  StoreAdministrationReadResponse,
  StoreAdministrationReadSnapshot,
} from "./types";
import { RemoteHttpTransport, type RemoteCoreConnectionInput } from "./remote-http";
import { CoreEventCompatibilityError, CoreHttpError, LocalHttpTransport } from "./local-http";

const DOCUMENT_FRAME_OVERHEAD_BYTES = MAX_DOCUMENT_HTTP_METADATA_BYTES + 8;

type ModuleName = components["schemas"]["ModuleName"];

const contractVersion = (module: ModuleName): number => {
  const entry = CORE_CLIENT_REQUIREMENTS.modules.find((candidate) => candidate.module === module);
  if (entry) return entry.contract_version;
  throw new Error(`Core client requirements omit ${module}`);
};

const MODULE_CONTRACT_VERSIONS = {
  library: contractVersion("library"),
  database: contractVersion("database"),
  query: contractVersion("query"),
  ownedDocument: contractVersion("owned_document"),
  projectWorkspace: contractVersion("project_workspace"),
  automation: contractVersion("automation"),
  storeAdministration: contractVersion("store_administration"),
} as const;

type ClientKind = components["schemas"]["ClientKind"];
type HealthResponse = components["schemas"]["HealthResponse"];
type ShutdownResponse = components["schemas"]["ShutdownResponse"];

export interface ConnectCoreClientInput {
  readonly nodexHome: string;
  readonly clientKind: ClientKind;
  readonly buildId: string;
  readonly connectionId?: string;
  readonly projectId?: string;
  readonly maximumJsonResponseBytes?: number;
  readonly requestTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

export class CoreModuleResponseError extends CoreResponseError {
  constructor(override readonly coreError: CoreModuleError) {
    super(coreError.message, coreError);
    this.name = "CoreModuleResponseError";
  }
}

export class CoreClient implements CoreClientPort {
  readonly #transport: LocalHttpTransport;
  readonly #projectId: string | undefined;
  readonly #connectionId: string;
  readonly #invocation: string | undefined;
  readonly #requestClass: CoreRequestClass | undefined;
  readonly handshake: CoreHandshakeResponse;
  readonly spaceName: string | undefined;

  private constructor(
    transport: LocalHttpTransport,
    handshake: CoreHandshakeResponse,
    projectId: string | undefined,
    connectionId: string,
    spaceName?: string,
    invocation?: string,
    requestClass?: CoreRequestClass,
  ) {
    this.#requestClass = requestClass;
    this.#invocation = invocation;
    this.spaceName = spaceName;
    this.#transport = transport;
    this.handshake = handshake;
    this.#projectId = projectId;
    this.#connectionId = connectionId;
  }

  static async connect(input: ConnectCoreClientInput): Promise<CoreClient> {
    const connectionId = input.connectionId ?? randomUUID();
    if (!connectionId || connectionId !== connectionId.trim() || connectionId.length > 512) {
      throw new Error("Core connection identity is invalid");
    }
    const runtime = readCoreRuntimeConnection(input.nodexHome);
    const transport = new LocalHttpTransport(runtime.descriptor.endpoint, runtime.authCapability, {
      maximumJsonResponseBytes: input.maximumJsonResponseBytes,
      requestTimeoutMs: input.requestTimeoutMs,
    });
    const handshake = await transport.requestJson<CoreHandshakeResponse>(
      "POST",
      "/core/v1/handshake",
      {
        requirements: CORE_CLIENT_REQUIREMENTS,
        client: {
          kind: input.clientKind,
          build_id: input.buildId,
        },
        connection_id: connectionId,
        expected_generation: {
          manifest_digest: runtime.descriptor.manifest_digest,
          artifact_sha256: runtime.descriptor.artifact.sha256,
          pid: runtime.descriptor.pid,
          start_nonce: runtime.descriptor.start_nonce,
          profile_id: runtime.descriptor.profile_id,
          store_epoch: runtime.descriptor.store_epoch,
          readiness_generation: runtime.descriptor.readiness_generation,
        },
      },
      {},
      { signal: input.signal },
    );
    assertHandshake(runtime.descriptor, handshake);
    transport.configureEventContract({
      transportVersion: handshake.selected_transport_version,
      eventVersion: handshake.selected_event_version,
      libraryId: handshake.library_id,
      storeEpoch: handshake.store_epoch,
      coreGeneration: handshake.generation.start_nonce,
    });
    return new CoreClient(transport, handshake, input.projectId, connectionId);
  }

  /** A remote connection has no authority over the server process lifetime. */
  static async connectRemote(input: RemoteCoreConnectionInput): Promise<CoreClient> {
    const transport = new RemoteHttpTransport(input);
    const info = await transport.requestJson<components["schemas"]["RemoteCoreInfo"]>(
      "GET",
      "/core/v1/remote-info",
      undefined,
      {},
      { signal: input.signal },
    );
    const connectionId = randomUUID();
    const handshake = await transport.requestJson<CoreHandshakeResponse>(
      "POST",
      "/core/v1/handshake",
      {
        requirements: CORE_CLIENT_REQUIREMENTS,
        client: { kind: "remote_member", build_id: input.buildId },
        connection_id: connectionId,
        expected_generation: info.generation,
      },
      {},
      { signal: input.signal },
    );
    assertHandshake(
      {
        ...info.generation,
        manifest_digest: info.generation.manifest_digest,
        artifact: {
          sha256: info.generation.artifact_sha256,
          build_id: handshake.artifact.build_id,
        },
        manifest: info.manifest,
        actual_store_format: info.actual_store_format,
        endpoint: "",
      },
      handshake,
    );
    if (handshake.library_id !== input.spaceId || handshake.library_id !== info.library_id) {
      throw new CoreEventCompatibilityError("Remote Space identity changed");
    }
    transport.configureEventContract({
      transportVersion: handshake.selected_transport_version,
      eventVersion: handshake.selected_event_version,
      libraryId: handshake.library_id,
      storeEpoch: handshake.store_epoch,
      coreGeneration: handshake.generation.start_nonce,
    });
    return new CoreClient(
      transport,
      handshake,
      input.projectId,
      connectionId,
      SpaceNameSchema.parse(info.space_name),
    );
  }

  forProject(projectId: string): CoreClient {
    const normalized = projectId.trim();
    if (!normalized || normalized !== projectId || normalized.length > 512) {
      throw new Error("Core Project binding is invalid");
    }
    if (normalized === this.#projectId) return this;
    return new CoreClient(
      this.#transport,
      this.handshake,
      normalized,
      this.#connectionId,
      this.spaceName,
      this.#invocation,
      this.#requestClass,
    );
  }

  /** A Core-issued proof narrows every request to its invoking Member. */
  forInvocation(credential: string): CoreClient {
    return new CoreClient(
      this.#transport,
      this.handshake,
      this.#projectId,
      this.#connectionId,
      this.spaceName,
      credential,
      this.#requestClass,
    );
  }

  forRequestClass(requestClass: CoreRequestClass): CoreClient {
    if (requestClass === this.#requestClass) return this;
    return new CoreClient(
      this.#transport,
      this.handshake,
      this.#projectId,
      this.#connectionId,
      this.spaceName,
      this.#invocation,
      requestClass,
    );
  }

  health(): Promise<HealthResponse> {
    return this.#transport.requestJson(
      "GET",
      "/core/v1/health",
      undefined,
      {},
      this.#requestOptions(),
    );
  }

  /** Local Owner control; remote connections never acquire this administration capability. */
  listenSpace(
    input: components["schemas"]["ListenRequest"],
  ): Promise<components["schemas"]["ListenerInfo"]> {
    return this.#transport.requestJson(
      "POST",
      "/core/v1/admin/space/listen",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(),
    );
  }

  renameSpace(name: string): Promise<components["schemas"]["SpaceName"]> {
    return this.spaceRename({ name });
  }

  async admitAppToolOperation(
    input: AppToolOperationRequest,
    options: CoreRequestOptions = {},
  ): Promise<AppToolOperationIdentity> {
    return await this.#transport.requestJson<AppToolOperationIdentity>(
      "POST",
      "/core/v1/modules/workspace/tool-operations/admit",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  spaceInfo(options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["RemoteCoreInfo"]>(
      "GET",
      "/core/v1/remote-info",
      undefined,
      {},
      this.#requestOptions(options),
    );
  }

  spaceMembers(options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<readonly components["schemas"]["Member"][]>(
      "GET",
      "/core/v1/admin/space/members",
      undefined,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceDevices(options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<readonly components["schemas"]["MemberDevice"][]>(
      "GET",
      "/core/v1/admin/space/devices",
      undefined,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceInvite(input: components["schemas"]["InviteRequest"], options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["InviteResponse"]>(
      "POST",
      "/core/v1/admin/space/invite",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceLinkDevice(options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["DeviceLinkOffer"]>(
      "POST",
      "/core/v1/admin/space/link-device",
      {},
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceRevokeDevice(
    input: components["schemas"]["RevokeDeviceRequest"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<boolean>(
      "POST",
      "/core/v1/admin/space/revoke",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceRemoveMember(
    input: components["schemas"]["RemoveMemberRequest"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<boolean>(
      "POST",
      "/core/v1/admin/space/remove-member",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceRename(
    input: components["schemas"]["RenameSpaceRequest"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<components["schemas"]["SpaceName"]>(
      "POST",
      "/core/v1/admin/space/name",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceRenameMember(
    input: components["schemas"]["RenameMemberRequest"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<components["schemas"]["Member"]>(
      "POST",
      "/core/v1/admin/space/member-name",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceRemoteAccess(options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["RemoteAccessState"]>(
      "GET",
      "/core/v1/admin/space/remote-access",
      undefined,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceRemoteAccessOn(input: { readonly address: string }, options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["ListenerInfo"]>(
      "POST",
      "/core/v1/admin/space/listen",
      { address: input.address, cert: null, key: null, peer_policy: "private" },
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  spaceRemoteAccessOff(options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["RemoteAccessState"]>(
      "POST",
      "/core/v1/admin/space/stop-listener",
      {},
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }
  hostCall(input: components["schemas"]["HostCall"], options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["HostCallResult"]>(
      "POST",
      "/core/v1/host/call",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  hostAvailability(options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["HostAvailability"]>(
      "GET",
      "/core/v1/host/availability",
      undefined,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  registerHost(input: components["schemas"]["HostRegistration"], options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["HostLease"]>(
      "POST",
      "/core/v1/admin/host/register",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  pollHost(input: components["schemas"]["HostLease"], options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["HostInvocation"] | null>(
      "POST",
      "/core/v1/admin/host/poll",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  pollPhone(input: components["schemas"]["HostLease"], options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<components["schemas"]["PhoneHostEvent"] | null>(
      "POST",
      "/core/v1/host/phone/poll",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  publishPhone(input: components["schemas"]["PhoneHostPublish"], options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<boolean>(
      "POST",
      "/core/v1/host/phone/publish",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  phoneResponseEntitlement(
    input: components["schemas"]["PhoneResponseEntitlementRequest"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<readonly string[]>(
      "POST",
      "/core/v1/host/phone/response-entitlements",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  /** Commits the phone's in-flight `push.register` or `push.unregister` to its own Device. */
  commitPhonePush(
    input: components["schemas"]["PhonePushCommit"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<boolean>(
      "POST",
      "/core/v1/host/phone/push",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  phonePushRecipients(
    input: components["schemas"]["PhonePushRecipientsRequest"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<readonly components["schemas"]["PhonePushRecipient"][]>(
      "POST",
      "/core/v1/host/phone/push-recipients",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  forgetPhonePush(
    input: components["schemas"]["PhonePushForget"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<boolean>(
      "POST",
      "/core/v1/host/phone/push-forget",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  /** A Member's Device says whether its person is at it, for the Space host's phone notifications. */
  reportPresence(
    input: components["schemas"]["MemberPresenceReport"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<boolean>(
      "POST",
      "/core/v1/host/presence",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  /** Whether one of a Member's computers vouches for them, read under the Host lease. */
  memberPresence(
    input: components["schemas"]["MemberPresenceRequest"],
    options: CoreRequestOptions = {},
  ) {
    return this.#transport.requestJson<components["schemas"]["MemberPresence"]>(
      "POST",
      "/core/v1/admin/host/member-presence",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  completeHost(input: components["schemas"]["HostCompletion"], options: CoreRequestOptions = {}) {
    return this.#transport.requestJson<boolean>(
      "POST",
      "/core/v1/admin/host/complete",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  async recordAgentRun(
    input: RecordAgentRunRequest,
    options: CoreRequestOptions = {},
  ): Promise<void> {
    await this.#transport.requestJson(
      "POST",
      "/core/v1/agent-runs/record",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
  }

  /**
   * Asks Core to vouch for an Agent execution of one product Session that this Host has
   * verified. Only Core can check the returned credential; it expires with this Core.
   */
  async issueAgentAttribution(
    input: AgentAttributionRequest,
    options: CoreRequestOptions = {},
  ): Promise<string> {
    const response = await this.#transport.requestJson<{ readonly credential: string }>(
      "POST",
      "/core/v1/agent-attributions",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
    return response.credential;
  }

  async resolveLocalMutation(
    input: CoreLocalMutationResolveRequest,
  ): Promise<CoreLocalMutationResolveResponse> {
    return await this.#transport.requestJson<CoreLocalMutationResolveResponse>(
      "POST",
      "/core/v1/local-mutations/resolve",
      input,
      this.#moduleHeaders(),
      this.#requestOptions(),
    );
  }

  async libraryRead(
    read: LibraryRead,
    options: CoreRequestOptions = {},
  ): Promise<LibraryReadSnapshot> {
    const response = await this.#transport.requestJson<LibraryReadResponse>(
      "POST",
      "/core/v1/modules/library/read",
      { contract_version: MODULE_CONTRACT_VERSIONS.library, read },
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async libraryApply(
    input: LibraryApplyInput,
    options: CoreRequestOptions = {},
  ): Promise<LibraryApplyResult> {
    const response = await this.#transport.requestJson<LibraryApplyResponse>(
      "POST",
      "/core/v1/modules/library/apply",
      {
        contract_version: MODULE_CONTRACT_VERSIONS.library,
        operation_id: input.operationId,
        store_epoch: this.handshake.store_epoch,
        intent: input.intent,
      },
      {
        ...this.#moduleHeaders(),
        ...this.#historyOwnerHeaders(options.editorHistoryOwnerId),
        ...(options.agentAttribution
          ? { "x-nodex-agent-attribution": options.agentAttribution }
          : {}),
      },
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async prepareFileBlob(
    input: {
      readonly operationId: string;
      readonly idempotencySlot?: string;
      readonly bytes: Uint8Array;
    },
    options: CoreRequestOptions = {},
  ): Promise<PreparedBlobReceipt> {
    if (input.bytes.byteLength > CORE_TRANSPORT_BUDGETS.file_blob_bytes) {
      throw new Error("File upload exceeds its byte limit");
    }
    return this.#prepareBlob("/core/v1/files/blobs/prepare", input, options);
  }

  async prepareBlob(
    input: {
      readonly operationId: string;
      readonly idempotencySlot?: string;
      readonly bytes: Uint8Array;
    },
    options: CoreRequestOptions = {},
  ): Promise<PreparedBlobReceipt> {
    if (input.bytes.byteLength > CORE_TRANSPORT_BUDGETS.managed_blob_bytes) {
      throw new Error("Blob publication exceeds its byte limit");
    }
    return this.#prepareBlob("/core/v1/blobs/prepare", input, options);
  }

  async #prepareBlob(
    endpoint: string,
    input: {
      readonly operationId: string;
      readonly idempotencySlot?: string;
      readonly bytes: Uint8Array;
    },
    options: CoreRequestOptions,
  ): Promise<PreparedBlobReceipt> {
    const query = new URLSearchParams({
      operation_id: input.operationId,
      store_epoch: this.handshake.store_epoch,
    });
    if (input.idempotencySlot) query.set("idempotency_slot", input.idempotencySlot);
    const response = await this.#transport.requestBoundedBytes(
      "POST",
      `${endpoint}?${query.toString()}`,
      input.bytes,
      this.#moduleHeaders(),
      CORE_TRANSPORT_BUDGETS.ordinary_json_response_bytes,
      this.#requestOptions(options),
    );
    if (response.contentType !== "application/json") {
      throw new Error("Core prepared Blob response has an invalid Content-Type");
    }
    return decodeBoundedJson<PreparedBlobReceipt>(
      response.bytes,
      CORE_TRANSPORT_BUDGETS.ordinary_json_response_bytes,
      "Core prepared Blob response",
    );
  }

  async readThreadAssetBlob(
    input: { readonly threadId: string; readonly contentHash: string },
    options: CoreRequestOptions = {},
  ): Promise<ManagedBlobBytes> {
    const response = await this.#transport.requestBoundedBytes(
      "GET",
      `/core/v1/threads/${encodeURIComponent(input.threadId)}/blobs/${encodeURIComponent(input.contentHash)}`,
      undefined,
      this.#moduleHeaders(),
      CORE_TRANSPORT_BUDGETS.managed_blob_bytes,
      this.#requestOptions(options),
    );
    if (!response.contentType || !response.etag) {
      throw new Error("Core Thread Blob response omitted its content evidence");
    }
    return {
      bytes: response.bytes,
      mimeType: response.contentType,
      etag: response.etag.replace(/^"|"$/gu, ""),
    };
  }

  async readFileBlob(
    input: ReadFileBytesInput,
    options: CoreRequestOptions = {},
  ): Promise<ManagedBlobBytes> {
    const checked = readFileBytesSchema.parse(input);
    const query = new URLSearchParams(checked.source);
    if (checked.version !== undefined) query.set("version", String(checked.version));
    const response = await this.#transport.requestBoundedBytes(
      "GET",
      `/core/v1/files/blobs/${encodeURIComponent(checked.fileId)}?${query.toString()}`,
      undefined,
      this.#moduleHeaders(),
      CORE_TRANSPORT_BUDGETS.file_blob_bytes,
      this.#requestOptions(options),
    );
    if (!response.contentType || !response.etag)
      throw new Error("Core File response omitted its content evidence");
    return {
      bytes: response.bytes,
      mimeType: response.contentType,
      etag: response.etag.replace(/^"|"$/gu, ""),
    };
  }

  async queryRead(read: QueryRead, options: CoreRequestOptions = {}): Promise<QueryReadSnapshot> {
    const response = await this.#transport.requestJson<QueryReadResponse>(
      "POST",
      "/core/v1/modules/query/read",
      { contract_version: MODULE_CONTRACT_VERSIONS.query, read },
      this.#databaseHeaders(),
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async databaseRead(
    read: DatabaseRead,
    options: CoreRequestOptions = {},
  ): Promise<DatabaseReadSnapshot> {
    const response = await this.#transport.requestJson<DatabaseReadResponse>(
      "POST",
      "/core/v1/modules/database/read",
      { contract_version: MODULE_CONTRACT_VERSIONS.database, read },
      this.#databaseHeaders(),
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async databaseApply(
    input: DatabaseApplyInput,
    options: CoreRequestOptions = {},
  ): Promise<DatabaseApplyResult> {
    const response = await this.#transport.requestJson<DatabaseApplyResponse>(
      "POST",
      "/core/v1/modules/database/apply",
      {
        contract_version: MODULE_CONTRACT_VERSIONS.database,
        operation_id: input.operationId,
        store_epoch: this.handshake.store_epoch,
        intent: input.intent,
      },
      this.#databaseHeaders(),
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async workspaceRead(
    read: ProjectWorkspaceRead,
    options: CoreRequestOptions = {},
  ): Promise<ProjectWorkspaceReadSnapshot> {
    const response = await this.#transport.requestJson<ProjectWorkspaceReadResponse>(
      "POST",
      "/core/v1/modules/workspace/read",
      { contract_version: MODULE_CONTRACT_VERSIONS.projectWorkspace, read },
      {
        ...this.#moduleHeaders(),
        ...(options.hostInvocation ? { "x-nodex-host-invocation": options.hostInvocation } : {}),
      },
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async workspaceApply(
    input: ProjectWorkspaceApplyInput,
    options: CoreRequestOptions = {},
  ): Promise<ProjectWorkspaceApplyResult> {
    const response = await this.#transport.requestJson<ProjectWorkspaceApplyResponse>(
      "POST",
      "/core/v1/modules/workspace/apply",
      {
        contract_version: MODULE_CONTRACT_VERSIONS.projectWorkspace,
        operation_id: input.operationId,
        store_epoch: this.handshake.store_epoch,
        intent: input.intent,
      },
      {
        ...this.#moduleHeaders(),
        ...(options.hostInvocation ? { "x-nodex-host-invocation": options.hostInvocation } : {}),
      },
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async automationRead(
    read: AutomationRead,
    options: CoreRequestOptions = {},
  ): Promise<AutomationReadSnapshot> {
    const response = await this.#transport.requestJson<AutomationReadResponse>(
      "POST",
      "/core/v1/modules/automation/read",
      { contract_version: MODULE_CONTRACT_VERSIONS.automation, read },
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async automationApply(
    input: AutomationApplyInput,
    options: CoreRequestOptions = {},
  ): Promise<AutomationApplyResult> {
    const response = await this.#transport.requestJson<AutomationApplyResponse>(
      "POST",
      "/core/v1/modules/automation/apply",
      {
        contract_version: MODULE_CONTRACT_VERSIONS.automation,
        operation_id: input.operationId,
        store_epoch: this.handshake.store_epoch,
        intent: input.intent,
      },
      this.#moduleHeaders(),
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async administrationRead(
    read: StoreAdministrationRead,
  ): Promise<StoreAdministrationReadSnapshot> {
    const response = await this.#transport.requestJson<StoreAdministrationReadResponse>(
      "POST",
      "/core/v1/modules/administration/read",
      { contract_version: MODULE_CONTRACT_VERSIONS.storeAdministration, read },
      this.#moduleHeaders(),
      this.#requestOptions(),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async administrationApply(
    input: StoreAdministrationApplyInput,
  ): Promise<StoreAdministrationApplyResult> {
    const response = await this.#transport.requestJson<StoreAdministrationApplyResponse>(
      "POST",
      "/core/v1/modules/administration/apply",
      {
        contract_version: MODULE_CONTRACT_VERSIONS.storeAdministration,
        operation_id: input.operationId,
        store_epoch: this.handshake.store_epoch,
        intent: input.intent,
      },
      this.#moduleHeaders(),
      // Coalescence is a short receipt write that must remain admissible while
      // the long-running snapshot owns the maintenance execution lane.
      { class: input.intent.kind === "coalesce_backup" ? "background" : "maintenance" },
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async documentRead(
    clientSessionId: string,
    read: OwnedDocumentRead,
    options: CoreRequestOptions = {},
  ): Promise<OwnedDocumentReadSnapshot> {
    if (isBinaryDocumentRead(read)) {
      const frame = await this.#transport.requestDocumentFrame<OwnedDocumentReadResponse>(
        "/core/v1/modules/document/read",
        encodeDocumentModuleRead({
          contract_version: MODULE_CONTRACT_VERSIONS.ownedDocument,
          read,
        }),
        this.#documentHeaders(clientSessionId, read.document_id),
        CORE_TRANSPORT_BUDGETS.document_response_bytes,
        this.#requestOptions(options),
      );
      const response =
        frame.kind === "binary" ? decodeDocumentModuleRead(frame.bytes) : frame.value;
      if (response.status === "error") throw new CoreModuleResponseError(response.payload);
      if (frame.kind !== "binary") throw new Error("Core returned JSON for a Document byte read");
      return response.payload;
    }
    const response = await this.#transport.requestJson<OwnedDocumentReadResponse>(
      "POST",
      "/core/v1/modules/document/read",
      { contract_version: MODULE_CONTRACT_VERSIONS.ownedDocument, read },
      this.#documentHeaders(clientSessionId),
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async documentCaptureRecovery(
    input: import("./types").RecoveryCaptureInput,
    options: CoreRequestOptions = {},
  ): Promise<OwnedDocumentApplyResult> {
    const { bundle } = input;
    if (bundle.bytes.byteLength > CORE_TRANSPORT_BUDGETS.recovery_bundle_bytes) {
      throw new CoreHttpError(413, "request body exceeds its bound", {
        reason: "request_too_large",
        effect: "not_applied",
        actual: bundle.bytes.byteLength,
        limit: CORE_TRANSPORT_BUDGETS.recovery_bundle_bytes,
      });
    }
    const result = await this.#transport.requestBoundedBytes(
      "POST",
      "/core/v1/modules/document/recovery/capture",
      bundle.bytes,
      {
        ...this.#documentHeaders(input.clientSessionId),
        "content-type": "application/vnd.nodex.recovery-bundle.v1+octet-stream",
        "x-nodex-contract-version": String(MODULE_CONTRACT_VERSIONS.ownedDocument),
        "x-nodex-operation-id": input.operationId,
        "x-nodex-store-epoch": this.handshake.store_epoch,
        "x-nodex-payload-hash": bundle.payloadHash,
      },
      CORE_TRANSPORT_BUDGETS.ordinary_json_response_bytes,
      this.#requestOptions(options),
    );
    const response = decodeBoundedJson<OwnedDocumentApplyResponse>(
      result.bytes,
      CORE_TRANSPORT_BUDGETS.ordinary_json_response_bytes,
      "Core recovery capture response",
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async documentExportRecovery(
    draftId: string,
    options: CoreRequestOptions = {},
  ): Promise<Uint8Array> {
    const result = await this.#transport.requestBoundedBytes(
      "POST",
      "/core/v1/modules/document/recovery/export",
      new TextEncoder().encode(JSON.stringify({ draft_id: draftId })),
      { ...this.#documentHeaders("document-recovery"), "content-type": "application/json" },
      CORE_TRANSPORT_BUDGETS.recovery_export_bytes,
      this.#requestOptions(options),
    );
    if (
      result.contentType?.split(";", 1)[0] ===
      "application/vnd.nodex.recovery-export.v1+octet-stream"
    )
      return result.bytes;
    const response = decodeBoundedJson<OwnedDocumentReadResponse>(
      result.bytes,
      CORE_TRANSPORT_BUDGETS.ordinary_json_response_bytes,
      "Core recovery export response",
    );
    if (response.status === "error") throw new CoreModuleResponseError(response.payload);
    throw new Error("Unexpected recovery export response");
  }

  async documentApply(
    input: OwnedDocumentApplyInput,
    options: CoreRequestOptions = {},
  ): Promise<OwnedDocumentApplyResult> {
    if (input.intent.kind === "capture_recovery") {
      const bundle = await encodeRecoveryBundle(
        input.intent.capture,
        input.intent.capture.draft_id,
      );
      return this.documentCaptureRecovery(
        { operationId: input.operationId, clientSessionId: input.clientSessionId, bundle },
        options,
      );
    }
    if (isBinaryDocumentIntent(input.intent)) {
      const frame = await this.#transport.requestDocumentFrame<OwnedDocumentApplyResponse>(
        "/core/v1/modules/document/apply",
        encodeDocumentModuleApply({
          contract_version: MODULE_CONTRACT_VERSIONS.ownedDocument,
          operation_id: input.operationId,
          store_epoch: this.handshake.store_epoch,
          intent: input.intent,
        }),
        this.#documentHeaders(input.clientSessionId, input.intent.document_id),
        CORE_TRANSPORT_BUDGETS.document_response_bytes,
        this.#requestOptions(options),
      );
      const response =
        frame.kind === "binary" ? decodeDocumentModuleApply(frame.bytes) : frame.value;
      if (response.status === "error") throw new CoreModuleResponseError(response.payload);
      if (frame.kind !== "binary")
        throw new Error("Core returned JSON for a Document byte command");
      return response.payload;
    }
    const response = await this.#transport.requestJson<OwnedDocumentApplyResponse>(
      "POST",
      "/core/v1/modules/document/apply",
      {
        contract_version: MODULE_CONTRACT_VERSIONS.ownedDocument,
        operation_id: input.operationId,
        store_epoch: this.handshake.store_epoch,
        intent: input.intent,
      },
      this.#documentHeaders(input.clientSessionId),
      this.#requestOptions(options),
    );
    if (response.status === "ok") return response.payload;
    throw new CoreModuleResponseError(response.payload);
  }

  async documentSync(
    input: DocumentSyncRequest,
    options?: CoreRequestOptions,
  ): Promise<DocumentSyncResponse> {
    const response = await this.#transport.requestDocumentFrame<OwnedDocumentReadResponse>(
      "/core/v1/modules/document/read",
      encodeDocumentSyncHttpRequest(input),
      this.#documentHeaders(input.clientSessionId, input.documentId),
      DOCUMENT_FRAME_OVERHEAD_BYTES + MAX_PAGE_DOCUMENT_STATE_BYTES,
      this.#requestOptions(options),
    );
    if (response.kind === "binary") {
      return decodeDocumentSyncHttpResponse(response.bytes);
    }
    if (response.value.status === "error") {
      throw new CoreModuleResponseError(response.value.payload);
    }
    throw new Error("Core returned JSON for a successful binary Document sync");
  }

  async documentCanvasSync(
    input: CanvasSceneSyncRequest,
    options?: CoreRequestOptions,
  ): Promise<CanvasSceneSyncResponse> {
    const response = await this.#transport.requestDocumentFrame<OwnedDocumentReadResponse>(
      "/core/v1/modules/document/read",
      encodeCanvasSceneSyncHttpRequest(input),
      this.#documentHeaders(input.clientSessionId, input.documentId),
      DOCUMENT_FRAME_OVERHEAD_BYTES + MAX_CANVAS_SCENE_SNAPSHOT_BYTES,
      this.#requestOptions(options),
    );
    if (response.kind === "binary") {
      return decodeCanvasSceneSyncHttpResponse(response.bytes);
    }
    if (response.value.status === "error") {
      throw new CoreModuleResponseError(response.value.payload);
    }
    throw new Error("Core returned JSON for a successful binary Canvas sync");
  }

  async documentApplyUpdate(
    input: DocumentSyncApplyRequest,
    options?: CoreRequestOptions,
  ): Promise<DocumentSyncApplyAck> {
    const response = await this.#transport.requestDocumentFrame<OwnedDocumentApplyResponse>(
      "/core/v1/modules/document/apply",
      encodeDocumentApplyHttpRequest(input),
      this.#documentHeaders(input.clientSessionId, input.documentId),
      DOCUMENT_FRAME_OVERHEAD_BYTES + MAX_PAGE_DOCUMENT_STATE_BYTES,
      this.#requestOptions(options),
    );
    if (response.kind === "binary") {
      return decodeDocumentApplyHttpAck(response.bytes);
    }
    if (response.value.status === "error") {
      throw new CoreModuleResponseError(response.value.payload);
    }
    throw new Error("Core returned JSON for a successful binary Document update");
  }

  async documentPublishAwareness(
    input: DocumentAwarenessPublishRequest,
    options?: CoreRequestOptions,
  ): Promise<DocumentAwarenessPublishAck> {
    const response = await this.#transport.requestDocumentFrame<
      DocumentAwarenessPublishAck | OwnedDocumentApplyResponse
    >(
      "/core/v1/modules/document/apply",
      encodeDocumentAwarenessHttpRequest(input),
      this.#documentHeaders(input.clientSessionId, input.documentId),
      DOCUMENT_FRAME_OVERHEAD_BYTES + MAX_DOCUMENT_AWARENESS_UPDATE_BYTES,
      this.#requestOptions(options),
    );
    if (response.kind === "binary") {
      throw new Error("Core returned a binary Awareness acknowledgement");
    }
    if ("status" in response.value) {
      if (response.value.status === "error") {
        throw new CoreModuleResponseError(response.value.payload);
      }
      throw new Error("Core returned an invalid Awareness response");
    }
    if (response.value.accepted) return response.value;
    throw new Error("Core rejected an invalid Awareness acknowledgement");
  }

  openDocumentEventStream(
    input: {
      readonly documentId: string;
      readonly clientSessionId: string;
      readonly signal?: AbortSignal;
    },
    onEvent: (event: CoreEventEnvelope) => void,
    onRepair: (repair: DocumentLiveRepair) => void,
    onRealtimeEvent: (event: DocumentSyncRealtimeEvent) => void,
  ): Promise<CoreDocumentEventSubscription> {
    return this.#transport
      .openDocumentLiveStream(
        {
          ...this.#documentHeaders(input.clientSessionId),
          "x-nodex-document-id": input.documentId,
        },
        onEvent,
        onRepair,
        onRealtimeEvent,
        input.signal,
      )
      .then((subscription) => {
        if (subscription.barrier.document_id !== input.documentId) {
          subscription.close();
          throw new CoreEventCompatibilityError(
            "Core Document live barrier does not match the requested Document",
          );
        }
        return subscription;
      });
  }

  openEventStream(
    after: number,
    onEvent: (event: CoreEventEnvelope) => void,
    onCheckpoint: (checkpoint: CoreStreamCheckpoint) => void,
    onResyncRequired?: (event: CoreEventReplayRequired) => void,
    signal?: AbortSignal,
    options?: CoreEventStreamOpenOptions,
  ): Promise<CoreEventSubscription> {
    return this.#transport.openEventStream(
      after,
      onEvent,
      this.#moduleHeaders(),
      undefined,
      onResyncRequired,
      onCheckpoint,
      signal,
      undefined,
      undefined,
      options?.openingDeadlineMs,
    );
  }

  openProjectionEventStream(
    scopes: readonly ProjectionScope[],
    onEvent: (event: CoreEventEnvelope) => void,
    onRepair: (repair: ProjectionLiveRepair) => void,
    signal?: AbortSignal,
  ): Promise<CoreProjectionEventSubscription> {
    return this.#transport.openProjectionLiveStream(
      scopes,
      this.#moduleHeaders(),
      onEvent,
      onRepair,
      signal,
    );
  }

  shutdown(): Promise<ShutdownResponse> {
    return this.#transport.requestJson(
      "POST",
      "/core/v1/admin/shutdown",
      { kind: "shutdown" },
      this.#moduleHeaders(),
      this.#requestOptions(),
    );
  }

  #requestOptions(options?: CoreRequestOptions): CoreRequestOptions | undefined {
    if (options?.class !== undefined || this.#requestClass === undefined) return options;
    return { ...options, class: this.#requestClass };
  }

  #documentHeaders(clientSessionId: string, documentId?: string): Readonly<Record<string, string>> {
    if (!clientSessionId || clientSessionId.length > 512) {
      throw new Error("Owned Document client session identity is invalid");
    }
    return {
      ...this.#moduleHeaders(),
      ...(!this.#projectId ? { "x-nodex-document-scope": "library" } : {}),
      "x-nodex-client-session-id": clientSessionId,
      ...(documentId ? { "x-nodex-document-id": documentId } : {}),
    };
  }

  #historyOwnerHeaders(ownerId: string | undefined): Readonly<Record<string, string>> {
    if (ownerId === undefined) return {};
    if (!ownerId || ownerId !== ownerId.trim() || ownerId.length > 512) {
      throw new Error("Editor history lifetime identity is invalid");
    }
    return { "x-nodex-editor-history-owner": ownerId };
  }

  #databaseHeaders(): Readonly<Record<string, string>> {
    return {
      ...this.#moduleHeaders(),
      ...(!this.#projectId ? { "x-nodex-database-scope": "library" } : {}),
    };
  }

  #moduleHeaders(requireProject = false): Readonly<Record<string, string>> {
    if (requireProject && !this.#projectId) {
      throw new Error("CoreClient requires a Project binding for this Module access");
    }
    return {
      ...(this.#invocation ? { "x-nodex-host-invocation": this.#invocation } : {}),
      "x-nodex-connection-id": this.#connectionId,
      "x-nodex-connection-binding": this.handshake.connection_binding,
      ...(this.#projectId ? { "x-nodex-project-id": this.#projectId } : {}),
    };
  }
}

const assertHandshake = (
  descriptor: components["schemas"]["RuntimeDescriptor"],
  handshake: CoreHandshakeResponse,
): void => {
  if (
    handshake.selected_transport_version < CORE_CLIENT_REQUIREMENTS.transport.min ||
    handshake.selected_transport_version > CORE_CLIENT_REQUIREMENTS.transport.max
  ) {
    throw new Error("Core selected an unsupported transport version");
  }
  if (
    handshake.selected_event_version !== CORE_CLIENT_REQUIREMENTS.event_version ||
    handshake.selected_module_versions.length !== CORE_CLIENT_REQUIREMENTS.modules.length ||
    handshake.selected_module_versions.some((selected, index) => {
      const required = CORE_CLIENT_REQUIREMENTS.modules[index];
      return (
        required === undefined ||
        selected.module !== required.module ||
        selected.contract_version !== required.contract_version
      );
    })
  ) {
    throw new Error("Core selected unsupported event or Module contracts");
  }
  if (
    handshake.generation.pid !== descriptor.pid ||
    handshake.generation.start_nonce !== descriptor.start_nonce ||
    handshake.generation.profile_id !== descriptor.profile_id ||
    handshake.generation.manifest_digest !== descriptor.manifest_digest ||
    handshake.generation.artifact_sha256 !== descriptor.artifact.sha256 ||
    handshake.generation.store_epoch !== descriptor.store_epoch ||
    handshake.generation.readiness_generation !== descriptor.readiness_generation ||
    handshake.manifest_digest !== descriptor.manifest_digest ||
    handshake.artifact.sha256 !== descriptor.artifact.sha256 ||
    handshake.artifact.build_id !== descriptor.artifact.build_id ||
    handshake.actual_store_format.lineage !== descriptor.actual_store_format.lineage ||
    handshake.actual_store_format.version !== descriptor.actual_store_format.version ||
    handshake.actual_store_format.schema_fingerprint !==
      descriptor.actual_store_format.schema_fingerprint ||
    handshake.store_epoch !== descriptor.store_epoch ||
    handshake.schema_version !== descriptor.actual_store_format.version ||
    !handshake.library_id ||
    !handshake.connection_binding ||
    !Number.isSafeInteger(handshake.commit_head) ||
    handshake.commit_head < 0
  ) {
    throw new Error("Core handshake does not match the validated runtime descriptor");
  }
};
