import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  createAutomation,
  deleteAutomation,
  runAutomationNow,
  updateAutomation,
} from "@/lib/automations-runtime";
import { queryKeys } from "@/lib/query-keys";
import type { Automation } from "@/lib/types";
import { buildAutomationStatusUpdate } from "./automation-cache";
import { useAutomations } from "./use-automations";

vi.mock("@/lib/automations-runtime", () => ({
  createAutomation: vi.fn(),
  deleteAutomation: vi.fn(),
  runAutomationNow: vi.fn(),
  updateAutomation: vi.fn(),
}));
const { listAutomations } = vi.hoisted(() => ({ listAutomations: vi.fn() }));
vi.mock("@/lib/use-automations-query", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  const { queryKeys: keys } = await import("@/lib/query-keys");
  return {
    useAutomationsQuery: () =>
      useQuery({
        queryKey: keys.automations.list(),
        queryFn: listAutomations,
        staleTime: Infinity,
      }),
    useAutomationAttentionQuery: () => ({ data: undefined }),
  };
});
vi.mock("@/components/ui/toast", () => ({ toast: { danger: vi.fn(), info: vi.fn() } }));

const task: Automation = {
  id: "task",
  automationRevision: 1,
  scope: { kind: "space" },
  ownerMemberId: "member-owner",
  conditionText: "Every day",
  trigger: {
    kind: "clock",
    rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    nextRunAt: 1,
  },
  kind: "cron",
  status: "ACTIVE",
  projectId: "project",
  targetSessionId: null,
  notificationPolicy: "when_reported",
  mode: "ask_first",
  runbookPageId: null,
  runbookTitle: null,
  maintainedPageId: null,
  maintainedPageTitle: null,
  heldDecision: null,
  name: "Review changes",
  prompt: "Review the repository",
  model: null,
  reasoningEffort: null,
  serviceTier: null,
  backendBinding: { driver: "codex", instanceId: "codex" },
  cwds: ["/repo"],
  executionEnvironment: "worktree",
  localEnvironmentConfigPath: null,
  lastRunAt: null,
  readiness: null,
  createdAt: 0,
  updatedAt: 0,
};

function deferred<T>() {
  let resolve = (_value: T): void => {};
  let reject = (_error: Error): void => {};
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setup() {
  const client = new QueryClient();
  const key = queryKeys.automations.list();
  client.setQueryData(key, [task]);
  listAutomations.mockResolvedValue([task]);
  const hook = renderHook(() => useAutomations(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { ...hook, client, key };
}

afterEach(() => vi.restoreAllMocks());

test("once the list is read after a change, what it says next shows at once", async () => {
  const paused: Automation = { ...task, automationRevision: 2, status: "PAUSED" };
  vi.mocked(updateAutomation).mockResolvedValueOnce({ item: paused });
  const { result, client, key, unmount } = setup();
  try {
    listAutomations.mockResolvedValue([paused]);
    await act(async () => {
      await result.current.setTaskStatus(task, "PAUSED");
    });
    expect(result.current.tasks[0]).toMatchObject({ status: "PAUSED" });
    // Someone else resumes and renames it: a status change made here would send what is shown.
    const elsewhere = { ...task, automationRevision: 3, name: "Renamed elsewhere" };
    await act(async () => {
      client.setQueryData(key, [elsewhere]);
    });
    await waitFor(() => expect(result.current.tasks[0]).toEqual(elsewhere));
  } finally {
    unmount();
    client.clear();
  }
});

test("a status change shows over a read that began before it, and goes away when refused", async () => {
  const response = deferred<Awaited<ReturnType<typeof updateAutomation>>>();
  vi.mocked(updateAutomation).mockReturnValueOnce(response.promise);
  const { result, client, key, unmount } = setup();
  try {
    let operation: Promise<Automation | null> = Promise.resolve(null);
    await act(async () => {
      operation = result.current.setTaskStatus(task, "PAUSED");
    });
    expect(result.current.pendingTaskId).toBe(task.id);
    expect(result.current.tasks[0]?.status).toBe("PAUSED");
    await act(async () => {
      client.setQueryData(key, [{ ...task, name: "Renamed elsewhere" }]);
    });
    await waitFor(() =>
      expect(result.current.tasks[0]).toMatchObject({
        name: task.name,
        status: "PAUSED",
      }),
    );
    await act(async () => {
      response.reject(new Error("Could not save"));
      expect(await operation).toBeNull();
    });
    expect(result.current.tasks[0]).toMatchObject({ name: "Renamed elsewhere", status: "ACTIVE" });
    expect(result.current.pendingTaskId).toBeNull();
  } finally {
    unmount();
    client.clear();
  }
});

test("a new Automation is there as soon as it is saved, before the list is read again", async () => {
  vi.mocked(createAutomation).mockResolvedValueOnce({ item: { ...task, id: "new-task" } });
  const { result, client, unmount } = setup();
  listAutomations.mockReturnValue(new Promise(() => {}));
  try {
    await act(async () => {
      const created = await result.current.createTask(buildAutomationStatusUpdate(task, "ACTIVE"));
      expect(created?.id).toBe("new-task");
    });
    expect(result.current.tasks.map(({ id }) => id)).toEqual([task.id, "new-task"]);
    expect(result.current.pendingTaskId).toBeNull();
  } finally {
    unmount();
    client.clear();
  }
});

test("a failed immediate run releases pending state so the task can be retried", async () => {
  vi.mocked(runAutomationNow).mockRejectedValueOnce(new Error("Offline"));
  vi.mocked(runAutomationNow).mockResolvedValueOnce({ dispatchId: "dispatch-1" });
  const { result, client, unmount } = setup();
  try {
    await act(async () => {
      await result.current.runNow(task);
    });
    expect(result.current.pendingTaskId).toBeNull();
    await act(async () => {
      await result.current.runNow(task);
    });
    expect(result.current.pendingTaskId).toBeNull();
    expect(runAutomationNow).toHaveBeenCalledTimes(2);
  } finally {
    unmount();
    client.clear();
  }
});

test("a deleted Automation leaves at once and comes back when the deletion is refused", async () => {
  const response = deferred<Awaited<ReturnType<typeof deleteAutomation>>>();
  vi.mocked(deleteAutomation).mockReturnValueOnce(response.promise);
  const { result, client, unmount } = setup();
  try {
    let operation: Promise<boolean> = Promise.resolve(true);
    await act(async () => {
      operation = result.current.deleteTask(task);
    });
    expect(result.current.tasks).toEqual([]);
    await act(async () => {
      response.resolve({ item: task, success: false, status: "remove_failed" });
      expect(await operation).toBe(false);
    });
    expect(result.current.tasks).toEqual([task]);
  } finally {
    unmount();
    client.clear();
  }
});
