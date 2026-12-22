import { describe, expect, test } from "vite-plus/test";
import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
  parseDataSourceOptionId,
  parseDataSourcePropertyId,
} from "../../shared/database-identities";
import type { EffectiveDatabaseView } from "../../shared/database-kernel";
import type {
  DatabaseApplyOperationV2,
  DatabaseContainerDescriptorV2,
  DatabasePageLayoutV2,
  DatabaseViewRecordV2,
  DataSourcePropertyRecordV2,
} from "../../shared/database-module-v2";
import { testPropertySemantics } from "../../shared/testing/database-property-record";
import {
  projectDatabaseDescriptor,
  projectDatabasePageLayout,
  projectDataSourceProperties,
  projectPropertyOptions,
} from "./database-definition-projection";
import { arrangeDatabaseView } from "./database-view-arrangement";
import { emptyDatabaseViewConfig } from "./database-view-authoring";

const timestamp = "2026-08-04T00:00:00.000Z";
const databaseId = parseDatabaseId("database-1");
const dataSourceId = parseDataSourceId("source-1");
const view = (id: string, isDefault = false): DatabaseViewRecordV2 => ({
  viewId: parseDatabaseViewId(id),
  databaseId,
  dataSourceId,
  name: id,
  layout: "list",
  config: emptyDatabaseViewConfig(),
  isDefault,
  revision: 1,
  rankKey: id,
  lifecycle: "active",
  createdAt: timestamp,
  updatedAt: timestamp,
});
const descriptor: DatabaseContainerDescriptorV2 = {
  database: {
    databaseId,
    libraryId: "library-1",
    name: "Tasks",
    lifecycle: "active",
    defaultViewId: parseDatabaseViewId("a"),
    metadataRevision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  },
  dataSources: [],
  views: [view("a", true), view("b"), view("c")],
};
const property = (id: string, optionIds: readonly string[] = []): DataSourcePropertyRecordV2 => ({
  propertyId: parseDataSourcePropertyId(id),
  dataSourceId,
  name: id,
  ...testPropertySemantics("select", optionIds.length),
  valueType: "select",
  config: { options: optionIds.map((optionId) => ({ id: optionId, name: optionId })) },
  rankKey: id,
  lifecycle: "active",
  revision: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
});
const views = (...operations: DatabaseApplyOperationV2[]) => {
  const projected = projectDatabaseDescriptor(descriptor, operations);
  return {
    order: projected.views
      .filter((item) => item.lifecycle === "active")
      .map((item) => String(item.viewId)),
    defaultViewId: String(projected.database.defaultViewId),
    named: Object.fromEntries(projected.views.map((item) => [item.viewId, item.name])),
  };
};
const address = (id: string) => ({
  databaseId,
  viewId: parseDatabaseViewId(id),
  expectedRevision: 1,
});
const putView = (
  id: string,
  change: Partial<Pick<DatabaseViewRecordV2, "name" | "isDefault">>,
): DatabaseApplyOperationV2 => ({
  kind: "put_view",
  ...address(id),
  dataSourceId,
  name: id,
  layout: "list",
  config: emptyDatabaseViewConfig(),
  isDefault: false,
  ...change,
});

describe("a Database definition with this window's changes over it", () => {
  test("follows View renames, moves, defaults and deletions as Core settles them", () => {
    expect(
      views(
        putView("b", { name: "Later" }),
        {
          kind: "move_view",
          ...address("c"),
          placement: { kind: "before", viewId: parseDatabaseViewId("a") },
        },
        { kind: "move_view", ...address("a"), placement: { kind: "end" } },
      ),
    ).toEqual({
      order: ["c", "b", "a"],
      defaultViewId: "a",
      named: { a: "a", b: "Later", c: "c" },
    });
    expect(views(putView("c", { isDefault: true })).defaultViewId).toBe("c");
    // Deleting the default View hands the role to the first one left.
    expect(views({ kind: "delete_view", ...address("a") })).toMatchObject({
      order: ["b", "c"],
      defaultViewId: "b",
    });
  });

  test("keeps what is on screen when a change does not concern it, or waits for Core", () => {
    // A View Core has not created yet cannot be opened, so it is not offered.
    expect(projectDatabaseDescriptor(descriptor, [putView("new", {})])).toBe(descriptor);
    expect(
      projectDatabaseDescriptor(descriptor, [
        { kind: "delete_view", ...address("a"), databaseId: parseDatabaseId("database-2") },
      ]),
    ).toBe(descriptor);
    const properties = [property("p_STATUS01")];
    expect(projectDataSourceProperties(properties, [putView("a", { name: "Renamed" })])).toBe(
      properties,
    );
  });

  test("follows Property and option changes, including the options a Property carries itself", () => {
    const status = property("p_STATUS01", ["o_AAAAAAAA", "o_BBBBBBBB"]);
    const priority = property("p_PRIOR001");
    const propertyId = status.propertyId;
    const option = (value: string) => parseDataSourceOptionId({ propertyId, value });
    const fence = { dataSourceId, expectedPropertyRevision: 1, expectedDataSourceRevision: 1 };
    const optionFence = { dataSourceId, propertyId, expectedPropertyRevision: 1 };
    const optionChanges: readonly DatabaseApplyOperationV2[] = [
      { kind: "put_option", ...optionFence, optionId: option("o_CCCCCCCC"), name: "New" },
      {
        kind: "move_option",
        ...optionFence,
        optionId: option("o_CCCCCCCC"),
        placement: { kind: "before", optionId: option("o_AAAAAAAA") },
      },
      {
        kind: "delete_option_and_clear_values",
        ...optionFence,
        optionId: option("o_BBBBBBBB"),
      },
    ];
    const options = [
      { id: "o_CCCCCCCC", name: "New" },
      { id: "o_AAAAAAAA", name: "o_AAAAAAAA" },
    ];
    const projected = projectDataSourceProperties(
      [status, priority],
      [
        { kind: "move_property", ...fence, propertyId, placement: { kind: "end" } },
        { kind: "delete_property", ...fence, propertyId: priority.propertyId },
        ...optionChanges,
      ],
    );
    expect(projected.map((item) => [item.name, item.lifecycle])).toEqual([
      ["p_PRIOR001", "deleted"],
      ["p_STATUS01", "active"],
    ]);
    expect(projected[1]!.config.options).toEqual(options);
    expect(
      projectPropertyOptions(
        [
          { id: "o_AAAAAAAA", name: "o_AAAAAAAA" },
          { id: "o_BBBBBBBB", name: "o_BBBBBBBB" },
        ],
        status,
        optionChanges,
      ),
    ).toEqual(options);
  });

  test("moves a Page layout entry and changes when it shows", () => {
    const entry = (id: string) => ({
      propertyId: parseDataSourcePropertyId(id),
      visibility: "always_show" as const,
    });
    const layout = {
      dataSourceId,
      revision: 1,
      entries: [entry("p_AAAAAAAA"), entry("p_BBBBBBBB")],
    } as unknown as DatabasePageLayoutV2;
    expect(
      projectDatabasePageLayout(layout, [
        {
          kind: "put_page_layout_entry",
          dataSourceId,
          expectedRevision: 1,
          propertyId: parseDataSourcePropertyId("p_BBBBBBBB"),
          visibility: "always_hide",
          placement: { kind: "before", propertyId: parseDataSourcePropertyId("p_AAAAAAAA") },
        },
      ]).entries.map(({ propertyId, visibility }) => [propertyId, visibility]),
    ).toEqual([
      ["p_BBBBBBBB", "always_hide"],
      ["p_AAAAAAAA", "always_show"],
    ]);
  });
});

describe("rows read for settings a person has since changed", () => {
  const { rules, presentation } = emptyDatabaseViewConfig();
  const read: EffectiveDatabaseView = { layout: "board", rules, presentation };
  const status = { propertyId: parseDataSourcePropertyId("p_STATUS01") };

  test("change their looks at once but keep their groups and order until Core arranges them", () => {
    const showing = (display: Partial<typeof presentation.display>): EffectiveDatabaseView => ({
      ...read,
      presentation: { ...presentation, display: { ...presentation.display, ...display } },
    });
    const looks = showing({ showDescription: false, showEmptyGroups: false });
    expect(arrangeDatabaseView(looks, read)).toEqual({ effective: looks, arranging: false });
    const grouped = { ...looks, presentation: { ...looks.presentation, group: status } };
    // The groups still on screen keep their empty ones, whatever the chosen groups show.
    expect(arrangeDatabaseView(grouped, read)).toEqual({
      effective: showing({ showDescription: false }),
      arranging: true,
    });
    expect(arrangeDatabaseView(grouped, grouped)).toEqual({ effective: grouped, arranging: false });
  });
});
