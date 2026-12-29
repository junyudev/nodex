import { lazySurface } from "@/bootstrap/application-surface";
import { pluginAppBindingKey } from "../../../shared/agent-plugins/app-entrypoints";
import { inboxScopeKey } from "../../../shared/inbox";

// Surfaces that load with the first tab, panel or overlay that shows them, not with the Workbench.

export const DbViewSessionTab = lazySurface(
  async () => (await import("./workbench-db-view-panel")).DbViewSessionTab,
  { resetKey: ({ tab }) => tab.id },
);
export const InboxRoute = lazySurface(
  async () => (await import("@/features/inbox/inbox-route")).InboxRoute,
  { resetKey: ({ scope }) => inboxScopeKey(scope) },
);
export const WorkbenchDatabaseViewSurface = lazySurface(
  async () => (await import("./workbench-database-view-surface")).WorkbenchDatabaseViewSurface,
  { resetKey: ({ target }) => JSON.stringify(target) },
);
export const WorkbenchLibraryResourceSurface = lazySurface(
  async () =>
    (await import("./workbench-library-resource-surface")).WorkbenchLibraryResourceSurface,
  { resetKey: ({ surface }) => surface.id },
);
export const WorkbenchPageFileSurface = lazySurface(
  async () => (await import("./workbench-page-file-surface")).WorkbenchPageFileSurface,
  { resetKey: ({ surface }) => surface.config.fileId },
);
export const WorkbenchBrowserSidebarPanel = lazySurface(
  async () => (await import("./workbench-new-tab-page")).WorkbenchBrowserSidebarPanel,
  { resetKey: ({ surfaceId }) => surfaceId },
);
export const PluginAppView = lazySurface(
  async () => (await import("@/features/plugins/view/plugin-app-view")).PluginAppView,
  { resetKey: ({ binding }) => pluginAppBindingKey(binding) },
);
export const PluginAppBreadcrumb = lazySurface(
  async () => (await import("@/features/plugins/view/plugin-app-view")).PluginAppBreadcrumb,
  { resetKey: ({ binding }) => pluginAppBindingKey(binding) },
);
export const ThreadPluginAppView = lazySurface(
  async () => (await import("@/features/plugins/view/plugin-app-view")).ThreadPluginAppView,
  { resetKey: ({ binding }) => pluginAppBindingKey(binding) },
);
export const FirstRunOverlay = lazySurface(
  async () => (await import("@/features/first-run/first-run-overlay")).FirstRunOverlay,
  { resetKey: () => null },
);
export const WorkbenchProcessManagerDialog = lazySurface(
  async () => (await import("./workbench-process-manager-dialog")).WorkbenchProcessManagerDialog,
  { resetKey: () => null },
);
export const KeyboardShortcutHelpDialog = lazySurface(
  async () => (await import("./keyboard-shortcut-help-dialog")).KeyboardShortcutHelpDialog,
  { resetKey: () => null },
);
