import { defineMessages, getIntl, type IntlShape } from "@/lib/i18n";
import {
  BROWSER_NEW_TAB_TITLE,
  BROWSER_TAB_FALLBACK_MESSAGES,
  browserTabFallbackMessage,
} from "../../shared/browser-url";
import type { WorkbenchSurfaceDescriptor } from "../../shared/workbench-scene";
import type { WorkbenchSurfaceReference } from "../../shared/nodex-app-tools/workbench";
import { localizePluginApp } from "../../shared/mods/localize";
import { presentPageTitle } from "./page-title-projection-store";
import { presentSessionTitle } from "./session-title-presentation";
import type { WorkbenchTabProjection } from "./types";
import {
  AERIAL_VIEW_TITLE,
  PANEL_TOOL_TITLE_MESSAGES,
  isProjectDefaultView,
  type ProjectViewOwner,
} from "./workbench-panel-actions";

const messages = defineMessages({
  inbox: { id: "lib.workbenchSceneTabPresentation.inbox", defaultMessage: "Inbox" },
  page: { id: "workbench.workbenchPageFileSurface.page", defaultMessage: "Page" },
  file: { id: "workbench.useWorkbenchPanelProjection.file", defaultMessage: "File" },
});

type TabShape<T> = T extends { readonly kind: infer K; readonly config: infer C }
  ? { readonly kind: K; readonly config: C }
  : never;

type TabTitleSource = TabShape<
  | WorkbenchSurfaceDescriptor
  | WorkbenchTabProjection
  | Exclude<WorkbenchSurfaceReference, { kind: "page_stage" }>
>;

export interface WorkbenchPanelTabTitleOptions {
  readonly taskProject?: ProjectViewOwner | null;
}

/** Presents a tab using its identity, leaving its snapshot intact. */
export function presentWorkbenchPanelTabTitle(
  tab: TabTitleSource,
  snapshot: string,
  intl: IntlShape = getIntl(),
  { taskProject }: WorkbenchPanelTabTitleOptions = {},
): string {
  switch (tab.kind) {
    case "inbox":
      return intl.formatMessage(messages.inbox);
    case "conversation":
    case "side_chat":
      return presentSessionTitle(snapshot, intl);
    case "browser": {
      // The window keeps a tab as its page reads, so these are the live page's too.
      const url = "url" in tab.config ? tab.config.url : undefined;
      const savedTitle = "title" in tab.config ? tab.config.title : undefined;
      // A tab can name its page without keeping an address, such as one too long to keep.
      if (url === undefined && snapshot.trim() && snapshot !== BROWSER_NEW_TAB_TITLE) {
        return snapshot === "Browser"
          ? intl.formatMessage(BROWSER_TAB_FALLBACK_MESSAGES.browser)
          : snapshot;
      }
      const title = savedTitle ?? (snapshot === "Browser" ? "" : snapshot);
      const fallback = browserTabFallbackMessage(url, title);
      return fallback ? intl.formatMessage(fallback) : title.trim();
    }
    case "terminal":
      return snapshot && snapshot !== "Terminal"
        ? snapshot
        : intl.formatMessage(PANEL_TOOL_TITLE_MESSAGES.terminal);
    case "files":
      return tab.config.path ? snapshot : intl.formatMessage(PANEL_TOOL_TITLE_MESSAGES.files);
    case "agents":
      return intl.formatMessage(AERIAL_VIEW_TITLE);
    case "review":
      return intl.formatMessage(PANEL_TOOL_TITLE_MESSAGES.review);
    case "db_view":
      if (isProjectDefaultView(tab.config, taskProject))
        return intl.formatMessage(PANEL_TOOL_TITLE_MESSAGES.projectTasks);
      return tab.config.target.kind === "project-default" ||
        !snapshot.trim() ||
        snapshot === "DB View"
        ? intl.formatMessage(PANEL_TOOL_TITLE_MESSAGES.database)
        : presentPageTitle(snapshot, intl);
    case "page_stage":
      return tab.config.titleSnapshot === undefined && snapshot === "Page"
        ? intl.formatMessage(messages.page)
        : presentPageTitle(snapshot, intl);
    case "plugin_app":
      return tab.config.kind !== "file" && tab.config.presentation?.modViewId
        ? (localizePluginApp(tab.config.presentation, intl.locale).entryTitle ?? snapshot)
        : snapshot;
    case "page_file":
      return (
        ("titleSnapshot" in tab.config && tab.config.titleSnapshot) ||
        tab.config.logicalPath?.split("/").at(-1) ||
        intl.formatMessage(messages.file)
      );
    default:
      return snapshot;
  }
}
