import { FormattedMessage, useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useEffect, useRef, useState } from "react";
import { AutomationTemplateColorIcon } from "@/components/shared/icons";
import { NodexButton } from "@/components/ui/button";
import { NodexTooltip } from "@/components/ui/tooltip";
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput,
  Project,
} from "@/lib/types";
import {
  buildAutomationCreateInput,
  buildAutomationUpdateInput,
  createWorkbenchAutomationDraft,
  createWorkbenchAutomationDraftFromCreateInput,
  createWorkbenchAutomationDraftFromUpdateInput,
  formatWorkbenchAutomationDraftSaveTooltip,
  isWorkbenchAutomationDraftDirty,
  validateWorkbenchAutomationDraft,
  type WorkbenchAutomationDraft,
} from "@/components/workbench/workbench-automation-draft";
import type { AutomationChatOption } from "./automation-fields";
import { AutomationForm } from "./automation-form";
import { tabDrafts, useWorkbenchTabDraft } from "@/lib/workbench-tab-draft";
import { useLocalMember } from "@/lib/members-runtime";
import { useAutomations } from "./use-automations";

const automationEdits = tabDrafts<{ draft: WorkbenchAutomationDraft; saving: boolean }>(
  "automation-tab-edits",
);

export interface AutomationSidePanelProps {
  readonly sessionId: string;
  readonly tabId: string;
  readonly stateKey: number;
  readonly automationId?: string | null;
  readonly createInput?: AutomationCreateInput | null;
  /** `open` edits a saved task; the suggested modes review a draft before it is saved: an Agent's
   * proposal, or a heartbeat a person adds from a chat's summary. */
  readonly mode?: "open" | "suggested-create" | "suggested-update";
  readonly projects: readonly Project[];
  readonly chats: readonly AutomationChatOption[];
  readonly title: string;
  readonly updateInput?: AutomationUpdateInput | null;
  readonly onClose: () => void | Promise<void>;
  readonly onOpenInAutomations: (automationId: string) => void | Promise<void>;
  readonly onOpenLocalEnvironmentsSettings?: (input: {
    projectId: string | null;
    configPath: string | null;
  }) => void;
  readonly onSaved?: (automation: Automation) => void;
  readonly onTitleChange?: (title: string) => void;
}

function Unavailable({ description }: { description: string }) {
  return (
    <div className="flex h-full min-h-0 items-center justify-center bg-token-main-surface-primary p-panel">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <AutomationTemplateColorIcon iconName="exclamationmark-bubble" className="icon-sm" />
        <div className="text-base text-token-foreground">
          <FormattedMessage
            id="automations.automationSidePanel.automationUnavailable"
            defaultMessage="Automation unavailable"
          />
        </div>
        <div className="text-sm text-token-description-foreground">{description}</div>
      </div>
    </div>
  );
}

function seedDraft(input: {
  mode: NonNullable<AutomationSidePanelProps["mode"]>;
  createInput: AutomationCreateInput | null | undefined;
  updateInput: AutomationUpdateInput | null | undefined;
  task: Automation | null;
}): WorkbenchAutomationDraft | null {
  if (input.mode === "suggested-create")
    return input.createInput
      ? createWorkbenchAutomationDraftFromCreateInput(input.createInput)
      : null;
  if (input.mode === "suggested-update")
    return input.updateInput
      ? createWorkbenchAutomationDraftFromUpdateInput({
          update: input.updateInput,
          automation: input.task,
        })
      : null;
  return input.task ? createWorkbenchAutomationDraft({ automation: input.task }) : null;
}

/**
 * An automation in a Chat's side panel: an Agent's proposed task or change to review, or a saved
 * task to adjust without leaving the Chat. Nothing is saved until the user confirms.
 */
export function AutomationSidePanel({
  sessionId,
  tabId,
  stateKey,
  automationId,
  createInput,
  mode = "open",
  projects,
  chats,
  updateInput,
  onClose,
  onOpenInAutomations,
  onOpenLocalEnvironmentsSettings,
  onSaved,
  onTitleChange,
}: AutomationSidePanelProps) {
  const intl = useIntl();
  const tasks = useAutomations();
  const localMember = useLocalMember();
  const targetId = updateInput?.id ?? automationId ?? null;
  const task = targetId
    ? (tasks.tasks.find((candidate) => candidate.id === targetId) ?? null)
    : null;
  const [edits, setEdits, updateEdits] = useWorkbenchTabDraft(
    automationEdits,
    JSON.stringify([sessionId, tabId, stateKey]),
    ({ ephemeralPanels }) =>
      ephemeralPanels.automationTabsBySession[sessionId]?.some(
        (tab) => tab.id === tabId && tab.stateKey === stateKey,
      ) ?? false,
  );
  const [initial, setInitial] = useState(() => seedDraft({ mode, createInput, updateInput, task }));
  // A saved task may arrive after the panel opens.
  if (initial === null && mode === "open" && task) {
    setInitial(createWorkbenchAutomationDraft({ automation: task }));
  }
  const draft = initial && (edits?.draft ?? initial);
  const saving = edits?.saving ?? false;
  const lastTitleRef = useRef<string | null>(null);

  const name = draft?.name.trim() ?? "";
  useEffect(() => {
    if (!name || name === lastTitleRef.current) return;
    lastTitleRef.current = name;
    onTitleChange?.(name);
  }, [name, onTitleChange]);

  if (draft === null) {
    if (tasks.isLoading && targetId) {
      return (
        <div className="flex h-full items-center justify-center text-sm text-token-description-foreground">
          <FormattedMessage
            id="automations.automationSidePanel.loadingAutomation"
            defaultMessage="Loading automation…"
          />
        </div>
      );
    }
    return (
      <Unavailable
        description={
          mode === "open" || targetId
            ? intl.formatMessage({
                id: "automations.automationSidePanel.thisAutomationMayHaveBeen",
                defaultMessage:
                  "This automation may have been deleted or is no longer available on this machine.",
              })
            : intl.formatMessage({
                id: "automations.automationSidePanel.thisAutomationProposalIsMissing",
                defaultMessage: "This automation proposal is missing required fields.",
              })
        }
      />
    );
  }

  const creates = mode === "suggested-create";
  const validation = validateWorkbenchAutomationDraft(draft);
  const dirty = creates || isWorkbenchAutomationDraftDirty({ draft, existing: task });
  const readOnly = task?.mode === "run" && task.ownerMemberId !== localMember.data?.id;
  const canSave = validation.canSave && dirty && !saving && !readOnly;
  const saveTooltip = formatWorkbenchAutomationDraftSaveTooltip({
    draft,
    action: creates ? "create" : "save",
  });
  const save = async () => {
    if (!canSave) return;
    setEdits({ draft, saving: true });
    return runWithCleanup(
      async () => {
        const saved = creates
          ? await (async () => {
              const input = buildAutomationCreateInput({ draft });
              return input ? await tasks.createTask(input) : null;
            })()
          : await (async () => {
              const update = buildAutomationUpdateInput({
                draft,
                id: task?.id ?? updateInput?.id ?? draft.id,
              });
              return update ? await tasks.updateTask(update) : null;
            })();
        if (saved) onSaved?.(saved);
      },
      {
        cleanup: () => {
          updateEdits((current) => current && { ...current, saving: false });
        },
      },
    );
  };
  const acceptLabel = creates
    ? intl.formatMessage({ id: "automations.automationSidePanel.create", defaultMessage: "Create" })
    : mode === "suggested-update"
      ? intl.formatMessage({
          id: "automations.automationSidePanel.applyChanges",
          defaultMessage: "Apply changes",
        })
      : intl.formatMessage({ id: "automations.automationSidePanel.save", defaultMessage: "Save" });
  const savedId = task?.id ?? (mode === "open" ? (automationId ?? null) : null);

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-token-main-surface-primary"
      data-automation-side-panel-tab="true"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-panel">
        <div className="mx-auto w-full max-w-2xl">
          <AutomationForm
            showName
            kindLocked={!creates}
            draft={draft}
            onDraftChange={(update) =>
              updateEdits((current) => ({
                draft: typeof update === "function" ? update(current?.draft ?? draft) : update,
                saving: current?.saving ?? false,
              }))
            }
            projects={projects}
            chats={chats}
            advancedInitiallyOpen
            disabled={saving}
            readOnly={readOnly}
            onSubmit={() => void save()}
            onOpenLocalEnvironmentsSettings={onOpenLocalEnvironmentsSettings}
          />
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-token-border p-panel">
        {mode === "open" ? (
          <NodexButton
            variant="ghost"
            size="sm"
            disabled={!savedId}
            onClick={() => savedId && void onOpenInAutomations(savedId)}
          >
            <FormattedMessage
              id="automations.automationSidePanel.openInAutomations"
              defaultMessage="Open in Automations"
            />
          </NodexButton>
        ) : (
          <NodexButton variant="ghost" size="sm" disabled={saving} onClick={() => void onClose()}>
            <FormattedMessage id="automations.automationSidePanel.cancel" defaultMessage="Cancel" />
          </NodexButton>
        )}
        <NodexTooltip tooltipContent={saveTooltip} disabled={saveTooltip === null} delayOpen>
          <span className="inline-flex">
            <NodexButton
              variant="primary"
              size="sm"
              disabled={!canSave}
              onClick={() => void save()}
            >
              {acceptLabel}
            </NodexButton>
          </span>
        </NodexTooltip>
      </div>
    </div>
  );
}
