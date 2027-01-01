import { InstructionsIcon } from "@/components/shared/icons";
import {
  NodexDialog,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { systemPromptReceives } from "@/features/instructions/system-prompt-presentation";
import { GuidanceText } from "@/features/instructions/view/guidance-text";
import { useIntl } from "@/lib/i18n";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { openModal, type ModalCloseProps } from "@/lib/modal-registry";
import type { ChatSystemPrompt } from "../../../../../shared/system-prompts";
import { ThreadSummaryPanelRow } from "./thread-summary-panel-row";
import { ThreadSummaryPanelSection } from "./thread-summary-panel-section";

/** The words a chat started with, which later edits to the saved prompt never change. */
function ChatSystemPromptDialog({
  systemPrompt: { name, text, nodex, instructions },
  onClose,
}: ModalCloseProps & { readonly systemPrompt: ChatSystemPrompt }) {
  const intl = useIntl();
  return (
    <NodexDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <NodexDialogContent size="wide">
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>{name}</NodexDialogTitle>
            <NodexDialogDescription>
              {intl.formatMessage(
                {
                  id: "systemPrompts.chat.description",
                  defaultMessage: "{receives}. This chat keeps the system prompt it started with.",
                },
                {
                  receives: systemPromptReceives(
                    { main: text === null ? "agent" : "yours", nodex, instructions },
                    intl,
                  ),
                },
              )}
            </NodexDialogDescription>
          </NodexDialogHeader>
          {text === null ? null : (
            <NodexDialogBody>
              <GuidanceText className="max-h-[60vh] overflow-y-auto overscroll-contain">
                {text}
              </GuidanceText>
            </NodexDialogBody>
          )}
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}

/** Names the person's system prompt a chat runs on, and opens its words. */
export function ThreadSummarySystemPromptSection({
  title,
  systemPrompt,
}: {
  readonly title: string;
  readonly systemPrompt: ChatSystemPrompt;
}) {
  const appHandle = useScopeHandle(appScope);
  return (
    <ThreadSummaryPanelSection sectionKey="system-prompt" title={title}>
      <ThreadSummaryPanelRow
        label={systemPrompt.name}
        icon={<InstructionsIcon className="icon-sm shrink-0" />}
        interactive
        onClick={() => openModal(appHandle, ChatSystemPromptDialog, { systemPrompt })}
      />
    </ThreadSummaryPanelSection>
  );
}
