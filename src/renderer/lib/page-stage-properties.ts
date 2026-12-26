import { getIntl } from "@/lib/i18n";
import { parsePageAssignee } from "../../shared/work-graph";
import type { DatabaseJsonValue, DatabasePropertyValueType } from "../../shared/database-kernel";
import type {
  DatabasePagePropertyVisibilityV2,
  DataSourcePropertyRecordV2,
} from "../../shared/database-module-v2";
import {
  matchBuiltInDataSourceProperty,
  type BuiltInDataSourcePropertyRole,
} from "../../shared/data-source-built-ins";
import type { LibraryPageDetail, PageDetail } from "../../shared/page-detail";
import { isWorkflowStatus, type WorkflowStatus } from "../../shared/workflow-status";
import type { Estimate, Priority } from "../../shared/types";
import { parseDateValue } from "../../shared/date-value";
import { instantOf, slotStart } from "../../shared/page-schedule";
import { isPriority } from "../../shared/priority";
import { readRelationValuePreview } from "./data-source-relation-value";

const ESTIMATES = new Set<Estimate>(["xs", "s", "m", "l", "xl"]);

export interface PageStageDataSourceProperty {
  readonly property: DataSourcePropertyRecordV2;
  readonly value: DatabaseJsonValue;
  readonly valueRevision: number;
  readonly error: string | null;
  readonly pageVisibility: DatabasePagePropertyVisibilityV2;
}

export interface PageStageSemanticProperty<Value> {
  readonly item: PageStageDataSourceProperty;
  readonly value: Value | null;
}

export interface PageStageSemanticProperties {
  readonly status: PageStageSemanticProperty<WorkflowStatus> | null;
  readonly priority: PageStageSemanticProperty<Priority> | null;
  readonly estimate: PageStageSemanticProperty<Estimate> | null;
  readonly tags: PageStageSemanticProperty<readonly string[]> | null;
  readonly dueDate: PageStageSemanticProperty<Date> | null;
  readonly assignee: PageStageSemanticProperty<
    import("../../shared/work-graph").PageAssignee
  > | null;
}

export interface PageStageSemanticValues {
  readonly status?: WorkflowStatus;
  readonly priority?: Priority;
  readonly estimate?: Estimate;
  readonly tags?: readonly string[];
  readonly dueDate?: Date;
  readonly assignee?: import("../../shared/work-graph").PageAssignee;
}

export type PageStagePropertyEdit =
  | {
      readonly kind: "replace";
      readonly value: DatabaseJsonValue;
      readonly expectedValueRevision: number;
    }
  | {
      readonly kind: "create_option_and_select";
      readonly optionId: string;
      readonly name: string;
      readonly color?: string;
      readonly expectedPropertyRevision: number;
      readonly expectedValueRevision: number;
    }
  | {
      readonly kind: "patch_relation";
      readonly addPageIds: readonly string[];
      readonly removeEdgeIds: readonly string[];
    }
  | {
      readonly kind: "replace_one_relation";
      readonly targetPageId: string | null;
      readonly expectedValueRevision: number;
    }
  | {
      readonly kind: "patch_multi_select";
      readonly addOptionIds: readonly string[];
      readonly removeOptionIds: readonly string[];
    };

const emptyValue = (valueType: DatabasePropertyValueType): DatabaseJsonValue =>
  valueType === "multi_select" ? [] : null;

const invalidValueReason = (
  property: DataSourcePropertyRecordV2,
  value: DatabaseJsonValue,
): string | null => {
  if (value === null) return null;
  switch (property.valueType) {
    case "assignment": {
      try {
        parsePageAssignee(value);
        return null;
      } catch {
        return getIntl().formatMessage({
          id: "board.propertyValidation.member",
          defaultMessage: "Expected a Member or Agent",
        });
      }
    }
    case "text":
    case "select":
      return typeof value === "string"
        ? null
        : getIntl().formatMessage({
            id: "board.propertyValidation.text",
            defaultMessage: "Expected a text value",
          });
    case "number":
      return typeof value === "number" && Number.isFinite(value)
        ? null
        : getIntl().formatMessage({
            id: "board.propertyValidation.number",
            defaultMessage: "Expected a finite number",
          });
    case "checkbox":
      return typeof value === "boolean"
        ? null
        : getIntl().formatMessage({
            id: "board.propertyValidation.checkbox",
            defaultMessage: "Expected a checkbox value",
          });
    case "multi_select":
      return Array.isArray(value) && value.every((entry) => typeof entry === "string")
        ? null
        : getIntl().formatMessage({
            id: "board.propertyValidation.options",
            defaultMessage: "Expected a list of option IDs",
          });
    case "date":
      return parseDateValue(value)
        ? null
        : getIntl().formatMessage({
            id: "board.propertyValidation.date",
            defaultMessage: "Expected a date",
          });
    case "relation":
      return readRelationValuePreview(value)
        ? null
        : getIntl().formatMessage({
            id: "board.propertyValidation.relation",
            defaultMessage: "Expected a Relation preview",
          });
  }
};

export const buildPageStageDataSourceProperties = (
  detail: PageDetail | LibraryPageDetail,
): readonly PageStageDataSourceProperty[] => {
  if (detail.dataSourceContext.kind !== "member") return [];
  const context = detail.dataSourceContext;
  const layoutByProperty = new Map(
    context.pageLayout.entries.map((entry) => [entry.propertyId, entry] as const),
  );
  return context.properties
    .filter((property) => property.lifecycle === "active")
    .map((property) => {
      const current = context.values[property.propertyId];
      const value = current?.value ?? emptyValue(property.valueType);
      return {
        property,
        value,
        valueRevision: current?.revision ?? 0,
        error: invalidValueReason(property, value),
        pageVisibility: layoutByProperty.get(property.propertyId)?.visibility ?? "always_show",
      };
    })
    .sort((left, right) => {
      const leftRank =
        layoutByProperty.get(left.property.propertyId)?.rankKey ?? left.property.rankKey;
      const rightRank =
        layoutByProperty.get(right.property.propertyId)?.rankKey ?? right.property.rankKey;
      return leftRank.localeCompare(rightRank);
    });
};

const findBuiltInProperty = (
  properties: readonly PageStageDataSourceProperty[],
  propertyId: BuiltInDataSourcePropertyRole,
): PageStageDataSourceProperty | null =>
  properties.find((item) => matchBuiltInDataSourceProperty(item.property) === propertyId) ?? null;

const scalarSemantic = <Value extends string>(
  item: PageStageDataSourceProperty | null,
  isValue: (value: string) => value is Value,
): PageStageSemanticProperty<Value> | null => {
  if (!item) return null;
  return {
    item,
    value: typeof item.value === "string" && isValue(item.value) ? item.value : null,
  };
};

const dateSemantic = (
  item: PageStageDataSourceProperty | null,
): PageStageSemanticProperty<Date> | null => {
  if (!item) return null;
  if (item.error) return { item, value: null };
  const date = parseDateValue(item.value);
  return { item, value: date && instantOf(slotStart(date.slot)) };
};

export const readPageStageSemanticProperties = (
  properties: readonly PageStageDataSourceProperty[],
): PageStageSemanticProperties => {
  const status = scalarSemantic(findBuiltInProperty(properties, "status"), isWorkflowStatus);
  const priority = scalarSemantic(findBuiltInProperty(properties, "priority"), isPriority);
  const estimate = scalarSemantic(
    findBuiltInProperty(properties, "estimate"),
    (value): value is Estimate => ESTIMATES.has(value as Estimate),
  );
  const tagsItem = findBuiltInProperty(properties, "tags");
  const tags = tagsItem
    ? {
        item: tagsItem,
        value:
          !tagsItem.error && Array.isArray(tagsItem.value)
            ? tagsItem.value.filter((entry): entry is string => typeof entry === "string")
            : null,
      }
    : null;
  const assigneeItem = findBuiltInProperty(properties, "assignee");
  const assignee = assigneeItem
    ? {
        item: assigneeItem,
        value: assigneeItem.error ? null : parsePageAssignee(assigneeItem.value),
      }
    : null;
  return {
    status,
    priority,
    estimate,
    tags,
    dueDate: dateSemantic(findBuiltInProperty(properties, "due_date")),
    assignee,
  };
};

export const readPageDetailWorkflowStatus = (
  detail: PageDetail | LibraryPageDetail | null,
): WorkflowStatus | null => {
  if (!detail) return null;
  return (
    readPageStageSemanticProperties(buildPageStageDataSourceProperties(detail)).status?.value ??
    null
  );
};

export const pageStageSemanticValues = (
  semantic: PageStageSemanticProperties,
): PageStageSemanticValues => ({
  ...(semantic.status?.value ? { status: semantic.status.value } : {}),
  ...(semantic.priority?.value ? { priority: semantic.priority.value } : {}),
  ...(semantic.estimate?.value ? { estimate: semantic.estimate.value } : {}),
  ...(semantic.tags?.value ? { tags: semantic.tags.value } : {}),
  ...(semantic.dueDate?.value ? { dueDate: semantic.dueDate.value } : {}),
  ...(semantic.assignee?.value ? { assignee: semantic.assignee.value } : {}),
});
