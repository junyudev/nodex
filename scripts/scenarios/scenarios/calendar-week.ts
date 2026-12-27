import type { ScheduleIntent } from "../../../src/shared/page-schedule";
import { dayNumber, dayText, weekdayOf } from "../../../src/shared/page-schedule";
import {
  createCustomPropertyId,
  parseDatabaseViewId,
  type DataSourceOptionId,
  type DataSourcePropertyId,
} from "../../../src/shared/database-identities";
import type { DatabasePropertyValueMutationV2 } from "../../../src/shared/database-module-v2";
import { createUuidV7 } from "../../../src/shared/uuid-v7";
import type { WorkflowStatus } from "../../../src/shared/workflow-status";
import {
  parseScenarioFacts,
  type ScenarioDomainRecipe,
  type ScenarioFacts,
  type ScenarioManifest,
  type ScenarioSeedPort,
} from "../contracts";
import { WORK_AGENT } from "./nodex-coordination";

export const CALENDAR_WEEK_SCENARIO_ID = "calendar/week" as const;
export const CALENDAR_WEEK_SCENARIO_REVISION = 1 as const;

export interface CalendarWeekScenarioFacts extends ScenarioFacts {
  readonly launchPages: number;
  readonly homePages: number;
  readonly calendarViewId: string;
}

type SlotRecipe = readonly [number, string, number] | readonly [number, number];

type PageChange = Extract<
  ScheduleIntent,
  { readonly kind: "change_page_schedules" }
>["edits"][number]["change"];
type Repeat = NonNullable<Extract<PageChange, { readonly kind: "set" }>["repeat"]>;

/** Days count from the Monday of the week the scenario is made in. */
interface PlannedPage {
  readonly key: string;
  readonly title: string;
  /** What the Page says, as Markdown. */
  readonly body?: string;
  readonly status?: WorkflowStatus;
  readonly priority?: "p0-critical" | "p1-high" | "p2-medium" | "p3-low";
  readonly estimate?: "xs" | "s" | "m" | "l" | "xl";
  readonly due?: number;
  /** `[day, "HH:MM", minutes]`, or `[day, days]` for whole days. */
  readonly at?: SlotRecipe;
  readonly more?: readonly SlotRecipe[];
  readonly repeat?: Repeat;
  readonly reminders?: readonly number[];
  /** Times an Agent suggested and nobody answered yet. One that would have passed is tomorrow. */
  readonly suggest?: { readonly at: readonly SlotRecipe[]; readonly note: string };
  /** The Date Property that says when it goes out: a day, a moment or a span. */
  readonly publish?: (day: (offset: number) => string) => string;
}

const WEEKDAYS: Repeat = { frequency: "weekly", interval: 1, weekdays: [1, 2, 3, 4, 5] };

const LAUNCH: readonly PlannedPage[] = [
  {
    key: "standup",
    title: "Team standup",
    status: "doing",
    at: [0, "09:30", 15],
    repeat: WEEKDAYS,
    reminders: [5],
  },
  {
    key: "review",
    title: "Weekly launch review",
    body: `Same four questions every week, in this order.

- [ ] What moved since last Thursday?
- [ ] What is at risk?
- [ ] Who is waiting for whom?
- [ ] What are we dropping?`,
    status: "plan",
    priority: "p1-high",
    at: [3, "16:00", 60],
    repeat: { frequency: "weekly", interval: 1, weekdays: [4] },
  },
  {
    key: "positioning",
    title: "Write the launch post",
    body: `Lead with the week view: plan around the work you already have.

## Outline
- What changed, and why now
- Three short clips, one per idea
- A quote from the beta group

## Before it goes out
- [x] Agree on the headline
- [ ] Final screenshots
- [ ] Links checked`,
    status: "doing",
    priority: "p0-critical",
    estimate: "l",
    due: 4,
    at: [3, "10:00", 120],
    more: [[4, "10:00", 90]],
    publish: (day) => `${day(7)}T09:00`,
  },
  {
    key: "pricing",
    title: "Decide pricing page copy",
    body: `Two versions are left. Pick one, then hand it to design.

1. Per seat, billed yearly
2. Per team, up to ten people`,
    status: "plan",
    priority: "p1-high",
    estimate: "m",
    due: 3,
    at: [3, "13:30", 60],
    publish: (day) => day(6),
  },
  {
    key: "screenshots",
    title: "Capture product screenshots",
    status: "doing",
    estimate: "m",
    at: [3, "14:00", 90],
  },
  {
    key: "interviews",
    title: "Customer interview: onboarding",
    body: `45 minutes with a team lead who switched last month.

- How do they plan a week today?
- Where does the calendar stop matching the work?`,
    status: "plan",
    at: [4, "14:00", 45],
    reminders: [0, 15],
  },
  {
    key: "interviewNotes",
    title: "Summarize interview notes",
    status: "plan",
    at: [4, "14:30", 60],
  },
  { key: "metrics", title: "Agree on launch metrics", status: "done", at: [1, "11:00", 60] },
  {
    key: "beta",
    title: "Invite the beta group",
    status: "plan",
    priority: "p2-medium",
    at: [2, "15:00", 30],
  },
  { key: "conference", title: "Design conference", status: "plan", at: [1, 2] },
  { key: "freeze", title: "Release freeze", status: "plan", at: [5, 3] },
  { key: "support", title: "Support rota", status: "plan", at: [3, 1] },
  {
    key: "migrate",
    title: "Move docs to the new site",
    status: "review",
    estimate: "l",
    at: [0, "13:00", 150],
  },
  {
    key: "retro",
    title: "Sprint retro",
    status: "plan",
    at: [4, "16:30", 45],
    repeat: { frequency: "weekly", interval: 2, weekdays: [5] },
  },
  { key: "onNight", title: "Overnight data import", status: "plan", at: [2, "22:30", 180] },
  {
    key: "legal",
    title: "Get legal sign-off",
    body: `Terms and the privacy page changed. Both need one more read before Friday.`,
    status: "plan",
    priority: "p1-high",
    estimate: "s",
    due: 4,
    suggest: { at: [[4, "11:45", 30]], note: "Due Friday, and the morning is still free." },
  },
  {
    key: "faq",
    title: "Draft the FAQ",
    body: `- Can I bring my existing calendar?
- What happens to repeats when I move one?
- Who sees my schedule?`,
    status: "plan",
    estimate: "m",
    suggest: { at: [[1, "12:30", 90]], note: "The longest open stretch before the review." },
    publish: (day) => `${day(7)}/${day(8)}`,
  },
  {
    key: "demo",
    title: "Record a two-minute demo",
    status: "plan",
    priority: "p2-medium",
    estimate: "l",
    due: 7,
    publish: (day) => `${day(4)}T15:00/${day(4)}T16:30`,
  },
  { key: "partners", title: "Brief launch partners", status: "plan", estimate: "xs" },
  { key: "ideas", title: "Ideas for the next release", status: "triage" },
];

const HOME: readonly PlannedPage[] = [
  {
    key: "run",
    title: "Morning run",
    status: "plan",
    at: [0, "07:00", 45],
    repeat: { frequency: "weekly", interval: 1, weekdays: [1, 3, 5] },
  },
  {
    key: "dentist",
    title: "Dentist",
    body: "Bring the insurance card. Ask about the night guard.",
    status: "plan",
    at: [3, "11:30", 45],
    reminders: [60],
  },
  { key: "groceries", title: "Weekly groceries", status: "plan", at: [5, "10:00", 60] },
  { key: "passport", title: "Renew passport", status: "plan", estimate: "s", due: 10 },
  { key: "gift", title: "Pick a birthday present", status: "plan", due: 5 },
];

const localDay = (now: Date): string =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");

const seedDatabase = async (port: ScenarioSeedPort, projectId: string) => {
  const database = await port.readDatabase({
    projectId,
    read: { target: { kind: "project_default" }, mode: "database" },
  });
  if (!database.ok) throw new Error(database.error.message);
  if (database.value.value.kind !== "database") throw new Error("Expected a Database");
  const { views, dataSources } = database.value.value.value;
  const view = views.find((candidate) => candidate.isDefault);
  const source = dataSources[0];
  if (!view || !source) throw new Error("The Project has no default View");
  return { view, source, storeEpoch: database.value.storeEpoch };
};

const planPages = async (
  port: ScenarioSeedPort,
  projectId: string,
  pages: readonly PlannedPage[],
  monday: number,
  today: number,
): Promise<Record<string, string>> => {
  const { source, storeEpoch } = await seedDatabase(port, projectId);
  const slot = (at: SlotRecipe, first = monday) => {
    const day = dayText(Math.max(monday + at[0], first));
    return at.length === 2
      ? { start: day, length: at[1] }
      : { start: `${day}T${at[1]}`, length: at[2] };
  };
  const ids: Record<string, string> = {};
  for (const page of pages) {
    const pageId = createUuidV7();
    ids[page.key] = pageId;
    await port.createPage({
      key: page.key,
      pageId,
      operationId: createUuidV7(),
      projectId,
      status: page.status ?? "triage",
      title: page.title,
      markdown: page.body ?? "",
    });
  }
  const value = (
    page: PlannedPage,
    propertyId: string,
    input: { readonly option: string } | { readonly day: number },
  ): DatabasePropertyValueMutationV2 => ({
    pageId: ids[page.key]!,
    dataSourceId: source.dataSourceId,
    propertyId: propertyId as DataSourcePropertyId,
    edit: {
      kind: "replace",
      expectedValueRevision: 1,
      value:
        "option" in input
          ? { kind: "select", optionId: input.option as DataSourceOptionId }
          : { kind: "date", value: dayText(monday + input.day) },
    },
  });
  const values = pages.flatMap((page) => [
    ...(page.priority ? [value(page, "priority", { option: page.priority })] : []),
    ...(page.estimate ? [value(page, "estimate", { option: page.estimate })] : []),
    ...(page.due === undefined ? [] : [value(page, "due_date", { day: page.due })]),
  ]);
  const written = await port.applyDatabase({
    operationId: createUuidV7(),
    projectId,
    storeEpoch,
    actor: { kind: "scenario_seed" },
    operations: [{ kind: "edit_property_values", edits: values }],
  });
  if (!written.ok) throw new Error(written.error.message);

  const steps: readonly ((page: PlannedPage) => readonly PageChange[])[] = [
    (page) => (page.at ? [{ kind: "set", slot: slot(page.at), repeat: page.repeat ?? null }] : []),
    (page) => (page.more ?? []).map((at) => ({ kind: "add_occurrence", slot: slot(at) })),
    (page) => (page.reminders ? [{ kind: "set_reminders", reminders: [...page.reminders] }] : []),
    ({ suggest }) =>
      suggest
        ? [
            {
              kind: "propose",
              slots: suggest.at.map((at) => slot(at, today + 1)),
              note: suggest.note,
            },
          ]
        : [],
  ];
  for (const step of steps) {
    const edits = pages.flatMap((page) =>
      step(page).map((change) => ({ page_id: ids[page.key]!, change })),
    );
    if (edits.length > 0) await port.applySchedules({ kind: "change_page_schedules", edits });
  }
  return ids;
};

/** A Date Property on the launch, as a team that publishes would keep, with its values. */
const datePublishing = async (
  port: ScenarioSeedPort,
  projectId: string,
  ids: Readonly<Record<string, string>>,
  monday: number,
): Promise<DataSourcePropertyId> => {
  const { source, storeEpoch } = await seedDatabase(port, projectId);
  const propertyId = createCustomPropertyId();
  const apply = async (
    operations: Parameters<ScenarioSeedPort["applyDatabase"]>[0]["operations"],
  ) => {
    const applied = await port.applyDatabase({
      operationId: createUuidV7(),
      projectId,
      storeEpoch,
      actor: { kind: "scenario_seed" },
      operations,
    });
    if (!applied.ok) throw new Error(applied.error.message);
  };
  await apply([
    {
      kind: "put_property",
      dataSourceId: source.dataSourceId,
      propertyId,
      expectedDataSourceRevision: source.schemaRevision,
      expectedPropertyRevision: 0,
      name: "Publish",
      schema: { kind: "date", dateFormat: "relative", timeFormat: "twenty_four_hour" },
    },
  ]);
  await apply([
    {
      kind: "edit_property_values",
      edits: LAUNCH.flatMap(({ key, publish }) =>
        publish
          ? [
              {
                pageId: ids[key]!,
                dataSourceId: source.dataSourceId,
                propertyId,
                edit: {
                  kind: "replace" as const,
                  expectedValueRevision: 0,
                  value: {
                    kind: "date" as const,
                    value: publish((offset) => dayText(monday + offset)),
                  },
                },
              },
            ]
          : [],
      ),
    },
  ]);
  return propertyId;
};

/** What a calendar kept elsewhere shares: one weekly call, one trip and one lunch. */
const feedText = (day: (offset: number) => string): string => {
  const compact = (offset: number) => day(offset).replaceAll("-", "");
  const event = (uid: string, summary: string, ...lines: readonly string[]) => [
    "BEGIN:VEVENT",
    `UID:${uid}@calendar.invalid`,
    `DTSTAMP:${compact(0)}T000000Z`,
    `SUMMARY:${summary}`,
    ...lines,
    "END:VEVENT",
  ];
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Nodex//Calendar scenario//EN",
    "X-WR-CALNAME:Product team",
    ...event(
      "sync",
      "Design sync",
      `DTSTART:${compact(1)}T140000`,
      `DTEND:${compact(1)}T143000`,
      "RRULE:FREQ=WEEKLY",
      "LOCATION:Room 4",
      "URL:https://calendar.invalid/sync",
    ),
    ...event(
      "lunch",
      "Lunch with the press team",
      `DTSTART:${compact(3)}T123000`,
      `DTEND:${compact(3)}T133000`,
    ),
    ...event(
      "offsite",
      "Team offsite",
      `DTSTART;VALUE=DATE:${compact(8)}`,
      `DTEND;VALUE=DATE:${compact(10)}`,
    ),
    "END:VCALENDAR",
    "",
  ].join("\r\n");
};

const materializeCalendarWeek = async (
  port: ScenarioSeedPort,
  workspace: string,
): Promise<ScenarioManifest> => {
  const today = dayNumber(localDay(new Date()));
  const monday = today - ((weekdayOf(today) + 6) % 7);
  const launch = await port.createProject({ name: "Launch", sources: [workspace] });
  const home = await port.createProject({ name: "Home", sources: [workspace] });
  const launchPages = await planPages(port, launch.id, LAUNCH, monday, today);
  const homePages = await planPages(port, home.id, HOME, monday, today);
  const publishId = await datePublishing(port, launch.id, launchPages, monday);

  // One Page starts by itself when its time comes, which is always a day ahead.
  await port.applySchedules({
    kind: "change_page_schedules",
    edits: [
      {
        page_id: launchPages.partners!,
        change: {
          kind: "set",
          slot: { start: `${dayText(Math.max(monday + 4, today + 1))}T17:30`, length: 45 },
        },
      },
    ],
  });
  await port.setPageWork(launch.id, launchPages.partners!, {
    assignee: {
      kind: "agent",
      instance_id: WORK_AGENT.selection.instanceId,
      model: WORK_AGENT.selection.model,
      effort: WORK_AGENT.selection.effort,
    },
    auto_start: true,
  });
  await port.subscribeToCalendar?.({
    subscriptionId: createUuidV7(),
    url: "https://calendar.invalid/product-team.ics",
    feed: feedText((offset) => dayText(monday + offset)),
  });

  // Two Calendars beside the default View, as a person adds them from New view.
  const { view, storeEpoch } = await seedDatabase(port, launch.id);
  const calendarViewId = parseDatabaseViewId(createUuidV7());
  const created = await port.applyDatabase({
    operationId: createUuidV7(),
    projectId: launch.id,
    storeEpoch,
    actor: { kind: "scenario_seed" },
    operations: [
      {
        kind: "put_view",
        databaseId: view.databaseId,
        dataSourceId: view.dataSourceId,
        viewId: calendarViewId,
        expectedRevision: 0,
        name: "Calendar",
        layout: "calendar",
        config: {
          ...view.config,
          presentation: {
            ...view.config.presentation,
            calendar: { placeBy: "schedule", colorBy: "priority" },
          },
        },
        isDefault: false,
      },
      {
        kind: "put_view",
        databaseId: view.databaseId,
        dataSourceId: view.dataSourceId,
        viewId: parseDatabaseViewId(createUuidV7()),
        expectedRevision: 0,
        name: "Publishing",
        layout: "calendar",
        config: {
          ...view.config,
          presentation: { ...view.config.presentation, calendar: { placeBy: publishId } },
        },
        isDefault: false,
      },
    ],
  });
  if (!created.ok) throw new Error(created.error.message);
  return {
    version: 1,
    scenarioId: CALENDAR_WEEK_SCENARIO_ID,
    scenarioRevision: CALENDAR_WEEK_SCENARIO_REVISION,
    projectId: launch.id,
    databaseViewId: view.viewId,
    pageIdsByKey: { ...launchPages, ...homePages },
    entityIdsByKey: { calendarView: calendarViewId, homeProject: home.id },
    minimumCommitSeq: created.value.commitSeq,
    materializedAt: new Date().toISOString(),
  };
};

const requireCalendarWeekFacts = (value: unknown): CalendarWeekScenarioFacts => {
  parseScenarioFacts(value);
  const facts = value as CalendarWeekScenarioFacts;
  if (facts.launchPages !== LAUNCH.length || facts.homePages !== HOME.length) {
    throw new Error(`calendar/week facts are invalid: ${JSON.stringify(value)}`);
  }
  return facts;
};

export const calendarWeekScenario: ScenarioDomainRecipe = {
  id: CALENDAR_WEEK_SCENARIO_ID,
  revision: CALENDAR_WEEK_SCENARIO_REVISION,
  materialize: materializeCalendarWeek,
  inspect: async (port, manifest) => {
    const homeProjectId = manifest.entityIdsByKey?.homeProject;
    const calendarViewId = manifest.entityIdsByKey?.calendarView;
    if (!homeProjectId || !calendarViewId) throw new Error("calendar/week manifest is incomplete");
    const home = await seedDatabase(port, homeProjectId);
    const [launchBoard, homeBoard] = await Promise.all([
      port.readBoard(manifest.projectId, manifest.databaseViewId, manifest.minimumCommitSeq),
      port.readBoard(homeProjectId, home.view.viewId, manifest.minimumCommitSeq),
    ]);
    return requireCalendarWeekFacts({
      scenarioId: manifest.scenarioId,
      scenarioRevision: manifest.scenarioRevision,
      launchPages: launchBoard.totalRows,
      homePages: homeBoard.totalRows,
      calendarViewId,
    });
  },
  parseFacts: requireCalendarWeekFacts,
};
