import { describe, expect, test } from "vite-plus/test";
import {
  conversationGoalFromCodex,
  conversationGoalFromRuntime,
  conversationGoalToggleTarget,
  conversationGoalWorkedMs,
  selectConversationGoal,
} from "./conversation-goal";

type Projection = Parameters<typeof conversationGoalFromRuntime>[0];
type RuntimeGoal = NonNullable<Projection["providerThreads"][number]["goal"]>;
type RuntimeRun = Projection["runs"][number];

const REPORTED_AT = "2026-12-20T03:00:00.000Z";
const REPORTED_AT_MS = Date.parse(REPORTED_AT);

function projection(input: {
  readonly driver?: string;
  readonly goal: RuntimeGoal | null;
  readonly runs?: readonly Pick<RuntimeRun, "id" | "status" | "startedAt">[];
  readonly active?: boolean;
}): Projection {
  return {
    thread: { activeProviderThreadId: input.active === false ? null : "provider-thread:1" },
    providerThreads: [
      { id: "provider-thread:1", driver: input.driver ?? "codex", goal: input.goal },
    ],
    runs: input.runs ?? [],
  } as unknown as Projection;
}

const codexGoal = (overrides: Partial<RuntimeGoal> = {}): RuntimeGoal =>
  ({
    objective: "Ship the camera pipeline at a steady 30 fps",
    status: "active",
    tokensUsed: 1200,
    tokenBudget: null,
    timeUsedSeconds: 60,
    updatedAt: REPORTED_AT,
    ...overrides,
  }) as RuntimeGoal;

describe("conversation goal", () => {
  test("a Runtime chat shows the goal of the Agent carrying it now", () => {
    expect(conversationGoalFromRuntime(projection({ goal: codexGoal(), active: false }))).toBe(
      null,
    );
    const goal = conversationGoalFromRuntime(
      projection({ goal: codexGoal({ status: "usage_limited" }) }),
    );
    expect(goal).toMatchObject({
      objective: "Ship the camera pipeline at a steady 30 fps",
      status: "usageLimited",
      reportedAtMs: REPORTED_AT_MS,
      timeUsedSeconds: 60,
    });
  });

  test("an active goal's clock runs only while a Run works on it", () => {
    const now = REPORTED_AT_MS + 30_000;
    const idle = conversationGoalFromRuntime(
      projection({
        goal: codexGoal(),
        runs: [{ id: "run:1", status: "completed", startedAt: REPORTED_AT }],
      }),
    )!;
    // A goal left active across a restart must not appear to make progress on its own.
    expect(idle.working).toBe(false);
    expect(conversationGoalWorkedMs(idle, now)).toBe(60_000);

    const working = conversationGoalFromRuntime(
      projection({
        goal: codexGoal(),
        runs: [{ id: "run:2", status: "running", startedAt: REPORTED_AT }],
      }),
    )!;
    expect(working.working).toBe(true);
    expect(conversationGoalWorkedMs(working, now)).toBe(90_000);
    // Clock skew never runs the time backwards past the Agent's own report.
    expect(conversationGoalWorkedMs(working, REPORTED_AT_MS - 5_000)).toBe(60_000);
  });

  test("Claude goals offer clear but never pause or resume", () => {
    // Claude Code reads any other `/goal` text as a new condition, so a pause would replace the goal.
    const claude = conversationGoalFromRuntime(
      projection({
        driver: "claudeAgent",
        goal: {
          objective: "All tests pass",
          status: "active",
          checks: 2,
          lastCheck: "3 failing",
        } as RuntimeGoal,
      }),
    )!;
    expect(claude.controls).toEqual({ pauseResume: false, clear: true, edit: false });
    expect(conversationGoalToggleTarget(claude)).toBe(null);
    expect(claude).toMatchObject({ checks: 2, lastCheck: "3 failing", timeUsedSeconds: null });
    expect(conversationGoalWorkedMs(claude, Date.now())).toBe(null);

    const codex = conversationGoalFromRuntime(
      projection({ goal: codexGoal({ status: "blocked" }) }),
    )!;
    expect(conversationGoalToggleTarget(codex)).toBe("active");
    const other = conversationGoalFromRuntime(
      projection({ driver: "opencode", goal: codexGoal() }),
    )!;
    expect(other.controls).toEqual({ pauseResume: false, clear: false, edit: false });
  });

  test("a completed goal belongs to the latest Run started by the time it was reported", () => {
    const goal = conversationGoalFromRuntime(
      projection({
        goal: codexGoal({ status: "complete" }),
        runs: [
          { id: "run:later", status: "completed", startedAt: "2026-12-20T03:10:00.000Z" },
          { id: "run:goal", status: "completed", startedAt: "2026-12-20T02:40:00.000Z" },
          { id: "run:earlier", status: "completed", startedAt: "2026-12-20T01:00:00.000Z" },
        ],
      }),
    )!;
    expect(goal.achievedTurnId).toBe("run:goal");
  });

  test("native Codex conversations keep their goal in its own shape", () => {
    const threadGoal = {
      threadId: "thread:1",
      objective: "Refactor the parser",
      status: "paused",
      tokenBudget: 10_000,
      tokensUsed: 2_000,
      timeUsedSeconds: 30,
      createdAt: 1,
      updatedAt: 2,
    } as const;
    expect(selectConversationGoal({ threadGoal })).toEqual(conversationGoalFromCodex(threadGoal));
    // A Runtime chat's own report wins, including its report that there is no goal.
    expect(selectConversationGoal({ goal: null, threadGoal })).toBe(null);
    expect(conversationGoalFromCodex(threadGoal).reportedAtMs).toBe(2_000);
  });
});
