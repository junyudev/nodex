import { useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import {
  archiveAutomationOccurrence,
  createAutomation,
  deleteAutomation,
  runAutomationNow,
  updateAutomation,
} from "@/lib/automations-runtime";
import { readableIpcError } from "@/lib/ipc-error-message";
import { formatAutomationFailure } from "../../../shared/automation-failure";
import { readAutomationRunNowFailure } from "../../../shared/automation-run-now-error";
import { queryKeys } from "@/lib/query-keys";
import { useAutomationAttentionQuery, useAutomationsQuery } from "@/lib/use-automations-query";
import type {
  Automation,
  AutomationAttention,
  AutomationCreateInput,
  AutomationUpdateInput,
} from "@/lib/types";
import {
  applyOptimisticAutomationUpdate,
  buildAutomationStatusUpdate,
  removeAutomation,
  upsertAutomation,
} from "./automation-cache";

const EMPTY_TASKS: readonly Automation[] = [];
const EMPTY_ATTENTION: readonly AutomationAttention[] = [];

function showMutationError(title: string, error: unknown): void {
  toast.danger(title, { description: readableIpcError(error) || undefined });
}

/**
 * Automations and their runs, with every task action the Automations destination offers.
 * Saves are optimistic: the list reflects an edit or status change before Core confirms it.
 */
export function useAutomations() {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const tasksQuery = useAutomationsQuery();
  const attentionQuery = useAutomationAttentionQuery();
  const [pendingTaskId, setPendingTaskId] = useState<string | null>(null);
  const tasks = tasksQuery.data ?? EMPTY_TASKS;
  const attention = attentionQuery.data?.items ?? EMPTY_ATTENTION;
  const listKey = queryKeys.automations.list();

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.automations.all() });

  const saveUpdate = async (
    update: AutomationUpdateInput,
    title?: string,
  ): Promise<Automation | null> => {
    const errorTitle =
      title ??
      intl.formatMessage({
        id: "automations.useAutomations.couldNotUpdateAutomation",
        defaultMessage: "Could not update automation",
      });
    const previous = queryClient.getQueryData<Automation[]>(listKey);
    setPendingTaskId(update.id);
    queryClient.setQueryData<Automation[]>(listKey, (current) =>
      applyOptimisticAutomationUpdate(current, update),
    );
    return runWithCleanup(
      async () => {
        const { item } = await updateAutomation(update);
        queryClient.setQueryData<Automation[]>(listKey, (current) =>
          upsertAutomation(current, item),
        );
        await refresh();
        return item;
      },
      {
        onError: (error) => {
          if (previous) queryClient.setQueryData(listKey, previous);
          showMutationError(errorTitle, error);
          return null;
        },
        cleanup: () => {
          setPendingTaskId(null);
        },
      },
    );
  };

  const createTask = async (input: AutomationCreateInput): Promise<Automation | null> => {
    setPendingTaskId("new");
    return runWithCleanup(
      async () => {
        const { item } = await createAutomation(input);
        queryClient.setQueryData<Automation[]>(listKey, (current) =>
          upsertAutomation(current, item),
        );
        await refresh();
        return item;
      },
      {
        onError: (error) => {
          showMutationError(
            intl.formatMessage({
              id: "automations.useAutomations.couldNotCreateAutomation",
              defaultMessage: "Could not create automation",
            }),
            error,
          );
          return null;
        },
        cleanup: () => {
          setPendingTaskId(null);
        },
      },
    );
  };

  const setTaskStatus = (task: Automation, status: "ACTIVE" | "PAUSED") =>
    saveUpdate(buildAutomationStatusUpdate(task, status));

  /**
   * Starts a run at once. Its row appears in the task's history as soon as Core records it, so
   * only a start from elsewhere, such as the sidebar menu, confirms itself with a toast.
   */
  const runNow = async (
    task: Automation,
    options: { readonly showsHistory?: boolean } = {},
  ): Promise<void> => {
    setPendingTaskId(task.id);
    return runWithCleanup(
      async () => {
        await runAutomationNow({ id: task.id });
        await refresh();
        if (options.showsHistory) return;
        toast.info(
          task.mode === "dry_run"
            ? intl.formatMessage({
                id: "automations.useAutomations.dryRunRecorded",
                defaultMessage: "Dry run recorded",
              })
            : intl.formatMessage(
                {
                  id: "automations.useAutomations.automationStartedNamed",
                  defaultMessage: "Started “{name}”",
                },
                { name: task.name },
              ),
        );
      },
      {
        onError: (error) => {
          const title = intl.formatMessage(
            {
              id: "automations.useAutomations.couldNotStartNamed",
              defaultMessage: "Couldn’t start “{name}”",
            },
            { name: task.name },
          );
          const failure = readAutomationRunNowFailure(error);
          if (failure) toast.danger(title, { description: formatAutomationFailure(intl, failure) });
          else showMutationError(title, error);
        },
        cleanup: () => {
          setPendingTaskId(null);
        },
      },
    );
  };

  const deleteTask = async (task: Automation): Promise<boolean> => {
    setPendingTaskId(task.id);
    return runWithCleanup(
      async () => {
        const response = await deleteAutomation({ id: task.id });
        if (!response.success) {
          toast.danger(
            intl.formatMessage({
              id: "automations.useAutomations.couldNotDeleteAutomation",
              defaultMessage: "Could not delete automation",
            }),
            {
              description: intl.formatMessage({
                id: "automations.useAutomations.tryAgain",
                defaultMessage: "Try again.",
              }),
            },
          );
          await refresh();
          return false;
        }
        queryClient.setQueryData<Automation[]>(listKey, (current) =>
          removeAutomation(current, task.id),
        );
        await refresh();
        return true;
      },
      {
        onError: (error) => {
          showMutationError(
            intl.formatMessage({
              id: "automations.useAutomations.couldNotDeleteAutomation",
              defaultMessage: "Could not delete automation",
            }),
            error,
          );
          return false;
        },
        cleanup: () => {
          setPendingTaskId(null);
        },
      },
    );
  };

  const archiveOccurrence = async (dispatchId: string): Promise<void> => {
    try {
      await archiveAutomationOccurrence({ dispatchId });
      await refresh();
    } catch (error) {
      showMutationError(
        intl.formatMessage({
          id: "automations.useAutomations.couldNotArchiveRun",
          defaultMessage: "Could not archive run",
        }),
        error,
      );
    }
  };

  return {
    tasks,
    attention,
    isLoading: tasksQuery.isPending,
    isError: tasksQuery.isError,
    retry: () => void tasksQuery.refetch(),
    pendingTaskId,
    createTask,
    updateTask: saveUpdate,
    setTaskStatus,
    runNow,
    deleteTask,
    archiveOccurrence,
  };
}

export type Automations = ReturnType<typeof useAutomations>;
