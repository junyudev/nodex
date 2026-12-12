import { describe, expect, test } from "vite-plus/test";
import {
  buildAutomationHeartbeatPrompt,
  buildCodexProjectlessThreadInstructions,
  buildAutomationRunPrompt,
  parseAutomationInboxItemDirective,
} from "./automation-prompt";
import type { Automation } from "../shared/types";

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: "daily-report",
    automationRevision: 1,
    scope: { kind: "space" },
    ownerMemberId: "member:owner",
    conditionText: "On the clock",
    projectId: null,
    targetSessionId: null,
    notificationPolicy: null,
    mode: "run",
    runbookPageId: null,
    runbookTitle: null,
    heldDecision: null,
    kind: "cron",
    status: "ACTIVE",
    name: "Daily report",
    prompt: "Summarize the repo.",
    trigger: {
      kind: "clock",
      rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
      timezone: "UTC",
      nextRunAt: null,
    },
    model: null,
    reasoningEffort: null,
    serviceTier: null,
    backendBinding: { driver: "codex", instanceId: "codex" },
    cwds: ["/repo/project"],
    executionEnvironment: "worktree",
    localEnvironmentConfigPath: null,
    lastRunAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("codex clock Automation runtime helpers", () => {
  test("builds the first turn prompt from the automation identity, previous run, and instructions", () => {
    const prompt = buildAutomationRunPrompt(
      makeAutomation({
        lastRunAt: Date.UTC(2026, 6, 8, 1, 2, 3),
      }),
    );

    expect(prompt).toBe(
      [
        "Automation: Daily report",
        "Automation ID: daily-report",
        "Last run: 2026-07-08T01:02:03.000Z",
        "",
        "Summarize the repo.",
      ].join("\n"),
    );
  });

  test("uses never for automations without a previous run", () => {
    const prompt = buildAutomationRunPrompt(makeAutomation());
    expect(prompt.includes("Last run: never")).toBe(true);
  });

  test("builds the heartbeat follow-up prompt with automation identity and current time", () => {
    const prompt = buildAutomationHeartbeatPrompt(
      makeAutomation({
        id: "follow-up",
        prompt: "Check whether the user needs another pass.",
      }),
      Date.UTC(2026, 6, 8, 13, 45, 0),
    );

    expect(prompt).toBe(
      [
        "<heartbeat>",
        "  <automation_id>follow-up</automation_id>",
        "  <current_time_iso>2026-07-08T13:45:00.000Z</current_time_iso>",
        "  <instructions>",
        "Check whether the user needs another pass.",
        "  </instructions>",
        "</heartbeat>",
      ].join("\n"),
    );
  });

  test("parses the final inbox item remark directive", () => {
    const directive = parseAutomationInboxItemDirective(
      ["Done.", '::inbox-item{title="PR comments addressed" summary="Ready for re-review"}'].join(
        "\n",
      ),
    );

    expect(directive?.title).toBe("PR comments addressed");
    expect(directive?.summary).toBe("Ready for re-review");
  });

  test("rejects comma-separated inbox item directive arguments", () => {
    const directive = parseAutomationInboxItemDirective(
      '::inbox-item{title="PR comments addressed", summary="Ready for re-review"}',
    );

    expect(directive).toBe(null);
  });

  test("requires inbox item directives to be on their own line", () => {
    const directive = parseAutomationInboxItemDirective(
      'Done. ::inbox-item{title="Inline" summary="Ignored"}',
    );

    expect(directive).toBe(null);
  });

  test("builds split projectless output instructions", () => {
    const instructions = buildCodexProjectlessThreadInstructions({
      cwd: "/Users/test/Documents/Nodex/2026-07-08/daily/work",
      outputDirectory: "/Users/test/Documents/Nodex/2026-07-08/daily/outputs",
      workspaceBrowserRoot: "/Users/test/Documents/Nodex",
    });

    expect(instructions.includes("### Projectless Chat")).toBe(true);
    expect(instructions.includes("Use work/ for intermediate files")).toBe(true);
    expect(instructions.includes("Documents/Nodex")).toBe(true);
    expect(instructions.includes("/Users/test/Documents/Nodex/2026-07-08/daily/outputs")).toBe(
      true,
    );
    expect(instructions.includes("Do not write directly in the home directory")).toBe(true);
  });
});
