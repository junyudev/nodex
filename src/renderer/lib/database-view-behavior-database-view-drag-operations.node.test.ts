import { describe, expect, test, vi } from "vite-plus/test";
import {
  groupScopeKeyForPath,
  presentDatabaseGroupPagination,
  withEffectiveDatabaseView,
  type DatabaseViewRenderModel,
} from "./database-view-render-model";
import {
  applyOptimisticDatabaseViewBoardDrop,
  compileDatabaseViewBoardDropProjection,
  buildDatabaseViewBoardDropOperations,
  databaseViewSupportsSortedSlotInference,
  resolveDatabaseViewDropPropertyValues,
  resolveDatabaseViewSortedDropValues,
} from "./database-view-drag-operations";
import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
  parseDataSourcePropertyId,
  parseDataSourceOptionId,
} from "../../shared/database-identities";
import { plainTextToPortableRichText } from "../../shared/block-documents/portable-rich-text";
import { testPropertySemantics } from "../../shared/testing/database-property-record";
import type {
  DatabaseApplyOperationV2,
  DataSourcePageRowV2,
} from "../../shared/database-module-v2";
import { upgradeDatabaseViewConfigV2 } from "../../shared/database-view-presentation";
import { compileDatabaseViewOperationProjection as compile } from "./database-view-operation-projection";
import { DatabaseViewPresentationStore } from "./database-view-presentation";
import { LocalDatabaseEdits, type LocalDatabaseEdit } from "./local-database-edits";
import type { DatabaseViewMutationReceipt } from "./database-view-row-mutations";
import type { ProjectionRegistration } from "./projection-invalidation-registry";

describe("database view drag operations", () => {
  const timestamp = "2026-08-11T00:00:00.000Z";
  const databaseId = parseDatabaseId("database-1");
  const dataSourceId = parseDataSourceId("source-1");
  const viewId = parseDatabaseViewId("view-1");
  const statusId = parseDataSourcePropertyId("p_STATUS01");
  const priorityId = parseDataSourcePropertyId("p_PRIOR001");
  const unavailablePropertyId = parseDataSourcePropertyId("p_MISSING1");

  const row = (pageId: string, status: string, priority: string, rankKey: string) => ({
    pageKey: null,
    membership: {
      membershipId: `membership-${pageId}`,
      dataSourceId,
      revision: 1,
      createdAt: timestamp,
    },
    page: {
      pageId,
      libraryId: "library-1",
      parent: { kind: "data_source" as const, dataSourceId },
      lifecycle: "active" as const,
      parentRevision: 1,
      metadataRevision: 1,
      documentId: `document-${pageId}`,
      documentGeneration: 1,
      documentHeadSeq: 1,
      title: pageId,
      richTitle: plainTextToPortableRichText(pageId),
      preview: "",
      plainText: "",
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    values: {
      [statusId]: {
        propertyId: statusId,
        valueType: "select" as const,
        value: status,
        revision: 2,
      },
      [priorityId]: {
        propertyId: priorityId,
        valueType: "select" as const,
        value: priority,
        revision: 3,
      },
    },
    work: { unsatisfiedCount: 0, blockers: [], owner: null, assignee: null, autoStart: false },
    taskParent: { parentPageId: null, siblingRank: null, valueRevision: 1 },
    position: { rankKey, revision: 4 },
    effectiveGroupKey: status,
    effectiveSubgroupKey: priority,
  });

  const model: DatabaseViewRenderModel = {
    routingContext: { kind: "project", projectId: "project-1" },
    libraryId: "library-1",
    databaseViewId: viewId,
    databaseId,
    dataSourceId,
    databaseName: "Tasks",
    dataSourceName: "Tasks",
    viewName: "Work",
    storeEpoch: "epoch-1",
    commitSeq: 1,
    columns: [],
    query: {
      database: {
        databaseId,
        libraryId: "library-1",
        name: "Tasks",
        lifecycle: "active",
        defaultViewId: viewId,
        metadataRevision: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      dataSource: {
        dataSourceId,
        libraryId: "library-1",
        homeDatabaseId: databaseId,
        name: "Tasks",
        schemaKey: "nodex.pages",
        schemaRevision: 1,
        lifecycle: "active",
        rankKey: "a",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      view: {
        viewId,
        databaseId,
        dataSourceId,
        name: "Work",
        layout: "board",
        config: {
          schemaKey: "nodex.database-view",
          schemaVersion: 6,
          rules: {
            propertyFilters: [],
            advancedFilter: null,
            sorts: [{ field: { kind: "manual" }, direction: "asc", nulls: "last" }],
          },
          presentation: {
            conditionalColors: [],
            calendar: { placeBy: "schedule" },
            group: { propertyId: statusId },
            subgroup: { propertyId: priorityId },
            groupDirection: "asc",
            completion: { range: "all", orderByRecency: false },
            hierarchy: { showSubPages: true, nestedSubPages: false },
            display: { fields: [], propertyOrder: [], showEmptyGroups: true },
          },
        },
        isDefault: true,
        revision: 1,
        rankKey: "a",
        lifecycle: "active",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      properties: [
        {
          propertyId: statusId,
          dataSourceId,
          name: "Status",
          ...testPropertySemantics("select", 1),
          valueType: "select",
          config: {
            options: [
              { id: "o_DOING001", name: "Doing" },
              { id: "o_DONE0001", name: "Done" },
            ],
          },
          rankKey: "a",
          lifecycle: "active",
          revision: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        {
          propertyId: priorityId,
          dataSourceId,
          name: "Priority",
          ...testPropertySemantics("select", 1),
          valueType: "select",
          config: {
            options: [
              { id: "o_HIGH0001", name: "High" },
              { id: "o_LOW00001", name: "Low" },
            ],
          },
          rankKey: "b",
          lifecycle: "active",
          revision: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
      rows: [
        row("page-1", "o_DOING001", "o_HIGH0001", "a"),
        row("page-2", "o_DONE0001", "o_LOW00001", "b"),
        row("page-3", "o_DONE0001", "o_LOW00001", "c"),
      ],
    },
  };

  const prioritySortedModel = (): DatabaseViewRenderModel => ({
    ...model,
    query: {
      ...model.query,
      view: {
        ...model.query.view,
        config: {
          ...model.query.view.config,
          rules: {
            ...model.query.view.config.rules,
            sorts: [
              {
                field: { kind: "property", propertyId: priorityId },
                direction: "desc",
                nulls: "last",
              },
            ],
          },
          presentation: { ...model.query.view.config.presentation, subgroup: null },
        },
      },
      rows: model.query.rows.map((candidate) => ({
        ...candidate,
        effectiveSubgroupKey: null,
      })),
    },
  });

  describe("buildDatabaseViewBoardDropOperations", () => {
    test("compiles against the surface presentation while its Store snapshot still has durable rules", () => {
      const priorityProjectedModel: DatabaseViewRenderModel = {
        ...model,
        query: {
          ...model.query,
          rows: model.query.rows.map((candidate) => ({
            ...candidate,
            effectiveGroupKey: candidate.values[priorityId]?.value as string,
            effectiveSubgroupKey: null,
          })),
        },
      };
      const effectiveModel = withEffectiveDatabaseView(priorityProjectedModel, {
        layout: "board",
        rules: {
          ...model.query.view.config.rules,
          sorts: [
            {
              field: { kind: "property", propertyId: priorityId },
              direction: "asc",
              nulls: "last",
            },
          ],
        },
        presentation: {
          ...model.query.view.config.presentation,
          group: { propertyId: priorityId },
          subgroup: null,
        },
      });

      expect(
        buildDatabaseViewBoardDropOperations({
          model: effectiveModel,
          pageIds: ["page-1"],
          target: {
            groupKey: "o_LOW00001",
            subgroupKey: null,
            beforePageId: "page-3",
          },
        }),
      ).toEqual([
        {
          kind: "edit_property_values",
          edits: [
            {
              pageId: "page-1",
              dataSourceId,
              propertyId: priorityId,
              edit: {
                kind: "replace",
                expectedValueRevision: 3,
                value: { kind: "select", optionId: "o_LOW00001" },
              },
            },
          ],
        },
        {
          kind: "position_pages",
          viewId,
          pages: [{ pageId: "page-1", expectedPositionRevision: 4 }],
          beforePageId: "page-3",
        },
      ]);
    });

    test("moves group, subgroup, and global manual rank in one operation list", () => {
      expect(
        buildDatabaseViewBoardDropOperations({
          model,
          pageIds: ["page-1"],
          target: {
            groupKey: "o_DONE0001",
            subgroupKey: "o_LOW00001",
            beforePageId: "page-3",
          },
        }),
      ).toEqual([
        {
          kind: "edit_property_values",
          edits: [
            {
              pageId: "page-1",
              dataSourceId,
              propertyId: statusId,
              edit: {
                kind: "replace",
                expectedValueRevision: 2,
                value: { kind: "select", optionId: "o_DONE0001" },
              },
            },
            {
              pageId: "page-1",
              dataSourceId,
              propertyId: priorityId,
              edit: {
                kind: "replace",
                expectedValueRevision: 3,
                value: { kind: "select", optionId: "o_LOW00001" },
              },
            },
          ],
        },
        {
          kind: "position_pages",
          viewId,
          pages: [{ pageId: "page-1", expectedPositionRevision: 4 }],
          beforePageId: "page-3",
        },
      ]);
    });

    test("rejects a self anchor without emitting a partial property write", () => {
      expect(
        buildDatabaseViewBoardDropOperations({
          model,
          pageIds: ["page-1", "page-2"],
          target: {
            groupKey: "o_DONE0001",
            subgroupKey: "o_LOW00001",
            beforePageId: "page-2",
          },
        }),
      ).toEqual([]);
    });

    test("reorders inside one Board cell without rewriting grouping values", () => {
      expect(
        buildDatabaseViewBoardDropOperations({
          model,
          pageIds: ["page-2"],
          target: {
            groupKey: "o_DONE0001",
            subgroupKey: "o_LOW00001",
            beforePageId: "page-3",
          },
        }),
      ).toEqual([
        {
          kind: "position_pages",
          viewId,
          pages: [{ pageId: "page-2", expectedPositionRevision: 4 }],
          beforePageId: "page-3",
        },
      ]);
    });

    test("keeps fractional manual positioning when the View has no sort rule", () => {
      const unsortedModel: DatabaseViewRenderModel = {
        ...model,
        query: {
          ...model.query,
          view: {
            ...model.query.view,
            config: {
              ...model.query.view.config,
              rules: { ...model.query.view.config.rules, sorts: [] },
            },
          },
        },
      };
      expect(
        buildDatabaseViewBoardDropOperations({
          model: unsortedModel,
          pageIds: ["page-2"],
          target: {
            groupKey: "o_DONE0001",
            subgroupKey: "o_LOW00001",
            beforePageId: "page-3",
          },
        }),
      ).toEqual([
        {
          kind: "position_pages",
          viewId,
          pages: [{ pageId: "page-2", expectedPositionRevision: 4 }],
          beforePageId: "page-3",
        },
      ]);
    });

    test("infers the sorted Property value shared by the insertion neighbors", () => {
      const sortedModel = prioritySortedModel();
      const target = {
        groupKey: "o_DONE0001",
        subgroupKey: null,
        beforePageId: "page-3",
      } as const;

      expect(
        resolveDatabaseViewSortedDropValues({
          model: sortedModel,
          pageIds: ["page-1"],
          target,
        }),
      ).toEqual([{ propertyId: priorityId, value: "o_LOW00001" }]);
      expect(databaseViewSupportsSortedSlotInference(sortedModel)).toBe(true);
      expect(
        buildDatabaseViewBoardDropOperations({
          model: sortedModel,
          pageIds: ["page-1"],
          target,
        }),
      ).toEqual([
        {
          kind: "edit_property_values",
          edits: [
            {
              pageId: "page-1",
              dataSourceId,
              propertyId: statusId,
              edit: {
                kind: "replace",
                expectedValueRevision: 2,
                value: { kind: "select", optionId: "o_DONE0001" },
              },
            },
            {
              pageId: "page-1",
              dataSourceId,
              propertyId: priorityId,
              edit: {
                kind: "replace",
                expectedValueRevision: 3,
                value: { kind: "select", optionId: "o_LOW00001" },
              },
            },
          ],
        },
        {
          kind: "position_pages",
          viewId,
          pages: [{ pageId: "page-1", expectedPositionRevision: 4 }],
          beforePageId: "page-3",
        },
      ]);
    });

    test("preserves the mouse-up Property intent while recompiling against newer authority", () => {
      const sortedModel = prioritySortedModel();
      const target = {
        groupKey: "o_DONE0001",
        subgroupKey: null,
        beforePageId: "page-3",
      } as const;
      const propertyValues = resolveDatabaseViewDropPropertyValues({
        model: sortedModel,
        pageIds: ["page-1"],
        target,
      });
      const rebasedModel = {
        ...sortedModel,
        query: {
          ...sortedModel.query,
          rows: sortedModel.query.rows.map((row) =>
            row.page.pageId === "page-3"
              ? {
                  ...row,
                  values: {
                    ...row.values,
                    [priorityId]: {
                      ...row.values[priorityId]!,
                      value: "o_HIGH0001",
                    },
                  },
                }
              : row,
          ),
        },
      } satisfies DatabaseViewRenderModel;

      expect(
        resolveDatabaseViewDropPropertyValues({
          model: rebasedModel,
          pageIds: ["page-1"],
          target,
        }),
      ).toEqual([{ propertyId: statusId, value: "o_DONE0001" }]);
      expect(
        buildDatabaseViewBoardDropOperations({
          model: rebasedModel,
          pageIds: ["page-1"],
          target,
          propertyValues,
        })[0],
      ).toEqual({
        kind: "edit_property_values",
        edits: [
          {
            pageId: "page-1",
            dataSourceId,
            propertyId: statusId,
            edit: {
              kind: "replace",
              expectedValueRevision: 2,
              value: { kind: "select", optionId: "o_DONE0001" },
            },
          },
          {
            pageId: "page-1",
            dataSourceId,
            propertyId: priorityId,
            edit: {
              kind: "replace",
              expectedValueRevision: 3,
              value: { kind: "select", optionId: "o_LOW00001" },
            },
          },
        ],
      });
    });

    test("reorders equal Property values by their fractional tie-break", () => {
      const sortedModel = prioritySortedModel();

      expect(
        buildDatabaseViewBoardDropOperations({
          model: sortedModel,
          pageIds: ["page-3"],
          target: {
            groupKey: "o_DONE0001",
            subgroupKey: null,
            beforePageId: "page-2",
          },
        }),
      ).toEqual([
        {
          kind: "position_pages",
          viewId,
          pages: [{ pageId: "page-3", expectedPositionRevision: 4 }],
          beforePageId: "page-2",
        },
      ]);
    });

    test("moves across groups when one Property owns grouping and ordering", () => {
      const sortedModel = prioritySortedModel();
      const groupedModel: DatabaseViewRenderModel = {
        ...sortedModel,
        query: {
          ...sortedModel.query,
          view: {
            ...sortedModel.query.view,
            config: {
              ...sortedModel.query.view.config,
              presentation: {
                ...sortedModel.query.view.config.presentation,
                group: { propertyId: priorityId },
              },
            },
          },
          rows: sortedModel.query.rows.map((candidate) => ({
            ...candidate,
            effectiveGroupKey: candidate.values[priorityId]?.value as string,
          })),
        },
      };
      const target = {
        groupKey: "o_LOW00001",
        subgroupKey: null,
        beforePageId: "page-2",
      } as const;
      const propertyValues = resolveDatabaseViewDropPropertyValues({
        model: groupedModel,
        pageIds: ["page-1"],
        target,
      });

      expect(propertyValues).toEqual([
        {
          propertyId: priorityId,
          value: "o_LOW00001",
        },
      ]);
      const optimistic = applyOptimisticDatabaseViewBoardDrop(groupedModel, {
        pageIds: ["page-1"],
        fallbackRows: [groupedModel.query.rows[0]!],
        target,
        propertyValues,
      });
      expect(optimistic.query.rows.find((row) => row.page.pageId === "page-1")).toMatchObject({
        effectiveGroupKey: "o_LOW00001",
        values: { [priorityId]: { value: "o_LOW00001" } },
      });
      expect(
        buildDatabaseViewBoardDropOperations({
          model: groupedModel,
          pageIds: ["page-1"],
          target,
        }).map((operation) => operation.kind),
      ).toEqual(["edit_property_values", "position_pages"]);
    });

    test("keeps the optimistic sorted drop until canonical order converges", () => {
      const sortedModel = prioritySortedModel();
      const projection = {
        pageIds: ["page-3"],
        fallbackRows: [sortedModel.query.rows[2]!],
        target: {
          groupKey: "o_DONE0001",
          subgroupKey: null,
          beforePageId: "page-2",
        },
        propertyValues: [],
      } as const;

      const optimistic = applyOptimisticDatabaseViewBoardDrop(sortedModel, projection);
      expect(optimistic.query.rows.map((row) => row.page.pageId)).toEqual([
        "page-1",
        "page-3",
        "page-2",
      ]);
      expect(optimistic.columns.flatMap((column) => column.rows).map((row) => row.pageId)).toEqual([
        "page-1",
        "page-3",
        "page-2",
      ]);
      expect(applyOptimisticDatabaseViewBoardDrop(optimistic, projection)).toBe(optimistic);

      const repairingAuthority = {
        ...sortedModel,
        query: {
          ...sortedModel.query,
          rows: sortedModel.query.rows.filter((row) => row.page.pageId !== "page-3"),
        },
      };
      expect(
        applyOptimisticDatabaseViewBoardDrop(repairingAuthority, projection).query.rows.map(
          (row) => row.page.pageId,
        ),
      ).toEqual(["page-1", "page-3", "page-2"]);
    });

    test("presents an unanchored tail at once but proves it only for a complete target", () => {
      const canonical = prioritySortedModel();
      const projection = {
        pageIds: ["page-3"],
        fallbackRows: [canonical.query.rows[2]!],
        target: { groupKey: "o_DONE0001", subgroupKey: null },
        propertyValues: [],
      } as const;
      const provisional = compileDatabaseViewBoardDropProjection(canonical, projection);
      expect(provisional.proof).toBe("read");
      expect(provisional.apply(canonical).query.rows.at(-1)?.effectiveGroupKey).toBe("o_DONE0001");
      expect(
        compileDatabaseViewBoardDropProjection(canonical, projection, { targetComplete: false })
          .proof,
      ).toBe("read");
      expect(
        compileDatabaseViewBoardDropProjection(canonical, projection, { targetComplete: true })
          .proof,
      ).toBe("exact");
    });

    test("does not mistake an unavailable drop anchor for canonical tail materialization", () => {
      const canonical = prioritySortedModel();
      const projection = {
        pageIds: ["page-3"],
        fallbackRows: [canonical.query.rows[2]!],
        target: { groupKey: "o_DONE0001", subgroupKey: null, beforePageId: "page-2" },
        propertyValues: [],
      } as const;
      const plan = compileDatabaseViewBoardDropProjection(canonical, projection);
      expect(plan.proof).toBe("exact");
      const missing = {
        ...canonical,
        query: {
          ...canonical.query,
          rows: canonical.query.rows.filter((row) => row.page.pageId !== "page-2"),
        },
      };
      expect(plan.apply(missing)).not.toBe(missing);
      const unavailable = compileDatabaseViewBoardDropProjection(missing, projection);
      expect(unavailable.proof).toBe("read");
      expect(unavailable.apply(missing)).toBe(missing);
      const materialized = applyOptimisticDatabaseViewBoardDrop(canonical, projection);
      expect(plan.apply(materialized)).toBe(materialized);
    });

    test("never replays a drop into a replaced Data Source or Membership", () => {
      const canonical = prioritySortedModel();
      const plan = compileDatabaseViewBoardDropProjection(canonical, {
        pageIds: ["page-3"],
        fallbackRows: [canonical.query.rows[2]!],
        target: { groupKey: "o_DONE0001", subgroupKey: null, beforePageId: "page-2" },
        propertyValues: [{ propertyId: statusId, value: "o_DONE0001" }],
      });
      const replacedSource = {
        ...canonical,
        dataSourceId: parseDataSourceId("replacement-source"),
      };
      const replacedMembership = {
        ...canonical,
        query: {
          ...canonical.query,
          rows: canonical.query.rows.map((row) =>
            row.page.pageId !== "page-3"
              ? row
              : {
                  ...row,
                  membership: { ...row.membership, membershipId: "replacement-membership" },
                },
          ),
        },
      };
      for (const replaced of [replacedSource, replacedMembership]) {
        const projected = plan.apply(replaced);
        expect(projected).not.toBe(replaced);
        expect(projected.query).toBe(replaced.query);
      }
    });

    test("a card moved to another column stays there when it is then moved within it", () => {
      const canonical = {
        ...model,
        query: {
          ...model.query,
          view: {
            ...model.query.view,
            config: {
              ...model.query.view.config,
              presentation: { ...model.query.view.config.presentation, subgroup: null },
            },
          },
          rows: model.query.rows.map((item) => ({ ...item, effectiveSubgroupKey: null })),
        },
      };
      const owner = new DatabaseViewPresentationStore(
        canonical,
        () => ({ register: () => () => undefined }),
        new LocalDatabaseEdits(),
      );
      const detach = owner.attach();
      const drop = (
        operationId: string,
        beforePageId: string,
        propertyValues: readonly { propertyId: typeof statusId; value: string }[],
      ) =>
        owner.present(
          {
            operationId,
            storeEpoch: canonical.storeEpoch,
            change: { kind: "write", operations: [], fields: [] },
          },
          compileDatabaseViewBoardDropProjection(canonical, {
            pageIds: ["page-1"],
            fallbackRows: [canonical.query.rows[0]!],
            target: { groupKey: "o_DONE0001", subgroupKey: null, beforePageId },
            propertyValues,
          }),
        );
      drop("into-done", "page-2", [{ propertyId: statusId, value: "o_DONE0001" }]);
      drop("within-done", "page-3", []);
      const { rows } = owner.project(canonical).model.query;
      expect(rows.map((item) => item.page.pageId)).toEqual(["page-2", "page-1", "page-3"]);
      expect(rows[1]!.values[statusId]!.value).toBe("o_DONE0001");
      expect(rows[1]!.effectiveGroupKey).toBe("o_DONE0001");
      detach();
    });

    test("yields a later Page value without dropping other values or Pages in the same drop", () => {
      const canonical = prioritySortedModel();
      const projection = {
        pageIds: ["page-1", "page-3"],
        fallbackRows: [canonical.query.rows[0]!, canonical.query.rows[2]!],
        target: { groupKey: "o_DONE0001", subgroupKey: null, beforePageId: "page-2" },
        propertyValues: [
          { propertyId: statusId, value: "o_DONE0001" },
          { propertyId: priorityId, value: "o_HIGH0001" },
        ],
      } as const;
      const plan = compileDatabaseViewBoardDropProjection(canonical, projection);
      plan.acknowledge?.({
        committedRevisions: {
          [`value:${dataSourceId}:membership-page-1:${priorityId}`]: 4,
          [`value:${dataSourceId}:membership-page-1:${statusId}`]: 3,
        },
      });
      const remote = {
        ...canonical,
        query: {
          ...canonical.query,
          rows: canonical.query.rows.map((row) =>
            row.page.pageId !== "page-1"
              ? row
              : {
                  ...row,
                  values: {
                    ...row.values,
                    [priorityId]: { ...row.values[priorityId]!, value: "o_LOW00001", revision: 5 },
                  },
                },
          ),
        },
      };
      const projected = plan.apply(remote);
      const byId = new Map(projected.query.rows.map((row) => [row.page.pageId, row]));
      expect(byId.get("page-1")?.values[priorityId]?.value).toBe("o_LOW00001");
      expect(byId.get("page-1")?.values[statusId]?.value).toBe("o_DONE0001");
      expect(byId.get("page-3")?.values[priorityId]?.value).toBe("o_HIGH0001");
      expect(projected.query.rows.map((row) => row.page.pageId)).toEqual([
        "page-1",
        "page-3",
        "page-2",
      ]);
      expect(plan.apply(projected)).toBe(projected);
    });

    test("does not promise an exact slot after a derived secondary sort", () => {
      expect(
        databaseViewSupportsSortedSlotInference({
          ...model,
          query: {
            ...model.query,
            view: {
              ...model.query.view,
              config: {
                ...model.query.view.config,
                rules: {
                  ...model.query.view.config.rules,
                  sorts: [
                    {
                      field: { kind: "property", propertyId: priorityId },
                      direction: "asc",
                      nulls: "last",
                    },
                    { field: { kind: "title" }, direction: "asc", nulls: "last" },
                  ],
                },
              },
            },
          },
        }),
      ).toBe(false);
    });

    test("does not infer a writable slot without active Property semantics", () => {
      expect(
        databaseViewSupportsSortedSlotInference({
          ...model,
          query: {
            ...model.query,
            view: {
              ...model.query.view,
              config: {
                ...model.query.view.config,
                rules: {
                  ...model.query.view.config.rules,
                  sorts: [
                    {
                      field: { kind: "property", propertyId: unavailablePropertyId },
                      direction: "asc",
                      nulls: "last",
                    },
                  ],
                },
              },
            },
          },
        }),
      ).toBe(false);
    });

    test("describes structural and sorted Property changes from one drop proposal", () => {
      const sortedModel = prioritySortedModel();

      expect(
        resolveDatabaseViewDropPropertyValues({
          model: sortedModel,
          pageIds: ["page-1"],
          target: {
            groupKey: "o_DONE0001",
            subgroupKey: null,
            beforePageId: "page-3",
          },
        }),
      ).toEqual([
        { propertyId: statusId, value: "o_DONE0001" },
        { propertyId: priorityId, value: "o_LOW00001" },
      ]);
      expect(
        resolveDatabaseViewDropPropertyValues({
          model,
          pageIds: ["page-2"],
          target: {
            groupKey: "o_DONE0001",
            subgroupKey: "o_LOW00001",
            beforePageId: "page-3",
          },
        }),
      ).toEqual([]);
      expect(
        resolveDatabaseViewDropPropertyValues({
          model: sortedModel,
          pageIds: ["page-2"],
          target: {
            groupKey: "o_DONE0001",
            subgroupKey: null,
            beforePageId: "page-3",
          },
        }),
      ).toEqual([]);
    });

    test("does not advertise an exact slot for intrinsic sorting", () => {
      expect(
        databaseViewSupportsSortedSlotInference({
          ...model,
          query: {
            ...model.query,
            view: {
              ...model.query.view,
              config: {
                ...model.query.view.config,
                rules: {
                  ...model.query.view.config.rules,
                  sorts: [{ field: { kind: "title" }, direction: "asc", nulls: "last" }],
                },
              },
            },
          },
        }),
      ).toBe(false);
    });
  });

  test("presents a grouping edit in its new group by manual rank until Core's read", () => {
    const select = (
      pageId: string,
      propertyId: typeof statusId,
      optionId: string,
    ): DatabaseApplyOperationV2 => ({
      kind: "edit_property_values",
      edits: [
        {
          pageId,
          dataSourceId,
          propertyId,
          edit: {
            kind: "replace",
            expectedValueRevision: 2,
            value: {
              kind: "select",
              optionId: parseDataSourceOptionId({ propertyId, value: optionId }),
            },
          },
        },
      ],
    });
    const cells = (value: DatabaseViewRenderModel) =>
      value.query.rows.map((row) => [
        row.page.pageId,
        row.effectiveGroupKey,
        row.effectiveSubgroupKey,
      ]);
    // page-3 ranks after page-1, so it joins Doing/High behind it.
    const regroup = compile(model, [
      select("page-3", statusId, "o_DOING001"),
      select("page-3", priorityId, "o_HIGH0001"),
    ]);
    expect(regroup.proof).toBe("read");
    const projected = regroup.apply(model);
    expect(cells(projected)).toEqual([
      ["page-1", "o_DOING001", "o_HIGH0001"],
      ["page-3", "o_DOING001", "o_HIGH0001"],
      ["page-2", "o_DONE0001", "o_LOW00001"],
    ]);
    expect(projected.columns.find((column) => column.groupKey === "o_DOING001")?.rows).toHaveLength(
      2,
    );
    // Once canonical rows carry the edit, the presentation yields to Core's order.
    const canonical = {
      ...model,
      query: {
        ...model.query,
        rows: [
          model.query.rows[1]!,
          ...projected.query.rows.filter((row) => row.page.pageId !== "page-2"),
        ],
      },
    };
    expect(regroup.apply(canonical)).toBe(canonical);
    // An empty target cell receives the row at the end.
    const empty = compile(model, [select("page-2", statusId, "o_DOING001")]).apply(model);
    expect(cells(empty).at(-1)).toEqual(["page-2", "o_DOING001", "o_LOW00001"]);

    // Group totals follow the presented rows, so a column that was empty opens for its first Page.
    const scope = (row: DataSourcePageRowV2) =>
      groupScopeKeyForPath(row.effectiveGroupKey, row.effectiveSubgroupKey);
    const from = scope(model.query.rows.find((row) => row.page.pageId === "page-2")!);
    const to = scope(empty.query.rows.at(-1)!);
    const totals = new Map([
      [from, { loadedRows: 1, totalRows: 60 }],
      [to, { loadedRows: 0, totalRows: 0 }],
    ]);
    expect(presentDatabaseGroupPagination(totals, model.query.rows, empty.query.rows)).toEqual(
      new Map([
        [from, { loadedRows: 0, totalRows: 59 }],
        [to, { loadedRows: 1, totalRows: 1 }],
      ]),
    );
    expect(presentDatabaseGroupPagination(totals, model.query.rows, [...model.query.rows])).toBe(
      totals,
    );

    // An edit that breaks the View's filter takes the Page out at once, unless
    // the local evaluator already disagrees with Core about the Page it returned.
    const filtered = {
      ...model,
      query: {
        ...model.query,
        view: {
          ...model.query.view,
          config: {
            ...model.query.view.config,
            rules: {
              ...model.query.view.config.rules,
              advancedFilter: {
                kind: "group" as const,
                operator: "and" as const,
                children: [
                  {
                    kind: "clause" as const,
                    propertyId: statusId,
                    operator: "select_is_not" as const,
                    value: "o_DONE0001",
                  },
                ],
              },
            },
          },
        },
      },
    };
    // A filter only this person applies counts as much as one saved in the View.
    const personallyFiltered = withEffectiveDatabaseView(model, {
      layout: "board",
      ...filtered.query.view.config,
    });
    for (const view of [filtered, personallyFiltered]) {
      const pageIds = (operations: readonly DatabaseApplyOperationV2[]) =>
        compile(view, operations)
          .apply(view)
          .query.rows.map((row) => row.page.pageId);
      expect(pageIds([select("page-1", statusId, "o_DONE0001")])).not.toContain("page-1");
      expect(pageIds([select("page-2", priorityId, "o_HIGH0001")])).toContain("page-2");
    }
  });

  test("shows an option created or deleted by the same edit on the Pages it touches", () => {
    const optionId = parseDataSourceOptionId({ propertyId: statusId, value: "o_REVIEW01" });
    const statuses = (operations: readonly DatabaseApplyOperationV2[]) => {
      const projection = compile(model, operations);
      expect(projection.presents).toBe(true);
      return projection
        .apply(model)
        .query.rows.map((row) => [row.page.pageId, row.values[statusId]?.value]);
    };
    const option = { dataSourceId, propertyId: statusId, expectedPropertyRevision: 1 };
    expect(
      statuses([
        { kind: "put_option", ...option, optionId, name: "Review" },
        {
          kind: "edit_property_values",
          edits: [
            {
              pageId: "page-1",
              dataSourceId,
              propertyId: statusId,
              edit: {
                kind: "replace",
                expectedValueRevision: 2,
                value: { kind: "select", optionId },
              },
            },
          ],
        },
      ]),
    ).toContainEqual(["page-1", "o_REVIEW01"]);
    expect(
      statuses([
        {
          kind: "delete_option_and_clear_values",
          ...option,
          optionId: parseDataSourceOptionId({ propertyId: statusId, value: "o_DONE0001" }),
        },
      ]),
    ).toEqual([
      ["page-1", "o_DOING001"],
      ["page-2", null],
      ["page-3", null],
    ]);
  });
});

describe("database view operation projection", () => {
  const databaseId = parseDatabaseId("db");
  const viewId = parseDatabaseViewId("view");
  const dataSourceId = parseDataSourceId("source");
  const propertyId = parseDataSourcePropertyId("p_SCORE001");
  const timestamp = "2026-09-06T00:00:00Z";
  const lifecycle = "active" as const;
  const model = (): DatabaseViewRenderModel => ({
    routingContext: { kind: "library" },
    libraryId: "library",
    databaseId,
    databaseViewId: viewId,
    dataSourceId,
    databaseName: "Tasks",
    dataSourceName: "Tasks",
    viewName: "All",
    storeEpoch: "epoch",
    commitSeq: 4,
    columns: [],
    query: {
      database: {
        databaseId,
        libraryId: "library",
        name: "Tasks",
        lifecycle,
        defaultViewId: viewId,
        metadataRevision: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      dataSource: {
        dataSourceId,
        libraryId: "library",
        homeDatabaseId: databaseId,
        name: "Tasks",
        schemaKey: "nodex.pages",
        schemaRevision: 1,
        lifecycle,
        rankKey: "a",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      view: {
        viewId,
        databaseId,
        dataSourceId,
        name: "All",
        layout: "board",
        lifecycle,
        revision: 1,
        rankKey: "a",
        isDefault: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        config: upgradeDatabaseViewConfigV2({
          schemaKey: "nodex.database-view",
          schemaVersion: 2,
          filter: { kind: "group", operator: "and", children: [] },
          sort: [],
          group: null,
          display: { propertyIds: [propertyId], showTitle: true },
        }),
      },
      properties: [
        {
          propertyId,
          dataSourceId,
          name: "Score",
          ...testPropertySemantics("number"),
          valueType: "number",
          config: {},
          rankKey: "a",
          lifecycle,
          revision: 1,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
      rows: ["a", "b", "c", "d"].map((pageId, index) => ({
        pageKey: null,
        membership: { membershipId: pageId, dataSourceId, revision: 1, createdAt: timestamp },
        page: {
          pageId,
          libraryId: "library",
          parent: { kind: "data_source", dataSourceId },
          lifecycle,
          parentRevision: 1,
          metadataRevision: 1,
          documentId: pageId,
          documentGeneration: 1,
          documentHeadSeq: 1,
          title: pageId,
          richTitle: plainTextToPortableRichText(pageId),
          preview: "",
          plainText: "",
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        values: { [propertyId]: { propertyId, valueType: "number", value: index, revision: 1 } },
        work: { unsatisfiedCount: 0, blockers: [], owner: null, assignee: null, autoStart: false },
        taskParent: { parentPageId: null, siblingRank: null, valueRevision: 1 },
        position: { rankKey: String(index), revision: 1 },
        effectiveGroupKey: null,
        effectiveSubgroupKey: null,
      })),
    },
  });
  const valueEdit = (pageId = "a", value = 12): DatabaseApplyOperationV2 => ({
    kind: "edit_property_values",
    edits: [
      {
        pageId,
        dataSourceId,
        propertyId,
        edit: { kind: "replace", expectedValueRevision: 1, value: { kind: "number", value } },
      },
    ],
  });
  const move = (beforePageId?: string): DatabaseApplyOperationV2 => ({
    kind: "position_pages",
    viewId,
    pages: [
      { pageId: "c", expectedPositionRevision: 1 },
      { pageId: "a", expectedPositionRevision: 1 },
    ],
    ...(beforePageId ? { beforePageId } : {}),
  });
  const order = (value: DatabaseViewRenderModel) => value.query.rows.map((row) => row.page.pageId);
  const withRow = (
    source: DatabaseViewRenderModel,
    pageId: string,
    update: (row: DataSourcePageRowV2) => DataSourcePageRowV2,
  ): DatabaseViewRenderModel => ({
    ...source,
    query: {
      ...source.query,
      rows: source.query.rows.map((row) => (row.page.pageId === pageId ? update(row) : row)),
    },
  });

  const receipt = (operationId: string, commitSeq = 5): DatabaseViewMutationReceipt => ({
    operationId,
    routingContext: { kind: "library" },
    libraryId: "library",
    storeEpoch: "epoch",
    duplicate: false,
    operationKinds: ["edit_property_values"],
    operationOutcomes: [],
    affectedDatabaseIds: [databaseId],
    affectedDataSourceIds: [dataSourceId],
    affectedPageIds: ["a"],
    affectedViewIds: [viewId],
    committedRevisions: {},
    commitSeq,
    committedAt: timestamp,
  });

  describe("Database View presentation owner", () => {
    type Send = (
      operations: readonly DatabaseApplyOperationV2[],
    ) => Promise<DatabaseViewMutationReceipt>;
    /** One mounted View and the ledger its edits go through. */
    const mount = (
      canonical: DatabaseViewRenderModel,
      register: (registration: ProjectionRegistration) => () => void = () => () => undefined,
    ) => {
      const edits = new LocalDatabaseEdits();
      const owner = new DatabaseViewPresentationStore(canonical, () => ({ register }), edits);
      const detach = owner.attach();
      const submit = (
        operationId: string,
        operations: readonly DatabaseApplyOperationV2[],
        send: Send,
        projection?: ReturnType<typeof compile>,
      ) => {
        const edit: LocalDatabaseEdit = {
          operationId,
          storeEpoch: canonical.storeEpoch,
          change: { kind: "write", operations, fields: [] },
        };
        owner.present(edit, projection);
        return edits.submit(edit, {
          send: (writes) => send(writes.operations),
          receiptOf: (committed) => committed,
          isUnconfirmed: () => true,
        });
      };
      return { edits, owner, detach, submit };
    };
    test("retains pending Page invalidation dependencies after they leave the canonical window", async () => {
      const canonical = {
        ...model(),
      };
      const registrations: ProjectionRegistration[] = [];
      const { edits, owner, detach, submit } = mount(canonical, (registration) => {
        registrations.push(registration);
        return () => undefined;
      });
      await expect(
        submit("uncertain-page", [valueEdit()], async () => {
          throw new Error("Disconnected");
        }),
      ).rejects.toThrow("Disconnected");
      owner.update({ ...canonical, query: { ...canonical.query, rows: [] } });
      expect(registrations[0]!.getDependencies().pageIds).toContain("a");
      edits.forsake("uncertain-page");
      expect(registrations[0]!.getDependencies().pageIds).toEqual([]);
      detach();
    });

    test("retains independent Property previews on the same Page", async () => {
      const original = model();
      const secondPropertyId = parseDataSourcePropertyId("p_SCORE002");
      const canonical = {
        ...original,
        query: {
          ...original.query,
          properties: [
            ...original.query.properties,
            { ...original.query.properties[0]!, propertyId: secondPropertyId },
          ],
        },
      };
      const { owner, detach, submit } = mount(canonical);
      const first = valueEdit();
      const second: DatabaseApplyOperationV2 = {
        kind: "edit_property_values",
        edits: [
          {
            pageId: "a",
            dataSourceId,
            propertyId: secondPropertyId,
            edit: {
              kind: "replace",
              expectedValueRevision: 0,
              value: { kind: "number", value: 50 },
            },
          },
        ],
      };
      await submit("score", [first], async () => receipt("score"));
      await submit("other-score", [second], async () => receipt("other-score", 6));
      const projected = owner.project(canonical).model.query.rows[0]!;
      expect(projected.values[propertyId]!.value).toBe(12);
      expect(projected.values[secondPropertyId]!.value).toBe(50);
      expect(owner.getActivity().acknowledged).toBe(2);
      detach();
    });

    test("keeps the rest of a batch on screen when one of its Pages is edited again", async () => {
      const canonical = model();
      const { owner, detach, submit } = mount(canonical);
      const committed = (operationId: string, revision: number, pageIds: readonly string[]) => ({
        ...receipt(operationId, 3 + revision),
        committedRevisions: Object.fromEntries(
          pageIds.map((pageId) => [`value:${dataSourceId}:${pageId}:${propertyId}`, revision]),
        ),
      });
      const scores = (value: DatabaseViewRenderModel) =>
        value.query.rows.map((item) => item.values[propertyId]!.value);
      const read = (values: readonly (readonly [string, number, number])[], commitSeq: number) =>
        values.reduce(
          (current, [pageId, value, revision]) =>
            withRow(current, pageId, (item) => ({
              ...item,
              values: { [propertyId]: { ...item.values[propertyId]!, value, revision } },
            })),
          { ...canonical, commitSeq },
        );
      await submit("batch", [valueEdit("a"), valueEdit("b"), valueEdit("c")], async () =>
        committed("batch", 2, ["a", "b", "c"]),
      );
      let answer!: () => void;
      const again = submit("again", [valueEdit("a", 50)], async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return committed("again", 3, ["a"]);
      });
      expect(scores(owner.project(canonical).model)).toEqual([50, 12, 12, 3]);

      // Core's read of the batch retires it and leaves the later edit on top.
      const batch = read(
        [
          ["a", 12, 2],
          ["b", 12, 2],
          ["c", 12, 2],
        ],
        5,
      );
      owner.update(batch);
      const covered = owner.project(batch);
      expect(scores(covered.model)).toEqual([50, 12, 12, 3]);
      owner.markRendered(covered.renderToken!);
      expect(owner.getActivity()).toMatchObject({ acknowledged: 0, pending: 1 });

      await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
      answer();
      await again;
      const both = withRow(batch, "a", (item) => ({
        ...item,
        values: { [propertyId]: { ...item.values[propertyId]!, value: 50, revision: 3 } },
      }));
      owner.update({ ...both, commitSeq: 6 });
      owner.markRendered(owner.project({ ...both, commitSeq: 6 }).renderToken!);
      expect(owner.getActivity()).toMatchObject({ acknowledged: 0, pending: 0 });
      detach();
    });

    test("adds up tags added one after another", () => {
      const original = model();
      const canonical: DatabaseViewRenderModel = {
        ...original,
        query: {
          ...original.query,
          properties: original.query.properties.map((property) => ({
            ...property,
            ...testPropertySemantics("multi_select"),
            valueType: "multi_select" as const,
            config: {
              options: [
                { id: "o_TAGX0001", name: "X" },
                { id: "o_TAGY0001", name: "Y" },
              ],
            },
          })),
          rows: original.query.rows.map((item) => ({
            ...item,
            values: {
              [propertyId]: { propertyId, valueType: "multi_select", value: [], revision: 1 },
            },
          })),
        },
      };
      const { edits, owner, detach } = mount(canonical);
      const tag = (operationId: string, optionId: string) =>
        edits.begin({
          operationId,
          storeEpoch: canonical.storeEpoch,
          change: {
            kind: "write",
            fields: [],
            operations: [
              {
                kind: "edit_property_values",
                edits: [
                  {
                    pageId: "a",
                    dataSourceId,
                    propertyId,
                    edit: {
                      kind: "patch_set",
                      delta: {
                        kind: "multi_select",
                        addOptionIds: [parseDataSourceOptionId({ propertyId, value: optionId })],
                        removeOptionIds: [],
                      },
                    },
                  },
                ],
              },
            ],
          },
        });
      tag("x", "o_TAGX0001");
      tag("y", "o_TAGY0001");
      expect(owner.project(canonical).model.query.rows[0]!.values[propertyId]!.value).toEqual([
        "o_TAGX0001",
        "o_TAGY0001",
      ]);
      detach();
    });

    test("returns durable acknowledgement before repair, retaining intent through exact rendered handoff", async () => {
      const canonical = model();
      const { owner, detach, submit } = mount(canonical);
      let finishRepair!: () => void;
      owner.update(
        canonical,
        () =>
          new Promise<void>((resolve) => {
            finishRepair = resolve;
          }),
      );
      const operations = [valueEdit()];
      await expect(
        submit("first", operations, async () => receipt("first")),
      ).resolves.toMatchObject({ commitSeq: 5 });
      expect(owner.project(canonical).model.query.rows[0]?.values[propertyId]?.value).toBe(12);
      expect(owner.getActivity()).toEqual({
        pending: 0,
        unknown: 0,
        acknowledged: 1,
        awaitingView: 0,
      });
      const unrelated = { ...canonical, commitSeq: 5 };
      expect(owner.project(unrelated).renderToken).toBeNull();
      const materialized = { ...compile(canonical, operations).apply(canonical), commitSeq: 5 };
      owner.update(materialized);
      const token = owner.project(materialized).renderToken;
      expect(token).not.toBeNull();
      expect(owner.getActivity().acknowledged).toBe(1);
      owner.markRendered(token!);
      expect(owner.getActivity().acknowledged).toBe(0);
      finishRepair();
      detach();
    });

    test("keeps unknown intent and its original semantic proof during exact-identity retry", async () => {
      const canonical = model();
      const { owner, detach, submit } = mount(canonical);
      const operations = [valueEdit()];
      await expect(
        submit("uncertain", operations, async () => {
          throw new Error("Connection interrupted");
        }),
      ).rejects.toThrow("Connection interrupted");
      expect(owner.getActivity().unknown).toBe(1);
      expect(owner.project(canonical).model.query.rows[0]?.values[propertyId]?.value).toBe(12);
      const matching = { ...compile(canonical, operations).apply(canonical), commitSeq: 5 };
      owner.update(matching);
      await submit(
        "uncertain",
        operations,
        async () => receipt("uncertain"),
        compile(canonical, [valueEdit("a", 99)]),
      );
      const projected = owner.project(matching);
      expect(projected.model.query.rows[0]?.values[propertyId]?.value).toBe(12);
      expect(projected.renderToken).not.toBeNull();
      owner.markRendered(projected.renderToken!);
      expect(owner.getActivity().unknown).toBe(0);
      detach();
    });

    test("pending-only edits require a new canonical read, not an unrelated high cursor", async () => {
      const canonical = { ...model(), commitSeq: 9 };
      const { owner, detach, submit } = mount(canonical);
      owner.update(canonical, undefined, canonical, 3);
      await submit("pending", [move()], async () => receipt("pending", 8));
      expect(owner.project(canonical).renderToken).toBeNull();
      owner.update(canonical, undefined, canonical, 4);
      expect(owner.project(canonical).renderToken).not.toBeNull();
      detach();
    });

    test("chains rapid edits of one value through this owner's own receipts only", async () => {
      const canonical = model();
      const { detach, submit } = mount(canonical);
      const expected: (number | undefined)[] = [];
      const commitAt =
        (operationId: string, revision: number) =>
        async ([operation]: readonly DatabaseApplyOperationV2[]) => {
          const edit = operation?.kind === "edit_property_values" ? operation.edits[0]?.edit : null;
          expected.push(
            edit && "expectedValueRevision" in edit ? edit.expectedValueRevision : undefined,
          );
          return {
            ...receipt(operationId),
            committedRevisions: { [`value:${dataSourceId}:a:${propertyId}`]: revision },
          };
        };
      // Each edit was built from the presented value, whose revision trails
      // this owner's own acknowledged write.
      await submit("first", [valueEdit("a", 12)], commitAt("first", 2));
      await submit("second", [valueEdit("a", 13)], commitAt("second", 3));
      // An edit built over someone else's newer revision keeps Core's fence.
      const foreign: DatabaseApplyOperationV2 = {
        kind: "edit_property_values",
        edits: [
          {
            pageId: "a",
            dataSourceId,
            propertyId,
            edit: {
              kind: "replace",
              expectedValueRevision: 7,
              value: { kind: "number", value: 1 },
            },
          },
        ],
      };
      await submit("foreign", [foreign], commitAt("foreign", 8));
      expect(expected).toEqual([1, 2, 7]);
      detach();
    });

    test("detachment retires presentation only and a retained history Adapter can still submit", async () => {
      const canonical = model();
      const { owner, detach, submit } = mount(canonical);
      const operations = [valueEdit()];
      await expect(
        submit("detached", operations, async () => {
          throw new Error("Offline");
        }),
      ).rejects.toThrow("Offline");
      detach();
      expect(owner.getActivity()).toEqual({
        pending: 0,
        unknown: 0,
        acknowledged: 0,
        awaitingView: 0,
      });
      const transport = vi.fn(async () => receipt("detached"));
      await submit("detached", operations, transport);
      expect(transport).toHaveBeenCalledWith(operations);
      expect(owner.hasWork()).toBe(false);
    });
  });

  describe("bounded Database operation projection", () => {
    test("retires superseded addresses individually, using receipt revisions and opaque membership identity", () => {
      const canonical = withRow(model(), "a", (row) => ({
        ...row,
        membership: { ...row.membership, membershipId: "opaque-membership" },
      }));
      const plan = compile(canonical, [valueEdit("a"), valueEdit("b", 20)]);
      const later = withRow({ ...canonical, commitSeq: 90 }, "a", (row) => ({
        ...row,
        values: {
          ...row.values,
          [propertyId]: { propertyId, valueType: "number", value: 13, revision: 3 },
        },
      }));
      expect(plan.apply(later).query.rows[0]!.values[propertyId]!.value).toBe(12);
      plan.acknowledge!({
        committedRevisions: {
          [`value:${dataSourceId}:opaque-membership:${propertyId}`]: 2,
          [`value:${dataSourceId}:b:${propertyId}`]: 2,
        },
      });
      const partiallyApplied = plan.apply(later);
      expect(partiallyApplied.query.rows[0]!.values[propertyId]!.value).toBe(13);
      expect(partiallyApplied.query.rows[1]!.values[propertyId]!.value).toBe(20);
      expect(partiallyApplied).not.toBe(later);
      const settled = withRow(later, "b", (row) => ({
        ...row,
        values: {
          ...row.values,
          [propertyId]: { propertyId, valueType: "number", value: 20, revision: 2 },
        },
      }));
      expect(plan.apply(settled)).toBe(settled);
    });

    test("does not mistake a replacement membership or retyped property for materialization", () => {
      const canonical = model();
      const plan = compile(canonical, [valueEdit()]);
      const replaced = withRow(canonical, "a", (row) => ({
        ...row,
        membership: { ...row.membership, membershipId: "replacement" },
        values: {
          ...row.values,
          [propertyId]: { propertyId, valueType: "number", value: 12, revision: 20 },
        },
      }));
      plan.acknowledge!({ committedRevisions: { [`value:${dataSourceId}:a:${propertyId}`]: 2 } });
      expect(plan.apply(replaced)).not.toBe(replaced);
      expect(plan.apply(replaced).query).toBe(replaced.query);
      const retyped = {
        ...canonical,
        query: {
          ...canonical.query,
          properties: canonical.query.properties.map((property) => ({
            ...property,
            valueType: "text" as const,
          })),
        },
      };
      expect(plan.apply(retyped)).not.toBe(retyped);
      expect(plan.apply(retyped).query).toBe(retyped.query);
    });

    test("keeps newer positions while retaining the unsatisfied part of a move batch", () => {
      const canonical = model();
      const plan = compile(canonical, [move("d")]);
      plan.acknowledge!({
        committedRevisions: { [`position:${viewId}:c`]: 2, [`position:${viewId}:a`]: 2 },
      });
      const later = withRow(canonical, "c", (row) => ({
        ...row,
        position: { ...row.position!, revision: 3 },
      }));
      expect(order(plan.apply(later))).toEqual(["b", "c", "a", "d"]);
      const settled = withRow(later, "a", (row) => ({
        ...row,
        position: { ...row.position!, revision: 3 },
      }));
      expect(plan.apply(settled)).toBe(settled);
    });

    test("accepts exact committed rank revisions when another row changes the neighborhood", () => {
      const canonical = model();
      const plan = compile(canonical, [move("d")]);
      plan.acknowledge!({
        committedRevisions: { [`position:${viewId}:c`]: 2, [`position:${viewId}:a`]: 2 },
      });
      const materialized = withRow(
        withRow(canonical, "c", (row) => ({ ...row, position: { rankKey: "new-c", revision: 2 } })),
        "a",
        (row) => ({ ...row, position: { rankKey: "new-a", revision: 2 } }),
      );
      // Core applied c/a before d, then another writer put d first. Neither
      // moved row's rank changed again, so old adjacency must not be replayed.
      const later = {
        ...materialized,
        query: {
          ...materialized.query,
          rows: [
            materialized.query.rows[3]!,
            materialized.query.rows[1]!,
            materialized.query.rows[2]!,
            materialized.query.rows[0]!,
          ],
        },
      };
      expect(plan.apply(later)).toBe(later);
    });

    test("projects scalar edits without changing canonical revisions and recognizes exact materialization", () => {
      const canonical = model();
      const plan = compile(canonical, [valueEdit()]);
      expect(plan.proof).toBe("exact");
      const projected = plan.apply(canonical);
      expect(projected.query.rows[0]?.values[propertyId]).toMatchObject({ value: 12, revision: 1 });
      expect(canonical.query.rows[0]?.values[propertyId]?.value).toBe(0);
      expect(projected.query.rows[1]).toBe(canonical.query.rows[1]);
      expect(plan.apply(projected)).toBe(projected);
    });

    test("replays an ordered run before its visible anchor and preserves unrelated rows", () => {
      const canonical = model();
      const plan = compile(canonical, [move("b")]);
      expect(plan.proof).toBe("exact");
      const projected = plan.apply(canonical);
      expect(order(projected)).toEqual(["c", "a", "b", "d"]);
      expect(plan.apply(projected)).toBe(projected);
    });

    test("uses authoritative before-values and before-runs for reverse edits", () => {
      const canonical = model();
      const plan = compile(canonical, [
        {
          kind: "reverse_data_edit",
          recipe: {
            propertyStates: [
              {
                address: { pageId: "c", dataSourceId, propertyId },
                propertyType: "number",
                beforeValue: { kind: "number", value: 19 },
                afterValue: { kind: "number", value: 2 },
              },
            ],
            positionStates: [
              {
                viewId,
                dataSourceId,
                direction: "asc",
                beforeRuns: [{ pageIds: ["c"], beforePageId: "a" }],
                afterRuns: [{ pageIds: ["c"], beforePageId: "d" }],
              },
            ],
          },
        },
      ]);
      expect(plan.proof).toBe("exact");
      const projected = plan.apply(canonical);
      expect(order(projected)).toEqual(["c", "a", "b", "d"]);
      expect(projected.query.rows[0]?.values[propertyId]?.value).toBe(19);
      expect(plan.apply(projected)).toBe(projected);
    });

    test("does not mistake missing rows, anchors, changed configuration, or epoch for materialization", () => {
      const canonical = model();
      const plan = compile(canonical, [move("b")]);
      const missing = {
        ...canonical,
        query: {
          ...canonical.query,
          rows: canonical.query.rows.filter((row) => row.page.pageId !== "b"),
        },
      };
      expect(plan.apply(missing)).not.toBe(missing);
      const otherEpoch = { ...canonical, storeEpoch: "other" };
      expect(plan.apply(otherEpoch)).not.toBe(otherEpoch);
      const reconfigured = model();
      const changed = {
        ...reconfigured,
        query: {
          ...reconfigured.query,
          view: {
            ...reconfigured.query.view,
            config: {
              ...reconfigured.query.view.config,
              presentation: {
                ...reconfigured.query.view.config.presentation,
                group: { propertyId },
              },
            },
          },
        },
      };
      expect(plan.apply(changed)).not.toBe(changed);
    });

    test("leaves a missing row, anchor, or unloaded tail to Core's covering read", () => {
      const canonical = model();
      for (const operations of [[valueEdit("missing")], [move("missing")], [move()]]) {
        const plan = compile(canonical, operations);
        expect(plan.proof).toBe("read");
        expect(plan.apply(canonical)).toBe(canonical);
      }
      // The value still presents while Core places the unanchored run.
      const mixed = compile(canonical, [valueEdit(), move()]);
      expect(mixed.proof).toBe("read");
      const projected = mixed.apply(canonical);
      expect(projected.query.rows[0]?.values[propertyId]?.value).toBe(12);
      expect(order(projected)).toEqual(order(canonical));
    });

    test("recognizes the final post-image of repeated replacements, including a whole-batch no-op", () => {
      const canonical = model();
      const noOp = compile(canonical, [valueEdit("a", 12), valueEdit("a", 0)]);
      expect(noOp.proof).toBe("exact");
      expect(noOp.apply(canonical)).toBe(canonical);
      const changed = compile(canonical, [valueEdit("a", 12), valueEdit("a", 19)]);
      const projected = changed.apply(canonical);
      expect(projected.query.rows[0]?.values[propertyId]?.value).toBe(19);
      expect(changed.apply(projected)).toBe(projected);
    });

    test("matches Core's set normalization when a replacement repeats multi-select options", () => {
      const canonical = model();
      const first = parseDataSourceOptionId({ propertyId, value: "o_FIRST001" });
      const second = parseDataSourceOptionId({ propertyId, value: "o_SECOND01" });
      const source: DatabaseViewRenderModel = {
        ...canonical,
        query: {
          ...canonical.query,
          properties: canonical.query.properties.map((property) => ({
            ...property,
            ...testPropertySemantics("multi_select"),
            valueType: "multi_select",
            config: {
              options: [
                { id: first, name: "First" },
                { id: second, name: "Second" },
              ],
            },
          })),
          rows: canonical.query.rows.map((row) => ({ ...row, values: {} })),
        },
      };
      const plan = compile(source, [
        {
          kind: "edit_property_values",
          edits: [
            {
              pageId: "a",
              dataSourceId,
              propertyId,
              edit: {
                kind: "replace",
                expectedValueRevision: 0,
                value: { kind: "multi_select", optionIds: [second, first, second] },
              },
            },
          ],
        },
      ]);
      expect(plan.proof).toBe("exact");
      const projected = plan.apply(source);
      expect(projected.query.rows[0]?.values[propertyId]?.value).toEqual([first, second]);
      expect(plan.apply(projected)).toBe(projected);
    });

    test.each(["asc", "desc"] as const)(
      "restores disjoint runs in %s display order without reconstructing ranks",
      (direction) => {
        const canonical = model();
        const source: DatabaseViewRenderModel = {
          ...canonical,
          query: {
            ...canonical.query,
            view: {
              ...canonical.query.view,
              config: {
                ...canonical.query.view.config,
                rules: {
                  ...canonical.query.view.config.rules,
                  sorts: [{ field: { kind: "manual" }, direction, nulls: "last" }],
                },
              },
            },
          },
        };
        const plan = compile(source, [
          {
            kind: "reverse_data_edit",
            recipe: {
              propertyStates: [],
              positionStates: [
                {
                  viewId,
                  dataSourceId,
                  direction,
                  beforeRuns: [
                    { pageIds: ["c"], beforePageId: "a" },
                    { pageIds: ["d"], beforePageId: "b" },
                  ],
                  afterRuns: [{ pageIds: ["c", "d"], beforePageId: null }],
                },
              ],
            },
          },
        ]);
        expect(plan.proof).toBe("exact");
        const projected = plan.apply(source);
        expect(order(projected)).toEqual(["c", "a", "d", "b"]);
        expect(plan.apply(projected)).toBe(projected);
        expect(projected.query.rows[0]?.position).toBe(source.query.rows[2]?.position);
      },
    );

    test("never proves a Library edit from the same View read through a different access context", () => {
      const canonical = model();
      const plan = compile(canonical, [valueEdit("a", 0)]);
      expect(plan.apply(canonical)).toBe(canonical);
      const projectRead: DatabaseViewRenderModel = {
        ...canonical,
        routingContext: { kind: "project", projectId: "other" },
      };
      expect(plan.apply(projectRead)).not.toBe(projectRead);
    });

    test("presents query-changing property edits provisionally and leaves nonmanual order to Core", () => {
      const canonical = model();
      const sorted = {
        ...canonical,
        query: {
          ...canonical.query,
          view: {
            ...canonical.query.view,
            config: {
              ...canonical.query.view.config,
              rules: {
                ...canonical.query.view.config.rules,
                sorts: [
                  {
                    field: { kind: "property" as const, propertyId },
                    direction: "asc" as const,
                    nulls: "last" as const,
                  },
                ],
              },
            },
          },
        },
      };
      const sortedEdit = compile(sorted, [valueEdit()]);
      expect(sortedEdit.proof).toBe("read");
      // The row keeps its slot until Core re-sorts it.
      const resorted = sortedEdit.apply(sorted);
      expect(resorted.query.rows[0]?.values[propertyId]?.value).toBe(12);
      expect(order(resorted)).toEqual(order(sorted));
      const sortedMove = compile(sorted, [move("b")]);
      expect(sortedMove.proof).toBe("read");
      expect(sortedMove.apply(sorted)).toBe(sorted);
      const grouped = {
        ...canonical,
        query: {
          ...canonical.query,
          view: {
            ...canonical.query.view,
            config: {
              ...canonical.query.view.config,
              presentation: { ...canonical.query.view.config.presentation, group: { propertyId } },
            },
          },
        },
      };
      // A number's group key is Core's text rendering, which the renderer does
      // not derive, so a grouping number edit waits for Core.
      const groupedEdit = compile(grouped, [valueEdit()]);
      expect(groupedEdit.proof).toBe("read");
      expect(groupedEdit.apply(grouped)).toBe(grouped);
    });
  });
});
