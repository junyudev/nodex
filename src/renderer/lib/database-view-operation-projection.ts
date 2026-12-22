import {
  databaseGroupKeyForValue,
  evaluateDatabaseViewFilter,
  stableStringifyDatabaseJson,
  type DatabaseJsonValue,
  type DatabaseViewRules,
} from "../../shared/database-kernel";
import type {
  DatabaseApplyOperationV2,
  DatabaseApplyReceiptV2,
  DatabasePropertyValueInputV2,
  DataSourcePageRowV2,
  DataSourcePropertyRecordV2,
  DeleteDataSourceOptionAndClearValuesOperationV2,
} from "../../shared/database-module-v2";
import { databaseViewPrimaryManualOrderDirection } from "../../shared/database-view-presentation";
import { effectiveDatabaseViewFilter } from "../../shared/database-view-rules";
import { contentRoutingContextKey } from "../../shared/content-routing-context";
import { isDatabaseDefinitionOperation } from "./database-definition-projection";
import {
  buildDatabaseViewColumns,
  type DatabaseViewRenderModel,
} from "./database-view-render-model";
import type { LocalDatabaseChange } from "./local-database-edits";
import { provisionalDatabasePageRow } from "./provisional-database-page";

interface ValueAddress {
  readonly pageId: string;
  readonly dataSourceId: string;
  readonly propertyId: string;
}

/** One value post-image an operation batch asks Core to write. */
export type DatabaseValueIntent = ValueAddress &
  (
    | { readonly kind: "replace"; readonly value: DatabaseJsonValue }
    | {
        readonly kind: "patch";
        readonly add: readonly string[];
        readonly remove: readonly string[];
      }
  );

interface PositionIntent {
  readonly viewId: string;
  readonly pageIds: readonly string[];
  readonly beforePageId: string | null;
  readonly direction?: "asc" | "desc";
}

/**
 * How canonical data retires a presented intent.
 *
 * - `exact`: the transform is an identity over its own materialized post-image,
 *   so the first canonical projection that contains the result settles it.
 * - `read`: a provisional presentation whose final membership, group or order
 *   Core decides. The first canonical read covering the receipt replaces it.
 */
export type DatabaseViewProjectionProof = "exact" | "read";

export interface DatabaseViewOperationProjection {
  readonly apply: (canonical: DatabaseViewRenderModel) => DatabaseViewRenderModel;
  readonly conflictKeys: readonly string[];
  readonly overwrites?: readonly string[];
  readonly proof: DatabaseViewProjectionProof;
  /** Whether this View can show any of the change before Core's read. */
  readonly presents: boolean;
  readonly acknowledge?: (receipt: Pick<DatabaseApplyReceiptV2, "committedRevisions">) => void;
}

/** The stored value a Data Source value edit writes. */
export const databasePropertyInputValue = (
  input: DatabasePropertyValueInputV2,
): DatabaseJsonValue => {
  if (input.kind === "empty") return null;
  if (input.kind === "select") return input.optionId;
  if (input.kind === "multi_select") return [...new Set(input.optionIds)].sort();
  return input.value;
};

type ValueIntent = DatabaseValueIntent;

/** Core's multi-select set semantics: removals, then additions, stored sorted. */
const patchedSetValue = (
  current: DatabaseJsonValue | undefined,
  intent: Extract<ValueIntent, { kind: "patch" }>,
): DatabaseJsonValue => {
  const removed = new Set(intent.remove);
  const kept = Array.isArray(current)
    ? current.filter((id): id is string => typeof id === "string" && !removed.has(id))
    : [];
  return [...new Set([...kept, ...intent.add])].sort();
};

/** The value an intent leaves over the presented current value. */
export const databaseValueIntentPostImage = (
  intent: DatabaseValueIntent,
  current: DatabaseJsonValue | undefined,
): DatabaseJsonValue =>
  intent.kind === "replace" ? intent.value : patchedSetValue(current, intent);

const nextValue = databaseValueIntentPostImage;

const databaseValueConflictKey = (address: ValueAddress): string =>
  `value:${address.dataSourceId}:${address.pageId}:${address.propertyId}`;

const databasePositionConflictKey = (pageId: string): string => `page:${pageId}:position`;

/**
 * What an edit presents, and what of it holds whatever came before: a new value
 * or a new place does, while adding a tag builds on the tags already there.
 */
export const databaseIntentKeys = (
  values: readonly DatabaseValueIntent[],
  movedPageIds: readonly string[],
): { readonly conflictKeys: readonly string[]; readonly overwrites: readonly string[] } => {
  const places = movedPageIds.map(databasePositionConflictKey);
  const keysOf = (intents: readonly DatabaseValueIntent[]) => [
    ...new Set([...intents.map(databaseValueConflictKey), ...places]),
  ];
  return {
    conflictKeys: keysOf(values),
    overwrites: keysOf(values.filter((intent) => intent.kind === "replace")),
  };
};

/** Whether a Page is there at all, apart from its values and its place. */
export const databasePresenceConflictKey = (pageId: string): string => `page:${pageId}:presence`;

const sameJson = (left: DatabaseJsonValue | undefined, right: DatabaseJsonValue): boolean =>
  stableStringifyDatabaseJson(left ?? null) === stableStringifyDatabaseJson(right);

const sameGroup = (
  left: Pick<DataSourcePageRowV2, "effectiveGroupKey" | "effectiveSubgroupKey">,
  right: Pick<DataSourcePageRowV2, "effectiveGroupKey" | "effectiveSubgroupKey">,
): boolean =>
  left.effectiveGroupKey === right.effectiveGroupKey &&
  left.effectiveSubgroupKey === right.effectiveSubgroupKey;

const findProperty = (
  model: DatabaseViewRenderModel,
  propertyId: string,
): DataSourcePropertyRecordV2 | undefined =>
  model.query.properties.find((candidate) => candidate.propertyId === propertyId);

/** Value types whose group key the renderer derives exactly as Core does. */
const KEYED_GROUP_VALUE_TYPES: ReadonlySet<DataSourcePropertyRecordV2["valueType"]> = new Set([
  "assignment",
  "checkbox",
  "multi_select",
  "select",
  "text",
]);

/**
 * Whether a surface can show this value by itself, without Core resolving
 * references, and, for a grouping Property, derive its group key as Core does.
 */
export const canPresentDatabaseValueIntent = (
  property: DataSourcePropertyRecordV2 | undefined,
  intent: DatabaseValueIntent,
  structural: boolean,
): boolean => {
  if (!property || property.lifecycle !== "active" || property.valueType === "relation")
    return false;
  if (intent.kind === "patch" && property.valueType !== "multi_select") return false;
  return !structural || KEYED_GROUP_VALUE_TYPES.has(property.valueType);
};

/**
 * Whether an edit takes a Page out of the View's filter. Core returned the
 * Page, so it matches today; the local evaluator speaks for Core only when it
 * agrees on that, and otherwise leaves the Page for the covering read.
 */
export const databaseEditLeavesFilter = (
  rules: DatabaseViewRules,
  before: Pick<DataSourcePageRowV2, "values">,
  after: Pick<DataSourcePageRowV2, "values">,
): boolean => {
  const filter = effectiveDatabaseViewFilter(rules);
  const matches = (row: Pick<DataSourcePageRowV2, "values">) =>
    evaluateDatabaseViewFilter(filter, (propertyId) => row.values[propertyId]?.value);
  return matches(before) && !matches(after);
};

const canPresentValue = (model: DatabaseViewRenderModel, intent: ValueIntent): boolean => {
  if (intent.dataSourceId !== model.dataSourceId) return false;
  if (!model.query.rows.some((row) => row.page.pageId === intent.pageId)) return false;
  const { group, subgroup } = model.query.view.config.presentation;
  return canPresentDatabaseValueIntent(
    findProperty(model, intent.propertyId),
    intent,
    group?.propertyId === intent.propertyId || subgroup?.propertyId === intent.propertyId,
  );
};

/** A value whose post-image cannot change this bounded View's membership, groups or order. */
const canProjectValueExactly = (model: DatabaseViewRenderModel, intent: ValueIntent): boolean => {
  if (intent.kind !== "replace" || !canPresentValue(model, intent)) return false;
  const { rules, presentation } = model.query.view.config;
  if (rules.propertyFilters.length > 0 || rules.advancedFilter !== null) return false;
  if (presentation.completion.range !== "all" || presentation.completion.orderByRecency)
    return false;
  if (
    presentation.group?.propertyId === intent.propertyId ||
    presentation.subgroup?.propertyId === intent.propertyId
  )
    return false;
  return !rules.sorts.some(
    (sort) => sort.field.kind === "property" && sort.field.propertyId === intent.propertyId,
  );
};

const canProjectPosition = (
  model: DatabaseViewRenderModel,
  rows: readonly DataSourcePageRowV2[],
  intent: PositionIntent,
): boolean => {
  if (intent.viewId !== model.databaseViewId || intent.pageIds.length === 0) return false;
  const direction = databaseViewPrimaryManualOrderDirection(model.query.view.config.rules.sorts);
  if (!direction || (intent.direction && intent.direction !== direction)) return false;
  // A query result has no tail-completeness coordinate. An absent anchor can
  // mean more rows are outside this window, so it cannot prove an append.
  if (!intent.beforePageId || intent.pageIds.includes(intent.beforePageId)) return false;
  const anchor = rows.find((row) => row.page.pageId === intent.beforePageId);
  if (!anchor) return false;
  return intent.pageIds.every((pageId) => {
    const row = rows.find((candidate) => candidate.page.pageId === pageId);
    return row !== undefined && sameGroup(row, anchor);
  });
};

/**
 * An unanchored run ends its group. The window cannot prove where a group
 * ends, but a run holding every row it shows of that group can only appear in
 * the run's own order, which is how a keyboard move rewrites a group.
 */
const reordersWholeGroup = (
  model: DatabaseViewRenderModel,
  rows: readonly DataSourcePageRowV2[],
  intent: PositionIntent,
): boolean => {
  if (intent.viewId !== model.databaseViewId || intent.beforePageId) return false;
  const direction = databaseViewPrimaryManualOrderDirection(model.query.view.config.rules.sorts);
  if (!direction || (intent.direction && intent.direction !== direction)) return false;
  const first = rows.find((row) => row.page.pageId === intent.pageIds[0]);
  if (!first) return false;
  const run = new Set(intent.pageIds);
  const members = rows.filter((row) => sameGroup(row, first));
  return members.length === run.size && members.every((row) => run.has(row.page.pageId));
};

const canPresentPosition = (
  model: DatabaseViewRenderModel,
  rows: readonly DataSourcePageRowV2[],
  intent: PositionIntent,
): boolean => canProjectPosition(model, rows, intent) || reordersWholeGroup(model, rows, intent);

const projectPosition = (
  rows: readonly DataSourcePageRowV2[],
  intent: PositionIntent,
): readonly DataSourcePageRowV2[] => {
  const moving = intent.pageIds.map((pageId) => rows.find((row) => row.page.pageId === pageId)!);
  const selected = new Set(intent.pageIds);
  if (!intent.beforePageId) {
    let next = 0;
    return rows.map((row) => (selected.has(row.page.pageId) ? moving[next++]! : row));
  }
  const remaining = rows.filter((row) => !selected.has(row.page.pageId));
  const anchorIndex = remaining.findIndex((row) => row.page.pageId === intent.beforePageId);
  return [...remaining.slice(0, anchorIndex), ...moving, ...remaining.slice(anchorIndex)];
};

/**
 * Places a regrouped row among its new group's loaded rows. Manual order keeps
 * the Page's View-global rank; any other order is Core's to decide, so the
 * row waits at the group's loaded tail until the covering read arrives.
 */
const placeInGroup = (
  rows: readonly DataSourcePageRowV2[],
  row: DataSourcePageRowV2,
  manualDirection: "asc" | "desc" | null,
): readonly DataSourcePageRowV2[] => {
  const members = rows.flatMap((candidate, index) => (sameGroup(candidate, row) ? [index] : []));
  if (members.length === 0) return [...rows, row];
  let insertAt = members.at(-1)! + 1;
  const rank = row.position?.rankKey;
  if (manualDirection && rank !== undefined) {
    const later = members.find((index) => {
      const other = rows[index]!.position?.rankKey;
      if (other === undefined) return false;
      return manualDirection === "asc" ? other > rank : other < rank;
    });
    if (later !== undefined) insertAt = later;
  }
  return [...rows.slice(0, insertAt), row, ...rows.slice(insertAt)];
};

const projectValues = (
  model: DatabaseViewRenderModel,
  intents: readonly ValueIntent[],
  regroup: boolean,
): readonly DataSourcePageRowV2[] => {
  const { presentation, rules } = model.query.view.config;
  const manualDirection = databaseViewPrimaryManualOrderDirection(rules.sorts);
  let rows = model.query.rows;
  for (const intent of intents) {
    const index = rows.findIndex((row) => row.page.pageId === intent.pageId);
    const property = findProperty(model, intent.propertyId);
    if (index < 0 || !property) continue;
    const row = rows[index]!;
    const current = row.values[intent.propertyId];
    const value = nextValue(intent, current?.value);
    const changed = !sameJson(current?.value, value);
    const effectiveGroupKey =
      regroup && presentation.group?.propertyId === intent.propertyId
        ? databaseGroupKeyForValue(value)
        : row.effectiveGroupKey;
    const effectiveSubgroupKey =
      regroup && presentation.subgroup?.propertyId === intent.propertyId
        ? databaseGroupKeyForValue(value)
        : row.effectiveSubgroupKey;
    if (
      !changed &&
      effectiveGroupKey === row.effectiveGroupKey &&
      effectiveSubgroupKey === row.effectiveSubgroupKey
    )
      continue;
    const next: DataSourcePageRowV2 = {
      ...row,
      values: changed
        ? {
            ...row.values,
            [intent.propertyId]: {
              propertyId: property.propertyId,
              valueType: property.valueType,
              revision: current?.revision ?? 0,
              value,
            },
          }
        : row.values,
      effectiveGroupKey,
      effectiveSubgroupKey,
    };
    const without = [...rows.slice(0, index), ...rows.slice(index + 1)];
    rows = sameGroup(next, row)
      ? [...rows.slice(0, index), next, ...rows.slice(index + 1)]
      : placeInGroup(without, next, manualDirection);
  }
  if (!regroup) return rows;
  // A batch may edit one Page repeatedly, so only its final row can leave.
  const edited = new Set(intents.map((intent) => intent.pageId));
  const originals = new Map(
    model.query.rows.flatMap((row) =>
      edited.has(row.page.pageId) ? [[row.page.pageId, row] as const] : [],
    ),
  );
  const remaining = rows.filter((row) => {
    const original = originals.get(row.page.pageId);
    return !original || original === row || !databaseEditLeavesFilter(rules, original, row);
  });
  return remaining.length === rows.length ? rows : remaining;
};

const withRows = (
  canonical: DatabaseViewRenderModel,
  rows: readonly DataSourcePageRowV2[],
): DatabaseViewRenderModel => {
  if (
    rows.length === canonical.query.rows.length &&
    rows.every((row, index) => row === canonical.query.rows[index])
  )
    return canonical;
  const query = { ...canonical.query, rows };
  return {
    ...canonical,
    query,
    columns: buildDatabaseViewColumns(
      query,
      query.view.config.presentation.group?.propertyId ?? null,
    ),
  };
};

/** A Page a surface shows, with the values it shows for it. */
export interface PresentedPageValues {
  readonly pageId: string;
  readonly dataSourceId: string;
  readonly values: Readonly<Record<string, { readonly value: DatabaseJsonValue }>>;
}

/** The value edits that clearing one option amounts to on the Pages a surface shows. */
const optionClearIntents = (
  { dataSourceId, propertyId, optionId }: DeleteDataSourceOptionAndClearValuesOperationV2,
  pages: readonly PresentedPageValues[],
): readonly ValueIntent[] =>
  pages.flatMap((page): readonly ValueIntent[] => {
    if (page.dataSourceId !== dataSourceId) return [];
    const address = { pageId: page.pageId, dataSourceId, propertyId };
    const value = page.values[propertyId]?.value;
    if (value === optionId) return [{ ...address, kind: "replace", value: null }];
    return Array.isArray(value) && value.includes(optionId)
      ? [{ ...address, kind: "patch", add: [], remove: [optionId] }]
      : [];
  });

/**
 * Splits a batch into the value and order intents a surface may present on the
 * Pages it shows. `supported` is false when any operation needs Core to describe
 * its result, or when none of them touches a Page.
 */
export const parseDatabaseOperationIntents = (
  operations: readonly DatabaseApplyOperationV2[],
  pages: () => readonly PresentedPageValues[],
  impliedValues: readonly DatabaseValueIntent[] = [],
) => {
  const values: ValueIntent[] = [...impliedValues];
  const positions: PositionIntent[] = [];
  let supported = true;
  for (const operation of operations) {
    if (operation.kind === "delete_option_and_clear_values")
      values.push(...optionClearIntents(operation, pages()));
    if (isDatabaseDefinitionOperation(operation)) continue;
    if (operation.kind === "edit_property_values") {
      for (const { edit, ...address } of operation.edits) {
        if (edit.kind === "replace") {
          values.push({
            ...address,
            kind: "replace",
            value: databasePropertyInputValue(edit.value),
          });
        } else if (edit.kind === "patch_set" && edit.delta.kind === "multi_select") {
          values.push({
            ...address,
            kind: "patch",
            add: edit.delta.addOptionIds,
            remove: edit.delta.removeOptionIds,
          });
        } else supported = false;
      }
      continue;
    }
    if (operation.kind === "position_page" || operation.kind === "position_pages") {
      positions.push({
        viewId: operation.viewId,
        pageIds:
          operation.kind === "position_page"
            ? [operation.pageId]
            : operation.pages.map((page) => page.pageId),
        beforePageId: operation.beforePageId ?? null,
      });
      continue;
    }
    if (operation.kind === "reverse_data_edit") {
      values.push(
        ...operation.recipe.propertyStates.map((state) => ({
          ...state.address,
          kind: "replace" as const,
          value: databasePropertyInputValue(state.beforeValue),
        })),
      );
      positions.push(
        ...operation.recipe.positionStates.flatMap((state) =>
          state.beforeRuns.map((run) => ({
            ...run,
            viewId: state.viewId,
            direction: state.direction,
          })),
        ),
      );
      continue;
    }
    if (operation.kind === "move_list_occurrences" && impliedValues.length > 0) continue;
    supported = false;
  }
  return { values, positions, supported: supported && values.length + positions.length > 0 };
};

const presentedPagesOf = (model: DatabaseViewRenderModel): readonly PresentedPageValues[] =>
  model.query.rows.map((row) => ({
    pageId: row.page.pageId,
    dataSourceId: model.dataSourceId,
    values: row.values,
  }));

/**
 * Freezes the semantics an edit can present from this bounded View. Edits
 * whose post-image cannot move rows compile to an `exact` plan whose identity
 * proves materialization. Edits Core must place, filter or regroup still
 * present at once as a `read` plan: the Page shows its new value in its new
 * group immediately, and the covering canonical read replaces that guess.
 * Forward edits and authoritative reverse recipes share the same transform.
 */
export const compileDatabaseViewOperationProjection = (
  model: DatabaseViewRenderModel,
  operations: readonly DatabaseApplyOperationV2[],
  impliedValues: readonly DatabaseValueIntent[] = [],
): DatabaseViewOperationProjection => {
  const { values, positions, supported } = parseDatabaseOperationIntents(
    operations,
    () => presentedPagesOf(model),
    impliedValues,
  );
  const keys = databaseIntentKeys(
    values,
    positions.flatMap((intent) => intent.pageIds),
  );
  const propertyType = (view: DatabaseViewRenderModel, propertyId: string) =>
    findProperty(view, propertyId)?.valueType;
  const sameIdentity = (candidate: DatabaseViewRenderModel, intent: ValueAddress): boolean => {
    const original = model.query.rows.find((row) => row.page.pageId === intent.pageId);
    const current = candidate.query.rows.find((row) => row.page.pageId === intent.pageId);
    return (
      original?.membership.membershipId === current?.membership.membershipId &&
      propertyType(model, intent.propertyId) === propertyType(candidate, intent.propertyId)
    );
  };
  const configKey = stableStringifyDatabaseJson(model.query.view.config);
  const sameScope = (canonical: DatabaseViewRenderModel): boolean =>
    canonical.storeEpoch === model.storeEpoch &&
    canonical.libraryId === model.libraryId &&
    contentRoutingContextKey(canonical.routingContext) ===
      contentRoutingContextKey(model.routingContext) &&
    canonical.databaseId === model.databaseId &&
    canonical.databaseViewId === model.databaseViewId &&
    canonical.dataSourceId === model.dataSourceId &&
    stableStringifyDatabaseJson(canonical.query.view.config) === configKey;
  // A batch may edit one value repeatedly. Its final post-image, rather than
  // intermediate allocations, is the observable materialization proof.
  const finalValues = [
    ...new Map(
      values.map((intent) => [
        JSON.stringify([intent.dataSourceId, intent.pageId, intent.propertyId]),
        intent,
      ]),
    ).values(),
  ];
  let committedRevisions: Readonly<Record<string, number>> = {};
  const acknowledge = (receipt: Pick<DatabaseApplyReceiptV2, "committedRevisions">) => {
    committedRevisions = receipt.committedRevisions;
  };
  // A later write to this exact resource supersedes our post-image, even if
  // an intermediate read never observed it. Unrelated cursor movement and
  // other addresses in the same batch are not settlement evidence.
  const outstandingValues = (canonical: DatabaseViewRenderModel) =>
    finalValues.filter((intent) => {
      const row = canonical.query.rows.find((candidate) => candidate.page.pageId === intent.pageId);
      if (!row) return false;
      const committed =
        committedRevisions[
          `value:${intent.dataSourceId}:${row.membership.membershipId}:${intent.propertyId}`
        ];
      const revision = row.values[intent.propertyId]?.revision;
      return committed === undefined || revision === undefined || revision <= committed;
    });
  const outstandingPositions = (canonical: DatabaseViewRenderModel) =>
    positions.map((intent) => ({
      ...intent,
      pageIds: intent.pageIds.filter((pageId) => {
        const committed = committedRevisions[`position:${intent.viewId}:${pageId}`];
        const revision = canonical.query.rows.find((row) => row.page.pageId === pageId)?.position
          ?.revision;
        // Rank values are assigned by Core. Its exact receipt revision is
        // stronger evidence than relative adjacency, which another row's
        // later move can legitimately change without rewriting this rank.
        return committed === undefined || revision === undefined || revision < committed;
      }),
    }));
  // A move Core has settled needs no anchor any more: the person may have
  // already dragged that anchor elsewhere.
  const exactlyValid = (candidate: DatabaseViewRenderModel): boolean =>
    values.every(
      (intent) => canProjectValueExactly(candidate, intent) && sameIdentity(candidate, intent),
    ) &&
    outstandingPositions(candidate).every(
      (intent) =>
        intent.pageIds.length === 0 || canProjectPosition(candidate, candidate.query.rows, intent),
    );
  const projectOutstandingPosition = (
    rows: readonly DataSourcePageRowV2[],
    intent: PositionIntent,
  ) => (intent.pageIds.length === 0 ? rows : projectPosition(rows, intent));

  if (supported && impliedValues.length === 0 && exactlyValid(model)) {
    return {
      ...keys,
      proof: "exact",
      presents: true,
      acknowledge,
      apply: (canonical) => {
        // A missing row/anchor is not success. Keep a non-identity result so
        // the owner cannot retire this intent on incomplete canonical data.
        if (!sameScope(canonical) || !exactlyValid(canonical)) return { ...canonical };
        const rows = outstandingPositions(canonical).reduce(
          projectOutstandingPosition,
          projectValues(canonical, outstandingValues(canonical), false),
        );
        return withRows(canonical, rows);
      },
    };
  }
  if (!supported || !values.every((intent) => canPresentValue(model, intent)))
    return { apply: (canonical) => canonical, ...keys, proof: "read", presents: false };
  return {
    ...keys,
    proof: "read",
    presents:
      values.length > 0 ||
      positions.some((intent) => canPresentPosition(model, model.query.rows, intent)),
    acknowledge,
    apply: (canonical) => {
      if (!sameScope(canonical)) return canonical;
      const presentable = outstandingValues(canonical).filter(
        (intent) => canPresentValue(canonical, intent) && sameIdentity(canonical, intent),
      );
      const valued = projectValues(canonical, presentable, true);
      const rows = outstandingPositions(canonical).reduce(
        (current, intent) =>
          canPresentPosition(canonical, current, intent)
            ? projectPosition(current, intent)
            : current,
        valued,
      );
      return withRows(canonical, rows);
    },
  };
};

/** Pages leave every View of this window the moment the person removes them. */
export const compileDatabasePageRemovalProjection = (
  model: DatabaseViewRenderModel,
  pageIds: readonly string[],
): DatabaseViewOperationProjection => {
  const removed = new Set(pageIds);
  return {
    conflictKeys: pageIds.map(databasePresenceConflictKey),
    proof: "read",
    presents: model.query.rows.some((row) => removed.has(row.page.pageId)),
    apply: (canonical) =>
      withRows(
        canonical,
        canonical.query.rows.filter((row) => !removed.has(row.page.pageId)),
      ),
  };
};

/**
 * A new Page appears in its group at once. The View it was created in places
 * it where the person asked; any other View waits for Core to place it and
 * shows it at the end of its group until then.
 */
export const compileDatabasePageCreationProjection = (
  model: DatabaseViewRenderModel,
  page: Extract<LocalDatabaseChange, { kind: "create_page" }>["page"],
): DatabaseViewOperationProjection => {
  const conflictKeys = [databasePresenceConflictKey(page.pageId)];
  const { rules, presentation } = model.query.view.config;
  const row =
    // Core decides which Pages a search finds.
    page.dataSourceId !== model.dataSourceId || model.search
      ? null
      : provisionalDatabasePageRow(page, {
          properties: model.query.properties,
          rules,
          groupPropertyId: presentation.group?.propertyId ?? null,
          subgroupPropertyId: presentation.subgroup?.propertyId ?? null,
        });
  if (!row)
    return { apply: (canonical) => canonical, conflictKeys, proof: "read", presents: false };
  const ordered =
    databaseViewPrimaryManualOrderDirection(rules.sorts) !== null &&
    page.databaseViewId === model.databaseViewId;
  return {
    conflictKeys,
    proof: "read",
    presents: true,
    apply: (canonical) => {
      const { rows } = canonical.query;
      if (rows.some((candidate) => candidate.page.pageId === page.pageId)) return canonical;
      const { placement } = page;
      const anchor = !ordered
        ? -1
        : typeof placement === "object"
          ? rows.findIndex((candidate) => candidate.page.pageId === placement.beforePageId)
          : placement === "top"
            ? rows.findIndex((candidate) => sameGroup(candidate, row))
            : -1;
      return withRows(
        canonical,
        anchor < 0
          ? placeInGroup(rows, row, null)
          : [...rows.slice(0, anchor), row, ...rows.slice(anchor)],
      );
    },
  };
};

/** How a View shows one change made anywhere in this window. */
export const compileDatabaseViewChangeProjection = (
  model: DatabaseViewRenderModel,
  change: LocalDatabaseChange,
): DatabaseViewOperationProjection => {
  if (change.kind === "remove_pages")
    return compileDatabasePageRemovalProjection(model, change.pageIds);
  if (change.kind === "create_page")
    return compileDatabasePageCreationProjection(model, change.page);
  return compileDatabaseViewOperationProjection(model, change.operations, change.impliedValues);
};
