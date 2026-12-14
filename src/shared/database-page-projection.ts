import { parsePageAssignee, parsePageWork, projectCoreWorkSummary } from "./work-graph";
import { readDatabasePropertyOptions } from "./database-property-options";
import type {
  DatabaseContainerDescriptorV2,
  DatabaseViewRecordV2,
  DataSourceDescriptorV2,
  DatabaseViewQueryResultV2,
} from "./database-module-v2";
import type {
  BoardSummary,
  DatabasePage,
  DatabasePageSummary,
  Estimate,
  PageRunInTarget,
  Priority,
  RecurrenceConfig,
  ReminderConfig,
} from "./types";
import type { components } from "@nodex/core-protocol";
import {
  evaluateDatabaseViewRows,
  type DatabaseViewReadModel,
  type DatabaseViewWindowSnapshot,
  type ReadDatabaseViewReferenceInput,
} from "./database-views";
import {
  WORKFLOW_STATUS_ORDER,
  resolveWorkflowStatusName,
  isWorkflowStatus,
} from "./workflow-status";
import { isPriority } from "./priority";
import { assertValidPageInput } from "./page-input-validation";
import { projectCoreDatabaseQueryRow } from "./core-database-row-projection";
import { parseDataSourceOptionId } from "./database-identities";

type CoreDatabaseRowDetail = components["schemas"]["DatabaseRowDetail"];
type CoreDatabaseRowSummary = components["schemas"]["DatabaseRowSummary"];
type CoreDatabaseViewWindow = components["schemas"]["DatabaseViewWindow"];

const INTRINSIC_PROPERTY_KEYS = [
  "run.target",
  "run.localPath",
  "run.baseBranch",
  "run.worktreePath",
  "run.environmentPath",
  "schedule.isAllDay",
  "schedule.timezone",
  "recurrence.config",
  "reminders.config",
] as const;

const ESTIMATES = new Set<Estimate>(["xs", "s", "m", "l", "xl"]);
const RUN_TARGETS = new Set<PageRunInTarget>(["localProject", "newWorktree", "cloud"]);
const UNPOSITIONED_PAGE_ORDER = Number.MAX_SAFE_INTEGER;

type DatabasePropertyId =
  | "status"
  | "priority"
  | "estimate"
  | "tags"
  | "due_date"
  | "scheduled_start"
  | "scheduled_end"
  | "assignee";
type IntrinsicPropertyKey = (typeof INTRINSIC_PROPERTY_KEYS)[number];

export class DatabasePageProjectionError extends Error {
  constructor(
    readonly pageId: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`Database Page ${pageId} ${message}`, options);
    this.name = "DatabasePageProjectionError";
  }
}

const fail = (pageId: string, message: string, options?: ErrorOptions): never => {
  throw new DatabasePageProjectionError(pageId, message, options);
};

const requireCoreDatabaseValue = (
  row: CoreDatabaseRowSummary,
  propertyId: DatabasePropertyId,
): unknown => {
  if (Object.prototype.hasOwnProperty.call(row.database_values, propertyId)) {
    return row.database_values[propertyId];
  }
  return fail(row.page_id, `is missing Database Property ${propertyId}`);
};

const coreDatabaseValueOr = (
  row: CoreDatabaseRowSummary,
  propertyId: Exclude<DatabasePropertyId, "status">,
  fallback: null | readonly never[],
): unknown => {
  if (Object.prototype.hasOwnProperty.call(row.database_values, propertyId)) {
    return row.database_values[propertyId];
  }
  return fallback;
};

const requireCoreIntrinsicValue = (
  row: CoreDatabaseRowSummary,
  key: IntrinsicPropertyKey,
): unknown => {
  if (Object.prototype.hasOwnProperty.call(row.intrinsic_properties, key)) {
    return row.intrinsic_properties[key];
  }
  return fail(row.page_id, `is missing intrinsic Property ${key}`);
};

const coreNullableString = (
  row: CoreDatabaseRowSummary,
  label: string,
  value: unknown,
): string | undefined => {
  if (value === null) return undefined;
  if (typeof value === "string") return value;
  return fail(row.page_id, `${label} must be a string or null`);
};

const coreOptionalDate = (
  row: CoreDatabaseRowSummary,
  label: string,
  value: unknown,
): Date | undefined => {
  const text = coreNullableString(row, label, value);
  if (text === undefined) return undefined;
  const date = new Date(text);
  if (Number.isFinite(date.getTime())) return date;
  return fail(row.page_id, `${label} is not a valid date`);
};

const coreStringArray = (row: CoreDatabaseRowSummary, label: string, value: unknown): string[] => {
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return [...value].sort((left, right) => left.localeCompare(right));
  }
  return fail(row.page_id, `${label} must be an array of strings`);
};

const coreTagOptionIds = (row: CoreDatabaseRowSummary, value: unknown): string[] =>
  coreStringArray(row, "Database Property tags", value).map((optionId) => {
    try {
      return parseDataSourceOptionId({ propertyId: "tags", value: optionId });
    } catch (cause) {
      return fail(row.page_id, "has an invalid tag option identity", { cause });
    }
  });

const corePriority = (row: CoreDatabaseRowSummary, value: unknown): Priority | undefined => {
  const candidate = coreNullableString(row, "Database Property priority", value);
  if (candidate === undefined) return undefined;
  if (isPriority(candidate)) return candidate;
  return fail(row.page_id, "has an invalid priority");
};

const coreEstimate = (row: CoreDatabaseRowSummary, value: unknown): Estimate | undefined => {
  const candidate = coreNullableString(row, "Database Property estimate", value);
  if (candidate === undefined) return undefined;
  if (ESTIMATES.has(candidate as Estimate)) return candidate as Estimate;
  return fail(row.page_id, "has an invalid estimate");
};

const coreRunTarget = (row: CoreDatabaseRowSummary, value: unknown): PageRunInTarget => {
  const candidate = coreNullableString(row, "intrinsic Property run.target", value);
  if (candidate && RUN_TARGETS.has(candidate as PageRunInTarget)) {
    return candidate as PageRunInTarget;
  }
  return fail(row.page_id, "has an invalid run target");
};

const coreRecurrence = (
  row: CoreDatabaseRowSummary,
  value: unknown,
): RecurrenceConfig | undefined => {
  if (value === null) return undefined;
  if (typeof value === "object" && !Array.isArray(value)) {
    return value as RecurrenceConfig;
  }
  return fail(row.page_id, "intrinsic Property recurrence.config must be an object or null");
};

const coreReminders = (row: CoreDatabaseRowSummary, value: unknown): ReminderConfig[] => {
  if (
    Array.isArray(value) &&
    value.every(
      (item) => typeof item === "object" && item !== null && typeof item.offsetMinutes === "number",
    )
  ) {
    return value as ReminderConfig[];
  }
  return fail(row.page_id, "intrinsic Property reminders.config must be an array of reminders");
};

export const projectCoreDatabaseRowSummary = (
  row: CoreDatabaseRowSummary,
  order = row.position_order ?? UNPOSITIONED_PAGE_ORDER,
): DatabasePageSummary => {
  const statusValue = requireCoreDatabaseValue(row, "status");
  if (!isWorkflowStatus(statusValue)) {
    return fail(row.page_id, "has an invalid workflow status");
  }
  if (!Array.isArray(row.rich_title)) {
    return fail(row.page_id, "has an invalid rich title");
  }
  const isAllDay = requireCoreIntrinsicValue(row, "schedule.isAllDay");
  if (typeof isAllDay !== "boolean") {
    return fail(row.page_id, "intrinsic Property schedule.isAllDay must be a boolean");
  }
  const page: DatabasePageSummary = {
    id: row.page_id,
    pageKey: row.page_key ?? null,
    status: statusValue,
    archived: row.lifecycle === "archived",
    title: row.title,
    richTitle: row.rich_title,
    descriptionPreview: row.description_preview,
    descriptionLength: row.description_length,
    hasDescription: row.has_description,
    priority: corePriority(row, coreDatabaseValueOr(row, "priority", null)),
    estimate: coreEstimate(row, coreDatabaseValueOr(row, "estimate", null)),
    tags: coreTagOptionIds(row, coreDatabaseValueOr(row, "tags", [])),
    dueDate: coreOptionalDate(
      row,
      "Database Property due_date",
      coreDatabaseValueOr(row, "due_date", null),
    ),
    scheduledStart: coreOptionalDate(
      row,
      "Database Property scheduled_start",
      coreDatabaseValueOr(row, "scheduled_start", null),
    ),
    scheduledEnd: coreOptionalDate(
      row,
      "Database Property scheduled_end",
      coreDatabaseValueOr(row, "scheduled_end", null),
    ),
    isAllDay,
    recurrence: coreRecurrence(row, requireCoreIntrinsicValue(row, "recurrence.config")),
    reminders: coreReminders(row, requireCoreIntrinsicValue(row, "reminders.config")),
    scheduleTimezone: coreNullableString(
      row,
      "intrinsic Property schedule.timezone",
      requireCoreIntrinsicValue(row, "schedule.timezone"),
    ),
    assignee: parsePageAssignee(row.work.assignee),
    owner: row.work.owner ?? undefined,
    runInTarget: coreRunTarget(row, requireCoreIntrinsicValue(row, "run.target")),
    runInLocalPath: coreNullableString(
      row,
      "intrinsic Property run.localPath",
      requireCoreIntrinsicValue(row, "run.localPath"),
    ),
    runInBaseBranch: coreNullableString(
      row,
      "intrinsic Property run.baseBranch",
      requireCoreIntrinsicValue(row, "run.baseBranch"),
    ),
    runInWorktreePath: coreNullableString(
      row,
      "intrinsic Property run.worktreePath",
      requireCoreIntrinsicValue(row, "run.worktreePath"),
    ),
    runInEnvironmentPath: coreNullableString(
      row,
      "intrinsic Property run.environmentPath",
      requireCoreIntrinsicValue(row, "run.environmentPath"),
    ),
    pageWork: parsePageWork(row.intrinsic_properties["work"] ?? null),
    work: projectCoreWorkSummary(row.work),
    revision: row.metadata_revision,
    created: new Date(row.created_at),
    order,
  };
  try {
    assertValidPageInput(
      {
        priority: page.priority,
        estimate: page.estimate,
        tags: page.tags,
        dueDate: page.dueDate,
        scheduledStart: page.scheduledStart,
        scheduledEnd: page.scheduledEnd,
        isAllDay: page.isAllDay,
        recurrence: page.recurrence,
        reminders: page.reminders,
        scheduleTimezone: page.scheduleTimezone,
        assignee: page.assignee,
        runInTarget: page.runInTarget,
        runInLocalPath: page.runInLocalPath,
        runInBaseBranch: page.runInBaseBranch,
        runInWorktreePath: page.runInWorktreePath,
        runInEnvironmentPath: page.runInEnvironmentPath,
      },
      "update",
    );
  } catch (error) {
    return fail(row.page_id, "has invalid relational metadata", {
      cause: error,
    });
  }
  return page;
};

export const projectCoreDatabaseRowSummaries = (
  rows: readonly CoreDatabaseRowSummary[],
): readonly DatabasePageSummary[] => {
  const nextOrderByStatus = new Map<string, number>();
  return rows.map((row) => {
    const status = row.database_values.status;
    const order =
      typeof status === "string" ? (nextOrderByStatus.get(status) ?? 0) : UNPOSITIONED_PAGE_ORDER;
    if (typeof status === "string") {
      nextOrderByStatus.set(status, order + 1);
    }
    return projectCoreDatabaseRowSummary(row, order);
  });
};

/**
 * Adapts an already-bounded Core View window for renderer code that still uses
 * the query-shaped view model. It never performs or permits a full-row query.
 */
export const projectCoreDatabaseViewQuery = (
  window: CoreDatabaseViewWindow,
  libraryId: string,
  databaseDescriptor: DatabaseContainerDescriptorV2,
  sourceDescriptor: DataSourceDescriptorV2,
  view: DatabaseViewRecordV2,
): DatabaseViewQueryResultV2 => {
  return {
    database: databaseDescriptor.database,
    dataSource: sourceDescriptor.dataSource,
    view,
    properties: sourceDescriptor.properties,
    rows: window.rows.items.map((row) =>
      projectCoreDatabaseQueryRow(row, {
        libraryId,
        dataSourceId: sourceDescriptor.dataSource.dataSourceId,
        properties: sourceDescriptor.properties,
      }),
    ),
  };
};

export const projectCoreDatabaseViewBoard = (
  rows: readonly CoreDatabaseRowSummary[],
  statusOptions: readonly { readonly id: string; readonly name: string }[],
): BoardSummary => {
  const cards = projectCoreDatabaseRowSummaries(rows);
  return {
    columns: WORKFLOW_STATUS_ORDER.map((id) => ({
      id,
      name: resolveWorkflowStatusName(id, statusOptions),
      cards: cards.filter((card) => card.status === id),
    })),
  };
};

export const projectCoreDatabaseRowDetail = (detail: CoreDatabaseRowDetail): DatabasePage => ({
  ...projectCoreDatabaseRowSummary(detail.summary),
  description: detail.body_markdown,
});

/**
 * A View reference reads the same bounded window as the Board: its rows are the window's Page
 * summaries, never full Pages, so a reference needs no Page bodies.
 */
export const projectDatabaseViewReference = (
  window: DatabaseViewWindowSnapshot<string | null>,
  input: ReadDatabaseViewReferenceInput,
): DatabaseViewReadModel => {
  const model: DatabaseViewReadModel = {
    libraryId: window.libraryId,
    storeEpoch: window.storeEpoch,
    commitSeq: window.commitSeq,
    statusOptions: window.query.properties.flatMap((property) =>
      property.propertyId === "status" ? readDatabasePropertyOptions(property) : [],
    ),
    dataSourceId: window.dataSourceId,
    view: {
      ...window.view,
      projectId: input.routingContext.kind === "project" ? input.routingContext.projectId : null,
    },
    rows: inBoardGroupOrder(window),
  };
  const rows = evaluateDatabaseViewRows(model, {
    ...(input.hostBlockId ? { hostBlockId: input.hostBlockId } : {}),
  });
  if (rows === model.rows) return model;
  return { ...model, rows };
};

/**
 * Reads a window in its Board's order: option order places groups, and row order only places
 * keys outside the registry. A window arrives ordered by group key, not by option.
 */
const inBoardGroupOrder = (
  window: DatabaseViewWindowSnapshot<string | null>,
): DatabaseViewReadModel["rows"] => {
  const groupPropertyId = window.query.view.config.presentation.group?.propertyId;
  const property = window.query.properties.find(
    (candidate) => candidate.propertyId === groupPropertyId && candidate.lifecycle === "active",
  );
  if (!property) return window.rows;
  const rank = new Map<string | null, number>(
    readDatabasePropertyOptions(property).map((option, index) => [option.id, index]),
  );
  for (const row of window.rows) {
    if (!rank.has(row.groupKey)) rank.set(row.groupKey, rank.size);
  }
  return window.rows
    .map((row, index) => ({ row, index }))
    .sort(
      (left, right) =>
        rank.get(left.row.groupKey)! - rank.get(right.row.groupKey)! || left.index - right.index,
    )
    .map(({ row }) => row);
};
