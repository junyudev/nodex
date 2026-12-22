import { afterEach, describe, expect, test } from "vite-plus/test";
import { plainTextToPortableRichText } from "../../shared/block-documents/portable-rich-text";
import type {
  LibraryBlockPropertyMutationCommandResultV2,
  LibraryBlockPropertyMutationRequestV2,
} from "../../shared/block-property-mutations-v2";
import type {
  DataSourcePropertyRecordV2,
  LibraryDatabaseApplyResultV2,
  LibraryDatabaseApplyV2,
} from "../../shared/database-module-v2";
import {
  parseDatabaseId,
  parseDatabaseViewId,
  parseDataSourceId,
  parseDataSourcePropertyId,
} from "../../shared/database-identities";
import type {
  LibraryModuleApplyRequest,
  LibraryModuleApplyResult,
} from "../../shared/library-module";
import type { LibraryPageDetail, PageDetail } from "../../shared/page-detail";
import { testPropertySemantics } from "../../shared/testing/database-property-record";
import { noOpLocalCommit } from "../../shared/testing/local-commit";
import {
  commitPageDetailMetadataPatch,
  commitPageDetailMetadataPatchWithReceipt,
  commitPageDetailPropertyEdit,
  type PageDetailMetadataRuntimeDependencies,
} from "./page-detail-metadata-runtime";
import { localDatabaseEdits } from "./local-database-edits";
import { PageDetailPresentationStore } from "./page-detail-presentation";
import { buildPageDetailFixtureResult } from "@/test/page-detail-fixture";
import { buildPageStageFixturePage } from "@/test/page-stage-fixture";
import {
  pageDetailDataDependencies,
  pageDetailDocumentDependencies,
} from "./page-detail-projection-dependencies";

describe("page detail metadata runtime", () => {
  const timestamp = "2026-07-16T00:00:00.000Z";
  const databaseId = parseDatabaseId("019f714b-0000-7000-8000-000000000021");
  const dataSourceId = parseDataSourceId("019f714b-0000-7000-8000-000000000022");
  const viewId = parseDatabaseViewId("019f714b-0000-7000-8000-000000000023");
  const priorityPropertyId = parseDataSourcePropertyId("priority");
  const tagsPropertyId = parseDataSourcePropertyId("tags");
  const confidencePropertyId = parseDataSourcePropertyId("p_C0nf1d3n");
  const uiOptionId = "o_AAAAAAAA";
  const backendOptionId = "o_BBBBBBBB";

  const property = (
    key: string,
    valueType: DataSourcePropertyRecordV2["valueType"],
  ): DataSourcePropertyRecordV2 => ({
    propertyId: parseDataSourcePropertyId(key),
    dataSourceId,
    name: key,
    ...testPropertySemantics(valueType, valueType === "multi_select" ? 2 : 0),
    valueType,
    config:
      valueType === "multi_select"
        ? {
            options: [
              { id: uiOptionId, name: "ui" },
              { id: backendOptionId, name: "backend" },
            ],
          }
        : {},
    rankKey: key,
    lifecycle: "active",
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const detail = (member = true): PageDetail => {
    const properties = [
      property("status", "select"),
      property("priority", "select"),
      property("estimate", "select"),
      property("tags", "multi_select"),
      property("due_date", "date"),
      property("scheduled_start", "datetime"),
      property("scheduled_end", "datetime"),
      property("assignee", "text"),
      property("p_C0nf1d3n", "number"),
    ];
    return {
      projectId: "project-1",
      libraryId: "library-1",
      storeEpoch: "epoch-1",
      commitSeq: 4,
      page: {
        pageId: "page-1",
        libraryId: "library-1",
        parent: member
          ? { kind: "data_source", dataSourceId }
          : { kind: "library", libraryId: "library-1" },
        lifecycle: "active",
        parentRevision: 1,
        metadataRevision: 2,
        documentId: "document-1",
        documentGeneration: 1,
        documentHeadSeq: 1,
        title: "Page",
        richTitle: plainTextToPortableRichText("Page"),
        preview: "",
        plainText: "",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      document: {
        readiness: "ready",
        schemaKey: "nodex.page",
        schemaVersion: 3,
      },
      intrinsicProperties: [
        {
          key: "run.baseBranch",
          valueType: "null",
          value: null,
          revision: 3,
        },
      ],
      dataSourceContext: member
        ? {
            kind: "member",
            pageKey: null,
            membership: {
              membershipId: "membership-1",
              dataSourceId,
              revision: 2,
              createdAt: timestamp,
            },
            database: {
              databaseId,
              libraryId: "library-1",
              name: "Database",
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
              name: "Pages",
              schemaKey: "nodex.data-source",
              schemaRevision: 1,
              lifecycle: "active",
              rankKey: "a0",
              createdAt: timestamp,
              updatedAt: timestamp,
            },
            properties,
            pageLayout: {
              dataSourceId,
              revision: 1,
              entries: properties.map((property, index) => ({
                propertyId: property.propertyId,
                visibility: "always_show" as const,
                rankKey: `a${index}`,
              })),
            },
            values: {
              priority: {
                propertyId: priorityPropertyId,
                valueType: "select",
                value: "p2-medium",
                revision: 7,
              },
              tags: {
                propertyId: tagsPropertyId,
                valueType: "multi_select",
                value: [uiOptionId],
                revision: 4,
              },
              p_C0nf1d3n: {
                propertyId: confidencePropertyId,
                valueType: "number",
                value: 0.5,
                revision: 2,
              },
            },
          }
        : { kind: "standalone" },
    };
  };

  const libraryDetail = (member = true): LibraryPageDetail => {
    const { projectId: _privateProjectId, ...value } = detail(member);
    void _privateProjectId;
    return value;
  };

  const metadataSuccess = (
    request: LibraryModuleApplyRequest,
  ): Extract<LibraryModuleApplyResult, { readonly ok: true }> => ({
    ok: true,
    localCommit: noOpLocalCommit(request.storeEpoch),
    value: {
      operationId: request.operationId,
      profileId: "profile-1",
      storeEpoch: request.storeEpoch,
      libraryId: "library-1",
      operationKind: request.operation.kind,
      duplicate: false,
      didMutate: true,
      createdTarget: null,
      canvasMutation: null,
      structuralEdit: null,
      affectedParentKeys: [],
      affectedPageIds: ["page-1"],
      affectedDatabaseIds: [databaseId],
      affectedViewIds: [],
      committedRevisions: {},
      commitSeq: 5,
      committedAt: timestamp,
    },
  });

  const dependencies = (
    input: {
      readonly detail?: LibraryPageDetail;
      readonly requests?: LibraryBlockPropertyMutationRequestV2[];
      readonly executionProjects?: (string | null)[];
      readonly databaseResults?: LibraryDatabaseApplyResultV2[];
      readonly databaseRequests?: LibraryDatabaseApplyV2[];
      readonly metadataRequests?: LibraryModuleApplyRequest[];
      readonly metadataResults?: LibraryModuleApplyResult[];
    } = {},
  ): PageDetailMetadataRuntimeDependencies => ({
    readDetail: async () => input.detail ?? libraryDetail(),
    mutateProperties: async (request, executionProjectId) => {
      input.requests?.push(request);
      input.executionProjects?.push(executionProjectId);
      return {
        ok: true,
        localCommit: noOpLocalCommit(request.storeEpoch),
        value: {
          mutationId: request.mutationId,
          routingContext: { kind: "library" },
          storeEpoch: request.storeEpoch,
          duplicate: false,
          fields: [],
          blockMetadataRevisions: { "page-1": 3 },
          commitSeq: 5,
          committedAt: timestamp,
        },
      } satisfies LibraryBlockPropertyMutationCommandResultV2;
    },
    applyDatabase: async (request): Promise<LibraryDatabaseApplyResultV2> => {
      input.databaseRequests?.push(request);
      const result = input.databaseResults?.shift();
      if (result) return result;
      return {
        ok: true,
        localCommit: noOpLocalCommit(request.storeEpoch),
        value: {
          operationId: request.operationId,
          routingContext: { kind: "library" },
          libraryId: "library-1",
          storeEpoch: request.storeEpoch,
          duplicate: false,
          operationKinds: request.operations.map((operation) => operation.kind),
          operationOutcomes: [],
          affectedDatabaseIds: [databaseId],
          affectedDataSourceIds: [dataSourceId],
          affectedPageIds: ["page-1"],
          affectedViewIds: [],
          committedRevisions: {},
          commitSeq: 5,
          committedAt: timestamp,
        },
      };
    },
    applyMetadataProperties: async (request) => {
      input.metadataRequests?.push(request);
      return input.metadataResults?.shift() ?? metadataSuccess(request);
    },
  });

  describe("Page Detail metadata runtime", () => {
    test.each([
      ["Data Source", { priority: "p1-high" }, 5],
      ["intrinsic", { runInBaseBranch: "main" }, 5],
      ["atomic mixed", { priority: "p1-high", runInBaseBranch: "main" }, 5],
      ["semantic no-op", { priority: "p2-medium" }, 4],
    ] as const)("preserves the %s commit cursor", async (_kind, patch, commitSeq) => {
      const result = await commitPageDetailMetadataPatchWithReceipt({
        executionProjectId: "project-1",
        pageId: "page-1",
        operationId: `receipt-${commitSeq}`,
        patch,
        dependencies: dependencies(),
      });

      expect(result).toMatchObject({
        result: { status: "updated" },
        commitCursor: { storeEpoch: "epoch-1", commitSeq },
      });
    });

    test("writes through Library scope without renderer-authored Project or actor fields", async () => {
      const requests: LibraryBlockPropertyMutationRequestV2[] = [];
      const databaseRequests: LibraryDatabaseApplyV2[] = [];
      const result = await commitPageDetailMetadataPatch({
        pageId: "page-1",
        executionProjectId: "viewer-project",
        operationId: "library-set-priority",
        clientSessionId: "library-window",
        patch: { priority: "p1-high" },
        dependencies: dependencies({ requests, databaseRequests }),
      });

      expect(result).toEqual({ status: "updated", didMutate: true });
      expect(requests).toHaveLength(0);
      expect(databaseRequests).toHaveLength(1);
      expect(databaseRequests[0]).toMatchObject({
        operationId: "library-set-priority",
        operations: [
          {
            kind: "edit_property_values",
            edits: [
              {
                pageId: "page-1",
                dataSourceId,
                propertyId: "priority",
                edit: {
                  kind: "replace",
                  expectedValueRevision: 7,
                  value: { kind: "select", optionId: "p1-high" },
                },
              },
            ],
          },
        ],
      });
      expect("projectId" in databaseRequests[0]!).toBe(false);
      expect("actor" in databaseRequests[0]!).toBe(false);
      expect("clientSessionId" in databaseRequests[0]!).toBe(false);
    });

    test("rejects execution metadata without an explicit Project context", async () => {
      const requests: LibraryBlockPropertyMutationRequestV2[] = [];

      await expect(
        commitPageDetailMetadataPatch({
          pageId: "page-1",
          operationId: "library-set-run-target",
          patch: { runInTarget: "newWorktree" },
          dependencies: dependencies({ requests }),
        }),
      ).rejects.toThrow("require an explicit Project context");

      expect(requests).toHaveLength(0);
    });

    test("keeps the value revision seen by the editor instead of overwriting newer authority", async () => {
      const databaseRequests: LibraryDatabaseApplyV2[] = [];
      const result = await commitPageDetailPropertyEdit({
        pageId: "page-1",
        propertyId: "p_C0nf1d3n",
        operationId: "set-confidence",
        edit: { kind: "replace", value: 0.82, expectedValueRevision: 1 },
        dependencies: dependencies({ databaseRequests }),
      });

      expect(result).toEqual({ status: "updated", didMutate: true });
      expect(databaseRequests[0]).toMatchObject({
        operationId: "set-confidence",
        operations: [
          {
            kind: "edit_property_values",
            edits: [
              {
                pageId: "page-1",
                dataSourceId,
                propertyId: "p_C0nf1d3n",
                edit: {
                  kind: "replace",
                  expectedValueRevision: 1,
                  value: { kind: "number", value: 0.82 },
                },
              },
            ],
          },
        ],
      });
      expect("clientSessionId" in databaseRequests[0]!).toBe(false);
    });

    test("keeps renderer session identity out of direct Library Database applies", async () => {
      const requests: LibraryBlockPropertyMutationRequestV2[] = [];
      const databaseRequests: LibraryDatabaseApplyV2[] = [];
      const result = await commitPageDetailPropertyEdit({
        pageId: "page-1",
        propertyId: "p_C0nf1d3n",
        operationId: "library-set-confidence",
        edit: { kind: "replace", value: 0.82, expectedValueRevision: 1 },
        dependencies: dependencies({ requests, databaseRequests }),
      });

      expect(result).toEqual({ status: "updated", didMutate: true });
      expect(databaseRequests).toHaveLength(1);
      expect("clientSessionId" in databaseRequests[0]!).toBe(false);
    });

    test("creates and selects a custom option through one ordered Database apply", async () => {
      const databaseRequests: LibraryDatabaseApplyV2[] = [];
      const result = await commitPageDetailPropertyEdit({
        pageId: "page-1",
        propertyId: "tags",
        operationId: "create-tag",
        edit: {
          kind: "create_option_and_select",
          optionId: "o_CCCCCCCC",
          name: "research",
          color: "blue",
          expectedPropertyRevision: 1,
          expectedValueRevision: 6,
        },
        dependencies: dependencies({ databaseRequests }),
      });

      expect(result).toEqual({ status: "updated", didMutate: true });
      expect(databaseRequests[0]?.operations).toMatchObject([
        {
          kind: "put_option",
          propertyId: "tags",
          optionId: "o_CCCCCCCC",
          expectedPropertyRevision: 1,
        },
        {
          kind: "edit_property_values",
          edits: [
            {
              edit: {
                kind: "patch_set",
                delta: { addOptionIds: ["o_CCCCCCCC"], removeOptionIds: [] },
              },
            },
          ],
        },
      ]);
    });

    test("compiles a multi-select interaction as an explicit delta against fresh authority", async () => {
      const databaseRequests: LibraryDatabaseApplyV2[] = [];
      const result = await commitPageDetailPropertyEdit({
        pageId: "page-1",
        propertyId: "tags",
        operationId: "add-tag",
        edit: {
          kind: "patch_multi_select",
          addOptionIds: [backendOptionId],
          removeOptionIds: [],
        },
        dependencies: dependencies({ databaseRequests }),
      });

      expect(result).toEqual({ status: "updated", didMutate: true });
      expect(databaseRequests[0]?.operations).toEqual([
        {
          kind: "edit_property_values",
          edits: [
            {
              pageId: "page-1",
              dataSourceId,
              propertyId: "tags",
              edit: {
                kind: "patch_set",
                delta: {
                  kind: "multi_select",
                  addOptionIds: [backendOptionId],
                  removeOptionIds: [],
                },
              },
            },
          ],
        },
      ]);
    });

    test("writes Agent work and clears it through the Page intrinsic revision", async () => {
      const requests: LibraryBlockPropertyMutationRequestV2[] = [];
      const work = {
        owner: "person",
        assignee: { kind: "agent", instance_id: "agent:codex", model: "gpt-6-luna", effort: null },
        auto_start: false,
      } as const;
      const source = detail(false);
      const deps = dependencies({ detail: source, requests });
      expect(
        await commitPageDetailMetadataPatch({
          executionProjectId: "project-1",
          pageId: "page-1",
          operationId: "assign-work",
          patch: { pageWork: work },
          dependencies: deps,
        }),
      ).toEqual({ status: "updated", didMutate: true });
      expect(requests[0].fields).toEqual([
        {
          scope: "intrinsic",
          blockId: "page-1",
          propertyKey: "work",
          operation: "set",
          expectedRevision: 0,
          value: work,
        },
      ]);
      const assigned: PageDetail = {
        ...source,
        intrinsicProperties: [
          ...source.intrinsicProperties,
          { key: "work", valueType: "json", value: work, revision: 4 },
        ],
      };
      expect(
        await commitPageDetailMetadataPatch({
          executionProjectId: "project-1",
          pageId: "page-1",
          operationId: "clear-work",
          patch: { pageWork: { ...work, assignee: null } },
          dependencies: dependencies({ detail: assigned, requests }),
        }),
      ).toEqual({ status: "updated", didMutate: true });
      expect(requests[1].fields).toEqual([
        {
          scope: "intrinsic",
          blockId: "page-1",
          propertyKey: "work",
          operation: "set",
          expectedRevision: 4,
          value: { owner: "person", assignee: null, auto_start: false },
        },
      ]);
    });

    test("writes Page intrinsic fields without inventing Data Source coordinates", async () => {
      const executionProjects: (string | null)[] = [];
      const requests: LibraryBlockPropertyMutationRequestV2[] = [];

      const result = await commitPageDetailMetadataPatch({
        executionProjectId: "project-1",
        pageId: "page-1",
        operationId: "set-base-branch",
        patch: { runInBaseBranch: "main" },
        dependencies: dependencies({
          detail: detail(false),
          requests,
          executionProjects,
        }),
      });

      expect(result).toEqual({ status: "updated", didMutate: true });
      expect(executionProjects).toEqual(["project-1"]);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        mutationId: "set-base-branch",
        fields: [
          {
            scope: "intrinsic",
            blockId: "page-1",
            propertyKey: "run.baseBranch",
            expectedRevision: 3,
            value: "main",
          },
        ],
      });
    });

    test("returns a conflict after a stale Data Source value", async () => {
      const result = await commitPageDetailMetadataPatch({
        executionProjectId: "project-1",
        pageId: "page-1",
        operationId: "stale-priority",
        patch: { priority: "p1-high" },
        dependencies: dependencies({
          databaseResults: [
            {
              ok: false,
              error: {
                code: "revision_conflict",
                message: "stale value",
                retryable: false,
                operationId: "stale-priority",
              },
            },
          ],
        }),
      });

      expect(result).toEqual({ status: "conflict" });
    });

    test("rejects a Data Source field on a standalone Page", async () => {
      await expect(
        commitPageDetailMetadataPatch({
          executionProjectId: "project-1",
          pageId: "page-1",
          operationId: "standalone-priority",
          patch: { priority: "p1-high" },
          dependencies: dependencies({ detail: detail(false) }),
        }),
      ).rejects.toThrow("This Page has no Data Source properties");
    });

    test("does not write an already represented value", async () => {
      const requests: LibraryBlockPropertyMutationRequestV2[] = [];
      const result = await commitPageDetailMetadataPatch({
        executionProjectId: "project-1",
        pageId: "page-1",
        operationId: "same-priority",
        patch: { priority: "p2-medium" },
        dependencies: dependencies({ requests }),
      });

      expect(result).toEqual({ status: "updated", didMutate: false });
      expect(requests).toHaveLength(0);
    });

    test("commits Data Source and intrinsic fields through one atomic Library operation", async () => {
      const requests: LibraryBlockPropertyMutationRequestV2[] = [];
      const databaseRequests: LibraryDatabaseApplyV2[] = [];
      const metadataRequests: LibraryModuleApplyRequest[] = [];
      const result = await commitPageDetailMetadataPatch({
        executionProjectId: "project-1",
        pageId: "page-1",
        operationId: "atomic-metadata",
        patch: { priority: "p1-high", runInBaseBranch: "main" },
        dependencies: dependencies({ requests, databaseRequests, metadataRequests }),
      });

      expect(result).toEqual({ status: "updated", didMutate: true });
      expect(requests).toHaveLength(0);
      expect(databaseRequests).toHaveLength(0);
      expect(metadataRequests).toHaveLength(1);
      expect(metadataRequests[0]?.operation).toMatchObject({
        kind: "apply_page_metadata_properties",
        databaseOperations: [expect.objectContaining({ kind: "edit_property_values" })],
        intrinsicFields: [
          expect.objectContaining({ scope: "intrinsic", propertyKey: "run.baseBranch" }),
        ],
      });
    });

    test("commits source-scoped tag option IDs without display-name inference", async () => {
      const requests: LibraryBlockPropertyMutationRequestV2[] = [];
      const databaseRequests: LibraryDatabaseApplyV2[] = [];
      const result = await commitPageDetailMetadataPatch({
        executionProjectId: "project-1",
        pageId: "page-1",
        operationId: "set-tags",
        patch: { tags: [backendOptionId] },
        dependencies: dependencies({ requests, databaseRequests }),
      });

      expect(result).toEqual({ status: "updated", didMutate: true });
      expect(requests).toHaveLength(0);
      expect(databaseRequests[0]?.operations).toEqual([
        {
          kind: "edit_property_values",
          edits: [
            expect.objectContaining({
              propertyId: "tags",
              edit: {
                kind: "patch_set",
                delta: {
                  kind: "multi_select",
                  addOptionIds: [backendOptionId],
                  removeOptionIds: [uiOptionId],
                },
              },
            }),
          ],
        },
      ]);
    });

    test("rejects tag display names at the Property identity boundary", async () => {
      await expect(
        commitPageDetailMetadataPatch({
          executionProjectId: "project-1",
          pageId: "page-1",
          operationId: "reject-tag-name",
          patch: { tags: ["backend"] },
          dependencies: dependencies({ requests: [], databaseRequests: [] }),
        }),
      ).rejects.toThrow("requires canonical option IDs");
    });

    test("retries the exact v2 request once after a retryable outage", async () => {
      const requests: LibraryBlockPropertyMutationRequestV2[] = [];
      const databaseRequests: LibraryDatabaseApplyV2[] = [];
      const result = await commitPageDetailMetadataPatch({
        executionProjectId: "project-1",
        pageId: "page-1",
        operationId: "retry-priority",
        patch: { priority: "p1-high" },
        dependencies: dependencies({
          requests,
          databaseRequests,
          databaseResults: [
            {
              ok: false,
              error: {
                code: "unknown",
                message: "worker unavailable",
                retryable: true,
                operationId: "retry-priority",
              },
            },
          ],
        }),
      });

      expect(result).toEqual({ status: "updated", didMutate: true });
      expect(requests).toHaveLength(0);
      expect(databaseRequests).toHaveLength(2);
      expect(databaseRequests[1]).toEqual(databaseRequests[0]);
    });

    test("compiles against the detail the Stage holds and reads afresh only after a conflict", async () => {
      const databaseRequests: LibraryDatabaseApplyV2[] = [];
      const databaseResults: LibraryDatabaseApplyResultV2[] = [];
      const base = dependencies({ databaseRequests, databaseResults });
      let reads = 0;
      const counted: PageDetailMetadataRuntimeDependencies = {
        ...base,
        readDetail: async (pageId) => {
          reads += 1;
          return await base.readDetail(pageId);
        },
      };
      const commit = (operationId: string) =>
        commitPageDetailMetadataPatchWithReceipt({
          pageId: "page-1",
          operationId,
          patch: { priority: "p1-high" },
          detail: libraryDetail(),
          dependencies: counted,
        });

      expect((await commit("held-priority-1")).result).toEqual({
        status: "updated",
        didMutate: true,
      });
      expect(reads).toBe(0);

      databaseResults.push({
        ok: false,
        error: {
          code: "revision_conflict",
          message: "Priority changed",
          retryable: false,
          operationId: "held-priority-2",
        },
      });
      expect((await commit("held-priority-2")).result).toEqual({
        status: "updated",
        didMutate: true,
      });
      expect(reads).toBe(1);
      expect(databaseRequests.map((request) => request.operationId)).toEqual([
        "held-priority-1",
        "held-priority-2",
        // A new operation: Core remembers the first with the payload that conflicted.
        expect.not.stringMatching(/^held-priority/),
      ]);
    });
  });

  describe("Page Stage metadata presentation", () => {
    const priorityOf = (detail: LibraryPageDetail | undefined) =>
      detail?.dataSourceContext.kind === "member"
        ? detail.dataSourceContext.values.priority
        : undefined;
    const editPriority = (store: PageDetailPresentationStore) =>
      store.editProperty({
        pageId: "page-1",
        propertyId: "priority",
        operationId: "set-priority",
        edit: { kind: "replace", value: "p1-high", expectedValueRevision: 7 },
      });
    const settle = (result: LibraryDatabaseApplyResultV2) => {
      let resolve!: (value: LibraryDatabaseApplyResultV2) => void;
      const pending = new Promise<LibraryDatabaseApplyResultV2>((done) => {
        resolve = done;
      });
      return { pending, commit: () => resolve(result) };
    };

    test("shows an edit at once and keeps it, fenced by its committed revision, until the read reaches it", async () => {
      const canonical = libraryDetail();
      const committed = settle({
        ok: true,
        localCommit: noOpLocalCommit("epoch-1"),
        value: {
          operationId: "set-priority",
          routingContext: { kind: "library" },
          libraryId: "library-1",
          storeEpoch: "epoch-1",
          duplicate: false,
          operationKinds: ["edit_property_values"],
          operationOutcomes: [],
          affectedDatabaseIds: [databaseId],
          affectedDataSourceIds: [dataSourceId],
          affectedPageIds: ["page-1"],
          affectedViewIds: [],
          committedRevisions: { [`value:${dataSourceId}:membership-1:priority`]: 8 },
          commitSeq: 5,
          committedAt: timestamp,
        },
      });
      let reads = 0;
      const store = new PageDetailPresentationStore({
        ...dependencies(),
        readDetail: async () => {
          reads += 1;
          return canonical;
        },
        applyDatabase: () => committed.pending,
      });
      store.project(canonical);
      const detach = store.attach();

      const saving = editPriority(store);
      expect(priorityOf(store.project(canonical).model)).toMatchObject({
        value: "p1-high",
        revision: 7,
      });

      committed.commit();
      expect(await saving).toEqual({ status: "updated", didMutate: true });
      expect(reads).toBe(0);
      // Until the read reaches the commit, the next edit is fenced against the committed write.
      expect(priorityOf(store.project(canonical).model)).toMatchObject({
        value: "p1-high",
        revision: 8,
      });

      const caughtUp: LibraryPageDetail = {
        ...canonical,
        commitSeq: 5,
        dataSourceContext:
          canonical.dataSourceContext.kind === "member"
            ? {
                ...canonical.dataSourceContext,
                values: {
                  ...canonical.dataSourceContext.values,
                  priority: {
                    propertyId: priorityPropertyId,
                    valueType: "select",
                    value: "p1-high",
                    revision: 8,
                  },
                },
              }
            : canonical.dataSourceContext,
      };
      const settled = store.project(caughtUp);
      expect(settled.model).toBe(caughtUp);
      if (settled.renderToken !== null) store.markRendered(settled.renderToken);
      expect(store.project(canonical).model).toBe(canonical);
      detach();
    });

    test("returns to Core's value when it refuses the edit", async () => {
      const canonical = libraryDetail();
      const refused = settle({
        ok: false,
        error: {
          code: "unknown",
          message: "Priority is locked",
          retryable: false,
          operationId: "set-priority",
        },
      });
      const store = new PageDetailPresentationStore({
        ...dependencies(),
        applyDatabase: () => refused.pending,
      });
      store.project(canonical);
      const detach = store.attach();

      const saving = editPriority(store);
      expect(priorityOf(store.project(canonical).model)?.value).toBe("p1-high");

      refused.commit();
      expect(await saving).toEqual({ status: "error", error: "Priority is locked" });
      expect(store.project(canonical).model).toBe(canonical);
      detach();
    });
  });
});

afterEach(() => localDatabaseEdits.reset());

describe("page detail projection dependencies", () => {
  const detail = () => {
    const result = buildPageDetailFixtureResult("project-1", buildPageStageFixturePage());
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };

  describe("Page Detail projection dependencies", () => {
    test("tracks the owning Database and Data Source for schema invalidation", () => {
      const value = detail();
      expect(pageDetailDataDependencies(value, value.page.pageId)).toEqual({
        pageIds: [value.page.pageId],
        databaseIds: [
          value.dataSourceContext.kind === "member"
            ? value.dataSourceContext.database.databaseId
            : "",
        ],
        dataSourceIds: [
          value.dataSourceContext.kind === "member"
            ? value.dataSourceContext.dataSource.dataSourceId
            : "",
        ],
      });
    });

    test("keeps Document invalidation independent from schema invalidation", () => {
      const value = detail();
      expect(pageDetailDocumentDependencies(value, value.page.pageId)).toEqual({
        pageIds: [value.page.pageId],
        documentIds: [value.page.documentId],
      });
    });
  });
});
