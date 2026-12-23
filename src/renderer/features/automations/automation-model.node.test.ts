import { describe, expect, test } from "vite-plus/test";
import type {
  Automation,
  AutomationAttention,
  AutomationOccurrence,
  AutomationOccurrenceOutcome,
} from "@/lib/types";
import {
  applyOptimisticAutomationUpdate,
  applyOptimisticRunsRead,
  buildAutomationStatusUpdate,
} from "./automation-cache";
import {
  foldAutomationHistory,
  formatOccurrenceDetail,
  occurrenceCaughtUp,
} from "./automation-history";
import {
  buildAutomationRows,
  buildAutomationRunRows,
  deriveAutomationName,
  formatAutomationConfirmation,
  formatAutomationNextRunDate,
  formatAutomationSubtitle,
  unreadRunIdsForSession,
} from "./automation-model";

describe("automation cache", () => {
  const task: Automation = {
    id: "task",
    automationRevision: 3,
    scope: { kind: "space" },
    ownerMemberId: "member-owner",
    conditionText: "Every day",
    trigger: {
      kind: "clock",
      rrule: "FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      nextRunAt: 1,
    },
    kind: "cron",
    status: "ACTIVE",
    projectId: "project",
    targetSessionId: null,
    notificationPolicy: "when_reported",
    mode: "ask_first",
    runbookPageId: "page:runbook",
    runbookTitle: null,
    maintainedPageId: null,
    maintainedPageTitle: null,
    heldDecision: null,
    name: "Bump dependency versions",
    prompt: "Follow the runbook.",
    model: "gpt-6.1-sol",
    reasoningEffort: "high",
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

  describe("automation status updates", () => {
    test("pausing a clock task preserves its schedule and clears the optimistic next run", () => {
      const update = buildAutomationStatusUpdate(task, "PAUSED");
      expect(update).toMatchObject({ mode: "ask_first", runbookPageId: "page:runbook" });
      expect(update.trigger).toStrictEqual({
        kind: "clock",
        rrule: "FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      expect(applyOptimisticAutomationUpdate([task], update)?.[0]).toMatchObject({
        status: "PAUSED",
        trigger: { kind: "clock", nextRunAt: null },
        mode: "ask_first",
        runbookPageId: "page:runbook",
      });
    });

    test("pausing an event task sends and retains its event filter", () => {
      const trigger = {
        kind: "event",
        filter: {
          sourceId: "source:github",
          repositories: ["team/repo"],
          events: ["check_failed"],
          labels: ["ci"],
          actorClass: "any",
        },
      } satisfies Automation["trigger"];
      const eventTask: Automation = { ...task, trigger };

      const update = buildAutomationStatusUpdate(eventTask, "PAUSED");

      expect(update.trigger).toEqual(trigger);
      expect(applyOptimisticAutomationUpdate([eventTask], update)?.[0]).toMatchObject({
        status: "PAUSED",
        trigger,
      });
    });
  });

  test("marking runs read clears them from attention and leaves other runs unread", () => {
    const attention = (automationId: string, runIds: string[]): AutomationAttention => ({
      automationId,
      unreadRuns: runIds.map((runId) => ({ runId, sessionId: "chat" })),
      running: false,
      problem: null,
    });

    const next = applyOptimisticRunsRead(
      {
        items: [attention("heartbeat", ["beat-1", "beat-2"]), attention("cron", ["run"])],
        unreadTotal: 3,
      },
      ["beat-1", "beat-2"],
    );

    expect(next?.items.map((item) => item.unreadRuns.map((run) => run.runId))).toEqual([
      [],
      ["run"],
    ]);
    expect(next?.unreadTotal).toBe(1);
  });
});

describe("automation model", () => {
  const NOW = new Date(2026, 9, 16, 12, 0);

  const clockTrigger = {
    kind: "clock",
    rrule: "FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    nextRunAt: new Date(2026, 9, 19, 9, 0).getTime(),
  } satisfies Automation["trigger"];

  const eventTrigger = {
    kind: "event",
    filter: {
      sourceId: null,
      repositories: ["team/repo"],
      events: ["new_pr"],
      labels: [],
      actorClass: "any",
    },
  } satisfies Automation["trigger"];

  function task(overrides: Partial<Automation> = {}): Automation {
    return {
      id: "task",
      automationRevision: 1,
      scope: { kind: "space" },
      kind: "cron",
      status: "ACTIVE",
      projectId: null,
      targetSessionId: null,
      notificationPolicy: "when_reported",
      mode: "run",
      ownerMemberId: "member:owner",
      conditionText: "Every Monday at 9",
      trigger: clockTrigger,
      runbookPageId: null,
      runbookTitle: null,
      maintainedPageId: null,
      maintainedPageTitle: null,
      heldDecision: null,
      name: "Task",
      prompt: "Do the thing",
      model: null,
      reasoningEffort: null,
      serviceTier: null,
      backendBinding: { driver: "codex", instanceId: "codex" } as Automation["backendBinding"],
      cwds: [],
      executionEnvironment: "local",
      localEnvironmentConfigPath: null,
      lastRunAt: null,
      readiness: null,
      createdAt: 0,
      updatedAt: 0,
      ...overrides,
    };
  }

  function occurrence(
    id: string,
    outcome: AutomationOccurrenceOutcome,
    overrides: Partial<AutomationOccurrence> = {},
  ): AutomationOccurrence {
    return {
      id,
      automationId: "task",
      trigger: "schedule",
      mode: "run",
      occurredAt: 1_000,
      firstDueAt: 1_000,
      lastDueAt: 1_000,
      missedCount: 0,
      outcome,
      failure: null,
      attempts: 1,
      reason: null,
      matched: null,
      record: null,
      pageId: null,
      runs: [],
      archivedAt: null,
      createdAt: 1_000,
      settledAt: null,
      ...overrides,
    };
  }

  function run(
    runId: string,
    overrides: Partial<AutomationOccurrence["runs"][number]> = {},
  ): AutomationOccurrence["runs"][number] {
    return {
      runId,
      sessionId: `chat-${runId}`,
      pageId: null,
      sourceCwd: null,
      state: "quiet",
      summary: null,
      readAt: null,
      createdAt: 1_000,
      settledAt: null,
      ...overrides,
    };
  }

  const modelOff = {
    stage: "admission",
    code: "model_off",
    params: { model: "GPT-6.1 Sol", agent: "Codex" },
    detail: "gpt-6.1-sol on Codex is off in Settings → Agents.",
  } as const;

  describe("automation model", () => {
    test("Dry run describes its next dry run and keeps the Automation's saved time zone", () => {
      const automation = task({
        mode: "dry_run",
        trigger: {
          ...clockTrigger,
          timezone: "Asia/Tokyo",
          nextRunAt: Date.parse("2026-10-19T00:00:00Z"),
        },
      });
      expect(formatAutomationConfirmation(automation)).toMatch(/^Next dry run: Oct 19, 9:00 AM /u);
      expect(
        formatAutomationNextRunDate(
          Date.parse("2026-10-18T23:00:00Z"),
          new Date("2026-10-18T16:00:00Z"),
          "Asia/Tokyo",
        ),
      ).toBe("Today");
    });
    test("subtitles pair the next run date with the schedule, or say Paused", () => {
      expect(formatAutomationSubtitle(task(), NOW)).toBe("Oct 19 · Mondays at 9:00 AM");
      expect(formatAutomationSubtitle(task({ status: "PAUSED" }), NOW)).toBe(
        "Paused · Mondays at 9:00 AM",
      );
      expect(
        formatAutomationSubtitle(task({ trigger: { ...clockTrigger, nextRunAt: null } }), NOW),
      ).toBe("Mondays at 9:00 AM");
      expect(formatAutomationSubtitle(task({ trigger: eventTrigger }), NOW)).toBe("GitHub events");
      expect(formatAutomationNextRunDate(new Date(2026, 9, 16, 18).getTime(), NOW)).toBe("Today");
      expect(formatAutomationNextRunDate(new Date(2026, 9, 17, 9).getTime(), NOW)).toBe("Tomorrow");
    });

    test("a task that asks first says when a run is waiting for the user in the Inbox", () => {
      const heldDecision = {
        dispatchId: "dispatch",
        pageId: "page",
        inboxProjectId: null,
        firstScheduledFor: new Date(2026, 9, 12, 9).getTime(),
        lastScheduledFor: new Date(2026, 9, 12, 9).getTime(),
        missedCount: 0,
      };
      const waiting = task({ mode: "ask_first", heldDecision });
      expect(formatAutomationSubtitle(waiting, NOW)).toBe("Waiting in Inbox · Mondays at 9:00 AM");
      expect(formatAutomationConfirmation(waiting)).toBe(
        "A decision from this automation is waiting in the Inbox.",
      );
      expect(formatAutomationConfirmation(task({ mode: "ask_first" }))).toMatch(
        /^Next decision: .+\. It will wait in the Inbox\.$/u,
      );
      const [row] = buildAutomationRows({ automations: [waiting], attention: [], now: NOW });
      // A waiting run opens the folder even before the task has run.
      expect(row).toMatchObject({ asksFirst: true, waitingInInbox: true, canExpand: true });
    });

    test("sorts upcoming clock tasks before event tasks and paused tasks, filtered by status and name", () => {
      const automations = [
        task({ id: "event", name: "GitHub review", trigger: eventTrigger }),
        task({
          id: "paused",
          name: "Paused digest",
          status: "PAUSED",
          trigger: { ...clockTrigger, nextRunAt: null },
        }),
        task({
          id: "later",
          name: "Later",
          trigger: { ...clockTrigger, nextRunAt: new Date(2026, 9, 20).getTime() },
        }),
        task({
          id: "soon",
          name: "Soon",
          trigger: { ...clockTrigger, nextRunAt: new Date(2026, 9, 17).getTime() },
        }),
        task({ id: "gone", name: "Gone", status: "DELETED" }),
      ];
      const rows = (input: Parameters<typeof buildAutomationRows>[0]) =>
        buildAutomationRows(input).map((row) => row.automation.id);
      const base = { automations, attention: [], now: NOW };

      expect(rows(base)).toEqual(["soon", "later", "event", "paused"]);
      expect(rows({ ...base, filter: { active: false, paused: true } })).toEqual(["paused"]);
      expect(rows({ ...base, query: "DIGEST" })).toEqual(["paused"]);
    });

    test("a failing task says why it can't run and carries its open Problem", () => {
      const [row] = buildAutomationRows({
        automations: [task({ readiness: modelOff, lastRunAt: 1 })],
        attention: [
          {
            automationId: "task",
            unreadRuns: [{ runId: "run", sessionId: "chat" }],
            running: true,
            problem: {
              problemId: "problem",
              failure: modelOff,
              consecutiveFailures: 2,
              lastFailureAt: 2,
            },
          },
        ],
        now: NOW,
      });

      expect(row).toMatchObject({
        subtitle: "Can’t run · model off",
        cantRun: true,
        isRunning: true,
        hasUnreadRuns: true,
        canExpand: true,
      });
      expect(row?.problem?.consecutiveFailures).toBe(2);
      // A paused task makes no prediction about a run it won't attempt.
      const [paused] = buildAutomationRows({
        automations: [task({ status: "PAUSED", readiness: modelOff })],
        attention: [],
        now: NOW,
      });
      expect(paused).toMatchObject({ cantRun: false, subtitle: "Paused · Mondays at 9:00 AM" });
    });

    test("sidebar runs name their report or their outcome and open the chat they reached", () => {
      const rows = buildAutomationRunRows([
        occurrence("running", "running", {
          runs: [run("r1", { state: "running", sessionId: "chat-1" })],
        }),
        occurrence("reported", "reported", {
          runs: [run("r2", { state: "reported", summary: "## Traffic up 38%\nDetails" })],
        }),
        occurrence("failed", "did_not_start", { failure: modelOff }),
      ]);

      expect(
        rows.map((row) => [
          row.occurrenceId,
          row.title,
          row.sessionId,
          row.isUnread,
          row.isRunning,
        ]),
      ).toEqual([
        ["running", "Running", "chat-1", false, true],
        ["reported", "Traffic up 38%", "chat-r2", true, false],
        ["failed", "Didn’t start", null, false, false],
      ]);
    });

    test("a chat's unread runs are the reported runs it holds: every such beat of a heartbeat", () => {
      const attention: AutomationAttention[] = [
        {
          automationId: "heartbeat",
          unreadRuns: [
            { runId: "beat-1", sessionId: "chat" },
            { runId: "beat-2", sessionId: "chat" },
          ],
          running: false,
          problem: null,
        },
        {
          automationId: "cron",
          unreadRuns: [{ runId: "elsewhere", sessionId: "other-chat" }],
          running: false,
          problem: null,
        },
      ];

      expect(unreadRunIdsForSession(attention, "chat")).toEqual(["beat-1", "beat-2"]);
    });

    test("Heartbeats never expand because each opens its chat", () => {
      const [row] = buildAutomationRows({
        automations: [task({ kind: "heartbeat", targetSessionId: "chat", lastRunAt: 1 })],
        attention: [],
        now: NOW,
      });
      expect(row?.canExpand).toBe(false);
    });

    test("history folds streaks of quiet runs but always shows the newest on its own", () => {
      const history = [
        occurrence("q1", "quiet"),
        occurrence("q2", "quiet"),
        occurrence("q3", "quiet"),
        occurrence("q4", "quiet"),
        occurrence("f", "did_not_start", { failure: modelOff }),
        occurrence("q5", "quiet"),
        occurrence("q6", "quiet"),
        occurrence("n1", "not_matched"),
        occurrence("n2", "not_matched"),
        occurrence("n3", "not_matched"),
      ];

      expect(
        foldAutomationHistory(history).map((entry) =>
          entry.kind === "fold"
            ? `${entry.outcome}×${entry.occurrences.length}`
            : entry.occurrence.id,
        ),
      ).toEqual(["q1", "quiet×3", "f", "q5", "q6", "not_matched×3"]);
    });

    test("a run's line explains its failure, report, or a scheduled time it caught up on", () => {
      expect(formatOccurrenceDetail(occurrence("f", "did_not_start", { failure: modelOff }))).toBe(
        "GPT-6.1 Sol is off in Settings → Agents",
      );
      expect(
        formatOccurrenceDetail(
          occurrence("t", "failed", {
            failure: {
              stage: "running",
              code: "timed_out",
              params: { minutes: "14" },
              detail: null,
            },
          }),
        ),
      ).toBe("It ran longer than 14 minutes and was stopped");
      const late = occurrence("late", "quiet", {
        occurredAt: Date.parse("2026-12-01T01:00:00Z"),
        createdAt: Date.parse("2026-12-01T02:12:00Z"),
        settledAt: Date.parse("2026-12-01T02:16:00Z"),
        runs: [run("r", { state: "quiet", createdAt: Date.parse("2026-12-01T02:12:00Z") })],
      });
      expect(occurrenceCaughtUp(late)).toBe(true);
      expect(formatOccurrenceDetail(late, { timezone: "Asia/Singapore" })).toBe(
        "Caught up: Nodex wasn’t running at 9:00 AM · 4 minutes",
      );
    });

    test("a task created without a name is named after the first line of its instructions", () => {
      expect(deriveAutomationName("\n  Summarize   yesterday's merged PRs.\nThen post it.")).toBe(
        "Summarize yesterday's merged PRs",
      );
      expect(
        deriveAutomationName(
          "Review every open pull request in the repository and flag the ones that are stale or blocked",
        ),
      ).toBe("Review every open pull request in the repository and flag…");
      expect(deriveAutomationName("   ")).toBe("");
    });

    test("the confirmation names the next run, or points to task details without one", () => {
      expect(formatAutomationConfirmation(task({ trigger: eventTrigger }))).toBe(
        "This automation is saved.",
      );
      expect(formatAutomationConfirmation(task())).toMatch(/^Next run: Oct 19, 9:00 AM \S+\.$/u);
      expect(
        formatAutomationConfirmation(
          task({ status: "PAUSED", trigger: { ...clockTrigger, nextRunAt: null } }),
        ),
      ).toBe("This automation is paused.");
    });
  });
});
