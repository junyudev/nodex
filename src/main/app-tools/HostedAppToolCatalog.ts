import { sessionControlSchemas } from "../../shared/nodex-app-tools/session-control-schemas";
import { appToolCatalog } from "../../shared/nodex-app-tools/catalog";
import { usageHistoryTool } from "../../shared/nodex-app-tools/usage-history-schema";
import { modsTool } from "../../shared/nodex-app-tools/mod-schema";
import { isContentTool } from "../../shared/nodex-app-tools/content-catalog";
import { sidebarSchemas } from "../../shared/nodex-app-tools/sidebar-schemas";
import { sessionSchemas } from "../../shared/nodex-app-tools/session-schemas";
import { sessionObservationSchemas } from "../../shared/nodex-app-tools/session-observation-schemas";

const commonNames = new Set([
  "load_workspace_dependencies",
  "query_content",
  "describe_content_schema",
  "list_projects",
  "get_app_capabilities",
  "send_message_to_session",
  "session_question",
  "send_to_inbox",
  "inbox_read",
  "inbox_decide",
  "report_work",
  "follow_thread",
  "wait_for",
  "cancel_wait",
  "hand_back_message",
  "inbox_suggest",
  "reply_to_origin",
  "answer_inbox_question",
  "start_work",
  "automations_update",
  "read_session_terminal",
  modsTool.name,
  usageHistoryTool.name,
]);

export const nativeAppToolCatalog = appToolCatalog.filter(
  (tool) =>
    commonNames.has(tool.name) ||
    Object.hasOwn(sessionControlSchemas, tool.name) ||
    isContentTool(tool.name) ||
    Object.hasOwn(sidebarSchemas, tool.name) ||
    Object.hasOwn(sessionSchemas, tool.name) ||
    Object.hasOwn(sessionObservationSchemas, tool.name),
);
const nativeNames = new Set(nativeAppToolCatalog.map((tool) => tool.name));
export const isNativeAppTool = (name: string): boolean => nativeNames.has(name);
