import { describe, expect, test } from "vite-plus/test";
import type { Automation } from "@/lib/types";
import {
  buildAutomationCreateInput,
  buildAutomationUpdateInput,
  createAutomationId,
  createWorkbenchAutomationDraft,
  createWorkbenchAutomationDraftFromCreateInput,
  createWorkbenchAutomationDraftFromUpdateInput,
  formatWorkbenchAutomationDraftSaveTooltip,
  hasWorkbenchAutomationCreateDraftChanges,
  isWorkbenchAutomationDraftDirty,
  parseWorkbenchAutomationCwds,
  validateWorkbenchAutomationDraft,
  workbenchAutomationClockTrigger,
  type WorkbenchAutomationDraft,
} from "./workbench-automation-draft";

const clockTrigger = {
  ...workbenchAutomationClockTrigger("FREQ=DAILY"),
  nextRunAt: new Date(2026, 6, 9, 9, 30).getTime(),
} satisfies Automation["trigger"];

const eventTrigger = {
  kind: "event",
  filter: {
    sourceId: "source:github",
    repositories: ["team/repo"],
    events: ["check_failed"],
    labels: ["ci"],
    actorClass: "any",
  },
} satisfies Automation["trigger"];

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: "automation-1",
    automationRevision: 1,
    scope: { kind: "space" },
    ownerMemberId: "member-owner",
    conditionText: "Every day",
    trigger: clockTrigger,
    projectId: null,
    notificationPolicy: "when_reported",
    mode: "run",
    runbookPageId: null,
    runbookTitle: null,
    maintainedPageId: null,
    maintainedPageTitle: null,
    heldDecision: null,
    kind: "heartbeat",
    status: "ACTIVE",
    targetSessionId: "thread-1",
    name: "Daily standup",
    prompt: "Check the daily standup thread.",
    model: null,
    reasoningEffort: null,
    serviceTier: null,
    backendBinding: { driver: "codex", instanceId: "codex" },
    cwds: [],
    executionEnvironment: "worktree",
    localEnvironmentConfigPath: null,
    lastRunAt: null,
    readiness: null,
    createdAt: 100,
    updatedAt: 200,
    ...overrides,
  };
}

function makeEventAutomation(): Automation {
  return makeAutomation({
    kind: "cron",
    targetSessionId: null,
    projectId: "project",
    cwds: ["/tmp/project"],
    model: "gpt-5.5",
    trigger: eventTrigger,
    conditionText: "A check fails on main",
  });
}

describe("workbench automation draft", () => {
  test("builds event create and update inputs without clock fields", () => {
    const draft = createWorkbenchAutomationDraft({ automation: makeEventAutomation() });

    expect(draft.trigger).toEqual(eventTrigger);
    for (const payload of [
      buildAutomationCreateInput({ draft }),
      buildAutomationUpdateInput({ draft }),
    ]) {
      expect(payload?.trigger).toEqual(eventTrigger);
      const keys = new Set<string>();
      JSON.stringify(payload, (key, value: unknown) => {
        keys.add(key);
        return value;
      });
      expect(
        ["rrule", "timezone", "nextRunAt", "sourceCondition"].filter((key) => keys.has(key)),
      ).toEqual([]);
    }
  });

  test("a Heartbeat create input always starts with a clock draft", () => {
    const draft = createWorkbenchAutomationDraftFromCreateInput({
      kind: "heartbeat",
      name: "Follow up",
      prompt: "Check progress",
      targetSessionId: "session:resolved",
      trigger: eventTrigger,
    });

    expect(draft.trigger).toEqual(workbenchAutomationClockTrigger());
  });

  test("editing a target retains the Automation's scope and observed revision", () => {
    const automation = makeAutomation({
      scope: { kind: "project", projectId: "scope-project" },
      automationRevision: 7,
    });
    const draft = createWorkbenchAutomationDraft({ automation: automation });
    expect(
      buildAutomationUpdateInput({ draft: { ...draft, prompt: "Check the latest progress" } }),
    ).toMatchObject({ scope: automation.scope, expectedRevision: 7 });
  });

  test("a reviewed proposal cannot inherit Run from an omitted mode", () => {
    const automation = makeAutomation({
      mode: "ask_first",
      automationRevision: 7,
      trigger: { ...clockTrigger, timezone: "Asia/Tokyo" },
    });
    const draft = createWorkbenchAutomationDraftFromUpdateInput({
      automation: automation,
      update: {
        id: automation.id,
        expectedRevision: 7,
        kind: "heartbeat",
        status: "ACTIVE",
        name: automation.name,
        prompt: "Check the latest progress",
        trigger: { kind: "clock", rrule: "FREQ=WEEKLY" },
        targetSessionId: automation.targetSessionId,
      },
    });
    expect(draft.trigger).toEqual({ kind: "clock", rrule: "FREQ=WEEKLY", timezone: "Asia/Tokyo" });
    expect(buildAutomationUpdateInput({ draft })).toMatchObject({
      mode: "ask_first",
      ownerMemberId: automation.ownerMemberId,
      trigger: { kind: "clock", rrule: "FREQ=WEEKLY", timezone: "Asia/Tokyo" },
      scope: automation.scope,
    });
  });
  test("an unregistered Agent's Automation keeps its identity and omits model defaults", () => {
    const binding = { driver: "futureAgent", instanceId: "future-work" };
    const draft = createWorkbenchAutomationDraft({
      automation: makeAutomation({
        kind: "cron",
        targetSessionId: null,
        backendBinding: binding,
      }),
    });

    expect(draft).toMatchObject({ backendBinding: binding, model: "", reasoningEffort: "" });
  });

  test("saves a reviewed Claude profile with an unset model and effort", () => {
    const draft = createWorkbenchAutomationDraftFromCreateInput({
      kind: "cron",
      backendBinding: { driver: "claudeAgent", instanceId: "gateway" },
      name: "Review",
      prompt: "Check progress",
      trigger: { kind: "clock", rrule: "FREQ=DAILY" },
      projectId: "project",
      cwds: ["/workspace"],
      executionEnvironment: "local",
    });
    expect(buildAutomationCreateInput({ draft })).toMatchObject({
      backendBinding: { driver: "claudeAgent", instanceId: "gateway" },
      model: null,
      reasoningEffort: null,
      serviceTier: null,
    });
    const definition = makeAutomation({
      kind: "cron",
      targetSessionId: null,
      projectId: "project",
      cwds: ["/workspace"],
      backendBinding: { driver: "claudeAgent", instanceId: "gateway" },
      model: "vendor-sonnet",
      reasoningEffort: "max",
    });
    const edit = createWorkbenchAutomationDraft({ automation: definition });
    expect(isWorkbenchAutomationDraftDirty({ draft: edit, existing: definition })).toBe(false);
    const inherited = { ...definition, model: null, reasoningEffort: null };
    expect(
      isWorkbenchAutomationDraftDirty({
        draft: createWorkbenchAutomationDraft({ automation: inherited }),
        existing: inherited,
      }),
    ).toBe(false);
    expect(edit).toMatchObject({ model: "vendor-sonnet", reasoningEffort: "max" });
    edit.backendBinding = { driver: "claudeAgent", instanceId: "other" };
    expect(isWorkbenchAutomationDraftDirty({ draft: edit, existing: definition })).toBe(true);
  });

  test("retains a Claude heartbeat's exact profile and omits per-run model overrides", () => {
    const draft = createWorkbenchAutomationDraftFromCreateInput({
      kind: "heartbeat",
      backendBinding: { driver: "claudeAgent", instanceId: "gateway" },
      targetSessionId: "session",
      name: "Follow up",
      prompt: "Check progress",
      trigger: { kind: "clock", rrule: "FREQ=HOURLY" },
      model: "unused",
    });
    expect(buildAutomationCreateInput({ draft })).toMatchObject({
      backendBinding: { driver: "claudeAgent", instanceId: "gateway" },
      targetSessionId: "session",
      model: null,
      reasoningEffort: null,
      serviceTier: null,
    });
  });

  test("uses a revisioned replacement's omitted execution fields instead of inheriting a newer definition", () => {
    const draft = createWorkbenchAutomationDraftFromUpdateInput({
      update: {
        id: "automation-1",
        expectedRevision: 3,
        kind: "cron",
        status: "ACTIVE",
        projectId: null,
        executionEnvironment: "local",
        name: "Independent check",
        prompt: "Check progress",
        trigger: { kind: "clock", rrule: "FREQ=DAILY" },
      },
      automation: makeAutomation({
        kind: "cron",
        automationRevision: 4,
        scope: { kind: "space" },
        ownerMemberId: "member-owner",
        conditionText: "Every day",
        projectId: "project:newer",
        cwds: ["/newer"],
        model: "newer-model",
        serviceTier: "priority",
        localEnvironmentConfigPath: "/newer/environment.toml",
      }),
    });
    expect(draft).toMatchObject({
      projectId: null,
      expectedRevision: 3,
      cwds: [],
      model: "",
      serviceTier: "",
      localEnvironmentConfigPath: "",
    });
  });

  test.each([undefined, "every_run", "when_reported"] as const)(
    "keeps a reviewed Session target and notification policy %s",
    (notificationPolicy) => {
      const draft = createWorkbenchAutomationDraftFromCreateInput({
        kind: "heartbeat",
        name: "Follow up",
        prompt: "Check progress",
        trigger: { kind: "clock", rrule: "FREQ=DAILY" },
        targetSessionId: "session:original",
        ...(notificationPolicy !== undefined ? { notificationPolicy } : {}),
      });
      const payload = buildAutomationCreateInput({ draft });
      expect(payload).toMatchObject({ targetSessionId: "session:original" });
      expect(payload?.notificationPolicy).toBe(notificationPolicy);
      expect(Object.hasOwn(payload ?? {}, "notificationPolicy")).toBe(
        notificationPolicy !== undefined,
      );
    },
  );

  test("retains the proposal revision and target when a newer definition loads during review", () => {
    const draft = createWorkbenchAutomationDraftFromUpdateInput({
      update: {
        id: "automation-1",
        kind: "heartbeat",
        status: "PAUSED",
        expectedRevision: 3,
        name: "Follow up",
        prompt: "Check progress",
        trigger: { kind: "clock", rrule: "FREQ=DAILY" },
        targetSessionId: "session:original",
      },
      automation: makeAutomation({
        automationRevision: 4,
        scope: { kind: "space" },
        ownerMemberId: "member-owner",
        conditionText: "Every day",
        targetSessionId: "session:newer",
        notificationPolicy: "every_run",
      }),
    });
    const payload = buildAutomationUpdateInput({ draft });
    expect(payload).toMatchObject({
      expectedRevision: 3,
      targetSessionId: "session:original",
      status: "PAUSED",
    });
    expect(Object.hasOwn(payload ?? {}, "notificationPolicy")).toBe(false);
  });

  test("builds create payloads with normalized fields", () => {
    const draft = createWorkbenchAutomationDraft({ id: "automation-new" });
    draft.name = "  Weekly triage  ";
    draft.prompt = "  Triage the project queue.  ";
    draft.targetSessionId = " thread-alpha ";
    draft.trigger = workbenchAutomationClockTrigger(" FREQ=WEEKLY ");
    draft.projectId = "project";
    draft.cwds = ["/tmp/project"];
    draft.model = "gpt-5.5";
    draft.reasoningEffort = "high";

    const payload = buildAutomationCreateInput({ draft });

    expect(payload?.name).toBe("Weekly triage");
    expect(payload?.prompt).toBe("Triage the project queue.");
    expect(payload?.targetSessionId).toBe(null);
    expect(payload?.trigger).toEqual(workbenchAutomationClockTrigger("FREQ=WEEKLY"));
    expect(JSON.stringify(payload?.cwds)).toBe(JSON.stringify(["/tmp/project"]));
    expect(payload?.model).toBe("gpt-5.5");
    expect(payload?.reasoningEffort).toBe("high");
  });

  test("saves a new Codex Automation with an unset model", () => {
    const draft = createWorkbenchAutomationDraft({ id: "automation-new" });

    expect(hasWorkbenchAutomationCreateDraftChanges(draft)).toBe(false);
    expect(
      buildAutomationCreateInput({ draft: { ...draft, name: "Triage", prompt: "Check progress" } }),
    ).toMatchObject({ model: null, reasoningEffort: null, serviceTier: null });
  });

  test("builds update payloads and detects dirty edits", () => {
    const automation = makeAutomation();
    const draft = createWorkbenchAutomationDraft({ automation });
    expect(isWorkbenchAutomationDraftDirty({ draft, existing: automation })).toBe(false);

    draft.status = "PAUSED";
    expect(isWorkbenchAutomationDraftDirty({ draft, existing: automation })).toBe(true);

    const payload = buildAutomationUpdateInput({
      draft,
      id: automation.id,
    });
    expect(payload?.id).toBe("automation-1");
    expect(payload?.status).toBe("PAUSED");
  });

  test("counts only editable clock trigger fields as draft changes", () => {
    const clock = { ...workbenchAutomationClockTrigger("FREQ=DAILY"), timezone: "Asia/Tokyo" };
    const trigger = { ...clock, nextRunAt: clockTrigger.nextRunAt };
    const automation = makeAutomation({ trigger });
    const draft = createWorkbenchAutomationDraft({ automation });

    expect(isWorkbenchAutomationDraftDirty({ draft, existing: automation })).toBe(false);
    expect(
      isWorkbenchAutomationDraftDirty({
        draft,
        existing: { ...automation, trigger: { ...trigger, nextRunAt: null } },
      }),
    ).toBe(false);
    expect(
      isWorkbenchAutomationDraftDirty({
        draft: { ...draft, trigger: { ...clock, rrule: "FREQ=WEEKLY" } },
        existing: automation,
      }),
    ).toBe(true);
    expect(
      isWorkbenchAutomationDraftDirty({
        draft: { ...draft, trigger: { ...clock, timezone: "UTC" } },
        existing: automation,
      }),
    ).toBe(true);
  });

  test("round-trips a script trigger, requiring its command and a Project folder", () => {
    const scriptTrigger = {
      kind: "script",
      command: "scripts/new-issues.sh",
      intervalMs: 300_000,
      workingDirectory: "/tmp/project",
      nextCheckAt: 1_000,
    } satisfies Automation["trigger"];
    const automation = makeAutomation({
      kind: "cron",
      targetSessionId: null,
      projectId: "project",
      cwds: ["/tmp/project", "/tmp/other"],
      trigger: scriptTrigger,
    });
    const draft = createWorkbenchAutomationDraft({ automation });

    expect(isWorkbenchAutomationDraftDirty({ draft, existing: automation })).toBe(false);
    expect(buildAutomationUpdateInput({ draft })?.trigger).toEqual({
      kind: "script",
      command: "scripts/new-issues.sh",
      intervalMs: 300_000,
      workingDirectory: "/tmp/project",
    });
    // A folder that is no longer one of the chats' folders is left for Core to choose.
    expect(
      buildAutomationCreateInput({ draft: { ...draft, cwds: ["/tmp/other"] } })?.trigger,
    ).toEqual({ kind: "script", command: "scripts/new-issues.sh", intervalMs: 300_000 });
    expect(
      validateWorkbenchAutomationDraft({
        ...draft,
        projectId: null,
        cwds: [],
        executionEnvironment: "local",
        trigger: { ...draft.trigger, command: " " } as WorkbenchAutomationDraft["trigger"],
      }).missingRequirements,
    ).toEqual(["cwd", "script"]);
    // A heartbeat keeps its script; only an event trigger falls back to the clock.
    expect(
      createWorkbenchAutomationDraftFromCreateInput({
        kind: "heartbeat",
        name: "Inbox news",
        prompt: "Summarize",
        targetSessionId: "session",
        trigger: { kind: "script", command: "true", intervalMs: 60_000 },
      }).trigger,
    ).toEqual({ kind: "script", command: "true", intervalMs: 60_000, workingDirectory: null });
  });

  test("detects changes to a saved event filter", () => {
    const automation = makeEventAutomation();
    const draft = createWorkbenchAutomationDraft({ automation });

    expect(isWorkbenchAutomationDraftDirty({ draft, existing: automation })).toBe(false);
    const editedTrigger = {
      ...eventTrigger,
      filter: { ...eventTrigger.filter, labels: ["urgent"] },
    };
    expect(
      isWorkbenchAutomationDraftDirty({
        draft: { ...draft, trigger: editedTrigger },
        existing: automation,
      }),
    ).toBe(true);
  });

  test("accepts calendar RRULE text when building cron model updates", () => {
    const calendarRrule = "DTSTART;TZID=Asia/Shanghai:20260710T090000\nRRULE:FREQ=DAILY";
    const automation = makeAutomation({
      kind: "cron",
      targetSessionId: null,
      trigger: { ...clockTrigger, rrule: calendarRrule },
      model: "gpt-5.5",
      reasoningEffort: "medium",
      projectId: "project",
      cwds: ["/tmp/project"],
      executionEnvironment: "local",
    });
    const draft = createWorkbenchAutomationDraft({ automation });
    draft.model = "gpt-5.4";
    draft.reasoningEffort = "high";

    const validation = validateWorkbenchAutomationDraft(draft);
    const payload = buildAutomationUpdateInput({
      draft,
      id: automation.id,
    });

    expect(validation.canSave).toBe(true);
    expect(payload?.trigger).toMatchObject({ kind: "clock", rrule: calendarRrule });
    expect(payload?.model).toBe("gpt-5.4");
    expect(payload?.reasoningEffort).toBe("high");
  });

  test.each(["", "INTERVAL=2"])("rejects a clock schedule without a frequency (%j)", (rrule) => {
    const draft = createWorkbenchAutomationDraft({ automation: makeAutomation() });
    draft.trigger = workbenchAutomationClockTrigger(rrule);

    expect(validateWorkbenchAutomationDraft(draft)).toMatchObject({
      canSave: false,
      missingRequirements: ["schedule"],
    });
    expect(buildAutomationUpdateInput({ draft })).toBeNull();
  });

  test.each([
    ["condition", { conditionText: " " }],
    ["events", { trigger: { ...eventTrigger, filter: { ...eventTrigger.filter, events: [] } } }],
    ["cwd", { projectId: null, cwds: [], executionEnvironment: "local" }],
    ["cwd", { cwds: [] }],
    ["workspace", { cwds: ["/tmp/first", "/tmp/second"] }],
  ] satisfies Array<[string, Partial<WorkbenchAutomationDraft>]>)(
    "requires %s for an event Automation (%j)",
    (requirement, overrides) => {
      const draft = createWorkbenchAutomationDraft({ automation: makeEventAutomation() });
      const invalid = { ...draft, ...overrides };

      expect(validateWorkbenchAutomationDraft(invalid)).toMatchObject({
        canSave: false,
        missingRequirements: [requirement],
      });
      expect(buildAutomationCreateInput({ draft: invalid })).toBeNull();
    },
  );

  test("validates required name, prompt, project, and chat", () => {
    const draft = createWorkbenchAutomationDraft({ id: "automation-new" });
    draft.name = " ";
    expect(validateWorkbenchAutomationDraft(draft).canSave).toBe(false);

    draft.name = "Valid name";
    draft.prompt = " ";
    expect(validateWorkbenchAutomationDraft(draft).canSave).toBe(false);

    draft.prompt = "Run the report.";
    draft.projectId = "project";
    expect(validateWorkbenchAutomationDraft(draft).canSave).toBe(false);

    draft.cwds = ["/tmp/project"];
    expect(validateWorkbenchAutomationDraft(draft).canSave).toBe(true);

    draft.kind = "heartbeat";
    draft.targetSessionId = "";
    expect(validateWorkbenchAutomationDraft(draft).canSave).toBe(false);

    draft.targetSessionId = "thread-1";
    expect(validateWorkbenchAutomationDraft(draft).canSave).toBe(true);
  });

  test("formats reference-style disabled save tooltips from missing requirements", () => {
    const draft = createWorkbenchAutomationDraft({ id: "automation-new" });
    draft.trigger = workbenchAutomationClockTrigger("INTERVAL=2");

    expect(
      formatWorkbenchAutomationDraftSaveTooltip({
        draft,
        action: "create",
      }),
    ).toBe("Create title, add prompt, and fix the schedule to create");

    draft.name = "Weekly triage";
    draft.prompt = "Run the report.";
    draft.trigger = workbenchAutomationClockTrigger("FREQ=DAILY");
    draft.projectId = "project";
    draft.cwds = ["/tmp/project"];
    draft.model = "";

    expect(
      formatWorkbenchAutomationDraftSaveTooltip({
        draft,
        action: "save",
      }),
    ).toBe(null);

    draft.kind = "heartbeat";
    draft.model = "";
    draft.cwds = [];
    draft.targetSessionId = "";

    expect(
      formatWorkbenchAutomationDraftSaveTooltip({
        draft,
        action: "create",
      }),
    ).toBe("Select chat to create");

    draft.targetSessionId = "thread-1";
    expect(
      formatWorkbenchAutomationDraftSaveTooltip({
        draft,
        action: "create",
      }),
    ).toBe(null);
  });

  test("parses project inputs and prefixes generated ids", () => {
    expect(JSON.stringify(parseWorkbenchAutomationCwds(" /a, /b\n/c "))).toBe(
      JSON.stringify(["/a", "/b", "/c"]),
    );
    expect(createAutomationId(() => "abc").startsWith("automation-")).toBe(true);
  });

  test("detects meaningful create draft changes without counting generated ids", () => {
    const draft = createWorkbenchAutomationDraft({ id: "automation-new" });
    expect(hasWorkbenchAutomationCreateDraftChanges(draft)).toBe(false);

    draft.name = "Draft only";
    expect(hasWorkbenchAutomationCreateDraftChanges(draft)).toBe(true);

    draft.name = "";
    draft.projectId = "project";
    draft.cwds = ["/tmp/project"];
    expect(hasWorkbenchAutomationCreateDraftChanges(draft)).toBe(true);

    draft.cwds = [];
    draft.kind = "heartbeat";
    expect(hasWorkbenchAutomationCreateDraftChanges(draft)).toBe(true);
  });

  test("compares create drafts against their initial seed", () => {
    const initialDraft = createWorkbenchAutomationDraft({ id: "initial-id" });
    initialDraft.name = "Daily bug scan";
    initialDraft.prompt = "Scan recent commits.";
    initialDraft.trigger = workbenchAutomationClockTrigger("FREQ=DAILY");

    const draft = {
      ...initialDraft,
      id: "next-generated-id",
      cwds: [...initialDraft.cwds],
    };
    expect(hasWorkbenchAutomationCreateDraftChanges(draft, initialDraft)).toBe(false);

    draft.prompt = "Scan recent commits and CI failures.";
    expect(hasWorkbenchAutomationCreateDraftChanges(draft, initialDraft)).toBe(true);
  });
});

test("builds a projectless local task without borrowing a directory or Project", () => {
  const draft = createWorkbenchAutomationDraft();
  draft.name = "Daily review";
  draft.prompt = "Review updates";
  draft.model = "gpt-5.5";
  expect(buildAutomationCreateInput({ draft })).toMatchObject({
    projectId: null,
    cwds: [],
    executionEnvironment: "local",
  });
  draft.executionEnvironment = "worktree";
  expect(validateWorkbenchAutomationDraft(draft).canSave).toBe(false);
});

test("an ACP task keeps its exact instance and sends only options its model advertises", () => {
  const draft = createWorkbenchAutomationDraftFromCreateInput({
    kind: "cron",
    backendBinding: { driver: "acpRegistry", instanceId: "qoder-work" },
    name: "Nightly triage",
    prompt: "Triage new issues",
    trigger: { kind: "clock", rrule: "FREQ=DAILY" },
  });
  // No model is chosen for an ACP Agent; Codex's effort default never applies to it.
  expect(draft).toMatchObject({ model: "", reasoningEffort: "" });
  expect(validateWorkbenchAutomationDraft(draft).canSave).toBe(true);
  draft.model = "dfmodel";
  expect(buildAutomationCreateInput({ draft })).toMatchObject({
    backendBinding: { driver: "acpRegistry", instanceId: "qoder-work" },
    model: "dfmodel",
    reasoningEffort: null,
    serviceTier: null,
  });
});
