import { describe, expect, it } from "vite-plus/test";
import type {
  AgentSubagentOverview,
  AgentSubagentOverviewItem,
} from "@nodex/agent-runtime/contracts";
import {
  groupAgentRuntimeSubagentTurns,
  agentRuntimeOverviewSectionsToRefill,
  agentRuntimeOverviewWindow,
  appendAgentRuntimeOverviewPage,
  applyAgentRuntimeOverviewReport,
  projectAgentRuntimeSubagent,
  projectAgentRuntimeSubagentOverview,
  reconcileAgentRuntimeOverview,
} from "./agent-runtime-subagent-overview";

const task: AgentSubagentOverviewItem = {
  id: "task",
  taskId: "task",
  delegatedAt: "2026-10-13T20:00:00Z",
  threadId: "root",
  runId: "parent-run",
  parentTaskId: null,
  parentTaskChildThreadId: null,
  origin: "app_owned",
  driver: "codex",
  providerInstanceId: "codex",
  providerThreadId: null,
  childThreadId: "child",
  title: "Review",
  model: "model",
  status: "running",
  startedAt: "2026-10-13T20:00:00Z",
  completedAt: null,
  updatedAt: "2026-10-13T20:00:05Z",
  attention: null,
};
const page = (
  items: readonly AgentSubagentOverviewItem[],
  nextCursor: string | null = null,
  totalCount = items.length,
) => ({
  items,
  nextCursor,
  hasMore: nextCursor !== null,
  totalCount,
});

describe("Runtime subagent overview", () => {
  it("attaches rows to their lead or off-page parent using the parent's row key", () => {
    const nested = {
      ...task,
      id: "nested",
      threadId: "parent-child",
      childThreadId: "nested-child",
      parentTaskId: "parent-task",
      parentTaskChildThreadId: "parent-child",
    };
    const source = {
      active: page([task, nested]),
      terminal: page([], "off-page", 12),
    };
    const updated = applyAgentRuntimeOverviewReport(source, {
      ...nested,
      id: "native",
      childThreadId: null,
      parentTaskId: "native-parent",
      parentTaskChildThreadId: null,
      status: "completed",
    });
    const result = projectAgentRuntimeSubagentOverview("root", updated);
    expect(result.active.rows.map((row) => [row.threadId, row.parentThreadId])).toEqual([
      ["child", "root"],
      ["nested-child", "parent-child"],
    ]);
    expect(result.done.rows.map((row) => [row.threadId, row.parentThreadId])).toEqual([
      ["native", "native-parent"],
    ]);
    expect(result.done.totalCount).toBe(12);
  });

  it("assigns identity only when a durable child exists and retains it across metadata changes", () => {
    const pending = { ...task, childThreadId: null };
    expect(projectAgentRuntimeSubagent(pending)).toMatchObject({
      threadId: "task",
      identityThreadId: null,
      canOpen: false,
    });
    const child = projectAgentRuntimeSubagent(task);
    const updated = projectAgentRuntimeSubagent({
      ...task,
      title: "Updated review",
      model: "another-model",
      status: "completed",
    });
    expect(child.identityThreadId).toBe("child");
    expect(updated.identityThreadId).toBe(child.identityThreadId);
    expect(updated).toMatchObject({
      threadId: "child",
      displayName: "Updated review",
      status: "done",
    });
  });

  it("opens native paths under their readable name and preserves explicit task titles", () => {
    const native = { ...task, origin: "provider_native" as const, title: "/root/ui_audit" };
    expect(projectAgentRuntimeSubagent(native)).toMatchObject({
      threadId: "child",
      displayName: "Ui audit",
      actorName: "Ui audit",
    });
    expect(projectAgentRuntimeSubagent({ ...native, origin: "app_owned" })).toMatchObject({
      displayName: "/root/ui_audit",
    });
    expect(native.title).toBe("/root/ui_audit");
  });

  it("opens app-owned children while native observation IDs cannot acquire Thread controls", () => {
    expect(projectAgentRuntimeSubagent(task)).toMatchObject({
      threadId: "child",
      parentThreadId: "root",
      canOpen: true,
      canInteract: true,
    });
    expect(
      projectAgentRuntimeSubagent({ ...task, origin: "provider_native", childThreadId: null }),
    ).toMatchObject({ threadId: "task", canOpen: false, canInteract: false });
    expect(projectAgentRuntimeSubagent({ ...task, origin: "provider_native" })).toMatchObject({
      threadId: "child",
      canOpen: true,
      canInteract: false,
    });
  });
  it("keeps an idle Antigravity batch openable without inferring a child outcome", () => {
    const batch: AgentSubagentOverviewItem = {
      ...task,
      driver: "antigravity",
      origin: "provider_native",
      providerInstanceId: "antigravity_work",
      status: "idle",
    };
    const updated = applyAgentRuntimeOverviewReport(
      { active: page([{ ...batch, status: "running" }]), terminal: page([]) },
      batch,
    );
    expect(updated.active.items).toEqual([]);
    expect(projectAgentRuntimeSubagentOverview("root", updated).done.rows[0]).toMatchObject({
      threadId: "child",
      canOpen: true,
      canInteract: false,
      canStop: false,
      showInlineActivity: false,
      statusSummary: "Idle",
    });
  });

  it("presents a subagent's current turn while keeping the date and name it was delegated with", () => {
    const followUp = {
      ...task,
      taskId: "follow-up",
      runId: "sender-run",
      startedAt: "2026-10-13T20:05:00Z",
      updatedAt: "2026-10-13T20:05:01Z",
    };
    const row = projectAgentRuntimeSubagent(followUp, (runId) => runId === "sender-run");
    expect(row).toMatchObject({
      threadId: "child",
      displayName: "Review",
      status: "active",
      startedAtMs: Date.parse("2026-10-13T20:05:00Z"),
      delegatedAtMs: Date.parse("2026-10-13T20:00:00Z"),
      canStop: true,
    });
  });

  it("offers Stop on a subagent only to whoever may stop the Run that owns its current turn", () => {
    const live = { ...task, status: "running" as const, runId: "bob-run" };
    const bobMayStop = (runId: string | null) => runId === "bob-run";
    const view = projectAgentRuntimeSubagentOverview(
      "root",
      {
        active: page([
          live,
          { ...live, id: "alice-task", childThreadId: "alice-child", runId: "alice-run" },
        ]),
        terminal: page([]),
      },
      bobMayStop,
    );
    expect(view.active.rows.map(({ threadId, canStop }) => [threadId, canStop])).toEqual([
      ["child", true],
      ["alice-child", false],
    ]);
  });

  it("counts every task in a partly loaded section without retaining task bodies", () => {
    const view = projectAgentRuntimeSubagentOverview("root", {
      active: page([task], "after-task", 7),
      terminal: page([]),
    });
    expect(view).toMatchObject({
      completeness: "incomplete",
      active: { knownCount: 1, totalCount: 7, continuation: "after-task" },
    });
    expect(view.active.rows[0]).toMatchObject({ objective: null, status: "active" });
  });
  it("deduplicates explicit page receipts and preserves the other section", () => {
    const previous: AgentSubagentOverview = {
      active: page([task], "after-task"),
      terminal: page([{ ...task, id: "done", childThreadId: "done-child", status: "completed" }]),
    };
    const next: AgentSubagentOverview = {
      active: page([task, { ...task, id: "next", childThreadId: "next-child" }]),
      // A page read reports both sections' totals as of the read.
      terminal: page([], null, 1),
    };
    const merged = appendAgentRuntimeOverviewPage(previous, next, "active");
    expect(merged.active.items.map((item) => item.id)).toEqual(["task", "next"]);
    expect(merged.active).toMatchObject({ nextCursor: null, hasMore: false });
    expect(merged.terminal).toEqual(previous.terminal);
    expect(previous.active.items).toEqual([task]);
  });

  it("offers Stop only for a live task its owner can end alone", () => {
    expect(projectAgentRuntimeSubagent(task)).toMatchObject({ canOpen: true, canStop: true });
    const native = { ...task, origin: "provider_native" as const };
    expect(projectAgentRuntimeSubagent(native)).toMatchObject({ canOpen: true, canStop: false });
    expect(projectAgentRuntimeSubagent({ ...native, stoppable: false }).canStop).toBe(false);
    const stoppable = { ...native, stoppable: true, childThreadId: null };
    expect(projectAgentRuntimeSubagent(stoppable)).toMatchObject({ canOpen: false, canStop: true });
    expect(projectAgentRuntimeSubagent(stoppable, () => false).canStop).toBe(false);
    expect(projectAgentRuntimeSubagent({ ...stoppable, runId: null }).canStop).toBe(false);
    expect(projectAgentRuntimeSubagent({ ...stoppable, status: "completed" }).canStop).toBe(false);
    expect(projectAgentRuntimeSubagent({ ...task, status: "interrupted" })).toMatchObject({
      canStop: false,
      statusSummary: "Stopped",
    });
  });

  it("names the harness, Agent, model and effort that run each subagent", () => {
    const view = projectAgentRuntimeSubagentOverview("root", {
      active: page([
        {
          ...task,
          modelSelection: {
            instanceId: "codex",
            model: "gpt-6.1-sol",
            options: [{ id: "reasoningEffort", value: "xhigh" }],
          },
        },
      ]),
      terminal: page([]),
    });
    expect(view.active.rows[0]?.agent).toEqual({
      kind: "codex",
      providerInstanceId: "codex",
      model: "gpt-6.1-sol",
      effort: "xhigh",
    });
  });
});

describe("Runtime subagent overview events", () => {
  const record = (
    overrides: Partial<AgentSubagentOverviewItem> = {},
  ): AgentSubagentOverviewItem => ({
    ...task,
    ...overrides,
  });

  it("moves a settled subagent to Done in place with its child identity", () => {
    const loaded: AgentSubagentOverview = {
      active: page([task]),
      terminal: page([{ ...task, id: "old", childThreadId: "old-child", status: "completed" }]),
    };
    const settled = applyAgentRuntimeOverviewReport(
      loaded,
      record({ status: "interrupted", updatedAt: "2026-10-13T20:01:00Z" }),
    );
    expect(settled.active.items).toEqual([]);
    expect(
      settled.terminal.items.map((item) => [item.id, item.status, item.childThreadId]),
    ).toEqual([
      ["task", "interrupted", "child"],
      ["old", "completed", "old-child"],
    ]);
    expect([settled.active.totalCount, settled.terminal.totalCount]).toEqual([0, 2]);
  });

  it("re-reads section totals for any task that is not a loaded row", () => {
    const loaded: AgentSubagentOverview = {
      active: page([task]),
      terminal: page([{ ...task, id: "done", status: "completed" }], "after-done", 30),
    };
    const unseen = record({ id: "unseen", status: "running", updatedAt: "2026-10-13T21:00:00Z" });
    const patched = applyAgentRuntimeOverviewReport(loaded, unseen);
    expect([patched.active.totalCount, patched.terminal.totalCount]).toEqual([1, 30]);
    const read = { active: page([], null, 2), terminal: page([], null, 29) };
    const recounted = reconcileAgentRuntimeOverview(patched, read);
    expect([recounted.active.totalCount, recounted.terminal.totalCount]).toEqual([2, 29]);
    expect(recounted.active.items).toBe(patched.active.items);
  });

  it("counts a move once when its report arrives after a re-read that already saw it", () => {
    const other = { ...task, id: "other" };
    const loaded: AgentSubagentOverview = { active: page([task, other]), terminal: page([]) };
    const settled = {
      status: "completed",
      completedAt: "2026-10-13T20:00:09Z",
      updatedAt: "2026-10-13T20:00:09Z",
    } as const;
    const read: AgentSubagentOverview = {
      active: page([other]),
      terminal: page([{ ...task, ...settled }]),
    };

    const reconciled = reconcileAgentRuntimeOverview(loaded, read);
    const late = applyAgentRuntimeOverviewReport(reconciled, record(settled));

    expect([late.active.totalCount, late.terminal.totalCount]).toEqual([1, 1]);
    expect(late.active.items.map((item) => item.id)).toEqual(["other"]);
    expect(late.terminal.items.map((item) => item.id)).toEqual(["task"]);
  });

  it("keeps a newer report when a re-read was taken before it", () => {
    const settled = {
      ...task,
      status: "completed",
      updatedAt: "2026-10-13T20:00:09Z",
    } as const;
    const current: AgentSubagentOverview = { active: page([]), terminal: page([settled]) };
    const read: AgentSubagentOverview = { active: page([task]), terminal: page([]) };

    const reconciled = reconcileAgentRuntimeOverview(current, read);

    expect(reconciled.active.items).toEqual([]);
    expect(reconciled.terminal.items).toEqual([settled]);
    expect([reconciled.active.totalCount, reconciled.terminal.totalCount]).toEqual([0, 1]);
  });

  it("moves a reopened Antigravity batch back to Working without counting it twice", () => {
    const idle = record({
      origin: "provider_native",
      driver: "antigravity",
      status: "idle",
      completedAt: "2026-10-13T20:00:09Z",
      updatedAt: "2026-10-13T20:00:09Z",
    });
    const running = {
      ...idle,
      status: "running" as const,
      completedAt: null,
      updatedAt: "2026-10-13T20:00:10Z",
    };
    const before = { active: page([]), terminal: page([idle]) };
    const after = { active: page([running]), terminal: page([]) };

    const reported = applyAgentRuntimeOverviewReport(before, running);
    expect(reported).toEqual(after);
    expect(reconcileAgentRuntimeOverview(reported, before)).toEqual(after);
    expect(
      applyAgentRuntimeOverviewReport(reconcileAgentRuntimeOverview(before, after), running),
    ).toEqual(after);
  });

  it("ignores an older report and leaves unloaded pages to explicit paging", () => {
    const loaded: AgentSubagentOverview = {
      active: page([task], "after-task"),
      terminal: page([]),
    };
    expect(
      applyAgentRuntimeOverviewReport(
        loaded,
        record({ status: "completed", updatedAt: "2026-10-13T19:00:00Z" }),
      ),
    ).toBe(loaded);
    const older = applyAgentRuntimeOverviewReport(
      loaded,
      record({ id: "older", updatedAt: "2026-10-13T19:00:00Z" }),
    );
    expect(older.active.items.map((item) => item.id)).toEqual(["task"]);
    const newer = applyAgentRuntimeOverviewReport(
      loaded,
      record({ id: "newer", childThreadId: "newer-child", updatedAt: "2026-10-13T21:00:00Z" }),
    );
    expect(newer.active.items.map((item) => item.id)).toEqual(["newer", "task"]);
    expect(newer.active.nextCursor).toBe("after-task");
  });

  it("retains a loaded row when a metadata update leaves it behind the other loaded rows", () => {
    const newer = { ...task, id: "newer", updatedAt: "2026-10-13T20:00:10Z" };
    const older = { ...task, id: "older", updatedAt: "2026-10-13T20:00:05Z" };
    const loaded: AgentSubagentOverview = {
      active: page([newer, older], "after-older", 3),
      terminal: page([]),
    };

    const updated = applyAgentRuntimeOverviewReport(
      loaded,
      record({ id: "older", title: "Updated review", updatedAt: "2026-10-13T20:00:06Z" }),
    );

    expect(updated.active.items.map((item) => [item.id, item.title])).toEqual([
      ["newer", "Review"],
      ["older", "Updated review"],
    ]);
    expect(updated.active.nextCursor).toBe("after-older");
    expect(updated.active.totalCount).toBe(3);
  });

  it("refills a partly loaded section that settling rows left short of what was shown", () => {
    const working = (id: string) => ({ ...task, id, childThreadId: `${id}-child` });
    const loaded: AgentSubagentOverview = {
      active: page([working("a"), working("b"), working("c"), working("d")], "after-d"),
      terminal: page([]),
    };
    const shown = agentRuntimeOverviewWindow({ active: 0, terminal: 0 }, loaded);
    expect(agentRuntimeOverviewSectionsToRefill(loaded, shown)).toEqual([]);
    const settled = applyAgentRuntimeOverviewReport(
      loaded,
      record({
        id: "b",
        childThreadId: "b-child",
        status: "completed",
        updatedAt: "2026-10-13T21:00:00Z",
      }),
    );
    expect(agentRuntimeOverviewSectionsToRefill(settled, shown)).toEqual(["active"]);
    // With nothing left to read, a shorter section is simply complete.
    const exhausted = {
      ...settled,
      active: { ...settled.active, nextCursor: null, hasMore: false },
    };
    expect(agentRuntimeOverviewSectionsToRefill(exhausted, shown)).toEqual([]);
  });
});

it("labels a waiting child approval without turning an information question into approval", () => {
  const waiting = { ...task, status: "waiting" as const };
  expect(projectAgentRuntimeSubagent({ ...waiting, attention: "approval" })).toMatchObject({
    status: "waiting",
    statusSummary: "Needs approval",
    attentionKind: "approval",
  });
  expect(projectAgentRuntimeSubagent(waiting)).toMatchObject({
    status: "waiting",
    statusSummary: null,
  });
});

it("names the cause of a live child's automatic recovery and drops it once settled", () => {
  const recovery = {
    kind: "connection" as const,
    attempt: 3,
    maxAttempts: null,
    nextAttemptAt: "2026-10-13T20:01:00Z",
  };
  expect(projectAgentRuntimeSubagent({ ...task, recovery })).toMatchObject({
    status: "active",
    statusSummary: "Reconnecting",
  });
  expect(projectAgentRuntimeSubagent({ ...task, status: "failed", recovery })).toMatchObject({
    status: "done",
    statusSummary: "Failed",
  });
});

describe("Resident subagent turns", () => {
  const turn = (
    id: string,
    overrides: Partial<{
      childThreadId: string | null;
      status: AgentSubagentOverviewItem["status"];
      startedAt: string | null;
      completedAt: string | null;
    }> = {},
  ) => ({
    id,
    childThreadId: "child",
    status: "completed" as AgentSubagentOverviewItem["status"],
    startedAt: "2026-10-13T20:00:00Z",
    completedAt: "2026-10-13T20:01:00Z",
    ...overrides,
  });

  it("groups each child conversation's turns and keeps a native task on its own", () => {
    const groups = groupAgentRuntimeSubagentTurns([
      turn("first"),
      turn("native", { childThreadId: null, status: "running", completedAt: null }),
      turn("follow-up", {
        status: "running",
        startedAt: "2026-10-13T20:02:00Z",
        completedAt: null,
      }),
    ]);
    expect(
      groups.map(({ key, first, current, turns }) => [
        key,
        first.id,
        current.id,
        turns.map((entry) => entry.id),
      ]),
    ).toEqual([
      ["child", "first", "follow-up", ["first", "follow-up"]],
      ["native", "native", "native", ["native"]],
    ]);
  });

  it("presents a running turn before a queued one, and else the turn that settled last", () => {
    const running = turn("running", {
      status: "running",
      startedAt: "2026-10-13T20:02:00Z",
      completedAt: null,
    });
    const queued = turn("queued", {
      status: "pending",
      startedAt: "2026-10-13T20:03:00Z",
      completedAt: null,
    });
    expect(groupAgentRuntimeSubagentTurns([queued, running, turn("first")])[0]?.current.id).toBe(
      "running",
    );
    // A turn that started later can settle first; the latest outcome wins.
    const late = turn("late", {
      startedAt: "2026-10-13T20:02:00Z",
      completedAt: "2026-10-13T20:04:00Z",
    });
    const early = turn("early", {
      status: "cancelled",
      startedAt: "2026-10-13T20:03:00Z",
      completedAt: "2026-10-13T20:03:30Z",
    });
    expect(groupAgentRuntimeSubagentTurns([late, early])[0]?.current.id).toBe("late");
  });
});
