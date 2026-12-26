import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import { createUuidV7FromTimestamp, isUuidV7 } from "./uuid-v7";
import {
  BUILT_IN_DATA_SOURCE_PROPERTY_IDS,
  canonicalizeTagName,
  createCustomOptionId,
  createCustomPropertyId,
  createInitialDatabaseIdentities,
  isBuiltInDataSourceOptionId,
  isBuiltInDataSourcePropertyId,
  isReservedDataSourcePropertyId,
  parseDatabaseId,
  parseDataSourceOptionId,
  parseDataSourcePropertyId,
  type DataSourceOptionRef,
  type DataSourcePropertyRef,
} from "./database-identities";
import {
  upgradeDatabaseViewConfigV2,
  compactDatabaseViewPresentationOverride,
  databaseViewFractionalOrderDirection,
  databaseViewGesturePresentationOverride,
  databaseViewPrimaryManualOrderDirection,
  resolveEffectiveDatabaseView,
  type DatabaseViewCapabilities,
} from "./database-view-presentation";
import {
  type DatabaseViewConfigV2,
  type DatabaseViewPresentationConfig,
  type DatabaseViewRules,
  DatabaseMutationContractError,
  parseDatabaseViewConfigV6,
  parseDatabaseViewPresentationOverride,
} from "./database-kernel";

describe("database identities", () => {
  const deterministicBytes = (length: number): Uint8Array => {
    expect(length).toBe(6);
    return Uint8Array.from([0, 1, 2, 253, 254, 255]);
  };

  describe("database identities", () => {
    test("allocates independent UUID-v7 identities for an initial Database", () => {
      const identities = createInitialDatabaseIdentities();

      expect(isUuidV7(identities.databaseId)).toBe(true);
      expect(isUuidV7(identities.dataSourceId)).toBe(true);
      expect(isUuidV7(identities.viewId)).toBe(true);
      expect(new Set(Object.values(identities))).toHaveLength(3);
    });

    test("validates injected UUID values and rejects coupled allocation", () => {
      const values = [
        createUuidV7FromTimestamp(1_762_400_000_000, 0),
        createUuidV7FromTimestamp(1_762_400_000_000, 1),
        createUuidV7FromTimestamp(1_762_400_000_000, 2),
      ];
      const identities = createInitialDatabaseIdentities(() => values.shift()!);

      expect(identities).toEqual({
        databaseId: createUuidV7FromTimestamp(1_762_400_000_000, 0),
        dataSourceId: createUuidV7FromTimestamp(1_762_400_000_000, 1),
        viewId: createUuidV7FromTimestamp(1_762_400_000_000, 2),
      });

      const duplicate = createUuidV7FromTimestamp(1_762_400_000_001, 0);
      expect(() => createInitialDatabaseIdentities(() => duplicate)).toThrow(
        "independently allocated",
      );
      expect(() => createInitialDatabaseIdentities(() => "not-a-uuid")).toThrow(
        "canonical lowercase UUID-v7",
      );
    });

    test("keeps existing global identities opaque while validating their transport form", () => {
      expect(parseDatabaseId("database:legacy:primary")).toBe("database:legacy:primary");
      expect(() => parseDatabaseId(" database:legacy:primary ")).toThrow(
        "canonical non-empty identity",
      );
      expect(() => parseDatabaseId("database:\nlegacy")).toThrow("canonical non-empty identity");
    });

    test("generates eight base64url characters from exactly six bytes", () => {
      expect(createCustomPropertyId(deterministicBytes)).toBe("p_AAEC_f7_");
      expect(createCustomOptionId(deterministicBytes)).toBe("o_AAEC_f7_");
      expect(createCustomPropertyId()).toMatch(/^p_[A-Za-z0-9_-]{8}$/u);
      expect(createCustomOptionId()).toMatch(/^o_[A-Za-z0-9_-]{8}$/u);

      expect(() => createCustomPropertyId(() => new Uint8Array(5))).toThrow("exactly 6 bytes");
      expect(() =>
        createCustomOptionId((() => [0, 1, 2, 3, 4, 5]) as unknown as (
          length: number,
        ) => Uint8Array),
      ).toThrow("must return Uint8Array");
    });

    test("accepts only reserved or compact Property identities", () => {
      expect(BUILT_IN_DATA_SOURCE_PROPERTY_IDS).toEqual([
        "status",
        "priority",
        "estimate",
        "tags",
        "due_date",
        "schedule",
        "assignee",
        "owner",
        "task_parent",
        "blocked_by",
      ]);
      for (const propertyId of BUILT_IN_DATA_SOURCE_PROPERTY_IDS) {
        expect(parseDataSourcePropertyId(propertyId)).toBe(propertyId);
        expect(isBuiltInDataSourcePropertyId(propertyId)).toBe(true);
        expect(isReservedDataSourcePropertyId(propertyId)).toBe(true);
      }
      expect(parseDataSourcePropertyId("p_0123abcd")).toBe("p_0123abcd");
      for (const invalid of [
        "p_0123abc",
        "p_0123abcde",
        "o_0123abcd",
        "database:project:primary:property:status",
        "550e8400-e29b-41d4-a716-446655440000",
        " status",
      ]) {
        expect(() => parseDataSourcePropertyId(invalid)).toThrow();
      }
    });

    test("validates built-in option identities against their owning Property", () => {
      expect(isBuiltInDataSourceOptionId("status", "done")).toBe(true);
      expect(isBuiltInDataSourceOptionId("priority", "p0-critical")).toBe(true);
      expect(isBuiltInDataSourceOptionId("estimate", "xs")).toBe(true);
      expect(isBuiltInDataSourceOptionId("priority", "done")).toBe(false);
      for (const priority of ["p0-critical", "p1-high", "p2-medium", "p3-low"]) {
        expect(parseDataSourceOptionId({ propertyId: "priority", value: priority })).toBe(priority);
      }
      expect(() =>
        parseDataSourceOptionId({
          propertyId: "priority",
          value: "p4-later",
        }),
      ).toThrow("not valid");
      expect(isBuiltInDataSourceOptionId("tags", "done")).toBe(false);
      expect(isBuiltInDataSourceOptionId("toString", "call")).toBe(false);

      expect(parseDataSourceOptionId({ propertyId: "status", value: "done" })).toBe("done");
      expect(
        parseDataSourceOptionId({
          propertyId: "tags",
          value: "o_0123abcd",
        }),
      ).toBe("o_0123abcd");
      expect(
        parseDataSourceOptionId({
          propertyId: "p_abcdefgh",
          value: "o_0123abcd",
        }),
      ).toBe("o_0123abcd");

      expect(() => parseDataSourceOptionId({ propertyId: "priority", value: "done" })).toThrow(
        "not valid",
      );
      expect(() => parseDataSourceOptionId({ propertyId: "status", value: "ship" })).toThrow(
        "not valid",
      );
      expect(() => parseDataSourceOptionId({ propertyId: "tags", value: "bug" })).toThrow(
        "not valid",
      );
      expect(() =>
        parseDataSourceOptionId({
          propertyId: "priority",
          value: "o_0123abcd",
        }),
      ).toThrow("not valid");
      expect(() =>
        parseDataSourceOptionId({
          propertyId: "due_date",
          value: "o_0123abcd",
        }),
      ).toThrow("not valid");
    });

    test("canonicalizes tag names before applying caller-owned bounds", () => {
      expect(canonicalizeTagName("  Cafe\u0301  ")).toBe("Café");
      expect(canonicalizeTagName("\u0085ui\u0085")).toBe("ui");
      expect(canonicalizeTagName("\uFEFFui\uFEFF")).toBe("\uFEFFui\uFEFF");
      expect(canonicalizeTagName("  release candidate  ", { maxLength: 17 })).toBe(
        "release candidate",
      );
      expect(() => canonicalizeTagName("   ")).toThrow("must not be empty");
      expect(() => canonicalizeTagName("release", { maxLength: 6 })).toThrow("at most 6");
      expect(() => canonicalizeTagName("release", { maxLength: 0 })).toThrow(
        "positive safe integer",
      );
    });

    test("brands owner-qualified Property and option references", () => {
      const identities = createInitialDatabaseIdentities();
      const propertyRef: DataSourcePropertyRef = {
        dataSourceId: identities.dataSourceId,
        propertyId: parseDataSourcePropertyId("tags"),
      };
      const optionRef: DataSourceOptionRef = {
        ...propertyRef,
        optionId: parseDataSourceOptionId({
          propertyId: propertyRef.propertyId,
          value: "o_0123abcd",
        }),
      };

      expect(optionRef).toEqual({
        dataSourceId: identities.dataSourceId,
        propertyId: "tags",
        optionId: "o_0123abcd",
      });
      expectTypeOf(optionRef).toMatchTypeOf<DataSourceOptionRef>();
    });
  });
});

describe("database view presentation", () => {
  const capabilities: DatabaseViewCapabilities = {
    properties: [
      { propertyId: "status", sortable: true, groupable: true },
      { propertyId: "priority", sortable: true, groupable: true },
      { propertyId: "estimate", sortable: true, groupable: false },
      { propertyId: "notes", sortable: false, groupable: false },
    ],
    taskStatusPropertyId: "status",
  };

  const presentation: DatabaseViewPresentationConfig = {
    conditionalColors: [],
    calendar: { placeBy: "schedule" },
    group: { propertyId: "status" },
    subgroup: null,
    groupDirection: "asc",
    completion: { range: "all", orderByRecency: false },
    hierarchy: { showSubPages: true, nestedSubPages: false },
    display: {
      fields: [
        { kind: "property", propertyId: "priority" },
        { kind: "intrinsic", field: "updated_at" },
      ],
      propertyOrder: ["priority"],
      showEmptyGroups: false,
      showDescription: true,
    },
  };

  const rules: DatabaseViewRules = {
    propertyFilters: [],
    advancedFilter: null,
    sorts: [{ field: { kind: "manual" }, direction: "asc", nulls: "last" }],
  };

  describe("Database View presentation", () => {
    test("freezes a gesture without creating a second layout identity", () => {
      const effective = resolveEffectiveDatabaseView(
        "board",
        presentation,
        { group: { propertyId: "priority" }, display: { showDescription: false } },
        capabilities,
      );

      expect(databaseViewGesturePresentationOverride(effective)).toEqual({
        group: { propertyId: "priority" },
        subgroup: null,
        groupDirection: "asc",
        completion: { range: "all", orderByRecency: false },
        hierarchy: { showSubPages: true, nestedSubPages: false },
        display: effective.presentation.display,
      });
    });

    test("keeps the durable layout authoritative over personal presentation", () => {
      const effective = resolveEffectiveDatabaseView(
        "board",
        presentation,
        { display: { fields: [{ kind: "property", propertyId: "estimate" }] } },
        capabilities,
      );

      expect(effective.layout).toBe("board");
      expect(effective.presentation.display.fields).toEqual([
        { kind: "property", propertyId: "estimate" },
      ]);
      expect(() => parseDatabaseViewPresentationOverride({ layout: "list" })).toThrow(
        DatabaseMutationContractError,
      );
    });

    test("resolves primary manual order independently from fractional tie-breaking", () => {
      const propertySort = [
        {
          field: { kind: "property" as const, propertyId: "priority" },
          direction: "desc" as const,
          nulls: "last" as const,
        },
      ];
      expect(databaseViewPrimaryManualOrderDirection([])).toBe("asc");
      expect(databaseViewPrimaryManualOrderDirection(rules.sorts)).toBe("asc");
      expect(databaseViewPrimaryManualOrderDirection(propertySort)).toBeNull();
      expect(databaseViewFractionalOrderDirection(propertySort)).toBe("asc");
      expect(
        databaseViewFractionalOrderDirection([
          propertySort[0]!,
          { field: { kind: "manual" }, direction: "desc", nulls: "last" },
        ]),
      ).toBe("desc");
    });

    test("parses only the canonical v6 rules and presentation shape", () => {
      expect(
        parseDatabaseViewConfigV6({
          schemaKey: "nodex.database-view",
          schemaVersion: 6,
          rules,
          presentation,
        }),
      ).toEqual({
        schemaKey: "nodex.database-view",
        schemaVersion: 6,
        rules,
        presentation,
      });
      expect(() =>
        parseDatabaseViewConfigV6({
          schemaKey: "nodex.database-view",
          schemaVersion: 6,
          rules,
          presentation: {
            ...presentation,
            display: {
              ...presentation.display,
              fields: [{ kind: "intrinsic", field: "page_id" }],
            },
          },
        }),
      ).toThrow(DatabaseMutationContractError);
      expect(() =>
        parseDatabaseViewConfigV6({
          schemaKey: "nodex.database-view",
          schemaVersion: 6,
          rules: {
            propertyFilters: [
              {
                filterId: "filter-tags",
                clause: {
                  kind: "clause",
                  propertyId: "tags",
                  operator: "multi_select_contains",
                  value: "legacy-scalar",
                },
              },
            ],
            advancedFilter: null,
            sorts: [],
          },
          presentation,
        }),
      ).toThrow("non-empty identity list");
      expect(() =>
        parseDatabaseViewConfigV6({
          schemaKey: "nodex.database-view",
          schemaVersion: 6,
          rules: {
            propertyFilters: [],
            advancedFilter: {
              kind: "group",
              operator: "and",
              children: [
                {
                  kind: "clause",
                  propertyId: "due",
                  operator: "date_relative_to",
                  value: { direction: "past", count: 0, unit: "week" },
                },
              ],
            },
            sorts: [],
          },
          presentation,
        }),
      ).toThrow("count must be an integer");
    });

    test("upgrades v2 to one canonical display", () => {
      const config: DatabaseViewConfigV2 = {
        schemaKey: "nodex.database-view",
        schemaVersion: 2,
        filter: { kind: "group", operator: "and", children: [] },
        sort: [{ field: { kind: "manual" }, direction: "asc", nulls: "last" }],
        group: { propertyId: "status" },
        display: { propertyIds: ["priority", "estimate"], showTitle: false },
      };

      expect(upgradeDatabaseViewConfigV2(config).presentation.display).toEqual({
        fields: [
          { kind: "property", propertyId: "priority" },
          { kind: "property", propertyId: "estimate" },
        ],
        propertyOrder: ["priority", "estimate"],
        showEmptyGroups: false,
        showDescription: true,
      });
    });

    test("normalizes stale properties and capability-dependent controls", () => {
      const effective = resolveEffectiveDatabaseView(
        "list",
        presentation,
        {
          group: { propertyId: "priority" },
          subgroup: { propertyId: "priority" },
          completion: { range: "past_week", orderByRecency: true },
          display: {
            fields: [
              { kind: "property", propertyId: "missing" },
              { kind: "property", propertyId: "estimate" },
              { kind: "property", propertyId: "estimate" },
            ],
            propertyOrder: ["missing", "estimate", "priority", "estimate"],
            showEmptyGroups: true,
          },
        },
        capabilities,
        rules,
        {
          sorts: [
            { field: { kind: "property", propertyId: "notes" }, direction: "asc", nulls: "last" },
            {
              field: { kind: "property", propertyId: "priority" },
              direction: "desc",
              nulls: "last",
            },
          ],
        },
      );

      expect(effective).toMatchObject({
        layout: "list",
        rules: {
          sorts: [
            {
              field: { kind: "property", propertyId: "priority" },
              direction: "desc",
              nulls: "last",
            },
          ],
        },
        presentation: {
          group: { propertyId: "priority" },
          subgroup: null,
          display: {
            fields: [{ kind: "property", propertyId: "estimate" }],
            propertyOrder: ["estimate", "priority", "status", "notes"],
            showEmptyGroups: true,
          },
        },
      });
    });

    test("keeps the choice to show empty groups through a group that has none", () => {
      const shown = {
        ...presentation,
        display: { ...presentation.display, showEmptyGroups: true },
      };
      const byNotes = resolveEffectiveDatabaseView(
        "board",
        shown,
        { group: { propertyId: "notes" } },
        {
          ...capabilities,
          properties: capabilities.properties.map((property) => ({ ...property, groupable: true })),
        },
      );
      // Choosing the next group saves these settings as they resolved here.
      expect(byNotes.presentation.group).toEqual({ propertyId: "notes" });
      expect(byNotes.presentation.display.showEmptyGroups).toBe(true);
    });

    test("keeps a complete View-owned order for shown and hidden Properties", () => {
      const durable = resolveEffectiveDatabaseView("board", presentation, undefined, capabilities);
      const desired = resolveEffectiveDatabaseView(
        "board",
        presentation,
        { display: { propertyOrder: ["notes", "estimate", "priority", "status"] } },
        capabilities,
      );

      expect(desired.presentation.display.propertyOrder).toEqual([
        "notes",
        "estimate",
        "priority",
        "status",
      ]);
      expect(compactDatabaseViewPresentationOverride(durable, desired)).toEqual({
        display: { propertyOrder: ["notes", "estimate", "priority", "status"] },
      });
    });

    test("compacts and round-trips a personal presentation delta", () => {
      const durable = resolveEffectiveDatabaseView("board", presentation, undefined, capabilities);
      const desired = resolveEffectiveDatabaseView(
        "board",
        presentation,
        {
          group: { propertyId: "priority" },
          groupDirection: "desc",
          completion: { range: "past_month" },
          display: { fields: [{ kind: "property", propertyId: "estimate" }] },
        },
        capabilities,
      );
      const compact = compactDatabaseViewPresentationOverride(durable, desired);

      expect(compact).toEqual({
        group: { propertyId: "priority" },
        groupDirection: "desc",
        completion: { range: "past_month" },
        display: {
          fields: [{ kind: "property", propertyId: "estimate" }],
          propertyOrder: ["priority", "estimate", "status", "notes"],
        },
      });
      expect(
        resolveEffectiveDatabaseView("board", presentation, compact ?? undefined, capabilities),
      ).toEqual(desired);
      expect(compactDatabaseViewPresentationOverride(durable, durable)).toBeNull();
    });
  });
});
