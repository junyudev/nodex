import { FormattedMessage, defineMessages, useIntl, type IntlShape } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexTooltip } from "@/components/ui/tooltip";
import type { Automation, Project } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useLocalMember } from "@/lib/members-runtime";
import {
  buildAutomationCreateInput,
  buildAutomationUpdateInput,
  createWorkbenchAutomationDraft,
  formatWorkbenchAutomationDraftSaveTooltip,
  hasWorkbenchAutomationCreateDraftChanges,
  isWorkbenchAutomationDraftDirty,
  validateWorkbenchAutomationDraft,
  type WorkbenchAutomationDraft,
} from "@/components/workbench/workbench-automation-draft";
import {
  createWorkbenchAutomationDraftFromTemplate,
  type WorkbenchAutomationTemplate,
} from "@/components/workbench/workbench-automation-templates";
import type { AutomationChatOption } from "./automation-fields";
import { AutomationForm } from "./automation-form";
import { deriveAutomationName, formatStandingPages } from "./automation-model";
import type { PageAutomationRole, PageAutomationTarget } from "./page-automations";
import { seedWorkbenchAutomationProject } from "@/components/workbench/workbench-automation-project-options";
import type { Automations } from "./use-automations";

export type AutomationDialogRequest =
  | {
      readonly kind: "create";
      readonly template: WorkbenchAutomationTemplate | null;
      /** The Page the new task was started from, and what it is to that task. */
      readonly page?: (PageAutomationTarget & { readonly role: PageAutomationRole }) | null;
    }
  | {
      readonly kind: "edit";
      readonly task: Automation;
      /** Opens editing at this field, such as the model a failure asks to change. */
      readonly field?: "model" | null;
    };

/** A task created from a Page can be saved as it opens; its instructions can add to these. */
const PAGE_INSTRUCTIONS = defineMessages({
  maintained: {
    id: "automations.automationDialog.maintainedInstructions",
    defaultMessage: "Refresh this Page: update what has gone stale and leave the rest as it is.",
  },
  runbook: {
    id: "automations.automationDialog.runbookInstructions",
    defaultMessage: "Follow the runbook.",
  },
});

export interface AutomationDialogProps {
  readonly request: AutomationDialogRequest | null;
  readonly tasks: Automations;
  readonly projects: readonly Project[];
  readonly chats: readonly AutomationChatOption[];
  readonly onClose: () => void;
  readonly onCreated: (task: Automation) => void;
  readonly onOpenLocalEnvironmentsSettings?: (input: {
    projectId: string | null;
    configPath: string | null;
  }) => void;
}

/** 36px pill actions at the foot of the dialog. */
const DIALOG_PILL_CLASS = "h-9 rounded-full px-4 py-0 text-base leading-5";
const SECONDARY_PILL_CLASS = cn(
  DIALOG_PILL_CLASS,
  "bg-token-foreground/5 text-token-foreground enabled:hover:bg-token-foreground/10",
);

function initialDraft(
  request: AutomationDialogRequest,
  projects: readonly Project[],
  intl: IntlShape,
): WorkbenchAutomationDraft {
  if (request.kind === "edit") return createWorkbenchAutomationDraft({ automation: request.task });
  const template = request.template
    ? createWorkbenchAutomationDraftFromTemplate(request.template)
    : createWorkbenchAutomationDraft();
  const { page } = request;
  if (!page) return template;
  const project = seedWorkbenchAutomationProject(
    projects.find((candidate) => candidate.id === page.projectId),
  );
  return {
    ...template,
    ...project,
    ...(page.role === "maintained"
      ? { maintainedPageId: page.pageId, maintainedPageTitle: page.title }
      : { runbookPageId: page.pageId, runbookTitle: page.title }),
    prompt: template.prompt || intl.formatMessage(PAGE_INSTRUCTIONS[page.role]),
  };
}

/**
 * A new task without a name is named after its runbook when it has one, or the Page it keeps up
 * to date while its instructions say no more than that, else after its instructions.
 */
function draftToSave(
  request: AutomationDialogRequest,
  draft: WorkbenchAutomationDraft,
  intl: IntlShape,
): WorkbenchAutomationDraft {
  if (request.kind === "edit" || draft.name.trim()) return draft;
  const runbookTitle = draft.runbookPageId ? draft.runbookTitle?.trim() : null;
  if (runbookTitle) return { ...draft, name: runbookTitle };
  const maintainedTitle = draft.maintainedPageId ? draft.maintainedPageTitle?.trim() : null;
  const onlyMaintains = draft.prompt.trim() === intl.formatMessage(PAGE_INSTRUCTIONS.maintained);
  return {
    ...draft,
    name:
      maintainedTitle && onlyMaintains
        ? intl.formatMessage(
            {
              id: "automations.automationDialog.maintainedName",
              defaultMessage: "Keep {title} up to date",
            },
            { title: maintainedTitle },
          )
        : deriveAutomationName(draft.prompt),
  };
}

function AutomationEditor({
  request,
  tasks,
  projects,
  chats,
  onClose,
  onCancel,
  onCreated,
  onOpenLocalEnvironmentsSettings,
  onDirtyChange,
  nameInputRef,
  instructionsRef,
}: Omit<AutomationDialogProps, "request"> & {
  readonly request: AutomationDialogRequest;
  readonly onCancel: () => void;
  readonly onDirtyChange: (dirty: boolean) => void;
  readonly nameInputRef: React.RefObject<HTMLInputElement | null>;
  readonly instructionsRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const intl = useIntl();
  const localMember = useLocalMember();
  const [baseline] = useState(() => initialDraft(request, projects, intl));
  const [draft, setDraft] = useState(baseline);
  const [saving, setSaving] = useState(false);
  const editedTask = request.kind === "edit" ? request.task : null;
  const liveTask = editedTask
    ? (tasks.tasks.find((task) => task.id === editedTask.id) ?? editedTask)
    : null;
  const readOnly = liveTask?.mode === "run" && liveTask.ownerMemberId !== localMember.data?.id;
  const submitted = draftToSave(request, draft, intl);
  const validation = validateWorkbenchAutomationDraft(submitted);
  const dirty = editedTask
    ? isWorkbenchAutomationDraftDirty({ draft, existing: editedTask })
    : hasWorkbenchAutomationCreateDraftChanges(draft, baseline);
  const busy = saving || (liveTask !== null && tasks.pendingTaskId === liveTask.id);
  const saveTooltip = formatWorkbenchAutomationDraftSaveTooltip({
    draft: submitted,
    action: request.kind === "edit" ? "save" : "create",
  });

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const submit = async () => {
    if (!validation.canSave || busy || readOnly) return;
    setSaving(true);
    return runWithCleanup(
      async () => {
        if (editedTask) {
          const update = buildAutomationUpdateInput({
            draft: { ...submitted, status: liveTask?.status ?? submitted.status },
            id: editedTask.id,
          });
          if (
            update &&
            (await tasks.updateTask(
              update,
              intl.formatMessage({
                id: "automations.automationDialog.couldNotSaveTask",
                defaultMessage: "Could not save task",
              }),
            ))
          )
            onClose();
          return;
        }
        const input = buildAutomationCreateInput({ draft: submitted });
        const created = input ? await tasks.createTask(input) : null;
        if (created) onCreated(created);
      },
      {
        cleanup: () => {
          setSaving(false);
        },
      },
    );
  };

  const paused = liveTask?.status === "PAUSED";
  const about = formatStandingPages(draft, intl).join(" · ");
  return (
    <form
      className="flex max-h-[min(85dvh,52rem)] min-h-0 flex-col gap-5 p-5"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="shrink-0 pe-8">
        <NodexDialogTitle className="!text-lg !leading-[26px] !font-[590] !tracking-normal">
          {request.kind === "edit"
            ? intl.formatMessage({
                id: "automations.automationDialog.editAutomation",
                defaultMessage: "Edit automation",
              })
            : intl.formatMessage({
                id: "automations.automationDialog.newAutomation",
                defaultMessage: "New automation",
              })}
        </NodexDialogTitle>
        {about ? (
          <NodexDialogDescription className="truncate">{about}</NodexDialogDescription>
        ) : null}
      </div>
      <div className="hide-scrollbar -mx-1 min-h-0 flex-auto overflow-y-auto px-1">
        <AutomationForm
          showName={request.kind === "edit"}
          kindLocked={request.kind === "edit"}
          draft={draft}
          onDraftChange={setDraft}
          projects={projects}
          chats={chats}
          disabled={busy}
          readOnly={readOnly}
          nameInputRef={nameInputRef}
          instructionsRef={instructionsRef}
          focusField={request.kind === "edit" ? (request.field ?? null) : null}
          onSubmit={() => void submit()}
          onOpenLocalEnvironmentsSettings={onOpenLocalEnvironmentsSettings}
        />
      </div>
      <div className="flex shrink-0 items-center justify-end gap-3">
        {liveTask ? (
          <NodexDialogAction
            className={SECONDARY_PILL_CLASS}
            disabled={busy || readOnly}
            aria-busy={tasks.pendingTaskId === liveTask.id || undefined}
            onClick={() => void tasks.setTaskStatus(liveTask, paused ? "ACTIVE" : "PAUSED")}
          >
            {paused
              ? intl.formatMessage({
                  id: "automations.automationDialog.resume",
                  defaultMessage: "Resume",
                })
              : intl.formatMessage({
                  id: "automations.automationDialog.pause",
                  defaultMessage: "Pause",
                })}
          </NodexDialogAction>
        ) : (
          <NodexDialogAction className={SECONDARY_PILL_CLASS} onClick={onCancel}>
            <FormattedMessage id="automations.automationDialog.cancel" defaultMessage="Cancel" />
          </NodexDialogAction>
        )}
        <NodexTooltip tooltipContent={saveTooltip} disabled={saveTooltip === null} delayOpen>
          <span className="inline-flex">
            <NodexDialogAction
              type="submit"
              tone="primary"
              className={DIALOG_PILL_CLASS}
              disabled={busy || readOnly || !validation.canSave || (editedTask !== null && !dirty)}
            >
              {request.kind === "edit"
                ? intl.formatMessage({
                    id: "automations.automationDialog.save",
                    defaultMessage: "Save",
                  })
                : intl.formatMessage({
                    id: "automations.automationDialog.create",
                    defaultMessage: "Create",
                  })}
            </NodexDialogAction>
          </span>
        </NodexTooltip>
      </div>
    </form>
  );
}

function DiscardChangesDialog({
  open,
  onKeepEditing,
  onDiscard,
}: {
  open: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
}) {
  return (
    <NodexDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onKeepEditing();
      }}
    >
      <NodexDialogContent size="compact" showCloseButton={false}>
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>
              <FormattedMessage
                id="automations.automationDialog.discardChanges"
                defaultMessage="Discard changes?"
              />
            </NodexDialogTitle>
            <NodexDialogDescription>
              <FormattedMessage
                id="automations.automationDialog.yourChangesWillNotBe"
                defaultMessage="Your changes will not be saved"
              />
            </NodexDialogDescription>
          </NodexDialogHeader>
          <NodexDialogFooter>
            <NodexDialogAction className={SECONDARY_PILL_CLASS} onClick={onKeepEditing}>
              <FormattedMessage
                id="automations.automationDialog.keepEditing"
                defaultMessage="Keep editing"
              />
            </NodexDialogAction>
            <NodexDialogAction tone="danger" className={DIALOG_PILL_CLASS} onClick={onDiscard}>
              <FormattedMessage
                id="automations.automationDialog.discardChanges2"
                defaultMessage="Discard changes"
              />
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}

/**
 * Creates or edits an automation over the surface it was asked for on. Closing with unsaved
 * changes asks before discarding them.
 */
export function AutomationDialog({ request, onClose, ...editorProps }: AutomationDialogProps) {
  const [dirty, setDirty] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const instructionsRef = useRef<HTMLTextAreaElement>(null);
  const requestKey =
    request === null
      ? null
      : request.kind === "edit"
        ? `edit:${request.task.id}`
        : `create:${request.template?.id ?? ""}:${request.page?.role ?? ""}:${request.page?.pageId ?? ""}`;
  const requestClose = () => {
    if (dirty) {
      setConfirmingDiscard(true);
      return;
    }
    onClose();
  };

  return (
    <>
      <NodexDialog
        open={request !== null}
        onOpenChange={(open, details) => {
          if (open) return;
          details.cancel();
          requestClose();
        }}
      >
        <NodexDialogContent
          aria-describedby={undefined}
          closeButtonClassName="top-5 right-5"
          className="w-[680px] rounded-[30px] bg-token-dropdown-background shadow-[0_8px_10px_-6px_rgb(0_0_0/0.1),0_20px_25px_-5px_rgb(0_0_0/0.1)] backdrop-blur-none"
          initialFocus={() => {
            if (request?.kind !== "edit") return instructionsRef.current;
            nameInputRef.current?.select();
            return nameInputRef.current;
          }}
        >
          {request ? (
            <AutomationEditor
              key={requestKey}
              request={request}
              onClose={onClose}
              onCancel={requestClose}
              onDirtyChange={setDirty}
              nameInputRef={nameInputRef}
              instructionsRef={instructionsRef}
              {...editorProps}
            />
          ) : null}
        </NodexDialogContent>
      </NodexDialog>
      <DiscardChangesDialog
        open={confirmingDiscard}
        onKeepEditing={() => setConfirmingDiscard(false)}
        onDiscard={() => {
          setConfirmingDiscard(false);
          setDirty(false);
          onClose();
        }}
      />
    </>
  );
}
