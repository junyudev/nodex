import { z } from "zod";
import { MINI_RESTING_MODES } from "../../shared/mini";
import { rendererSpaceId } from "./renderer-space";
import type {
  AppUpdateStatus,
  CodexEvent,
  CodexHostMessage,
  DesktopNotificationActionInvocation,
} from "./types";
import type { RendererTransport } from "./renderer-transport";
import {
  COMMAND_KEYBINDINGS_CHANGED_CHANNEL,
  type CommandKeymapState,
} from "../../shared/command-keybindings";
import type {
  PersistedAtomEvent,
  ProjectSessionsChangeEvent,
  ProjectsChangeEvent,
} from "../../shared/ipc-api";
import type { DatabaseChangeEvent } from "../../shared/database-events";
import type { ProjectionScope, ProjectionStreamMessage } from "../../shared/projection-stream";
import type { ContentRoutingIdentity } from "../../shared/content-routing-context";
import {
  RECIPIENT_DELIVERY_VERSION,
  deliveryAddressKey,
  projectionScopeDeliveryAddress,
  type RecipientAdmissionResult,
  type RecipientDeliveryEnvelope,
} from "../../shared/recipient-delivery";
import {
  createElectronDocumentSyncAdapter,
  createElectronLibraryDocumentSyncAdapter,
} from "./electron-document-sync-adapter";
import { createElectronCanvasSceneSyncAdapter } from "./electron-canvas-scene-sync-adapter";
import type { ProjectAccessedDocumentDescriptor } from "../../shared/block-documents/contracts";
import type {
  DocumentMutationRequest,
  DocumentOperationCommandResult,
} from "../../shared/block-documents/document-operations";
import type { AdditionalDocumentCommandResult } from "../../shared/additional-document-commands";
import type { PublicAdditionalDocumentCommandRequest } from "../../shared/additional-document-command-transport";
import type {
  BlockTransferCommandResult,
  BlockTransferUndoCommandResult,
} from "../../shared/block-transfer";
import type {
  PublicBlockTransferIntent,
  PublicBlockTransferUndoIntent,
} from "../../shared/block-transfer-transport";
import type {
  DocumentVersionDetail,
  DocumentVersionSummary,
  GetDocumentVersion,
  ListDocumentVersions,
  PrepareDocumentVersionRestore,
} from "../../shared/block-documents/document-history";
import type { DocumentHistoryCommandResult } from "../../shared/block-documents/document-history-transport";
import type {
  PageLifecycleMutationCommandResultV2,
  PageLifecycleMutationRequestV2,
} from "../../shared/page-lifecycle-v2";
import type { PageLifecyclePreflightResultV2 } from "../../shared/page-lifecycle-v2-runtime";
import type { ListPageHistoryRequest } from "../../shared/page-history";
import type { PageHistoryCommandResult } from "../../shared/page-history-transport";
import { rendererLocalCommitIngress } from "./local-commit-ingress";

const miniSettingsSnapshotSchema = z.object({
  settings: z.object({ shown: z.boolean(), resting: z.enum(MINI_RESTING_MODES) }),
  revision: z.number().int().nonnegative(),
});

const readbackEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      spaceId: z.string().min(1),
      type: z.literal("show"),
      readback: z
        .object({
          id: z.string().min(1),
          sessionId: z.string().min(1),
          threadId: z.string().min(1),
          runId: z.string().min(1),
          itemId: z.string().min(1),
          text: z.string(),
          title: z.string(),
          createdAt: z.number().finite().nonnegative(),
          navigation: z
            .object({
              hostId: z.string().trim().min(1),
              conversationId: z.string().min(1),
              navigationPath: z.string().min(1),
              activateTabId: z.string().nullable(),
            })
            .strict(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      spaceId: z.string().min(1),
      type: z.literal("withdraw"),
      id: z.string().min(1),
      reason: z.enum(["seen", "ended", "disabled", "removed"]),
    })
    .strict(),
]);

export type ElectronRendererBridge = NonNullable<Window["api"]>;

const recipientIngressBridges = new WeakSet<object>();
const audienceSubscriptions = new WeakMap<
  object,
  Map<
    string,
    { count: number; readonly address: ReturnType<typeof projectionScopeDeliveryAddress> }
  >
>();

const sameRecipientIdentity = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

const acquireAudience = (bridge: ElectronRendererBridge, scope: ProjectionScope): (() => void) => {
  const address = projectionScopeDeliveryAddress(scope);
  const key = deliveryAddressKey(address);
  const subscriptions = audienceSubscriptions.get(bridge) ?? new Map();
  audienceSubscriptions.set(bridge, subscriptions);
  const existing = subscriptions.get(key);
  if (existing) {
    existing.count += 1;
  } else {
    subscriptions.set(key, { count: 1, address });
    void bridge.invoke("local-commit-audience:subscribe", address);
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const current = subscriptions.get(key);
    if (!current) return;
    current.count -= 1;
    if (current.count > 0) return;
    subscriptions.delete(key);
    void bridge.invoke("local-commit-audience:unsubscribe", current.address);
  };
};

/** Atom observers have no coverage cursor, so every subscription floor requires a read. */
export const subscribeElectronRendererLocalCommitAtoms = (
  bridge: ElectronRendererBridge,
  scope: ProjectionScope,
  onAtom: Parameters<typeof rendererLocalCommitIngress.subscribeAtoms>[0],
  onReset: () => void,
): (() => void) => {
  initializeElectronRendererLocalCommitIngress(bridge);
  const address = projectionScopeDeliveryAddress(scope);
  const releaseAtoms = rendererLocalCommitIngress.subscribeAtoms((packet, atom) => {
    if (sameRecipientIdentity(packet.delivery_address, address)) onAtom(packet, atom);
  });
  const releaseReset = rendererLocalCommitIngress.subscribeProjection(scope, (message) => {
    if (message.kind === "reset" || message.kind === "checkpoint") onReset();
  });
  const releaseAudience = acquireAudience(bridge, scope);
  return () => {
    releaseAtoms();
    releaseReset();
    releaseAudience();
  };
};

export const initializeElectronRendererLocalCommitIngress = (
  bridge: ElectronRendererBridge,
): void => {
  if (recipientIngressBridges.has(bridge)) return;
  recipientIngressBridges.add(bridge);
  bridge.on("recipient-delivery:message", (...args: unknown[]) => {
    const envelope = args[0] as RecipientDeliveryEnvelope | undefined;
    void (async () => {
      let result: RecipientAdmissionResult | null = null;
      try {
        if (
          !envelope ||
          envelope.version !== RECIPIENT_DELIVERY_VERSION ||
          !/^[a-f0-9]{64}$/u.test(envelope.deliveryId) ||
          !/^[a-f0-9]{64}$/u.test(envelope.recipientLeaseId)
        ) {
          throw new TypeError("Recipient delivery envelope is invalid");
        }
        if (envelope.payload.kind === "packet") {
          const packet = envelope.payload.packet;
          if (!sameRecipientIdentity(packet.delivery_address, envelope.deliveryAddress))
            throw new TypeError("Recipient packet identity is invalid");
          await rendererLocalCommitIngress.admitPacket(packet);
        } else if (envelope.payload.kind === "checkpoint") {
          rendererLocalCommitIngress.admitAddressCheckpoint(envelope, envelope.payload.stream);
        } else if (envelope.payload.kind === "reset") {
          const reset = envelope.payload.reset;
          if (
            reset.reset_id !== envelope.deliveryId ||
            reset.recipient_lease_id !== envelope.recipientLeaseId ||
            !sameRecipientIdentity(reset.delivery_address, envelope.deliveryAddress)
          )
            throw new TypeError("Recipient reset identity is invalid");
          rendererLocalCommitIngress.admitAddressReset(reset);
        } else {
          throw new TypeError("Recipient delivery payload is invalid");
        }
        result = {
          version: RECIPIENT_DELIVERY_VERSION,
          deliveryId: envelope.deliveryId,
          outcome: "ack",
        };
      } catch {
        if (envelope && /^[a-f0-9]{64}$/u.test(envelope.deliveryId)) {
          result = {
            version: RECIPIENT_DELIVERY_VERSION,
            deliveryId: envelope.deliveryId,
            outcome: "nack",
            reason: "invalid_message",
          };
        }
      }
      if (!result) return;
      await bridge.invoke("recipient-delivery:admit", result);
    })().catch(() => undefined);
  });
};

export function createElectronRendererTransport(bridge: ElectronRendererBridge): RendererTransport {
  return {
    subscribeSpaceConnections: (callback) =>
      bridge.on("spaces:changed", (...args) =>
        callback(
          args[0] as readonly import("../../shared/space-connection").SpaceConnectionSummary[],
        ),
      ),
    sendGitWorkerMessage(
      message: import("../../shared/git-worker-protocol").GitWorkerMessageFromView,
    ) {
      const send = bridge.sendGitWorkerMessage;
      if (!send) return Promise.reject(new Error("Git worker bridge is unavailable"));
      return send(message);
    },
    subscribeGitWorkerMessages(
      callback: (
        message: import("../../shared/git-worker-protocol").GitWorkerMessageForView,
      ) => void,
    ) {
      return bridge.onGitWorkerMessage?.(callback) ?? (() => {});
    },
    readPageLifecyclePreflight(projectId: string | null, pageId: string) {
      return bridge.invoke(
        "pages:lifecycle:preflight",
        projectId,
        pageId,
      ) as Promise<PageLifecyclePreflightResultV2>;
    },
    mutatePageLifecycle(projectId: string | null, request: PageLifecycleMutationRequestV2) {
      return bridge.invoke(
        "pages:lifecycle:apply",
        projectId,
        request,
      ) as Promise<PageLifecycleMutationCommandResultV2>;
    },
    listPageHistory(request: ListPageHistoryRequest) {
      return bridge.invoke("pages:history:list", request) as Promise<PageHistoryCommandResult>;
    },
    getOwnedDocumentDescriptor(projectId: string, ownerBlockId: string) {
      return bridge.invoke(
        "block-document:owned:get",
        projectId,
        ownerBlockId,
      ) as Promise<ProjectAccessedDocumentDescriptor>;
    },
    createDocumentSyncAdapter(projectId: string) {
      return createElectronDocumentSyncAdapter(bridge, projectId);
    },
    createLibraryDocumentSyncAdapter() {
      return createElectronLibraryDocumentSyncAdapter(bridge);
    },
    createCanvasSceneSyncAdapter(identity: ContentRoutingIdentity) {
      return createElectronCanvasSceneSyncAdapter(bridge, identity);
    },
    mutateDocument(projectId: string, documentId: string, request: DocumentMutationRequest) {
      return bridge.invoke(
        "block-documents:mutate",
        projectId,
        documentId,
        request,
      ) as Promise<DocumentOperationCommandResult>;
    },
    applyAdditionalDocumentCommand(
      projectId: string,
      request: PublicAdditionalDocumentCommandRequest,
    ) {
      return bridge.invoke(
        "block-documents:command",
        projectId,
        request,
      ) as Promise<AdditionalDocumentCommandResult>;
    },
    transferBlocks(projectId: string | null, intent: PublicBlockTransferIntent) {
      return bridge.invoke(
        "blocks:transfer",
        projectId,
        intent,
      ) as Promise<BlockTransferCommandResult>;
    },
    undoBlockTransfer(projectId: string | null, intent: PublicBlockTransferUndoIntent) {
      return bridge.invoke(
        "blocks:transfer:undo",
        projectId,
        intent,
      ) as Promise<BlockTransferUndoCommandResult>;
    },
    listDocumentVersions(request: ListDocumentVersions) {
      return bridge.invoke("block-documents:history:list", request) as Promise<
        DocumentHistoryCommandResult<readonly DocumentVersionSummary[]>
      >;
    },
    getDocumentVersion(request: GetDocumentVersion) {
      return bridge.invoke("block-documents:history:get", request) as Promise<
        DocumentHistoryCommandResult<DocumentVersionDetail>
      >;
    },
    restoreDocumentVersion(
      projectId: string | null,
      documentId: string,
      request: PrepareDocumentVersionRestore,
    ) {
      return bridge.invoke(
        "block-documents:history:restore",
        projectId,
        documentId,
        request,
      ) as Promise<DocumentOperationCommandResult>;
    },
    subscribeProjectionStream(
      scope: ProjectionScope,
      callback: (message: ProjectionStreamMessage) => void,
    ) {
      let active = true;
      const removeLocalListener = rendererLocalCommitIngress.subscribeProjection(scope, callback);
      const releaseAudience = acquireAudience(bridge, scope);
      return () => {
        if (!active) return;
        active = false;
        removeLocalListener();
        releaseAudience();
      };
    },
    subscribeDatabaseChanges(projectId: string, callback: (event: DatabaseChangeEvent) => void) {
      return bridge.on("database-changed", (...args: unknown[]) => {
        const payload = args[0] as DatabaseChangeEvent | undefined;
        if (!payload || payload.projectId !== projectId) return;
        callback(payload);
      });
    },
    subscribeLibraryChanges(
      callback: (
        event: import("../../shared/library-events").LibraryNavigationChangedEvent,
      ) => void,
    ) {
      return bridge.on("library-navigation-changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/library-events").LibraryNavigationChangedEvent
          | undefined;
        if (!payload) return;
        callback(payload);
      });
    },
    subscribePageTextRewriteEvents(callback) {
      return bridge.on("page-text-rewrite:event", (event) => {
        callback(event as import("../../shared/page-text-rewrite").PageTextRewriteEvent);
      });
    },
    subscribeInboxChanges(callback) {
      return bridge.on("inbox-changed", (...args: unknown[]) => {
        const payload = args[0] as import("../../shared/inbox").InboxChangedEvent | undefined;
        if (!payload) return;
        callback(payload);
      });
    },
    subscribeExecutionHoldChanges(callback) {
      return bridge.on("execution-holds-changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/work-application").ExecutionHoldInvalidation
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeProjectSessionChanges(callback: (event: ProjectSessionsChangeEvent) => void) {
      return bridge.on("project-sessions-changed", (...args: unknown[]) => {
        const payload = args[0] as ProjectSessionsChangeEvent | undefined;
        if (!payload) return;
        callback(payload);
      });
    },
    subscribeProjectChanges(callback: (event: ProjectsChangeEvent) => void) {
      return bridge.on("projects-changed", (...args: unknown[]) => {
        const payload = args[0] as ProjectsChangeEvent | undefined;
        if (!payload) return;
        callback(payload);
      });
    },
    subscribeTerminalShellSettingsChanges(callback) {
      return bridge.on("terminal-shell-settings-changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/terminal-shell-settings").TerminalShellSettings
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeLinkOpeningSettingsChanges(callback) {
      return bridge.on("link-opening-settings-changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/link-opening-settings").LinkOpeningSettings
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeSnoozeOptionsChanges(callback) {
      return bridge.on("snooze-options-changed", () => callback());
    },
    subscribeLinkFaviconSettingsChanges(callback) {
      return bridge.on("link-favicon-settings-changed", (enabled: unknown) => {
        if (typeof enabled === "boolean") callback(enabled);
      });
    },
    subscribeMiniSettingsChanges(callback) {
      return bridge.on("mini-settings-changed", (value) => {
        const snapshot = miniSettingsSnapshotSchema.safeParse(value);
        if (snapshot.success) callback(snapshot.data);
      });
    },
    subscribeLinkOpenRequests(callback) {
      return bridge.on("link:open-requested", (...args: unknown[]) => {
        const payload = args[0] as import("../../shared/link-opening").LinkOpenRequest | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeBrowserTabOpenRequests(callback) {
      return bridge.on("browser-sidebar-open-new-tab", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/browser-sidebar").BrowserSidebarOpenNewTabRequest
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeModelPolicyChanges(callback) {
      return bridge.on("model-policy-changed", (...args: unknown[]) => {
        const payload = args[0] as import("../../shared/model-policy").ModelPolicy | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeUsageMeterSettingsChanges(callback) {
      return bridge.on("usage-meter-settings-changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/usage-meter-settings").UsageMeterSettings
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeComposerPredictionChanges(callback) {
      return bridge.on("composer-prediction-changed", (threadId: unknown) => {
        if (typeof threadId === "string") callback(threadId);
      });
    },
    subscribeComposerPredictionSettingsChanges(callback) {
      return bridge.on("composer-prediction-settings-changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/composer-prediction-settings").ComposerPredictionSettings
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeAgentRuntimeCatalogChanges(callback) {
      return bridge.on("agent-runtime:providers:changed", callback);
    },
    subscribeAgentSettingsChanges(callback) {
      return bridge.on("agent-settings-changed", callback);
    },
    subscribeProviderKeyUsageChanges(callback) {
      return bridge.on("provider-keys:usage-changed", (...args: unknown[]) => {
        const snapshot = args[0] as
          | import("../../shared/provider-key-usage").ProviderKeyUsageSnapshot
          | undefined;
        if (Array.isArray(snapshot?.connections)) callback(snapshot);
      });
    },
    subscribeProviderKeyChanges(callback) {
      return bridge.on("provider-keys:changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/provider-keys").ProviderKeySettings
          | undefined;
        if (Array.isArray(payload?.connections)) callback(payload);
      });
    },
    subscribeAntigravityRuntimeChanges(callback) {
      return bridge.on("antigravity-runtime:changed", (...args: unknown[]) => {
        const snapshot = args[0] as
          | import("../../shared/antigravity-runtime").AntigravityRuntimeSnapshot
          | undefined;
        if (typeof snapshot?.revision === "number") callback(snapshot);
      });
    },
    subscribeAppComponentsChanges(callback) {
      return bridge.on("app-components:changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/app-components").AppComponentsState
          | undefined;
        if (typeof payload?.revision === "number" && Array.isArray(payload.components))
          callback(payload);
      });
    },
    subscribeOpenCodeSetupChanges(callback) {
      return bridge.on("opencode-setup:changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/opencode-setup").OpenCodeSetupState
          | undefined;
        if (typeof payload?.revision === "number") callback(payload);
      });
    },
    subscribeAgentRuntimeSessionEvents(callback) {
      return bridge.on("agent-runtime:session-event", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/agent-runtime-api").AgentRuntimeSessionEvent
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeAgentsMapChanges(callback) {
      return bridge.on("agent-runtime:agents-map:changed", (revision) => {
        if (typeof revision === "number") callback(revision);
      });
    },
    subscribeAgentRuntimeActivityChanges(callback) {
      return bridge.on("agent-runtime:activity-changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/agent-runtime-api").AgentRuntimeSessionActivityChange
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeAgentRuntimeConnectionChanges(callback) {
      return bridge.on("agent-runtime:connection-changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/agent-runtime-api").AgentRuntimeConnectionState
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeAgentRuntimeOutgoingSettlements(callback) {
      return bridge.on("agent-runtime:outgoing:settled", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/agent-runtime-api").AgentRuntimeOutgoingSettlement
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeSubscriptionUsageChanges(callback) {
      return bridge.on("agent-runtime:subscription-usage-changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/agent-runtime-api").SubscriptionUsageSnapshot
          | undefined;
        if (payload) callback(payload);
      });
    },
    subscribeCodexHostMessages(callback: (message: CodexHostMessage) => void) {
      return bridge.on("codex:host-message", (...args: unknown[]) => {
        const payload = args[0] as CodexHostMessage | undefined;
        if (!payload) return;
        callback(payload);
      });
    },
    subscribeCodexEvents(callback: (event: CodexEvent) => void) {
      if (!bridge.on) return () => {};
      return bridge.on("codex:event", (...args: unknown[]) => {
        const payload = args[0] as CodexEvent | undefined;
        if (!payload || typeof payload.type !== "string") return;
        callback(payload);
      });
    },
    subscribeReadbackEvents(listener) {
      return bridge.on("readback:event", (...args: unknown[]) => {
        const parsed = readbackEventSchema.safeParse(args[0]);
        if (!parsed.success || parsed.data.spaceId !== rendererSpaceId()) return;
        const { spaceId: _spaceId, ...event } = parsed.data;
        listener(event);
      });
    },
    subscribeDesktopNotificationActions(
      callback: (message: DesktopNotificationActionInvocation) => void,
    ) {
      if (!bridge.on) return () => {};
      return bridge.on("desktop-notification:action", (...args: unknown[]) => {
        const payload = args[0] as Partial<DesktopNotificationActionInvocation> | undefined;
        if (!payload || typeof payload.notificationId !== "string") return;
        if (payload.actionType !== "open" && payload.actionType !== "reply") return;
        if (payload.actionId !== null && typeof payload.actionId !== "string") return;
        if (typeof payload.hostId !== "string" || payload.hostId.trim().length === 0) return;
        if (payload.conversationId !== null && typeof payload.conversationId !== "string") return;
        if (payload.navigationPath !== null && typeof payload.navigationPath !== "string") return;
        if (payload.activateTabId !== null && typeof payload.activateTabId !== "string") return;
        if (
          payload.requestId !== null &&
          typeof payload.requestId !== "string" &&
          typeof payload.requestId !== "number"
        )
          return;
        if (payload.reply !== undefined && typeof payload.reply !== "string") return;
        callback(payload as DesktopNotificationActionInvocation);
      });
    },
    subscribeWorkspaceTextSearchEvents(callback) {
      return bridge.on("workspace-text-search:event", (event) => {
        callback(event as import("../../shared/workspace-text-search").WorkspaceTextSearchEvent);
      });
    },
    subscribeFileSearchEvents(callback) {
      return bridge.on("file-search:event", (event) => {
        callback(event as import("../../shared/file-search").FileSearchEvent);
      });
    },
    subscribePluginAppEvents(callback) {
      return bridge.on("agent-plugins:app-event", (event) =>
        callback(event as import("../../shared/agent-plugins/ipc").PluginAppViewEvent),
      );
    },
    subscribeWorkspaceFileChanges(
      callback: (event: import("../../shared/types").WorkspaceFileChangedEvent) => void,
    ) {
      return bridge.on("workspace-file:changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/types").WorkspaceFileChangedEvent
          | undefined;
        if (
          !payload ||
          typeof payload.subscriptionId !== "string" ||
          typeof payload.path !== "string"
        ) {
          return;
        }
        callback(payload);
      });
    },
    subscribeAppUpdateStatus(callback: (status: AppUpdateStatus) => void) {
      return bridge.on("app:update-status", (...args: unknown[]) => {
        const payload = args[0] as AppUpdateStatus | undefined;
        if (!payload || typeof payload.status !== "string") return;
        callback(payload);
      });
    },
    subscribeCommandKeymapChanges(callback: (state: CommandKeymapState) => void) {
      return bridge.on(COMMAND_KEYBINDINGS_CHANGED_CHANNEL, (...args: unknown[]) => {
        const payload = args[0] as CommandKeymapState | undefined;
        if (!payload || payload.version !== 1 || !Array.isArray(payload.entries)) return;
        callback(payload);
      });
    },
    subscribeAutomationChanges(
      callback: (event: import("./types").AutomationChangedEvent) => void,
    ) {
      return bridge.on("automations:changed", (...args: unknown[]) => {
        const payload = args[0] as import("./types").AutomationChangedEvent | undefined;
        if (!payload || typeof payload.automationId !== "string") return;
        callback(payload);
      });
    },
    subscribeAutomationRunsUpdates(
      callback: (event: import("./types").AutomationRunsUpdatedEvent) => void,
    ) {
      return bridge.on("automations:runs:updated", (...args: unknown[]) => {
        const payload = args[0] as import("./types").AutomationRunsUpdatedEvent | undefined;
        if (!payload || typeof payload.reason !== "string") return;
        callback(payload);
      });
    },
    subscribeCodexHooksChanged(
      callback: (event: import("../../shared/codex-hooks").CodexHooksChangedEvent) => void,
    ) {
      return bridge.on("codex:hooks:changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/codex-hooks").CodexHooksChangedEvent
          | undefined;
        if (!payload || typeof payload.hostId !== "string") return;
        callback(payload);
      });
    },
    subscribeCodexThreadHandoffsChanged(callback) {
      return bridge.on("codex:thread-handoffs:changed", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/codex-thread-handoff").CodexThreadHandoffSnapshot
          | undefined;
        if (
          !payload ||
          !Number.isSafeInteger(payload.revision) ||
          !Array.isArray(payload.operations)
        )
          return;
        callback(payload);
      });
    },
    subscribeCodexPendingWorktreesChanged(
      callback: (
        event: import("../../shared/codex-pending-worktree").CodexPendingWorktreesChangedEvent,
      ) => void,
    ) {
      return bridge.on("codex:pending-worktrees:changed", (...args: unknown[]) => {
        const payload = args[0];
        if (!Array.isArray(payload)) return;
        callback(
          payload as import("../../shared/codex-pending-worktree").CodexPendingWorktreesChangedEvent,
        );
      });
    },
    subscribeCodexPendingWorktreeWarnings(
      callback: (
        event: import("../../shared/codex-pending-worktree").CodexPendingWorktreeWarningEvent,
      ) => void,
    ) {
      return bridge.on("codex:pending-worktree:warning", (...args: unknown[]) => {
        const payload = args[0] as
          | import("../../shared/codex-pending-worktree").CodexPendingWorktreeWarningEvent
          | undefined;
        if (!payload || payload.kind !== "heartbeat-automation-create-failed") return;
        callback(payload);
      });
    },
    subscribePersistedAtomUpdates(callback: (update: PersistedAtomEvent) => void) {
      return bridge.on("persisted-atom:updated", (...args: unknown[]) => {
        const payload = args[0] as PersistedAtomEvent | undefined;
        if (
          !payload ||
          typeof payload.key !== "string" ||
          typeof payload.mutationId !== "string" ||
          typeof payload.revision !== "number"
        )
          return;
        callback(payload);
      });
    },
    getWindowFocusState() {
      return bridge.invoke("electron-window:focus:get") as Promise<boolean>;
    },
    subscribeWindowFocusChanges(callback: (isFocused: boolean) => void) {
      return bridge.on("electron-window:focus-changed", (...args: unknown[]) => {
        const payload = args[0] as { isFocused?: boolean } | undefined;
        callback(payload?.isFocused === true);
      });
    },
    getUserInputAutoResolutionSnapshot() {
      return bridge.invoke("codex:user-input:auto-resolution:snapshot") as Promise<
        import("../../shared/codex-user-input-auto-resolution").CodexUserInputAutoResolutionEntry[]
      >;
    },
    recordUserInputAutoResolutionActivity(
      conversation: import("../../shared/codex-user-input-auto-resolution").CodexUserInputAutoResolutionConversation,
    ) {
      return bridge.invoke(
        "codex:user-input:auto-resolution:activity",
        conversation,
      ) as Promise<boolean>;
    },
    snoozeUserInputAutoResolution(
      target: import("../../shared/codex-user-input-auto-resolution").CodexUserInputAutoResolutionTarget,
    ) {
      return bridge.invoke("codex:user-input:auto-resolution:snooze", target) as Promise<boolean>;
    },
    subscribeUserInputAutoResolutionChanges(
      callback: (
        change: import("../../shared/codex-user-input-auto-resolution").CodexUserInputAutoResolutionChange,
      ) => void,
    ) {
      return bridge.on("codex:user-input:auto-resolution:changed", (...args: unknown[]) => {
        const change = args[0] as
          | import("../../shared/codex-user-input-auto-resolution").CodexUserInputAutoResolutionChange
          | undefined;
        if (!change) return;
        callback(change);
      });
    },
  };
}
