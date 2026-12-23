import { useIntl } from "@/lib/i18n";
import { toast } from "@/components/ui/toast";
import type { Automation } from "@/lib/types";
import { AutomationDialog, type AutomationDialogProps } from "./automation-dialog";
import { formatAutomationConfirmation } from "./automation-model";
import type { PageAutomationRole, PageAutomationTarget } from "./page-automations";

/** The Page a new task is being made for, and what it is to that task. */
export type PageAutomationRequest = PageAutomationTarget & { readonly role: PageAutomationRole };

/**
 * Makes a task for a Page without leaving the Page. The Page's Automations button shows it from
 * then on, so creating one only confirms when it will first run.
 */
export function PageAutomationDialog({
  page,
  onClose,
  onOpenTask,
  ...props
}: Omit<AutomationDialogProps, "request" | "onCreated"> & {
  readonly page: PageAutomationRequest;
  readonly onOpenTask: (task: Automation) => void;
}) {
  const intl = useIntl();
  return (
    <AutomationDialog
      {...props}
      request={{ kind: "create", template: null, page }}
      onClose={onClose}
      onCreated={(task) => {
        onClose();
        toast.success(
          intl.formatMessage(
            {
              id: "automations.pageAutomationDialog.created",
              defaultMessage: "Created “{name}”",
            },
            { name: task.name },
          ),
          {
            description: formatAutomationConfirmation(task, intl),
            action: {
              label: intl.formatMessage({
                id: "automations.pageAutomationDialog.open",
                defaultMessage: "Open",
              }),
              onClick: () => onOpenTask(task),
            },
          },
        );
      }}
    />
  );
}
