import { defineMessages, type MessageDescriptor, type MessageIntl } from "../i18n/messages";
import type { CodexDynamicToolCallView } from "../types";
import { humanizeIdentifier, resolveScriptToolTitle } from "./tool-call-utils";
import { explorationLabel } from "./tool-exploration";

const DYNAMIC_TOOL_COMPLETED_FALLBACK_LABELS: Record<string, MessageDescriptor> = defineMessages({
  automations_update: {
    id: "conversation.dynamicToolCallUtils.automationsUpdateCompleted",
    defaultMessage: "Automation updated",
  },
  load_workspace_dependencies: {
    id: "conversation.dynamicToolCallUtils.loadWorkspaceDependenciesCompleted",
    defaultMessage: "Loaded workspace dependencies",
  },
  pia_slackbot_dm: {
    id: "conversation.dynamicToolCallUtils.piaSlackbotDm",
    defaultMessage: "Pia Slackbot DM",
  },
  read_thread_terminal: {
    id: "conversation.dynamicToolCallUtils.readThreadTerminalCompleted",
    defaultMessage: "Read thread terminal",
  },
});

const DYNAMIC_TOOL_ACTIVE_FALLBACK_LABELS: Record<string, MessageDescriptor> = defineMessages({
  automations_update: {
    id: "conversation.dynamicToolCallUtils.automationsUpdateActive",
    defaultMessage: "Updating automation",
  },
  load_workspace_dependencies: {
    id: "conversation.dynamicToolCallUtils.loadWorkspaceDependenciesActive",
    defaultMessage: "Loading workspace dependencies",
  },
  pia_slackbot_dm: {
    id: "conversation.dynamicToolCallUtils.piaSlackbotDm",
    defaultMessage: "Pia Slackbot DM",
  },
  read_thread_terminal: {
    id: "conversation.dynamicToolCallUtils.readThreadTerminalActive",
    defaultMessage: "Reading thread terminal",
  },
});

/** What a tool is called when only its name is known. */
export function resolveDynamicToolLabelFromName(intl: MessageIntl, toolName: string): string {
  const specialLabel = DYNAMIC_TOOL_COMPLETED_FALLBACK_LABELS[toolName];
  if (specialLabel) return intl.formatMessage(specialLabel);
  return (
    humanizeIdentifier(toolName) ||
    intl.formatMessage({
      id: "conversation.dynamicToolCallUtils.dynamicToolCall",
      defaultMessage: "Dynamic tool call",
    })
  );
}

/**
 * What a call did when no specialized label names it: the title its script or provider gave it, the
 * file or search it explored, or its own name.
 */
export function resolveDynamicToolFallbackLabel(
  intl: MessageIntl,
  call: CodexDynamicToolCallView,
): string {
  const scriptTitle = resolveScriptToolTitle(call.tool, call.arguments);
  if (scriptTitle) return scriptTitle;
  if (
    call.namespace &&
    call.namespace !== "nodex_app" &&
    call.namespace !== "codex_app" &&
    call.displayTitle?.trim()
  )
    return call.displayTitle.trim();
  const exploration = explorationLabel(call, intl);
  if (exploration) return exploration;
  if (call.tool === "js")
    return call.completed
      ? intl.formatMessage({
          id: "conversation.dynamicToolCallUtils.ranJavaScript",
          defaultMessage: "Ran JavaScript",
        })
      : intl.formatMessage({
          id: "conversation.dynamicToolCallUtils.runningJavaScript",
          defaultMessage: "Running JavaScript",
        });
  const fallbackLabels = call.completed
    ? DYNAMIC_TOOL_COMPLETED_FALLBACK_LABELS
    : DYNAMIC_TOOL_ACTIVE_FALLBACK_LABELS;
  const specialLabel = fallbackLabels[call.tool];
  if (specialLabel) return intl.formatMessage(specialLabel);
  if (call.displayTitle?.trim()) return call.displayTitle.trim();
  return (
    humanizeIdentifier(call.tool) ||
    intl.formatMessage({
      id: "conversation.dynamicToolCallUtils.dynamicToolCall",
      defaultMessage: "Dynamic tool call",
    })
  );
}
