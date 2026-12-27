import { defineMessages, getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import { useSyncExternalStore } from "react";
import {
  agentRuntimeRuntime,
  type AgentRuntimeRendererTransport,
} from "../../lib/agent-runtime-runtime";
import {
  agentRuntimeActivityStore,
  useAgentRuntimeSessionActivity,
  type AgentRuntimeActivityStore,
} from "../../lib/agent-runtime-session-activity";
import { useRunStopCapabilities } from "../../lib/use-chat-capabilities";
import { createUuidV7 } from "../../../shared/uuid-v7";
import type { AgentRuntimeSessionActivity } from "../../../shared/agent-runtime-api";
import {
  agentRuntimeDelegatedTasks,
  isAgentRuntimeTaskStopping,
  type AgentRuntimeDelegatedTaskStore,
} from "./agent-runtime-delegated-tasks";
import type {
  ConversationBackgroundTask,
  ConversationBackgroundTasks,
  StoppableBackgroundTasks,
} from "./thread-stage-types";

type ActivityTask = AgentRuntimeSessionActivity["backgroundTasks"][number];

const UNNAMED = defineMessages({
  command: {
    id: "conversation.agentRuntimeBackgroundTasks.command",
    defaultMessage: "Background command",
  },
  monitor: { id: "conversation.agentRuntimeBackgroundTasks.monitor", defaultMessage: "Monitor" },
  task: { id: "conversation.agentRuntimeBackgroundTasks.task", defaultMessage: "Background task" },
});

const taskKind = (task: ActivityTask) =>
  task.kind === "background_task" ? ("task" as const) : task.kind;

const taskLabel = (task: ActivityTask, intl: IntlShape) =>
  task.description ?? task.command ?? intl.formatMessage(UNNAMED[taskKind(task)]);

/**
 * A Stop the Runtime accepted ends the task through the Agent, which removes it from the list.
 * One that is still listed after this long can be stopped again.
 */
export const BACKGROUND_STOP_SETTLE_MS = 15_000;

/**
 * The Session's live background work: the same facts that keep its chat working in the
 * sidebar, including work its delegated conversations left running.
 */
export function projectAgentRuntimeBackgroundTasks(
  tasks: readonly ActivityTask[],
  isStopping: (taskId: string) => boolean,
  /** Whether this reader may stop work of the Run that started a task. */
  canStopRun: (runId: string | null) => boolean = () => true,
  intl: IntlShape = getIntl(),
): readonly ConversationBackgroundTask[] {
  return tasks.map((task) => {
    const kind = taskKind(task);
    const stoppable = task.stoppable !== false;
    const startedAtMs = task.startedAt === null ? NaN : Date.parse(task.startedAt);
    return {
      id: task.taskId,
      kind,
      label: taskLabel(task, intl),
      command: task.command,
      owner: task.threadTitle,
      startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : null,
      stoppable,
      canStop: stoppable && canStopRun(task.runId),
      stopping: isStopping(task.taskId),
    };
  });
}

export type AgentRuntimeBackgroundTransport = Pick<
  AgentRuntimeRendererTransport,
  "stopBackground" | "backgroundOutput"
>;

/**
 * Stop marks the requested tasks at once and asks each owning conversation to end them. A
 * rejected request releases its tasks; an accepted one leaves them marked until the Agent
 * ends them or the settle window passes.
 */
export async function requestAgentRuntimeBackgroundStop(
  sessionId: string,
  tasks: readonly Pick<ActivityTask, "threadId" | "taskId" | "runId">[],
  transport: AgentRuntimeBackgroundTransport,
  store: AgentRuntimeDelegatedTaskStore = agentRuntimeDelegatedTasks,
): Promise<void> {
  // One request per conversation and Run, so each stop is admitted for the Run whose work it is.
  const groups = new Map<
    string,
    { readonly threadId: string; readonly runId: string | null; readonly taskIds: string[] }
  >();
  for (const task of tasks) {
    if (!store.markStopping(sessionId, task.taskId)) continue;
    const key = JSON.stringify([task.threadId, task.runId]);
    const group = groups.get(key) ?? { threadId: task.threadId, runId: task.runId, taskIds: [] };
    group.taskIds.push(task.taskId);
    groups.set(key, group);
  }
  const results = await Promise.allSettled(
    [...groups.values()].map(async ({ threadId, runId, taskIds }) => {
      const release = () => {
        for (const taskId of taskIds) store.settle(sessionId, taskId);
      };
      try {
        await transport.stopBackground({
          sessionId,
          threadId,
          requestId: createUuidV7(),
          taskIds,
          runId,
        });
      } catch (cause) {
        release();
        throw cause;
      }
      setTimeout(release, BACKGROUND_STOP_SETTLE_MS);
    }),
  );
  const failure = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failure) throw failure.reason;
}

export function createAgentRuntimeBackgroundTasks(
  sessionId: string,
  activityTasks: readonly ActivityTask[],
  tasks: readonly ConversationBackgroundTask[],
  transport: AgentRuntimeBackgroundTransport,
  store: AgentRuntimeDelegatedTaskStore = agentRuntimeDelegatedTasks,
): StoppableBackgroundTasks {
  const stopping = new Set(tasks.filter((task) => task.stopping).map((task) => task.id));
  const permitted = new Set(tasks.filter((task) => task.canStop).map((task) => task.id));
  const live = activityTasks.filter(
    (task) => !stopping.has(task.taskId) && permitted.has(task.taskId),
  );
  return {
    tasks,
    stop: (taskId) =>
      requestAgentRuntimeBackgroundStop(
        sessionId,
        taskId === undefined ? live : live.filter((task) => task.taskId === taskId),
        transport,
        store,
      ),
    readOutput: async (taskId) => {
      const task = activityTasks.find((candidate) => candidate.taskId === taskId);
      if (!task) return null;
      const output = await transport.backgroundOutput({
        sessionId,
        threadId: task.threadId,
        taskId,
      });
      return output && { text: output.text, truncated: output.truncated };
    },
  };
}

/**
 * What one conversation left running in the background, in words: the task's name, or how many
 * there are. Null while nothing runs. Only its own work counts, since only that wakes it.
 */
export function useOwnBackgroundWork(
  sessionId: string | null,
  threadId: string | null,
  store: AgentRuntimeActivityStore = agentRuntimeActivityStore,
): string | null {
  const intl = useIntl();
  return useSyncExternalStore(
    (listener) => (sessionId ? store.subscribeSession(sessionId, listener) : () => {}),
    () => {
      const own = (sessionId ? store.read(sessionId)?.backgroundTasks : undefined)?.filter(
        (task) => task.threadId === threadId,
      );
      if (!own?.[0]) return null;
      if (own.length === 1) return taskLabel(own[0], intl);
      return intl.formatMessage(
        {
          id: "conversation.agentRuntimeBackgroundTasks.count",
          defaultMessage: "{count, plural, one {# background task} other {# background tasks}}",
        },
        { count: own.length },
      );
    },
  );
}

/** A Session root's background work, or null while it has none. */
export function useAgentRuntimeBackgroundTasks(
  sessionId: string | null,
): ConversationBackgroundTasks | null {
  const intl = useIntl();
  const activity = useAgentRuntimeSessionActivity(sessionId);
  const activityTasks = activity?.backgroundTasks ?? [];
  const canStopRun = useRunStopCapabilities(
    sessionId,
    activityTasks.map((task) => task.runId),
  );
  const stopping = useSyncExternalStore(
    agentRuntimeDelegatedTasks.subscribe,
    agentRuntimeDelegatedTasks.readStopping,
  );
  if (!sessionId || activityTasks.length === 0) return null;
  const tasks = projectAgentRuntimeBackgroundTasks(
    activityTasks,
    (taskId) => isAgentRuntimeTaskStopping(stopping, sessionId, taskId),
    canStopRun,
    intl,
  );
  const work = createAgentRuntimeBackgroundTasks(
    sessionId,
    activityTasks,
    tasks,
    agentRuntimeRuntime,
  );
  // Every reader sees the output; each task stops only for whoever may stop its own Run.
  if (!tasks.some((task) => task.canStop))
    return { tasks: work.tasks, readOutput: work.readOutput };
  return work;
}
