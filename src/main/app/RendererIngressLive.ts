import * as VisualIpc from "../ipc/handlers/VisualIpc";
import * as PluginAppIpc from "../ipc/handlers/PluginAppIpc";
import * as SpaceAdministrationIpc from "../space-connections/SpaceAdministrationIpc";
import * as SourcesIpc from "../ipc/handlers/SourcesIpc";
import * as WorkIpc from "../ipc/handlers/WorkIpc";
import * as FindIpc from "../ipc/handlers/FindIpc";
import * as InsightsIpc from "../ipc/handlers/InsightsIpc";
import * as InstructionFilesIpc from "../ipc/handlers/InstructionFilesIpc";
import * as SkillInventoryIpc from "../ipc/handlers/SkillInventoryIpc";
import * as PluginManagerIpc from "../ipc/handlers/PluginManagerIpc";
import * as McpAppDataIpc from "../ipc/handlers/McpAppDataIpc";
import * as AgentAccountsIpc from "../ipc/handlers/AgentAccountsIpc";
import * as AgentAccounts from "../agent-accounts/AgentAccounts";
import * as AcpAgentsIpc from "../ipc/handlers/AcpAgentsIpc";
import * as AcpAgents from "../acp-agents/AcpAgents";
import * as CodexFilesystemAssetRuntime from "../host-runtime/CodexFilesystemAssetRuntime";
import * as PageTextRewriteIpc from "../ipc/handlers/PageTextRewriteIpc";
import { PageTextRewrite } from "../page-text-rewrite/PageTextRewrite";
import * as FileSearchIpc from "../ipc/handlers/FileSearchIpc";
import * as FileIndexWorkerRuntime from "../host-runtime/FileIndexWorkerRuntime";
import * as WorkspaceTextSearchIpc from "../ipc/handlers/WorkspaceTextSearchIpc";
import * as WorkspaceTextSearch from "../codex-application/WorkspaceTextSearch";
import * as RipgrepExecutionRuntime from "../platform/node/RipgrepExecutionRuntime";
import * as WorkspaceTextSearchPlatform from "../platform/node/WorkspaceTextSearchPlatform";
import * as CodexThreadHandoffIpc from "../ipc/handlers/CodexThreadHandoffIpc";
import * as Layer from "effect/Layer";
import * as WorkbenchAgentIpc from "../ipc/handlers/WorkbenchAgentIpc";
import * as AppUpdateIpc from "../ipc/handlers/AppUpdateIpc";
import * as ChangelogFeedIpc from "../ipc/handlers/ChangelogFeedIpc";
import * as ChangelogFeedRuntime from "../host-runtime/ChangelogFeedRuntime";
import { electronUpdateFetch } from "../electron-update-fetch";
import { makeChangelogFeedRequest } from "../platform/electron/ChangelogFeedNetwork";
import * as ProductAnalyticsIpc from "../ipc/handlers/ProductAnalyticsIpc";
import * as OpenAtLoginIpc from "../ipc/handlers/OpenAtLoginIpc";
import * as ProviderKeysIpc from "../ipc/handlers/ProviderKeysIpc";
import * as ProviderKeyUsageIpc from "../ipc/handlers/ProviderKeyUsageIpc";
import * as ProviderKeyUsage from "../provider-keys/ProviderKeyUsage";
import { providerKeyUsageReader } from "../platform/node/ProviderKeyUsageReader";
import * as AntigravityRuntimeIpc from "../ipc/handlers/AntigravityRuntimeIpc";
import * as AntigravityInstallation from "../agent-runtime/AgentRuntimeAntigravityInstallation";
import * as OpenCodeSetupIpc from "../ipc/handlers/OpenCodeSetupIpc";
import * as AppComponentsIpc from "../ipc/handlers/AppComponentsIpc";
import * as NodexAccountIpc from "../ipc/handlers/NodexAccountIpc";
import * as OpenCodeSetup from "../host-runtime/OpenCodeSetup";
import * as OpenCodeInstallPlatform from "../platform/node/OpenCodeInstallPlatform";
import * as ApplicationLifecycleIpc from "../ipc/handlers/ApplicationLifecycleIpc";
import * as ApplicationSyncIpc from "../ipc/handlers/ApplicationSyncIpc";
import * as BrowserProfileIpc from "../ipc/handlers/BrowserProfileIpc";
import * as BrowserSidebarIpc from "../ipc/handlers/BrowserSidebarIpc";
import * as ComposerAppshotIpc from "../ipc/handlers/ComposerAppshotIpc";
import * as CodexApplicationIpc from "../ipc/handlers/CodexApplicationIpc";
import * as CodexRendererIpc from "../ipc/handlers/CodexRendererIpc";
import * as CodexVisualizationIpc from "../ipc/handlers/CodexVisualizationIpc";
import * as CodexVisualizationStateIpc from "../ipc/handlers/CodexVisualizationStateIpc";
import * as CodexConversationServiceIpc from "../ipc/handlers/CodexConversationServiceIpc";
import * as ChromeControlSettingsIpc from "../ipc/handlers/ChromeControlSettingsIpc";
import * as ComputerUseSettingsIpc from "../ipc/handlers/ComputerUseSettingsIpc";
import * as CoreAuthorityIpc from "../ipc/handlers/CoreAuthorityIpc";
import * as ApplicationLocalStateIpc from "../ipc/handlers/ApplicationLocalStateIpc";
import * as MiniCompanionIpc from "../ipc/handlers/MiniCompanionIpc";
import * as MiniCompanion from "../mini/MiniCompanion";
import * as MiniIpc from "../ipc/handlers/MiniIpc";
import * as ApplicationSettingsIpc from "../ipc/handlers/ApplicationSettingsIpc";
import * as LinkFaviconsIpc from "../ipc/handlers/LinkFaviconsIpc";
import * as LinkFavicons from "../link-favicons/LinkFavicons";
import * as AgentBackendIpc from "../ipc/handlers/AgentBackendIpc";
import * as AgentRuntimeIpc from "../ipc/handlers/AgentRuntimeIpc";
import * as AgentsMapIpc from "../ipc/handlers/AgentsMapIpc";
import * as ChatMemberActionsIpc from "../ipc/handlers/ChatMemberActionsIpc";
import * as SubscriptionUsageIpc from "../ipc/handlers/SubscriptionUsageIpc";
import * as NativeSessionCatalogIpc from "../ipc/handlers/NativeSessionCatalogIpc";
import * as NativeAutomationImport from "../agent-backend/NativeAutomationImport";
import * as NativeSessionCatalog from "../agent-backend/NativeSessionCatalog";
import * as AutomationIpc from "../ipc/handlers/AutomationIpc";
import * as CodexPendingWorktreeIpc from "../ipc/handlers/CodexPendingWorktreeIpc";
import * as CodexWorkspaceIpc from "../ipc/handlers/CodexWorkspaceIpc";
import * as CoreDocumentIpc from "../ipc/handlers/CoreDocumentIpc";
import * as DocumentRecoveryIpc from "../ipc/handlers/DocumentRecoveryIpc";
import * as CoreMutationIpc from "../ipc/handlers/CoreMutationIpc";
import * as DatabaseProjectionIpc from "../ipc/handlers/DatabaseProjectionIpc";
import * as CodexRealtimeVoiceIpc from "../ipc/handlers/CodexRealtimeVoiceIpc";
import * as DictationIpc from "../ipc/handlers/DictationIpc";
import * as DictationStreamingIpc from "../ipc/handlers/DictationStreamingIpc";
import * as ExecutionHostIpc from "../ipc/handlers/ExecutionHostIpc";
import * as GitHubThreadIpc from "../ipc/handlers/GitHubThreadIpc";
import * as GitApplicationIpc from "../ipc/handlers/GitApplicationIpc";
import * as GitWorkerIpc from "../ipc/handlers/GitWorkerIpc";
import * as RemoteHostedPipIpc from "../ipc/handlers/RemoteHostedPipIpc";
import * as ManagedMediaIpc from "../ipc/handlers/ManagedMediaIpc";
import * as StructuralClipboardIpc from "../ipc/handlers/StructuralClipboardIpc";
import * as NativeShellIpc from "../ipc/handlers/NativeShellIpc";
import * as NativeResourceIpc from "../ipc/handlers/NativeResourceIpc";
import * as PageSearchIpc from "../ipc/handlers/PageSearchIpc";
import * as PageFileHtmlIpc from "../ipc/handlers/PageFileHtmlIpc";
import * as FilesIpc from "../ipc/handlers/FilesIpc";
import * as LibraryImportIpc from "../ipc/handlers/LibraryImportIpc";
import * as ProjectWorkspaceIpc from "../ipc/handlers/ProjectWorkspaceIpc";
import * as InboxIpc from "../ipc/handlers/InboxIpc";
import * as ProjectionDeliveryIpc from "../ipc/handlers/ProjectionDeliveryIpc";
import * as StoreAdministrationIpc from "../ipc/handlers/StoreAdministrationIpc";
import * as TerminalIpc from "../ipc/handlers/TerminalIpc";
import * as WorktreeEnvironmentIpc from "../ipc/handlers/WorktreeEnvironmentIpc";
import * as WorkspaceFileIpc from "../ipc/handlers/WorkspaceFileIpc";
import * as WorkspaceFileQueries from "../host-runtime/WorkspaceFileQueries";
import * as SessionPolicyRuntime from "../host-runtime/SessionPolicyRuntime";
import * as CodexRendererProjectionRuntime from "../host-runtime/CodexRendererProjectionRuntime";
import * as CodexThreadNotificationRuntime from "../host-runtime/CodexThreadNotificationRuntime";
import * as TerminalProjectAdmission from "../terminal-runtime/TerminalProjectAdmission";

// One verified ripgrep resolution serves text search and the file index worker.
const ripgrep = RipgrepExecutionRuntime.live;
const workspaceSearchPlatform = WorkspaceTextSearchPlatform.live.pipe(Layer.provide(ripgrep));
const fileIndexWorker = FileIndexWorkerRuntime.live({
  workerPath: `${__dirname}/file-index-worker.js`,
}).pipe(Layer.provide(ripgrep));

const terminalIngress = TerminalIpc.live.pipe(Layer.provideMerge(TerminalProjectAdmission.live));
const changelogFeed = ChangelogFeedRuntime.layer(makeChangelogFeedRequest(electronUpdateFetch));

/** Electron callback ingress that translates platform events into typed application capabilities. */
export const live = Layer.mergeAll(
  SourcesIpc.live,
  WorkIpc.live,
  WorkbenchAgentIpc.live,
  AppUpdateIpc.live,
  ChangelogFeedIpc.live.pipe(Layer.provide(changelogFeed)),
  ProductAnalyticsIpc.live,
  OpenAtLoginIpc.live,
  NodexAccountIpc.live,
  ProviderKeysIpc.live,
  ProviderKeyUsageIpc.live.pipe(Layer.provide(ProviderKeyUsage.live(providerKeyUsageReader()))),
  AntigravityRuntimeIpc.live.pipe(Layer.provide(AntigravityInstallation.live)),
  OpenCodeSetupIpc.live.pipe(
    Layer.provide(OpenCodeSetup.live.pipe(Layer.provide(OpenCodeInstallPlatform.nodeLive))),
  ),
  AppComponentsIpc.live,
  SessionPolicyRuntime.live,
  RemoteHostedPipIpc.live,
  ChromeControlSettingsIpc.live,
  ComputerUseSettingsIpc.live,
  GitWorkerIpc.live,
  DictationIpc.live(),
  CodexRealtimeVoiceIpc.live,
  DictationStreamingIpc.live(),
  ApplicationSyncIpc.live,
  WorkspaceFileIpc.live().pipe(Layer.provide(WorkspaceFileQueries.live)),
  FileSearchIpc.live.pipe(Layer.provide(fileIndexWorker)),
  PageTextRewriteIpc.live.pipe(Layer.provide(PageTextRewrite.live)),
  WorkspaceTextSearchIpc.live.pipe(
    Layer.provide(WorkspaceTextSearch.live.pipe(Layer.provide(workspaceSearchPlatform))),
  ),
  CodexFilesystemAssetRuntime.live,
  ApplicationLifecycleIpc.live,
  ComposerAppshotIpc.live,
  CodexApplicationIpc.live,
  PluginManagerIpc.live,
  PluginAppIpc.live.pipe(Layer.provide(WorkspaceFileQueries.live)),
  SkillInventoryIpc.live,
  InstructionFilesIpc.live,
  McpAppDataIpc.live,
  CodexRendererIpc.live,
  CodexVisualizationIpc.live,
  CodexVisualizationStateIpc.live,
  CodexConversationServiceIpc.live,
  CodexRendererProjectionRuntime.live,
  CodexThreadNotificationRuntime.live,
  BrowserProfileIpc.live,
  BrowserSidebarIpc.live,
  CoreAuthorityIpc.live,
  ExecutionHostIpc.live,
  ApplicationLocalStateIpc.live,
  ApplicationSettingsIpc.live,
  LinkFaviconsIpc.live.pipe(Layer.provide(LinkFavicons.live)),
  MiniIpc.live,
  MiniCompanionIpc.live,
  SpaceAdministrationIpc.live,
  AgentBackendIpc.live,
  AgentRuntimeIpc.live,
  AgentsMapIpc.live,
  ChatMemberActionsIpc.live,
  SubscriptionUsageIpc.live,
  AgentAccountsIpc.live.pipe(Layer.provide(AgentAccounts.live)),
  AcpAgentsIpc.live.pipe(Layer.provide(AcpAgents.live)),
  NativeSessionCatalogIpc.live.pipe(
    Layer.provide(NativeAutomationImport.live),
    Layer.provide(NativeSessionCatalog.live),
  ),
  AutomationIpc.live,
  CodexPendingWorktreeIpc.live,
  CodexThreadHandoffIpc.live,
  CodexWorkspaceIpc.live,
  FindIpc.live,
  InsightsIpc.live,
  CoreDocumentIpc.live,
  CoreMutationIpc.live,
  DocumentRecoveryIpc.live,
  DatabaseProjectionIpc.live,
  GitApplicationIpc.live,
  GitHubThreadIpc.live,
  ManagedMediaIpc.live,
  StructuralClipboardIpc.live,
  NativeShellIpc.live,
  NativeResourceIpc.live,
  PageSearchIpc.live({}),
  FilesIpc.live,
  LibraryImportIpc.live,
  PageFileHtmlIpc.live,
  VisualIpc.guestControls,
  VisualIpc.sourceControls,
  ProjectWorkspaceIpc.live,
  InboxIpc.live,
  ProjectionDeliveryIpc.live,
  StoreAdministrationIpc.live,
  WorktreeEnvironmentIpc.live,
  terminalIngress,
).pipe(Layer.provide(MiniCompanion.live));
