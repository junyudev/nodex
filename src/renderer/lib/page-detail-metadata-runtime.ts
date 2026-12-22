import { parsePageAssignee, parsePageWork, withPageAssignee } from "../../shared/work-graph";
import type {
  BlockPropertyFieldMutationV2,
  BlockPropertyJsonValueV2,
  LibraryBlockPropertyMutationCommandResultV2,
  BlockPropertyMutationCommandResultV2,
  LibraryBlockPropertyMutationRequestV2,
} from "../../shared/block-property-mutations-v2";
import {
  stableStringifyBlockPropertyJsonV2,
  type BlockPropertyMutationFieldResultV2,
} from "../../shared/block-property-mutations-v2";
import { createUuidV7 } from "../../shared/uuid-v7";
import {
  parseDataSourceId,
  parseDataSourceOptionId,
  parseDataSourcePropertyId,
  type DataSourceOptionId,
} from "../../shared/database-identities";
import { BUILT_IN_DATA_SOURCE_PROPERTY_DEFINITIONS } from "../../shared/data-source-built-ins";
import {
  type DatabaseApplyOperationV2,
  type DatabasePropertyValueInputV2,
  type LibraryDatabaseApplyResultV2,
  type LibraryDatabaseApplyV2,
} from "../../shared/database-module-v2";
import {
  type LibraryModuleApplyRequest,
  type LibraryModuleApplyResult,
} from "../../shared/library-module";
import { libraryContentRoute, projectContentRoute } from "../../shared/content-routing-context";
import { isWorkflowStatus } from "../../shared/workflow-status";
import type { DatabaseJsonValue, DatabasePropertyValueType } from "../../shared/database-kernel";
import type { LibraryPageDetail } from "../../shared/page-detail";
import type { PageInput, PageRunInTarget, Estimate, Priority } from "../../shared/types";
import { isPriority } from "../../shared/priority";
import {
  applyLibraryModule,
  applyLibraryDatabaseModule,
  mutateBlockProperties,
  mutateLibraryBlockProperties,
  readLibraryPageDetail,
} from "./api";
import type { PageStageMetadataMutationResult } from "./page-stage-page";
import {
  buildDataSourceCreateOptionAndSelectOperations,
  buildDataSourceMultiSelectPatchOperations,
  buildDataSourcePropertyValueOperations,
  buildDataSourceRelationPatchOperations,
  buildDataSourceRelationReplacementOperations,
} from "./data-source-property-value-operations";
import type { PageStagePropertyEdit } from "./page-stage-properties";
import { localDatabaseEdits, type LocalDatabaseWrites } from "./local-database-edits";

type MetadataPatch = Partial<PageInput>;
type PageDetailMetadataSource = LibraryPageDetail;
type DataSourceProperty = Extract<
  PageDetailMetadataSource["dataSourceContext"],
  { readonly kind: "member" }
>["properties"][number];

export interface PageMetadataCommitCursor {
  readonly storeEpoch: string;
  readonly commitSeq: number;
}

export interface PageDetailMetadataMutationEnvelope {
  readonly result: PageStageMetadataMutationResult;
  readonly commitCursor: PageMetadataCommitCursor | null;
  /**
   * The revisions Core committed, keyed `value:<source>:<membership>:<property>` for Data Source
   * values and `intrinsic:<page>:<key>` for intrinsic properties, when its receipt reports them.
   */
  readonly committedRevisions?: Readonly<Record<string, number>>;
}

/** What one metadata edit writes, compiled against a Page detail. */
export interface PageDetailMetadataPlan {
  readonly operations: readonly PagePropertyValueOperation[];
  readonly fields: readonly BlockPropertyFieldMutationV2[];
}

export interface PageDetailMetadataRuntimeDependencies {
  readonly readDetail: (pageId: string) => Promise<LibraryPageDetail | null>;
  readonly mutateProperties: (
    request: LibraryBlockPropertyMutationRequestV2,
    executionProjectId: string | null,
  ) => Promise<LibraryBlockPropertyMutationCommandResultV2 | BlockPropertyMutationCommandResultV2>;
  readonly applyDatabase: (
    request: LibraryDatabaseApplyV2,
  ) => Promise<LibraryDatabaseApplyResultV2>;
  readonly applyMetadataProperties: (
    request: LibraryModuleApplyRequest,
    executionProjectId: string | null,
  ) => Promise<LibraryModuleApplyResult>;
}

const readLibraryDetail = async (pageId: string): Promise<LibraryPageDetail | null> => {
  const result = await readLibraryPageDetail(pageId);
  return result.ok ? result.value : null;
};

const DEFAULT_DEPENDENCIES: PageDetailMetadataRuntimeDependencies = {
  readDetail: readLibraryDetail,
  mutateProperties: (request, executionProjectId) =>
    executionProjectId
      ? mutateBlockProperties(executionProjectId, {
          ...request,
          projectId: executionProjectId,
          actor: { kind: "page_stage" },
        })
      : mutateLibraryBlockProperties(request),
  applyDatabase: applyLibraryDatabaseModule,
  applyMetadataProperties: (request, executionProjectId) =>
    applyLibraryModule(
      executionProjectId ? projectContentRoute(executionProjectId) : libraryContentRoute,
      request,
    ),
};

const DATABASE_FIELDS = {
  status: { key: "status", ...BUILT_IN_DATA_SOURCE_PROPERTY_DEFINITIONS.status },
  priority: { key: "priority", ...BUILT_IN_DATA_SOURCE_PROPERTY_DEFINITIONS.priority },
  estimate: { key: "estimate", ...BUILT_IN_DATA_SOURCE_PROPERTY_DEFINITIONS.estimate },
  tags: { key: "tags", ...BUILT_IN_DATA_SOURCE_PROPERTY_DEFINITIONS.tags },
  dueDate: { key: "due_date", ...BUILT_IN_DATA_SOURCE_PROPERTY_DEFINITIONS.due_date },
  scheduledStart: {
    key: "scheduled_start",
    ...BUILT_IN_DATA_SOURCE_PROPERTY_DEFINITIONS.scheduled_start,
  },
  scheduledEnd: {
    key: "scheduled_end",
    ...BUILT_IN_DATA_SOURCE_PROPERTY_DEFINITIONS.scheduled_end,
  },
} as const satisfies Partial<
  Record<keyof PageInput, { readonly key: string; readonly valueType: DatabasePropertyValueType }>
>;

const INTRINSIC_FIELDS = {
  isAllDay: "schedule.isAllDay",
  recurrence: "recurrence.config",
  reminders: "reminders.config",
  scheduleTimezone: "schedule.timezone",
  pageWork: "work",
  runInTarget: "run.target",
  runInLocalPath: "run.localPath",
  runInBaseBranch: "run.baseBranch",
  runInWorktreePath: "run.worktreePath",
  runInEnvironmentPath: "run.environmentPath",
} as const satisfies Partial<Record<keyof PageInput, string>>;

const hasOwn = <Key extends PropertyKey>(value: object, key: Key): value is Record<Key, unknown> =>
  Object.hasOwn(value, key);

const DATABASE_FIELD_NAMES = new Set<string>(Object.keys(DATABASE_FIELDS));
const INTRINSIC_FIELD_NAMES = new Set<string>(Object.keys(INTRINSIC_FIELDS));
const PROJECT_EXECUTION_FIELD_NAMES = new Set<string>([
  "runInTarget",
  "runInLocalPath",
  "runInBaseBranch",
  "runInWorktreePath",
  "runInEnvironmentPath",
]);
const ESTIMATES = new Set<Estimate>(["xs", "s", "m", "l", "xl"]);
const RUN_TARGETS = new Set<PageRunInTarget>(["localProject", "newWorktree", "cloud"]);

const portableValue = (value: unknown, label: string): BlockPropertyJsonValueV2 => {
  try {
    return JSON.parse(stableStringifyBlockPropertyJsonV2(value)) as BlockPropertyJsonValueV2;
  } catch (error) {
    throw new TypeError(`${label} must be bounded portable JSON`, {
      cause: error,
    });
  }
};

const stableEqual = (left: unknown, right: unknown): boolean =>
  stableStringifyBlockPropertyJsonV2(left) === stableStringifyBlockPropertyJsonV2(right);

export const isPageMetadataPatch = (patch: Partial<PageInput>): boolean => {
  const fields = Object.keys(patch);
  return (
    fields.length > 0 &&
    fields.every(
      (field) =>
        field === "assignee" || DATABASE_FIELD_NAMES.has(field) || INTRINSIC_FIELD_NAMES.has(field),
    )
  );
};

const databaseValue = (field: keyof typeof DATABASE_FIELDS, value: unknown): DatabaseJsonValue => {
  if (value === undefined) {
    throw new TypeError(`Page ${field} must be omitted instead of undefined`);
  }
  if (field === "dueDate") {
    if (value === null) return null;
    if (value instanceof Date && Number.isFinite(value.getTime())) {
      return value.toISOString().slice(0, 10);
    }
    throw new TypeError("Page dueDate must be a valid Date or null");
  }
  if (field === "scheduledStart" || field === "scheduledEnd") {
    if (value === null) return null;
    if (value instanceof Date && Number.isFinite(value.getTime())) {
      return value.toISOString();
    }
    throw new TypeError(`Page ${field} must be a valid Date or null`);
  }
  if (field === "status") {
    if (isWorkflowStatus(value)) return value;
    throw new TypeError("Page status must be a canonical status");
  }
  if (field === "priority") {
    if (value === null || isPriority(value)) {
      return value as Priority | null;
    }
    throw new TypeError("Page priority is invalid");
  }
  if (field === "estimate") {
    if (value === null || ESTIMATES.has(value as Estimate)) {
      return value as Estimate | null;
    }
    throw new TypeError("Page estimate is invalid");
  }
  if (field === "tags") {
    if (!Array.isArray(value)) throw new TypeError("Page tags must be an array");
    const tags = value.map((tag, index) => {
      if (typeof tag === "string" && tag.length > 0 && tag.length <= 512 && tag === tag.trim()) {
        return tag;
      }
      throw new TypeError(`Page tags[${index}] must be a canonical tag`);
    });
    return [...new Set(tags)].sort();
  }

  return portableValue(value, `Page ${field}`);
};

const intrinsicValue = (
  field: keyof typeof INTRINSIC_FIELDS,
  value: unknown,
): BlockPropertyJsonValueV2 => {
  if (value === undefined) {
    throw new TypeError(`Page ${field} must be omitted instead of undefined`);
  }
  if (field === "pageWork") {
    const work = parsePageWork(value);
    if (!work) throw new TypeError("Page work requires an Owner");
    return portableValue(work, "Page work");
  }
  if (field === "isAllDay") {
    if (typeof value === "boolean") return value;
    if (value === null) return false;
    throw new TypeError("Page isAllDay must be a boolean or null");
  }
  if (field === "reminders") {
    if (Array.isArray(value)) return portableValue(value, "Page reminders");
    throw new TypeError("Page reminders must be an array");
  }
  if (field === "recurrence") {
    if (value === null) return null;
    return portableValue(value, "Page recurrence");
  }
  if (field === "runInTarget") {
    if (RUN_TARGETS.has(value as PageRunInTarget)) {
      return value as PageRunInTarget;
    }
    throw new TypeError("Page runInTarget is invalid");
  }
  if (value === null) return null;
  if (typeof value === "string") return value.trim() || null;
  throw new TypeError(`Page ${field} must be a string or null`);
};

const resolveTagOptionIds = (
  property: DataSourceProperty,
  requestedOptionIds: readonly string[],
): readonly DataSourceOptionId[] => {
  const propertyId = parseDataSourcePropertyId(property.propertyId);
  try {
    return [
      ...new Set(
        requestedOptionIds.map((optionId) =>
          parseDataSourceOptionId({ propertyId, value: optionId }),
        ),
      ),
    ].sort();
  } catch (cause) {
    throw new Error(`Data Source Property ${property.propertyId} requires canonical option IDs`, {
      cause,
    });
  }
};

type PagePropertyValueOperation = Extract<
  DatabaseApplyOperationV2,
  { readonly kind: "edit_property_values" }
>;

const compileDataSourceFields = (
  detail: PageDetailMetadataSource,
  patch: MetadataPatch,
): readonly PagePropertyValueOperation[] => {
  const entries = Object.entries(DATABASE_FIELDS) as Array<
    [
      keyof typeof DATABASE_FIELDS,
      { readonly key: string; readonly valueType: DatabasePropertyValueType },
    ]
  >;
  const requested = entries.filter(([field]) => hasOwn(patch, field));
  if (requested.length === 0) return [];
  if (detail.dataSourceContext.kind !== "member") {
    throw new Error("This Page has no Data Source properties");
  }
  const context = detail.dataSourceContext;
  const edits: Extract<
    DatabaseApplyOperationV2,
    {
      readonly kind: "edit_property_values";
    }
  >["edits"][number][] = [];
  for (const [field, definition] of requested) {
    const property = context.properties.find(
      (candidate) => candidate.propertyId === definition.key,
    );
    if (!property) {
      throw new Error(
        `Data Source ${context.dataSource.dataSourceId} has no ${definition.key} property`,
      );
    }
    if (property.valueType !== definition.valueType) {
      throw new Error(
        `Data Source property ${property.propertyId} has incompatible type ${property.valueType}`,
      );
    }
    const requestedValue = databaseValue(field, patch[field]);
    const current = context.values[property.propertyId];
    const currentValue = current?.value ?? (property.valueType === "multi_select" ? [] : null);
    const propertyId = parseDataSourcePropertyId(property.propertyId);
    const dataSourceId = parseDataSourceId(context.dataSource.dataSourceId);
    if (property.valueType === "multi_select") {
      if (!Array.isArray(requestedValue)) {
        throw new Error(`Data Source Property ${property.propertyId} requires option IDs`);
      }
      const value = resolveTagOptionIds(property, requestedValue);
      if (
        !Array.isArray(currentValue) ||
        !currentValue.every((entry) => typeof entry === "string")
      ) {
        throw new Error(`Data Source Property ${property.propertyId} has a corrupt value`);
      }
      const currentIds = currentValue.map((optionId) =>
        parseDataSourceOptionId({ propertyId, value: optionId }),
      );
      const currentSet = new Set(currentIds);
      const nextSet = new Set(value);
      const add = value.filter((optionId) => !currentSet.has(optionId));
      const remove = currentIds.filter((optionId) => !nextSet.has(optionId));
      if (add.length === 0 && remove.length === 0) continue;
      edits.push({
        pageId: detail.page.pageId,
        dataSourceId,
        propertyId,
        edit: {
          kind: "patch_set",
          delta: {
            kind: "multi_select",
            addOptionIds: add,
            removeOptionIds: remove,
          },
        },
      });
      continue;
    }
    if (typeof requestedValue !== "string" && requestedValue !== null) {
      throw new Error(`Data Source Property ${property.propertyId} requires a scalar value`);
    }
    if (stableEqual(currentValue, requestedValue)) continue;
    let value: DatabasePropertyValueInputV2;
    if (requestedValue === null) {
      value = { kind: "empty" };
    } else if (property.valueType === "select") {
      value = {
        kind: "select",
        optionId: parseDataSourceOptionId({ propertyId, value: requestedValue }),
      };
    } else if (property.valueType === "date") {
      value = { kind: "date", value: requestedValue };
    } else if (property.valueType === "datetime") {
      value = { kind: "datetime", value: requestedValue };
    } else if (property.valueType === "text") {
      value = { kind: "text", value: requestedValue };
    } else {
      throw new Error(
        `Page Detail cannot edit ${property.valueType} Property ${property.propertyId}`,
      );
    }
    edits.push({
      pageId: detail.page.pageId,
      dataSourceId,
      propertyId,
      edit: {
        kind: "replace",
        expectedValueRevision: current?.revision ?? 0,
        value,
      },
    });
  }
  return edits.length === 0 ? [] : [{ kind: "edit_property_values", edits }];
};

const compileIntrinsicFields = (
  detail: PageDetailMetadataSource,
  patch: MetadataPatch,
): readonly BlockPropertyFieldMutationV2[] => {
  const entries = Object.entries(INTRINSIC_FIELDS) as Array<
    [keyof typeof INTRINSIC_FIELDS, string]
  >;
  return entries.flatMap(([field, propertyKey]) => {
    if (!hasOwn(patch, field)) return [];
    const current = detail.intrinsicProperties.find((property) => property.key === propertyKey);
    const value = intrinsicValue(field, patch[field]);
    if (current && stableEqual(current.value, value)) return [];
    return [
      {
        scope: "intrinsic" as const,
        blockId: detail.page.pageId,
        propertyKey,
        operation: "set" as const,
        expectedRevision: current?.revision ?? 0,
        value,
      },
    ];
  });
};

const retryCommit = async <
  Result extends { ok: true } | { ok: false; error: { retryable: boolean } },
>(
  commit: () => Promise<Result>,
): Promise<Result> => {
  try {
    const result = await commit();
    if (result.ok || !result.error.retryable) return result;
  } catch {
    // Retry the exact command with its original operation ID and revision fences.
  }
  return await commit();
};

/** Commits compiled Page writes in their turn, shown by every open surface meanwhile. */
const commitPageDetailWrites = async <
  Result extends
    | {
        ok: true;
        value: PageMetadataCommitCursor & Parameters<typeof committedRevisionsOf>[0];
      }
    | { ok: false; error: { retryable: boolean } },
>(
  operationId: string,
  storeEpoch: string,
  writes: LocalDatabaseWrites,
  send: (writes: LocalDatabaseWrites) => Promise<Result>,
): Promise<Result> =>
  await localDatabaseEdits.submit(
    { operationId, storeEpoch, change: { kind: "write", ...writes } },
    {
      send: (current) => retryCommit(() => send(current)),
      receiptOf: (result) =>
        result.ok
          ? {
              storeEpoch: result.value.storeEpoch,
              commitSeq: result.value.commitSeq,
              committedRevisions: committedRevisionsOf(result.value),
            }
          : null,
      isUnconfirmed: () => false,
    },
  );

const mutationEnvelope = (
  result: PageStageMetadataMutationResult,
  commitCursor: PageMetadataCommitCursor | null = null,
): PageDetailMetadataMutationEnvelope => ({ result, commitCursor });

type MetadataCommitInput = {
  readonly executionProjectId?: string | null;
  readonly pageId: string;
  readonly operationId: string;
  readonly clientSessionId?: string;
  readonly patch: MetadataPatch;
  /**
   * The Page detail the window already holds. The edit compiles against it without a read; when
   * Core reports that it trailed a newer write, the edit compiles once more against a fresh read.
   */
  readonly detail?: LibraryPageDetail | null;
  readonly dependencies?: PageDetailMetadataRuntimeDependencies;
};

/** Compiles a metadata patch into the Data Source edits and intrinsic writes it makes. */
export const compilePageDetailMetadataPatch = (
  detail: PageDetailMetadataSource,
  input: MetadataPatch,
): PageDetailMetadataPlan => {
  let patch = input;
  if (Object.hasOwn(patch, "assignee")) {
    const current = parsePageWork(
      detail.intrinsicProperties.find((property) => property.key === "work")?.value ?? null,
    );
    if (!current) throw new TypeError("Page work is absent");
    if (Object.hasOwn(patch, "pageWork"))
      throw new TypeError("Set Assignee through one Page work edit");
    const { assignee, ...rest } = patch;
    patch = {
      ...rest,
      pageWork: withPageAssignee(current, parsePageAssignee(assignee ?? null)),
    };
  }
  return {
    operations: compileDataSourceFields(detail, patch),
    fields: compileIntrinsicFields(detail, patch),
  };
};

const committedRevisionsOf = (
  receipt:
    | { readonly committedRevisions: Readonly<Record<string, number>> }
    | { readonly fields: readonly BlockPropertyMutationFieldResultV2[] },
): Readonly<Record<string, number>> =>
  "committedRevisions" in receipt
    ? receipt.committedRevisions
    : Object.fromEntries(
        receipt.fields.map((field) => [
          `intrinsic:${field.blockId}:${field.propertyKey}`,
          field.revision,
        ]),
      );

export const commitPageDetailMetadataPatchWithReceipt = async (
  input: MetadataCommitInput,
): Promise<PageDetailMetadataMutationEnvelope> => {
  const dependencies = input.dependencies ?? DEFAULT_DEPENDENCIES;
  if (!isPageMetadataPatch(input.patch)) {
    throw new TypeError("Page metadata patch contains unsupported fields");
  }
  const changesExecution = Object.keys(input.patch).some((field) =>
    PROJECT_EXECUTION_FIELD_NAMES.has(field),
  );
  const executionProjectId = changesExecution ? (input.executionProjectId ?? null) : null;
  if (changesExecution && !executionProjectId) {
    throw new TypeError("Page execution settings require an explicit Project context");
  }
  const held = input.detail ?? null;
  const detail = held ?? (await dependencies.readDetail(input.pageId));
  if (!detail) return mutationEnvelope({ status: "not_found" });
  const committed = await commitMetadataPlan(
    detail,
    input,
    input.operationId,
    executionProjectId,
    dependencies,
  );
  if (!held || committed.result.status !== "conflict") return committed;
  const fresh = await dependencies.readDetail(input.pageId);
  if (!fresh) return mutationEnvelope({ status: "not_found" });
  // A new operation: Core remembers the first one, with the payload that conflicted.
  return await commitMetadataPlan(fresh, input, createUuidV7(), executionProjectId, dependencies);
};

const commitMetadataPlan = async (
  detail: PageDetailMetadataSource,
  input: MetadataCommitInput,
  operationId: string,
  executionProjectId: string | null,
  dependencies: PageDetailMetadataRuntimeDependencies,
): Promise<PageDetailMetadataMutationEnvelope> => {
  const { operations, fields } = compilePageDetailMetadataPatch(detail, input.patch);
  if (operations.length === 0 && fields.length === 0) {
    return mutationEnvelope(
      { status: "updated", didMutate: false },
      { storeEpoch: detail.storeEpoch, commitSeq: detail.commitSeq },
    );
  }

  const commit = async ({
    operations,
    fields,
  }: LocalDatabaseWrites): Promise<
    | LibraryModuleApplyResult
    | LibraryDatabaseApplyResultV2
    | LibraryBlockPropertyMutationCommandResultV2
    | BlockPropertyMutationCommandResultV2
  > => {
    if (operations.length > 0 && fields.length > 0) {
      return dependencies.applyMetadataProperties(
        {
          operationId,
          storeEpoch: detail.storeEpoch,
          operation: {
            kind: "apply_page_metadata_properties",
            ...(input.clientSessionId ? { clientSessionId: input.clientSessionId } : {}),
            // A Page's Database Properties are all value edits.
            databaseOperations: operations.filter(
              (operation) => operation.kind === "edit_property_values",
            ),
            intrinsicFields: fields,
          },
        },
        executionProjectId,
      );
    }
    if (operations.length > 0) {
      return dependencies.applyDatabase({
        operationId,
        storeEpoch: detail.storeEpoch,
        operations,
      });
    }
    return dependencies.mutateProperties(
      {
        mutationId: operationId,
        storeEpoch: detail.storeEpoch,
        ...(input.clientSessionId ? { clientSessionId: input.clientSessionId } : {}),
        fields,
      },
      executionProjectId,
    );
  };

  const result = await commitPageDetailWrites(
    operationId,
    detail.storeEpoch,
    { operations, fields },
    commit,
  );
  if (!result.ok) return mutationEnvelope(metadataCommitFailure(result.error));
  return {
    ...mutationEnvelope(
      {
        status: "updated",
        didMutate: "didMutate" in result.value ? result.value.didMutate === true : true,
      },
      { storeEpoch: result.value.storeEpoch, commitSeq: result.value.commitSeq },
    ),
    committedRevisions: committedRevisionsOf(result.value),
  };
};

function metadataCommitFailure(error: {
  code: string;
  message: string;
}): PageStageMetadataMutationResult {
  if (error.code === "revision_conflict" || error.code === "property_conflict")
    return { status: "conflict" };
  if (
    error.code === "resource_not_found" ||
    error.code === "block_not_found" ||
    error.code === "project_not_found"
  )
    return { status: "not_found" };
  return { status: "error", error: error.message };
}

export const commitPageDetailMetadataPatch = async (
  input: MetadataCommitInput,
): Promise<PageStageMetadataMutationResult> =>
  (await commitPageDetailMetadataPatchWithReceipt(input)).result;

/** Compiles one Page Stage property edit into the Data Source edits it makes. */
export const compilePageDetailPropertyEdit = (
  detail: PageDetailMetadataSource,
  propertyId: string,
  edit: PageStagePropertyEdit,
): readonly DatabaseApplyOperationV2[] => {
  if (detail.dataSourceContext.kind !== "member") {
    throw new Error("This Page has no Data Source properties");
  }
  const context = detail.dataSourceContext;
  const property = context.properties.find((candidate) => candidate.propertyId === propertyId);
  if (!property) {
    throw new Error(
      `Property ${propertyId} is no longer active in Data Source ${context.dataSource.dataSourceId}`,
    );
  }
  if (edit.kind === "patch_relation") {
    return buildDataSourceRelationPatchOperations({
      pageId: detail.page.pageId,
      dataSourceId: context.dataSource.dataSourceId,
      property,
      addPageIds: edit.addPageIds,
      removeEdgeIds: edit.removeEdgeIds,
    });
  }
  if (edit.kind === "replace_one_relation") {
    return buildDataSourceRelationReplacementOperations({
      pageId: detail.page.pageId,
      dataSourceId: context.dataSource.dataSourceId,
      property,
      expectedValueRevision: edit.expectedValueRevision,
      targetPageId: edit.targetPageId,
    });
  }
  if (edit.kind === "patch_multi_select") {
    return buildDataSourceMultiSelectPatchOperations({
      pageId: detail.page.pageId,
      dataSourceId: context.dataSource.dataSourceId,
      property,
      addOptionIds: edit.addOptionIds,
      removeOptionIds: edit.removeOptionIds,
    });
  }
  if (edit.kind === "create_option_and_select") {
    return buildDataSourceCreateOptionAndSelectOperations({
      pageId: detail.page.pageId,
      dataSourceId: context.dataSource.dataSourceId,
      property: { ...property, revision: edit.expectedPropertyRevision },
      current: {
        propertyId: property.propertyId,
        valueType: property.valueType,
        revision: edit.expectedValueRevision,
        value: context.values[property.propertyId]?.value ?? null,
      },
      option: {
        id: edit.optionId,
        name: edit.name,
        ...(edit.color === undefined ? {} : { color: edit.color }),
      },
    });
  }
  return buildDataSourcePropertyValueOperations({
    pageId: detail.page.pageId,
    dataSourceId: context.dataSource.dataSourceId,
    property,
    current: {
      propertyId: property.propertyId,
      valueType: property.valueType,
      revision: edit.expectedValueRevision,
      value: context.values[property.propertyId]?.value ?? null,
    },
    value: edit.value,
  });
};

type PropertyEditCommitInput = {
  readonly pageId: string;
  readonly propertyId: string;
  readonly operationId: string;
  readonly edit: PageStagePropertyEdit;
  /** The Page detail the window already holds; the edit's own revision fences it. */
  readonly detail?: LibraryPageDetail | null;
  readonly dependencies?: PageDetailMetadataRuntimeDependencies;
};

export const commitPageDetailPropertyEditWithReceipt = async (
  input: PropertyEditCommitInput,
): Promise<PageDetailMetadataMutationEnvelope> => {
  const dependencies = input.dependencies ?? DEFAULT_DEPENDENCIES;
  const detail = input.detail ?? (await dependencies.readDetail(input.pageId));
  if (!detail) return mutationEnvelope({ status: "not_found" });
  const operations = compilePageDetailPropertyEdit(detail, input.propertyId, input.edit);
  if (operations.length === 0)
    return mutationEnvelope(
      { status: "updated", didMutate: false },
      { storeEpoch: detail.storeEpoch, commitSeq: detail.commitSeq },
    );
  const result = await commitPageDetailWrites(
    input.operationId,
    detail.storeEpoch,
    { operations, fields: [] },
    ({ operations }) =>
      dependencies.applyDatabase({
        operationId: input.operationId,
        storeEpoch: detail.storeEpoch,
        operations,
      }),
  );
  if (!result.ok) return mutationEnvelope(metadataCommitFailure(result.error));
  return {
    ...mutationEnvelope(
      { status: "updated", didMutate: true },
      { storeEpoch: result.value.storeEpoch, commitSeq: result.value.commitSeq },
    ),
    committedRevisions: result.value.committedRevisions,
  };
};

export const commitPageDetailPropertyEdit = async (
  input: PropertyEditCommitInput,
): Promise<PageStageMetadataMutationResult> =>
  (await commitPageDetailPropertyEditWithReceipt(input)).result;
