import { expect, test } from "vite-plus/test";
import { withCoreScenario } from "../../../scripts/scenarios/harness/core-scenario-harness";
import { AUTOMATIONS_RUN_HISTORY_SCENARIO_ID } from "../../../scripts/scenarios/scenarios/automations-run-history";

test("run history distinguishes missed work, quiet completions, reports and a new failure streak", async () => {
  await withCoreScenario(
    { scenarioId: AUTOMATIONS_RUN_HISTORY_SCENARIO_ID },
    async ({ seed, manifest }) => {
      const { growth, audit, release } = manifest.entityIdsByKey!;
      const tasks = await seed.readAutomations();
      expect(tasks).toHaveLength(3);
      expect(
        tasks.every(
          (task) =>
            task.projectId === manifest.projectId &&
            task.mode === "run" &&
            task.trigger.kind === "clock",
        ),
      ).toBe(true);
      expect(tasks.find((task) => task.id === release)?.status).toBe("PAUSED");
      const history = await seed.readAutomationHistory(growth!);
      expect(history.map((item) => item.outcome)).toEqual([
        "did_not_start",
        "did_not_start",
        ...Array(6).fill("quiet"),
        "reported",
        "quiet",
        "failed",
      ]);
      expect(history.slice(0, 2).map((item) => item.trigger)).toEqual(["manual", "schedule"]);
      for (const item of history.slice(0, 2)) {
        expect(item.failure).toMatchObject({
          stage: "admission",
          code: "model_off",
          params: { agent: "Codex", model: "GPT-6.1 Sol" },
        });
        expect(item.failure?.detail).toBeTruthy();
      }
      expect(history[8]?.runs[0]?.summary?.split("\n")).toHaveLength(2);
      const late = history[9]!;
      expect(late.createdAt - late.firstDueAt!).toBeGreaterThan(10 * 60_000);
      expect(history[10]?.failure).toMatchObject({ stage: "running", code: "needs_input" });
      const weekly = await seed.readAutomationHistory(audit!);
      expect(weekly.map((item) => item.outcome)).toEqual(["reported", "quiet", "quiet"]);
      expect(weekly[0]!.occurredAt - weekly[2]!.occurredAt).toBeGreaterThan(13 * 86_400_000);
      const attention = await seed.readAutomationAttention();
      expect(attention.flatMap((item) => item.unreadRuns)).toEqual([
        {
          runId: weekly[0]!.runs[0]!.runId,
          sessionId: weekly[0]!.runs[0]!.sessionId,
        },
      ]);
      expect(attention.find((item) => item.automationId === growth)?.problem).toMatchObject({
        consecutiveFailures: 2,
        failure: { code: "model_off" },
      });
    },
  );
});
