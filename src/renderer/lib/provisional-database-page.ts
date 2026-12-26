import {
  databaseGroupKeyForValue,
  evaluateDatabaseViewFilter,
  type DatabaseJsonValue,
  type DatabaseViewRules,
} from "../../shared/database-kernel";
import { scheduleValue } from "../../shared/page-schedule";
import { parseDataSourceId, parseDataSourcePropertyId } from "../../shared/database-identities";
import type {
  DataSourcePageRowV2,
  DataSourcePropertyRecordV2,
} from "../../shared/database-module-v2";
import { plainTextToPortableRichText } from "../../shared/block-documents/portable-rich-text";
import { effectiveDatabaseViewFilter } from "../../shared/database-view-rules";
import { summarizePageDescription } from "../../shared/page-summary";
import type { PageCreateInput, PageCreatePlacement } from "../../shared/types";
import type { WorkflowStatus } from "../../shared/workflow-status";

/** What a window knows about a Page it is creating, before Core has it. */
export interface ProvisionalDatabasePage {
  readonly pageId: string;
  readonly libraryId: string;
  readonly dataSourceId: string;
  /** The View whose manual order places the new Page; Core uses the Database's default View. */
  readonly databaseViewId: string;
  readonly placement: PageCreatePlacement;
  readonly title: string;
  readonly preview: string;
  readonly plainText: string;
  readonly createdAt: string;
  /** Every value Core writes with a new Page, including the empty ones. */
  readonly values: Readonly<Record<string, DatabaseJsonValue>>;
}

export const describeProvisionalDatabasePage = (
  target: Pick<
    ProvisionalDatabasePage,
    "pageId" | "libraryId" | "dataSourceId" | "databaseViewId" | "placement"
  >,
  status: WorkflowStatus,
  input: PageCreateInput,
): ProvisionalDatabasePage => {
  const { descriptionPreview } = summarizePageDescription(input.description ?? "");
  return {
    ...target,
    title: input.title,
    preview: descriptionPreview,
    plainText: descriptionPreview,
    createdAt: new Date().toISOString(),
    values: {
      status,
      priority: input.priority ?? null,
      estimate: input.estimate ?? null,
      tags: (input.tagOptions ?? []).map((option) => option.optionId).sort(),
      due_date: input.dueDate?.toISOString().slice(0, 10) ?? null,
      schedule: input.schedule ? scheduleValue(input.schedule.slot) : null,
    },
  };
};

/**
 * The row a View shows for a Page being created, or null when the View's
 * filter leaves it out. Core gives a new Page's values revision 1, so the
 * person can edit the row at once and Core still fences that edit correctly.
 */
export const provisionalDatabasePageRow = (
  page: ProvisionalDatabasePage,
  view: {
    readonly properties: readonly Pick<
      DataSourcePropertyRecordV2,
      "propertyId" | "valueType" | "lifecycle"
    >[];
    readonly rules: DatabaseViewRules;
    readonly groupPropertyId: string | null;
    readonly subgroupPropertyId: string | null;
  },
): DataSourcePageRowV2 | null => {
  const values: Record<string, DataSourcePageRowV2["values"][string]> = {};
  for (const property of view.properties) {
    const value = page.values[property.propertyId];
    if (value === undefined || property.lifecycle !== "active") continue;
    values[property.propertyId] = {
      propertyId: parseDataSourcePropertyId(property.propertyId),
      valueType: property.valueType,
      value,
      revision: 1,
    };
  }
  if (
    !evaluateDatabaseViewFilter(
      effectiveDatabaseViewFilter(view.rules),
      (propertyId) => values[propertyId]?.value,
    )
  )
    return null;
  const dataSourceId = parseDataSourceId(page.dataSourceId);
  const groupKey = (propertyId: string | null) =>
    propertyId === null ? null : databaseGroupKeyForValue(values[propertyId]?.value);
  return {
    page: {
      pageId: page.pageId,
      libraryId: page.libraryId,
      parent: { kind: "data_source", dataSourceId },
      lifecycle: "active",
      parentRevision: 1,
      metadataRevision: 1,
      documentId: page.pageId,
      documentGeneration: 0,
      documentHeadSeq: 0,
      title: page.title,
      richTitle: plainTextToPortableRichText(page.title),
      preview: page.preview,
      plainText: page.plainText,
      createdAt: page.createdAt,
      updatedAt: page.createdAt,
    },
    pageKey: null,
    membership: {
      membershipId: `provisional:${page.pageId}`,
      dataSourceId,
      revision: 1,
      createdAt: page.createdAt,
    },
    values,
    position: null,
    effectiveGroupKey: groupKey(view.groupPropertyId),
    effectiveSubgroupKey: groupKey(view.subgroupPropertyId),
    work: { unsatisfiedCount: 0, blockers: [], owner: null, assignee: null, autoStart: false },
    taskParent: {
      parentPageId: null,
      siblingRank: null,
      valueRevision: view.properties.some(
        (property) => property.propertyId === "task_parent" && property.lifecycle === "active",
      )
        ? 1
        : 0,
    },
  };
};
