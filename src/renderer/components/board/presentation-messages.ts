import { defineMessage, defineMessages, type IntlShape } from "@/lib/i18n";
import {
  DEFAULT_WORKFLOW_STATUS_LABEL_MESSAGES,
  isWorkflowStatus,
} from "../../../shared/workflow-status";

export const pageDescriptionPlaceholderMessage = defineMessage({
  id: "editor.nfmEditorPlaceholders.pageDescription",
  defaultMessage: "Add description...",
});

export const TEXT_STYLE_MESSAGES = defineMessages({
  paragraph: { id: "lib.nfmTurnIntoTargets.text", defaultMessage: "Text" },
  "heading-1": { id: "lib.nfmTurnIntoTargets.headingOne", defaultMessage: "Heading 1" },
  "heading-2": { id: "lib.nfmTurnIntoTargets.headingTwo", defaultMessage: "Heading 2" },
  "heading-3": { id: "lib.nfmTurnIntoTargets.headingThree", defaultMessage: "Heading 3" },
  "bullet-list": { id: "lib.nfmTurnIntoTargets.bulletedList", defaultMessage: "Bulleted list" },
  "numbered-list": { id: "lib.nfmTurnIntoTargets.numberedList", defaultMessage: "Numbered list" },
  "todo-list": { id: "lib.nfmTurnIntoTargets.todoList", defaultMessage: "To-do list" },
  "toggle-list": { id: "lib.nfmTurnIntoTargets.toggleList", defaultMessage: "Toggle list" },
});

export function formatBoardWorkflowStatus(
  intl: IntlShape,
  statusId: string,
  options: readonly { readonly id: string; readonly name: string }[],
): string {
  return (
    options.find((option) => option.id === statusId)?.name ??
    (isWorkflowStatus(statusId)
      ? intl.formatMessage(DEFAULT_WORKFLOW_STATUS_LABEL_MESSAGES[statusId])
      : statusId)
  );
}
