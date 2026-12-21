import { viewLabel, propertyLabel, optionLabel, displayOptions } from "@/lib/database-labels";
import { getIntl, type IntlShape } from "@/lib/i18n";
import { presentPageTitle } from "./page-title-projection-store";
import { pageAssigneeFromGroupKey, pageAssigneeName, type Member } from "../../shared/work-graph";
import {
  databasePromotionReadIdentity,
  type DatabasePromotionReadEvidence,
} from "./database-promotion-read-evidence";
import {
  DEFAULT_WORKFLOW_STATUS_LABEL_MESSAGES,
  DEFAULT_WORKFLOW_STATUS,
  isWorkflowStatus,
  workflowStatusOrderForLayout,
} from "../../shared/workflow-status";
import type {
  DatabaseModuleReadSnapshotV2,
  DatabaseViewQueryResultV2,
  DataSourcePageRowV2,
  DataSourcePropertyRecordV2,
  LibraryDatabaseModuleReadSnapshotV2,
} from "../../shared/database-module-v2";
import type { DatabaseViewWindowSnapshot } from "../../shared/database-views";
import type {
  DatabaseJsonValue,
  DatabasePropertyValueType,
  DatabaseViewConditionalColor,
  DatabaseViewConditionalColorRule,
  DatabaseViewLayout,
  DatabaseViewPresentationConfig,
  DatabaseViewRules,
  EffectiveDatabaseView,
} from "../../shared/database-kernel";
import {
  evaluateDatabaseViewConditionalColor,
  stableStringifyDatabaseJson,
} from "../../shared/database-kernel";
import type { DatabaseId, DatabaseViewId, DataSourceId } from "../../shared/database-identities";
import { readDatabasePropertyOptions } from "./database-view-authoring";
import type { Estimate, Priority } from "./types";
import { isPriority } from "../../shared/priority";

const ESTIMATES = new Set<Estimate>(["xs", "s", "m", "l", "xl"]);

export interface DatabaseViewRenderModel {
  readonly search?: DatabaseViewWindowSnapshot["search"];
  readonly boundedRead?: DatabasePromotionReadEvidence | null;
  readonly routingContext: DatabaseViewRoutingContext;
  readonly libraryId: string;
  readonly databaseViewId: DatabaseViewId;
  readonly databaseId: DatabaseId;
  readonly dataSourceId: DataSourceId;
  readonly databaseName: string;
  readonly dataSourceName: string;
  readonly viewName: string;
  readonly storeEpoch: string;
  readonly commitSeq: number;
  readonly columns: readonly DatabaseViewRenderColumn[];
  readonly query: DatabaseViewQueryResultV2;
}

export interface PublishedDatabaseViewDefinitionPatch {
  readonly layout?: DatabaseViewLayout;
  readonly rules?: DatabaseViewRules;
  readonly presentation?: DatabaseViewPresentationConfig;
  /**
   * A narrow shared-decoration patch. Unlike a complete presentation
   * publication, this composes over the latest canonical presentation each
   * time the optimistic journal is replayed.
   */
  readonly conditionalColors?: readonly DatabaseViewConditionalColorRule[];
}

export type DatabaseViewRoutingContext =
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "library" };

export interface DatabaseViewRenderRow {
  readonly searchEvidence?: DataSourcePageRowV2["searchEvidence"];
  readonly pageId: string;
  readonly pageKey: string | null;
  /** Standard Parent Relation projection, distinct from structural Page ownership. */
  readonly parentPageId?: string;
  readonly siblingRank?: string;
  readonly taskParentValueRevision: number;
  readonly groupKey: string | null;
  readonly subgroupKey: string | null;
  readonly title: string;
  readonly preview: string;
  readonly plainText: string;
  readonly status?: import("../../shared/workflow-status").WorkflowStatus;
  readonly priority?: Priority;
  readonly estimate?: Estimate;
  readonly tags: readonly string[];
  readonly dueDate?: Date;
  readonly scheduledStart?: Date;
  readonly scheduledEnd?: Date;
  readonly assignee?: import("../../shared/work-graph").PageAssignee | null;
  readonly work?: {
    readonly turn?: import("../../shared/page-turn").PageTurn | null;
    readonly pullRequest?: import("../../shared/work-graph").WorkSummary["pullRequest"];
    readonly unsatisfiedCount: number;
    readonly firstBlocker: { readonly pageKey: string | null; readonly title: string } | null;
    readonly assignee: import("../../shared/work-graph").PageAssignee | null;
    readonly autoStart: boolean;
  };
  readonly documentGeneration: number;
  readonly documentHeadSeq: number;
  readonly metadataRevision: number;
  readonly createdAt: Date;
  readonly conditionalColor?: DatabaseViewConditionalColor | null;
}

export const databaseViewConditionalColorBackground = (
  color: DatabaseViewConditionalColor,
): string => `var(--conditional-color-${color}-background)`;

export const databaseViewConditionalColorBorder = (color: DatabaseViewConditionalColor): string =>
  `var(--conditional-color-${color}-border)`;

const CONDITIONAL_OPTION_COLORS = new Set<DatabaseViewConditionalColor>([
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
]);

/** Maps durable option colors onto the semantic background palette used by View surfaces. */
export const databaseViewConditionalColorForOption = (
  color: string | undefined,
): DatabaseViewConditionalColor | null => {
  const normalized = color?.trim().toLocaleLowerCase();
  if (!normalized) return null;
  if (normalized === "default") return null;
  if (normalized === "teal" || normalized === "cyan") return "green";
  return CONDITIONAL_OPTION_COLORS.has(normalized as DatabaseViewConditionalColor)
    ? (normalized as DatabaseViewConditionalColor)
    : null;
};

/**
 * Stable key of one independently paged group window: `key:<group>` for a
 * concrete group, `unassigned` for rows with an empty grouping value, and
 * `all` for ungrouped Views that page as a single flat window.
 */
export const UNGROUPED_SCOPE_KEY = "all";

export const groupScopeKeyForColumn = (groupKey: string | null): string =>
  groupKey === null ? "unassigned" : `key:${JSON.stringify(groupKey)}`;

export const groupScopeKeyForPath = (groupKey: string | null, subgroupKey: string | null): string =>
  subgroupKey === null
    ? groupScopeKeyForColumn(groupKey)
    : `${groupScopeKeyForColumn(groupKey)}/sub:${JSON.stringify(subgroupKey)}`;

/**
 * Group totals for the rows a surface presents. Core counts its canonical
 * rows, so a Page presented in another group, or already out of the View,
 * moves the totals with it: column counts, empty-column collapse and "Show
 * more" stay true to what is on screen.
 */
export const presentDatabaseGroupPagination = <
  Group extends { readonly loadedRows: number; readonly totalRows: number | null },
>(
  pagination: ReadonlyMap<string, Group>,
  canonicalRows: readonly DataSourcePageRowV2[],
  presentedRows: readonly DataSourcePageRowV2[],
): ReadonlyMap<string, Group> => {
  if (canonicalRows === presentedRows) return pagination;
  const deltas = new Map<string, number>();
  const count = (rows: readonly DataSourcePageRowV2[], step: 1 | -1) => {
    for (const row of rows) {
      const scopeKey = groupScopeKeyForPath(row.effectiveGroupKey, row.effectiveSubgroupKey);
      deltas.set(scopeKey, (deltas.get(scopeKey) ?? 0) + step);
    }
  };
  count(canonicalRows, -1);
  count(presentedRows, 1);
  if ([...deltas.values()].every((delta) => delta === 0)) return pagination;
  return new Map(
    [...pagination].map(([scopeKey, group]) => {
      const delta = deltas.get(scopeKey) ?? 0;
      return [
        scopeKey,
        delta === 0
          ? group
          : {
              ...group,
              loadedRows: Math.max(0, group.loadedRows + delta),
              totalRows: group.totalRows === null ? null : Math.max(0, group.totalRows + delta),
            },
      ] as const;
    }),
  );
};

export interface DatabaseViewRenderColumn {
  readonly id: string;
  readonly groupKey: string | null;
  readonly name: string;
  /** Pagination scope of this column's group window in the board store. */
  readonly scopeKey: string;
  readonly rows: readonly DatabaseViewRenderRow[];
}

const propertyById = (
  properties: readonly DataSourcePropertyRecordV2[],
  propertyId: string,
): DataSourcePropertyRecordV2 | null =>
  properties.find(
    (property) => property.lifecycle === "active" && property.propertyId === propertyId,
  ) ?? null;

const readValue = (
  row: DataSourcePageRowV2,
  property: DataSourcePropertyRecordV2 | null,
  valueType?: DatabasePropertyValueType,
): DatabaseJsonValue | undefined => {
  if (!property) return undefined;
  const value = row.values[property.propertyId];
  if (!value || (valueType && value.valueType !== valueType)) return undefined;
  return value.value;
};

const readNullableString = (
  row: DataSourcePageRowV2,
  property: DataSourcePropertyRecordV2 | null,
): string | undefined => {
  const value = readValue(row, property);
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

const readDate = (
  row: DataSourcePageRowV2,
  property: DataSourcePropertyRecordV2 | null,
): Date | undefined => {
  const value = readNullableString(row, property);
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

const readStringList = (
  row: DataSourcePageRowV2,
  property: DataSourcePropertyRecordV2 | null,
): string[] => {
  const value = readValue(row, property, "multi_select");
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
};

export const projectDataSourcePageRowToDatabaseViewRenderRow = (
  row: DataSourcePageRowV2,
  properties: readonly DataSourcePropertyRecordV2[],
  conditionalColors: readonly DatabaseViewConditionalColorRule[] = [],
  intl: IntlShape = getIntl(),
): DatabaseViewRenderRow => {
  const statusValue = readNullableString(row, propertyById(properties, "status"));
  const priorityValue = readNullableString(row, propertyById(properties, "priority"));
  const estimateValue = readNullableString(row, propertyById(properties, "estimate"));
  const dueDate = readDate(row, propertyById(properties, "due_date"));
  const scheduledStart = readDate(row, propertyById(properties, "scheduled_start"));
  const scheduledEnd = readDate(row, propertyById(properties, "scheduled_end"));
  const assignee = row.work.assignee;

  return {
    pageId: row.page.pageId,
    pageKey: row.pageKey,
    ...(row.searchEvidence ? { searchEvidence: row.searchEvidence } : {}),
    ...(row.taskParent.parentPageId
      ? {
          parentPageId: row.taskParent.parentPageId,
          ...(row.taskParent.siblingRank ? { siblingRank: row.taskParent.siblingRank } : {}),
        }
      : {}),
    taskParentValueRevision: row.taskParent.valueRevision,
    groupKey: row.effectiveGroupKey,
    subgroupKey: row.effectiveSubgroupKey,
    title: row.page.title || presentPageTitle("", intl),
    preview: row.page.preview,
    plainText: row.page.plainText,
    ...(isWorkflowStatus(statusValue) ? { status: statusValue } : {}),
    ...(isPriority(priorityValue) ? { priority: priorityValue } : {}),
    ...(estimateValue && ESTIMATES.has(estimateValue as Estimate)
      ? { estimate: estimateValue as Estimate }
      : {}),
    tags: readStringList(row, propertyById(properties, "tags")),
    ...(dueDate ? { dueDate } : {}),
    ...(scheduledStart ? { scheduledStart } : {}),
    ...(scheduledEnd ? { scheduledEnd } : {}),
    ...(assignee ? { assignee } : {}),
    work: {
      turn: row.work.turn,
      ...(row.work.pullRequest ? { pullRequest: row.work.pullRequest } : {}),
      unsatisfiedCount: row.work.unsatisfiedCount,
      firstBlocker: row.work.blockers[0]
        ? { pageKey: row.work.blockers[0].pageKey, title: row.work.blockers[0].title }
        : null,
      assignee: row.work.assignee,
      autoStart: row.work.autoStart,
    },
    documentGeneration: row.page.documentGeneration,
    documentHeadSeq: row.page.documentHeadSeq,
    metadataRevision: row.page.metadataRevision,
    createdAt: new Date(row.page.createdAt),
    conditionalColor: evaluateDatabaseViewConditionalColor(
      conditionalColors,
      (propertyId) => row.values[propertyId]?.value,
      (propertyId, optionId) => {
        const property = propertyById(properties, propertyId);
        const option = property
          ? readDatabasePropertyOptions(property).find((candidate) => candidate.id === optionId)
          : undefined;
        return databaseViewConditionalColorForOption(option?.color);
      },
    ),
  };
};

const hasStatusGroupContract = (
  query: DatabaseViewQueryResultV2,
  statusProperty: DataSourcePropertyRecordV2 | null,
  groupPropertyId: string | null,
): boolean => {
  if (!statusProperty) return false;
  if (groupPropertyId !== statusProperty.propertyId) {
    return false;
  }
  return query.rows.every((row) => {
    const value = readNullableString(row, statusProperty);
    return isWorkflowStatus(value) && row.effectiveGroupKey === value;
  });
};

export const buildDatabaseViewColumns = (
  query: DatabaseViewQueryResultV2,
  groupPropertyId: string | null,
  showEmptyGroups = true,
  members: readonly Member[] = [],
  intl: IntlShape = getIntl(),
): readonly DatabaseViewRenderColumn[] => {
  const statusGrouped = hasStatusGroupContract(
    query,
    propertyById(query.properties, "status"),
    groupPropertyId,
  );
  const rows = query.rows.map((row) => ({
    row,
    renderRow: projectDataSourcePageRowToDatabaseViewRenderRow(
      row,
      query.properties,
      query.view.config.presentation.conditionalColors,
      intl,
    ),
  }));
  if (!statusGrouped) {
    if (!groupPropertyId) {
      return [
        {
          id: DEFAULT_WORKFLOW_STATUS,
          groupKey: null,
          name: viewLabel(query.view, intl),
          scopeKey: UNGROUPED_SCOPE_KEY,
          rows: rows.map(({ renderRow }) => renderRow),
        },
      ];
    }
    const groupProperty = query.properties.find(
      (property) => property.propertyId === groupPropertyId && property.lifecycle === "active",
    );
    if (!groupProperty) {
      return [
        {
          id: DEFAULT_WORKFLOW_STATUS,
          groupKey: null,
          name: viewLabel(query.view, intl),
          scopeKey: UNGROUPED_SCOPE_KEY,
          rows: rows.map(({ renderRow }) => renderRow),
        },
      ];
    }
    const options = readDatabasePropertyOptions(groupProperty);
    const optionNames = new Map(
      options.map((option) => [option.id, optionLabel(groupProperty.propertyId, option, intl)]),
    );
    // Option order places groups; row order only places keys outside the registry.
    const rowGroupKeys = new Set(rows.map(({ row }) => row.effectiveGroupKey));
    const configuredGroupKeys = [
      ...options.map((option) => option.id).filter((id) => showEmptyGroups || rowGroupKeys.has(id)),
      ...rowGroupKeys,
    ].filter((key, index, all): key is string | null => all.indexOf(key) === index);
    const groupKeys = configuredGroupKeys.length > 0 ? configuredGroupKeys : [null];
    const groupName = (key: string | null): string => {
      if (key === null)
        return intl.formatMessage(
          { id: "lib.databaseViewRenderModel.emptyGroup", defaultMessage: "No {property}" },
          { property: propertyLabel(groupProperty, intl) },
        );
      if (groupProperty.valueType === "assignment")
        return pageAssigneeName(pageAssigneeFromGroupKey(key), members, intl.formatMessage);
      const optionName = optionNames.get(key);
      if (optionName) return optionName;
      if (groupProperty.valueType === "multi_select") {
        try {
          const optionIds = JSON.parse(key) as unknown;
          if (Array.isArray(optionIds) && optionIds.every((id) => typeof id === "string")) {
            return optionIds.map((id) => optionNames.get(id) ?? id).join(" · ");
          }
        } catch {
          // Unknown canonical group keys remain visible.
        }
      }
      if (key === "true")
        return intl.formatMessage({
          id: "lib.databaseViewRenderModel.checked",
          defaultMessage: "Checked",
        });
      if (key === "false")
        return intl.formatMessage({
          id: "lib.databaseViewRenderModel.unchecked",
          defaultMessage: "Unchecked",
        });
      return key;
    };
    return groupKeys.map((groupKey) => ({
      id: groupKey ?? `empty:${groupProperty.propertyId}`,
      groupKey,
      name: groupName(groupKey),
      scopeKey: groupScopeKeyForColumn(groupKey),
      rows: rows.flatMap(({ row, renderRow }) =>
        row.effectiveGroupKey === groupKey ? [renderRow] : [],
      ),
    }));
  }

  const statusProperty = propertyById(query.properties, "status");
  const options = statusProperty
    ? displayOptions("status", readDatabasePropertyOptions(statusProperty), intl)
    : [];
  const allWorkflowColumns = workflowStatusOrderForLayout(query.view.layout).map((id) => ({
    id,
    name:
      options.find((option) => option.id === id)?.name ??
      intl.formatMessage(DEFAULT_WORKFLOW_STATUS_LABEL_MESSAGES[id]),
  }));
  const workflowColumns = showEmptyGroups
    ? allWorkflowColumns
    : allWorkflowColumns.filter((column) =>
        rows.some(({ row }) => row.effectiveGroupKey === column.id),
      );
  return workflowColumns.map((column) => ({
    ...column,
    groupKey: column.id,
    scopeKey: groupScopeKeyForColumn(column.id),
    rows: rows.flatMap(({ row, renderRow }) =>
      row.effectiveGroupKey === column.id ? [renderRow] : [],
    ),
  }));
};

/**
 * Binds a model to the exact presentation coordinate rendered by a surface.
 * Personal presentation edits can render before their replacement Core
 * window reaches the shared store, so gesture compilation must not infer its
 * grouping and sorting semantics from the older durable snapshot.
 */
export const withEffectiveDatabaseView = (
  model: DatabaseViewRenderModel,
  effective: EffectiveDatabaseView,
  intl: IntlShape = getIntl(),
): DatabaseViewRenderModel => {
  const query = {
    ...model.query,
    view: {
      ...model.query.view,
      layout: effective.layout,
      config: {
        ...model.query.view.config,
        presentation: effective.presentation,
      },
    },
  };
  return {
    ...model,
    columns: buildDatabaseViewColumns(
      query,
      effective.presentation.group?.propertyId ?? null,
      true,
      [],
      intl,
    ),
    query,
  };
};

/**
 * Hands effective settings to durable View metadata while a receipt-fenced
 * optimistic journal waits for a canonical read to materialize the same
 * definition. Complete rules/presentation publications preserve the projection
 * already rendered by their personal override; a direct conditional-color
 * publication reprojects current rows because it has no Profile-local owner.
 */
export const withPublishedDatabaseViewDefinition = (
  model: DatabaseViewRenderModel,
  patch: PublishedDatabaseViewDefinitionPatch,
): DatabaseViewRenderModel => {
  const layout = patch.layout ?? model.query.view.layout;
  const presentation =
    patch.presentation === undefined && patch.conditionalColors === undefined
      ? undefined
      : {
          ...(patch.presentation ?? model.query.view.config.presentation),
          ...(patch.conditionalColors === undefined
            ? {}
            : { conditionalColors: patch.conditionalColors }),
        };
  const config = {
    ...model.query.view.config,
    ...(patch.rules === undefined ? {} : { rules: patch.rules }),
    ...(presentation === undefined ? {} : { presentation }),
  };
  if (
    layout === model.query.view.layout &&
    stableStringifyDatabaseJson(config) === stableStringifyDatabaseJson(model.query.view.config)
  ) {
    return model;
  }
  const query = {
    ...model.query,
    view: {
      ...model.query.view,
      layout,
      config,
    },
  };
  return {
    ...model,
    ...(patch.conditionalColors === undefined
      ? {}
      : {
          columns: buildDatabaseViewColumns(
            query,
            query.view.config.presentation.group?.propertyId ?? null,
            true,
          ),
        }),
    query,
  };
};

const queryFromSnapshot = (
  snapshot: DatabaseModuleReadSnapshotV2 | LibraryDatabaseModuleReadSnapshotV2,
): DatabaseViewQueryResultV2 => {
  if (snapshot.value.kind === "query") return snapshot.value.value;
  throw new Error("Database View read did not return a query");
};

export const buildDatabaseViewRenderModel = (
  snapshot: DatabaseModuleReadSnapshotV2 | LibraryDatabaseModuleReadSnapshotV2,
): DatabaseViewRenderModel => {
  const query = queryFromSnapshot(snapshot);
  if (
    query.database.libraryId !== snapshot.libraryId ||
    query.dataSource.libraryId !== snapshot.libraryId ||
    query.view.databaseId !== query.database.databaseId ||
    query.view.dataSourceId !== query.dataSource.dataSourceId
  ) {
    throw new Error("Database View query has mismatched Library resource identity");
  }
  const groupPropertyId = query.view.config.presentation.group?.propertyId ?? null;

  return {
    routingContext:
      "routingContext" in snapshot
        ? { kind: "library" }
        : { kind: "project", projectId: snapshot.projectId },
    libraryId: snapshot.libraryId,
    databaseViewId: query.view.viewId,
    databaseId: query.database.databaseId,
    dataSourceId: query.dataSource.dataSourceId,
    databaseName: query.database.name,
    dataSourceName: query.dataSource.name,
    viewName: query.view.name,
    storeEpoch: snapshot.storeEpoch,
    commitSeq: snapshot.commitSeq,
    columns: buildDatabaseViewColumns(query, groupPropertyId),
    query,
  };
};

export const buildDatabaseViewWindowRenderModel = (
  window: DatabaseViewWindowSnapshot<string | null>,
  options: {
    readonly windowKey?: string;
    readonly boundedRead?: DatabasePromotionReadEvidence | null;
  } = {},
): DatabaseViewRenderModel => {
  const model = buildDatabaseViewRenderModel({
    ...(window.projectId === null
      ? { routingContext: { kind: "library" as const } }
      : { projectId: window.projectId }),
    libraryId: window.libraryId,
    storeEpoch: window.storeEpoch,
    commitSeq: window.commitSeq,
    value: { kind: "query", value: window.query },
  });
  return {
    ...model,
    search: window.search,
    columns: buildDatabaseViewColumns(
      model.query,
      model.query.view.config.presentation.group?.propertyId ?? null,
      model.query.view.config.presentation.display.showEmptyGroups,
    ),
    boundedRead:
      options.boundedRead !== undefined
        ? options.boundedRead
        : {
            identity: window.search
              ? JSON.stringify([databasePromotionReadIdentity(model), window.search.query])
              : databasePromotionReadIdentity(model),
            windowKey: options.windowKey ?? "first-window",
            storeEpoch: window.storeEpoch,
            commitSeq: window.commitSeq,
            scopeKey: window.projection.scopeKey,
            pageIds: window.query.rows.map((row) => row.page.pageId),
          },
  };
};
