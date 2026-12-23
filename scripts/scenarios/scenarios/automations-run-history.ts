import type { AutomationFailure } from "../../../src/shared/automation-failure";
import type { AutomationCreateInput } from "../../../src/shared/types";
import { createUuidV7 } from "../../../src/shared/uuid-v7";
import { parseScenarioFacts, type ScenarioDomainRecipe, type ScenarioFacts } from "../contracts";

export const AUTOMATIONS_RUN_HISTORY_SCENARIO_ID = "automations/run-history";
const revision = 2;
const counts = {
  growthOccurrences: 11,
  auditOccurrences: 3,
  releaseOccurrences: 0,
  openProblems: 1,
  consecutiveFailures: 2,
};

type RunHistoryFacts = ScenarioFacts & typeof counts;

export function requireAutomationsRunHistoryScenarioFacts(value: unknown): RunHistoryFacts {
  const facts = parseScenarioFacts(value);
  if (
    facts.scenarioId !== AUTOMATIONS_RUN_HISTORY_SCENARIO_ID ||
    facts.scenarioRevision !== revision ||
    Object.entries(counts).some(([key, count]) => (value as Record<string, unknown>)[key] !== count)
  )
    throw new Error(`Unexpected Automation history: ${JSON.stringify(value)}`);
  return value as RunHistoryFacts;
}

const modelOff: AutomationFailure = {
  stage: "admission",
  code: "model_off",
  params: { model: "GPT-6.1 Sol", agent: "Codex" },
  detail:
    "The saved model gpt-6.1-sol is turned off for Codex in this Profile. Choose an enabled model or turn it back on in Settings.",
};

export const automationsRunHistoryScenario: ScenarioDomainRecipe = {
  id: AUTOMATIONS_RUN_HISTORY_SCENARIO_ID,
  revision,
  parseFacts: requireAutomationsRunHistoryScenarioFacts,
  async materialize(port, workspace) {
    const project = await port.createProject({ name: "Nodex", sources: [workspace] });
    if (!project.defaultDatabaseViewId) throw new Error("The history Project needs a default View");
    // One Page every Automation here is about, and one that none is, for a Page's own Automations.
    const health = createUuidV7();
    const ideas = createUuidV7();
    await port.createPage({
      key: "health",
      pageId: health,
      operationId: createUuidV7(),
      projectId: project.id,
      status: "plan",
      title: "Project health",
      markdown: [
        "Where Nodex stands this week, kept up to date from its traffic, dependencies and releases.",
        "## Growth",
        "Landing page visits are up 38% week over week, mostly from one external article. Sign-up conversion is flat.",
        "## Dependencies",
        "Two dependencies have security updates. Both patches are compatible with the current lockfile.",
        "## Release notes",
        "- Lead with what people can now do.\n- Mention a security update only once its patch has shipped.\n- Leave out changes nobody outside the Project would notice.",
      ].join("\n\n"),
    });
    await port.createPage({
      key: "ideas",
      pageId: ideas,
      operationId: createUuidV7(),
      projectId: project.id,
      status: "plan",
      title: "Launch brief",
      markdown: "Who the next release is for, what it changes for them, and what is still open.",
    });
    const defaults = {
      kind: "cron",
      mode: "run",
      projectId: project.id,
      cwds: [workspace],
      executionEnvironment: "local",
      notificationPolicy: "when_reported",
      trigger: { kind: "clock", rrule: "FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0;BYSECOND=0" },
    } satisfies Omit<AutomationCreateInput, "name">;
    const growth = await port.createAutomation({
      ...defaults,
      name: "Nodex daily growth check",
      maintainedPageId: health,
      prompt:
        "Compare landing page traffic and sign-up conversion with last week. Report meaningful shifts and the likely source.",
      model: "gpt-6.1-sol",
      trigger: { kind: "clock", rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0" },
    });
    const latest = new Date();
    latest.setHours(9, 0, 0, 0);
    if (latest.getTime() + 90_000 > Date.now()) latest.setDate(latest.getDate() - 1);
    const daysAgo = (days: number) => {
      const date = new Date(latest);
      return date.setDate(date.getDate() - days);
    };
    await port.recordAutomationHistory(growth, {
      dueAt: daysAgo(9),
      outcome: {
        kind: "failed",
        failure: {
          stage: "running",
          code: "needs_input",
          params: {},
          detail: "Access to the analytics export required approval.",
        },
      },
    });
    const missed = daysAgo(8);
    await port.recordAutomationHistory(growth, {
      dueAt: missed,
      startedAt: missed + 42 * 60_000,
      outcome: { kind: "quiet" },
    });
    await port.recordAutomationHistory(growth, {
      dueAt: daysAgo(7),
      outcome: {
        kind: "reported",
        summary:
          "Landing page visits up 38% week over week, mostly from one external article.\nSign-up conversion is flat.",
      },
    });
    for (let day = 6; day >= 1; day--)
      await port.recordAutomationHistory(growth, {
        dueAt: daysAgo(day),
        outcome: { kind: "quiet" },
      });
    await port.failAutomationOccurrence(growth.id, "schedule", modelOff);
    await port.failAutomationOccurrence(growth.id, "manual", modelOff);

    const weekday = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][latest.getDay()];
    const audit = await port.createAutomation({
      ...defaults,
      name: "Weekly dependency audit",
      maintainedPageId: health,
      prompt: "Check the lockfile for security advisories and flag packages that need a patch.",
      trigger: {
        kind: "clock",
        rrule: `FREQ=WEEKLY;BYDAY=${weekday};BYHOUR=9;BYMINUTE=0;BYSECOND=0`,
      },
    });
    for (const day of [14, 7])
      await port.recordAutomationHistory(audit, {
        dueAt: daysAgo(day),
        outcome: { kind: "quiet" },
      });
    await port.recordAutomationHistory(audit, {
      dueAt: daysAgo(0),
      outcome: {
        kind: "reported",
        unread: true,
        summary:
          "Two dependencies have security updates. Both patches are compatible with the current lockfile.",
      },
    });
    const release = await port.createAutomation({
      ...defaults,
      initialStatus: "paused",
      name: "Release notes draft",
      runbookPageId: health,
      prompt:
        "Draft release notes from this week’s merged changes. Lead with what people can now do in Nodex.",
    });
    return {
      version: 1,
      scenarioId: AUTOMATIONS_RUN_HISTORY_SCENARIO_ID,
      scenarioRevision: revision,
      projectId: project.id,
      databaseViewId: project.defaultDatabaseViewId,
      pageIdsByKey: { health, ideas },
      entityIdsByKey: { growth: growth.id, audit: audit.id, release: release.id },
      minimumCommitSeq: 0,
      materializedAt: new Date().toISOString(),
    };
  },
  async inspect(port, manifest) {
    const ids = manifest.entityIdsByKey;
    if (!ids?.growth || !ids.audit || !ids.release) throw new Error("Missing history Automations");
    const problems = (await port.readInbox()).items.flatMap((item) =>
      item.problem?.kind === "automation_failing" && !item.problem.resolved_at_ms
        ? [item.problem]
        : [],
    );
    if (problems[0]?.scope !== ids.growth) throw new Error("Expected a growth check Problem");
    return requireAutomationsRunHistoryScenarioFacts({
      scenarioId: manifest.scenarioId,
      scenarioRevision: manifest.scenarioRevision,
      growthOccurrences: (await port.readAutomationHistory(ids.growth)).length,
      auditOccurrences: (await port.readAutomationHistory(ids.audit)).length,
      releaseOccurrences: (await port.readAutomationHistory(ids.release)).length,
      openProblems: problems.length,
      consecutiveFailures: problems[0].consecutive_failures,
    });
  },
};
