import { useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useMemo, useState } from "react";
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
  ANSWERED_BY_READ,
  automationIntentsFor,
  buildAutomationStatusUpdate,
  presentAutomations,
  removeAutomation,
  upsertAutomation,
  useAutomationIntents,
  type AutomationChange,
} from "./automation-cache";

const EMPTY_TASKS: readonly Automation[] = [];
const EMPTY_ATTENTION: readonly AutomationAttention[] = [];

function showMutationError(title: string, error: unknown): void {
  toast.danger(title, { description: readableIpcError(error) || undefined });
}

/**
 * Automations and their runs, with every task action the Automations destination offers. An edit,
 * a status change and a deletion show with the gesture and are taken back if refused.
 */
export function useAutomations() {
  const intl = useIntl();
  const queryClient = useQueryClient();
  const tasksQuery = useAutomationsQuery();
  const attentionQuery = useAutomationAttentionQuery();
  const [pendingTaskId, setPendingTaskId] = useState<string | null>(null);
  const [startingTaskId, setStartingTaskId] = useState<string | null>(null);
  const intents = useAutomationIntents();
  const tasks = useMemo(
    () => presentAutomations(tasksQuery.data ?? EMPTY_TASKS, intents),
    [intents, tasksQuery.data],
  );
  const attention = attentionQuery.data?.items ?? EMPTY_ATTENTION;
  const listKey = queryKeys.automations.list();

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.automations.all() });

  /** Shows a change now and answers with the command; it stands until the list is read after it. */
  const change = <Value>(
    shown: AutomationChange,
    automationId: string,
    command: () => Promise<Value>,
  ): Promise<Value> =>
    new Promise((resolve, reject) => {
      automationIntentsFor(queryClient)
        .submit({
          change: shown,
          subjects: [automationId],
          send: async () => {
            const value = await command();
            resolve(value);
            await refresh();
            return { value, commitSeq: ANSWERED_BY_READ };
          },
        })
        .catch(reject);
    });

  const saveTask = (item: Automation) =>
    queryClient.setQueryData<Automation[]>(listKey, (current) => upsertAutomation(current, item));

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
    setPendingTaskId(update.id);
    return runWithCleanup(
      () =>
        change({ kind: "update", update }, update.id, async () => {
          const { item } = await updateAutomation(update);
          saveTask(item);
          return item;
        }),
      {
        onError: (error) => {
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
        saveTask(item);
        void refresh();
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
   * Starts a run at once; the task shows as running from the click on. The run's row appears in the
   * task's history as soon as Core records it, so only a start from elsewhere, such as the sidebar
   * menu, confirms itself with a toast.
   */
  const runNow = async (
    task: Automation,
    options: { readonly showsHistory?: boolean } = {},
  ): Promise<void> => {
    setPendingTaskId(task.id);
    setStartingTaskId(task.id);
    return runWithCleanup(
      async () => {
        await runAutomationNow({ id: task.id });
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
          // What Core recorded of the start takes over before the click's own state ends.
          void refresh().finally(() =>
            setStartingTaskId((current) => (current === task.id ? null : current)),
          );
        },
      },
    );
  };

  const deleteTask = (task: Automation): Promise<boolean> =>
    runWithCleanup(
      async () => {
        await change({ kind: "delete", automationId: task.id }, task.id, async () => {
          const { success } = await deleteAutomation({ id: task.id });
          if (!success)
            throw new Error(
              intl.formatMessage({
                id: "automations.useAutomations.tryAgain",
                defaultMessage: "Try again.",
              }),
            );
          queryClient.setQueryData<Automation[]>(
            listKey,
            (current) => current && removeAutomation(current, task.id),
          );
        });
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
          void refresh();
          return false;
        },
      },
    );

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
    /** The task a click just started, until its own running state shows. */
    startingTaskId,
    createTask,
    updateTask: saveUpdate,
    setTaskStatus,
    runNow,
    deleteTask,
    archiveOccurrence,
  };
}

export type Automations = ReturnType<typeof useAutomations>;
