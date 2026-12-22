import type { DatabasePropertyOption } from "../../shared/database-kernel";
import type {
  DatabaseApplyOperationV2,
  DatabaseContainerDescriptorV2,
  DatabasePageLayoutV2,
  DatabaseViewRecordV2,
  DataSourcePropertyRecordV2,
} from "../../shared/database-module-v2";
import { readDatabasePropertyOptions } from "../../shared/database-property-options";
import {
  buildDatabaseViewColumns,
  type DatabaseViewRenderModel,
} from "./database-view-render-model";

type Operations = readonly DatabaseApplyOperationV2[];
type OptionOperation = Extract<
  DatabaseApplyOperationV2,
  {
    readonly kind:
      | "put_option"
      | "move_option"
      | "delete_option"
      | "delete_option_and_clear_values";
  }
>;

const DEFINITION_KINDS: ReadonlySet<DatabaseApplyOperationV2["kind"]> = new Set([
  "put_view",
  "change_view_layout",
  "move_view",
  "duplicate_view",
  "delete_view",
  "put_property",
  "move_property",
  "change_property_type",
  "duplicate_property",
  "delete_property",
  "restore_property",
  "permanently_delete_property",
  "put_option",
  "move_option",
  "delete_option",
  "delete_option_and_clear_values",
  "put_page_layout_entry",
]);

/** Whether an operation changes what a Database is, rather than what its Pages hold. */
export const isDatabaseDefinitionOperation = (operation: DatabaseApplyOperationV2): boolean =>
  DEFINITION_KINDS.has(operation.kind);

/** Moves one entry before `beforeId`, or to the end. An unknown anchor moves nothing. */
const placed = <Item>(
  items: readonly Item[],
  idOf: (item: Item) => string,
  id: string,
  beforeId: string | null,
): readonly Item[] => {
  const moved = items.find((item) => idOf(item) === id);
  if (!moved || beforeId === id) return items;
  const rest = items.filter((item) => item !== moved);
  const index = beforeId === null ? rest.length : rest.findIndex((item) => idOf(item) === beforeId);
  if (index < 0 || items[index] === moved) return items;
  return [...rest.slice(0, index), moved, ...rest.slice(index)];
};

/** Replaces one entry, keeping the list itself when nothing changed. */
const patched = <Item extends object>(
  items: readonly Item[],
  matches: (item: Item) => boolean,
  patch: Partial<Item>,
): readonly Item[] => {
  const index = items.findIndex(matches);
  const item = items[index];
  if (!item) return items;
  const keys = Object.keys(patch) as (keyof Item)[];
  if (keys.every((key) => item[key] === patch[key])) return items;
  return items.with(index, { ...item, ...patch });
};

const beforeIdOf = (
  placement: { readonly kind: "end" } | { readonly kind: "before" },
  before: string | undefined,
): string | null => (placement.kind === "end" ? null : (before ?? null));

const viewIdOf = (view: DatabaseViewRecordV2): string => view.viewId;
const propertyIdOf = (property: DataSourcePropertyRecordV2): string => property.propertyId;
const optionIdOf = (option: DatabasePropertyOption): string => option.id;

/**
 * The Database as this window's own View changes leave it. A new View waits for
 * Core, because opening one it has not created yet would fail.
 */
export const projectDatabaseDescriptor = (
  descriptor: DatabaseContainerDescriptorV2,
  operations: Operations,
): DatabaseContainerDescriptorV2 => {
  const { databaseId } = descriptor.database;
  let { views } = descriptor;
  for (const operation of operations) {
    if (!("databaseId" in operation) || operation.databaseId !== databaseId) continue;
    if (operation.kind === "put_view") {
      const { viewId, dataSourceId, name, layout, config, isDefault, beforeViewId } = operation;
      if (!views.some((view) => view.viewId === viewId)) continue;
      const definition = { dataSourceId, name, layout, config, isDefault };
      if (isDefault)
        views = patched(views, (view) => view.isDefault && view.viewId !== viewId, {
          isDefault: false,
        });
      views = patched(views, (view) => view.viewId === viewId, definition);
      if (beforeViewId !== undefined) views = placed(views, viewIdOf, viewId, beforeViewId);
    } else if (operation.kind === "change_view_layout") {
      views = patched(views, (view) => view.viewId === operation.viewId, {
        layout: operation.layout,
      });
    } else if (operation.kind === "move_view") {
      const { placement, viewId } = operation;
      views = placed(
        views,
        viewIdOf,
        viewId,
        beforeIdOf(placement, placement.kind === "before" ? placement.viewId : undefined),
      );
    } else if (operation.kind === "delete_view") {
      const deleted = views.find((view) => view.viewId === operation.viewId);
      views = patched(views, (view) => view === deleted, {
        lifecycle: "deleted",
        isDefault: false,
      });
      // Core makes the first remaining View the default.
      if (deleted?.isDefault)
        views = patched(views, (view) => view.lifecycle === "active", { isDefault: true });
    }
  }
  if (views === descriptor.views) return descriptor;
  const defaultViewId =
    views.find((view) => view.isDefault)?.viewId ?? descriptor.database.defaultViewId;
  return { ...descriptor, database: { ...descriptor.database, defaultViewId }, views };
};

/** A Property's options as this window's own changes leave them. */
export const projectPropertyOptions = (
  options: readonly DatabasePropertyOption[],
  address: Pick<DataSourcePropertyRecordV2, "dataSourceId" | "propertyId">,
  operations: Operations,
): readonly DatabasePropertyOption[] =>
  operations.reduce((current, operation) => {
    if (
      !("propertyId" in operation) ||
      !("optionId" in operation) ||
      operation.propertyId !== address.propertyId ||
      operation.dataSourceId !== address.dataSourceId
    )
      return current;
    const change: OptionOperation = operation;
    const id: string = change.optionId;
    if (change.kind === "put_option") {
      const { name, color } = change;
      return current.some((option) => option.id === id)
        ? patched(current, (option) => option.id === id, {
            name,
            ...(color === undefined ? {} : { color }),
          })
        : [...current, { id, name, ...(color === undefined ? {} : { color }) }];
    }
    if (change.kind === "move_option") {
      const { placement } = change;
      return placed(
        current,
        optionIdOf,
        id,
        beforeIdOf(placement, placement.kind === "before" ? placement.optionId : undefined),
      );
    }
    return current.some((option) => option.id === id)
      ? current.filter((option) => option.id !== id)
      : current;
  }, options);

/**
 * A Data Source's Properties as this window's own changes leave them. A new
 * Property waits for Core, which decides what it can do.
 */
export const projectDataSourceProperties = (
  properties: readonly DataSourcePropertyRecordV2[],
  operations: Operations,
): readonly DataSourcePropertyRecordV2[] => {
  let projected = properties;
  for (const operation of operations) {
    if (!("propertyId" in operation)) continue;
    const { dataSourceId, propertyId } = operation;
    const addressed = (property: DataSourcePropertyRecordV2) =>
      property.propertyId === propertyId && property.dataSourceId === dataSourceId;
    if (operation.kind === "put_property" || operation.kind === "change_property_type") {
      const { schema } = operation;
      const current = projected.find(addressed);
      if (!current) continue;
      projected = patched(projected, addressed, {
        ...(operation.kind === "put_property" ? { name: operation.name } : {}),
        ...(JSON.stringify(current.schema) === JSON.stringify(schema)
          ? {}
          : { schema, valueType: schema.kind }),
      });
      if (operation.kind === "put_property" && operation.beforePropertyId)
        projected = placed(projected, propertyIdOf, propertyId, operation.beforePropertyId);
    } else if (operation.kind === "move_property") {
      const { placement } = operation;
      projected = placed(
        projected,
        propertyIdOf,
        propertyId,
        beforeIdOf(placement, placement.kind === "before" ? placement.propertyId : undefined),
      );
    } else if (operation.kind === "delete_property" || operation.kind === "restore_property") {
      projected = patched(projected, addressed, {
        lifecycle: operation.kind === "delete_property" ? "deleted" : "active",
      });
    } else if (operation.kind === "permanently_delete_property") {
      projected = projected.filter((property) => !addressed(property));
    } else if ("optionId" in operation) {
      const current = projected.find(addressed);
      // Only Status and a View's groups carry their options; others are read on their own.
      if (!current || !Array.isArray(current.config.options)) continue;
      const before = readDatabasePropertyOptions(current);
      const options = projectPropertyOptions(before, current, [operation]);
      if (options !== before)
        projected = patched(projected, addressed, {
          config: { ...current.config, options: options.map((option) => ({ ...option })) },
        });
    }
  }
  return projected;
};

/** A Page layout as this window's own changes leave it. */
export const projectDatabasePageLayout = (
  layout: DatabasePageLayoutV2,
  operations: Operations,
): DatabasePageLayoutV2 => {
  const entries = operations.reduce((current, operation) => {
    if (
      operation.kind !== "put_page_layout_entry" ||
      operation.dataSourceId !== layout.dataSourceId
    )
      return current;
    const { placement, propertyId, visibility } = operation;
    const next = patched(current, (entry) => entry.propertyId === propertyId, { visibility });
    return placement
      ? placed(
          next,
          (entry) => entry.propertyId,
          propertyId,
          beforeIdOf(placement, placement.kind === "before" ? placement.propertyId : undefined),
        )
      : next;
  }, layout.entries);
  return entries === layout.entries ? layout : { ...layout, entries };
};

/** The definition a View's rows are shown with, as this window's own changes leave it. */
export const projectDatabaseViewDefinition = (
  model: DatabaseViewRenderModel,
  operations: Operations,
): DatabaseViewRenderModel => {
  if (operations.length === 0) return model;
  const { query } = model;
  let { view } = query;
  for (const operation of operations) {
    if (!("viewId" in operation) || operation.viewId !== view.viewId) continue;
    if (operation.kind === "put_view") {
      const { name, layout, config } = operation;
      view = { ...view, name, layout, config };
    } else if (operation.kind === "change_view_layout") {
      view = { ...view, layout: operation.layout };
    }
  }
  const properties = projectDataSourceProperties(query.properties, operations);
  if (view === query.view && properties === query.properties) return model;
  const next = { ...query, view, properties };
  const { display, group } = view.config.presentation;
  return {
    ...model,
    viewName: view.name,
    query: next,
    columns: buildDatabaseViewColumns(next, group?.propertyId ?? null, display.showEmptyGroups),
  };
};
