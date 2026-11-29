import { describe, expect, it, vi } from "vite-plus/test";
import {
  createAgentRuntimeDelegatedTaskPort,
  createAgentRuntimeDelegatedTaskStore,
  isAgentRuntimeTaskStopping,
  requestAgentRuntimeTaskStop,
} from "./agent-runtime-delegated-tasks";
import type { CodexBackgroundTerminalRow } from "../../../shared/types";
import { createCodexBackgroundTerminalTasks } from "./codex-background-tasks";

describe("agent runtime delegated tasks", () => {
  function transport() {
    return {
      cancelTask: vi.fn(async (input: { taskId: string }) => ({
        taskId: input.taskId,
        status: "cancelled",
      })),
      stopTask: vi.fn(async () => ({ sequence: 1 })),
    };
  }

  describe("Stopping delegated tasks", () => {
    it("cancels an application-owned task through its parent, the way its Agent would", async () => {
      const wire = transport();
      const store = createAgentRuntimeDelegatedTaskStore();
      await requestAgentRuntimeTaskStop(
        "session",
        { taskId: "task", parentThreadId: "root", ownerRunId: "run", origin: "app_owned" },
        wire,
        store,
      );
      expect(wire.cancelTask).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: "session", threadId: "root", taskId: "task" }),
      );
      expect(wire.stopTask).not.toHaveBeenCalled();
      // The mark stays until the task's own status reports how it ended.
      expect(isAgentRuntimeTaskStopping(store.readStopping(), "session", "task")).toBe(true);
    });

    it("stops a provider-native workflow through the Run that owns it", async () => {
      const wire = transport();
      const port = createAgentRuntimeDelegatedTaskPort(
        "session",
        wire,
        createAgentRuntimeDelegatedTaskStore(),
      );
      await port.stop("root", {
        taskId: "native",
        ownerRunId: "run",
        origin: "provider_native",
        childThreadId: "workflow",
      });
      expect(wire.stopTask).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: "root", runId: "run", taskId: "native" }),
      );
      expect(wire.cancelTask).not.toHaveBeenCalled();
    });

    it("releases the mark when the request fails", async () => {
      const wire = transport();
      wire.cancelTask.mockRejectedValueOnce(new Error("Delegated task has no interruptible run"));
      const store = createAgentRuntimeDelegatedTaskStore();
      await expect(
        requestAgentRuntimeTaskStop(
          "session",
          { taskId: "task", parentThreadId: "root", ownerRunId: null, origin: "app_owned" },
          wire,
          store,
        ),
      ).rejects.toThrow("Delegated task has no interruptible run");
      expect(store.isStopping("session", "task")).toBe(false);
    });

    it("a repeated Stop does not issue a second request while the first is unsettled", async () => {
      const wire = transport();
      const store = createAgentRuntimeDelegatedTaskStore();
      const task = {
        taskId: "native",
        parentThreadId: "root",
        ownerRunId: "run",
        origin: "provider_native" as const,
      };
      await requestAgentRuntimeTaskStop("session", task, wire, store);
      await requestAgentRuntimeTaskStop("session", task, wire, store);
      expect(wire.stopTask).toHaveBeenCalledOnce();
      store.settle("session", "native");
      await requestAgentRuntimeTaskStop("session", task, wire, store);
      expect(wire.stopTask).toHaveBeenCalledTimes(2);
    });
  });
});

describe("codex background tasks", () => {
  const row = (id: string, processId: string | null): CodexBackgroundTerminalRow => ({
    id,
    turnId: "turn",
    command: `pnpm ${id}`,
    cwd: "/repo",
    processId,
    previewLine: null,
  });

  const actions = () => ({
    onStopBackgroundTerminals: vi.fn(async () => {}),
    onOpenBackgroundTerminalOutput: vi.fn(),
    onOpenProcessManager: vi.fn(),
  });

  describe("Codex background terminals", () => {
    it("stops a terminal alone when it has a process, and every terminal with Stop all", async () => {
      const host = actions();
      const background = createCodexBackgroundTerminalTasks(
        "thread",
        [row("dev", "41"), row("watch", null)],
        host,
      )!;
      expect(background.tasks.map((task) => [task.label, task.stoppable])).toEqual([
        ["pnpm dev", true],
        ["pnpm watch", false],
      ]);
      await background.stop("dev");
      expect(host.onStopBackgroundTerminals).toHaveBeenLastCalledWith("thread", ["41"]);
      await expect(background.stop("watch")).rejects.toThrow("only be stopped with Stop all");
      await background.stop();
      expect(host.onStopBackgroundTerminals).toHaveBeenLastCalledWith("thread");
    });

    it("opens a terminal's output and every process in their own surfaces", () => {
      const host = actions();
      const background = createCodexBackgroundTerminalTasks("thread", [row("dev", "41")], host)!;
      background.openOutput!("dev");
      expect(host.onOpenBackgroundTerminalOutput).toHaveBeenCalledWith(
        expect.objectContaining({ id: "dev" }),
      );
      background.openAll!();
      expect(host.onOpenProcessManager).toHaveBeenCalledOnce();
      expect(background.readOutput).toBeUndefined();
    });

    it("has nothing to show without terminals", () => {
      expect(createCodexBackgroundTerminalTasks("thread", [], actions())).toBeNull();
    });
  });
});
