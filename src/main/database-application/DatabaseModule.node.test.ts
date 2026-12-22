import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import { parseDatabaseId } from "../../shared/database-identities";
import { readDatabasePropertyOptions } from "../../shared/database-property-options";
import { upgradeDatabaseViewConfigV2 } from "../../shared/database-view-presentation";
import type { CoreGenerationClient } from "../core-client/core-generation-client";
import { createFakeCoreHandshake, FakeCoreClient } from "../core-client/testing/fake-core-client";
import type { DatabaseReadSnapshot } from "../core-client/types";
import { CoreAuthority, CoreSessionAccess } from "../core-runtime/CoreAuthority";
import { DatabaseModule, live } from "./DatabaseModule";

const identity = {
  profileId: "profile:test",
  libraryId: "library:test",
  storeEpoch: "epoch:test",
} as const;
const projectId = "project:test";

const coreDatabase = () => ({
  database_id: "database:test",
  library_id: identity.libraryId,
  name: "Tasks",
  lifecycle: "active" as const,
  default_view_id: "view:test",
  metadata_revision: 1,
  created_at: "2026-08-23T00:00:00.000Z",
  updated_at: "2026-08-23T00:00:00.000Z",
});

const enqueueDatabaseDescriptor = (client: FakeCoreClient, commitHead: number): void => {
  client.enqueueDatabaseRead({
    contract_version: 4,
    store_epoch: identity.storeEpoch,
    commit_head: commitHead,
    value: { kind: "database", value: { database: coreDatabase() } },
  });
  client.enqueueDatabaseRead({
    contract_version: 4,
    store_epoch: identity.storeEpoch,
    commit_head: commitHead,
    value: {
      kind: "data_source_window",
      data_sources: {
        items: [],
        next_cursor: null,
        authority: { projection_revision: commitHead },
      },
    },
  });
  client.enqueueDatabaseRead({
    contract_version: 4,
    store_epoch: identity.storeEpoch,
    commit_head: commitHead,
    value: {
      kind: "view_descriptor_window",
      views: { items: [], next_cursor: null, authority: { projection_revision: commitHead } },
    },
  });
};

const viewGroupsSnapshot = (commitHead: number): DatabaseReadSnapshot => ({
  contract_version: 4,
  store_epoch: identity.storeEpoch,
  commit_head: commitHead,
  value: {
    kind: "view_groups",
    value: {
      database_id: "database:test",
      data_source_id: "source:test",
      view_id: "view:test",
      projection: {
        scope: {
          schema_version: 1,
          canonical_key: "scope:view:test",
          scope: {
            kind: "database_view",
            project_id: projectId,
            database_id: "database:test",
            data_source_id: "source:test",
            view_id: "view:test",
          },
        },
        revision: commitHead,
        covered_commit_seq: commitHead,
        effect_hash: String(commitHead).padStart(64, "a").slice(-64),
      },
      grouped: true,
      subgrouped: false,
      total_rows: 7,
      total_groups: 2,
      group_limit: 200,
      truncated: false,
      groups: [
        { group_key: "triage", subgroup_key: null, total_rows: 4 },
        { group_key: null, subgroup_key: null, total_rows: 3 },
      ],
    },
  },
});

const rowDetailSnapshot = (commitHead: number): DatabaseReadSnapshot => ({
  contract_version: 4,
  store_epoch: identity.storeEpoch,
  commit_head: commitHead,
  value: {
    kind: "row_detail",
    value: {
      body_markdown: "Canonical details",
      summary: {
        created_at: "2026-08-23T00:00:00.000Z",
        database_value_revisions: { status: 1 },
        database_values: { status: "done" },
        description_length: 17,
        description_preview: "Canonical details",
        document_generation: 1,
        document_head_seq: 1,
        document_id: "document:test",
        has_description: true,
        work: {
          unsatisfied_count: 0,
          blockers: [],
          owner: null,
          assignee: null,
          auto_start: false,
        },
        intrinsic_properties: {
          "schedule.isAllDay": false,
          "recurrence.config": null,
          "reminders.config": [],
          "schedule.timezone": null,
          "run.target": "localProject",
          "run.localPath": null,
          "run.baseBranch": null,
          "run.worktreePath": null,
          "run.environmentPath": null,
        },
        lifecycle: "active",
        membership_created_at: "2026-08-23T00:00:00.000Z",
        membership_id: "membership:test",
        membership_revision: 1,
        metadata_revision: 2,
        page_id: "page:test",
        page_key: "TASK-1",
        parent_revision: 1,
        rich_title: [],
        task_parent_value_revision: 1,
        title: "Release",
        updated_at: "2026-08-23T00:00:00.000Z",
      },
    },
  },
});

const priorityProperty = {
  property_id: "priority",
  data_source_id: "source:test",
  name: "Priority",
  schema: { kind: "select" as const },
  capabilities: {
    filter_operators: ["select_is", "select_is_not", "is_empty", "is_not_empty"] as const,
    sortable: true,
    groupable: true,
  },
  management_policy: {
    can_rename: true,
    can_reorder: true,
    can_change_type: false,
    can_duplicate: true,
    can_delete: true,
    can_restore: false,
    can_permanently_delete: false,
    can_manage_options: true,
    allowed_types: [],
    blocked_reasons: [],
  },
  non_empty_value_count: 0,
  referenced_view_ids: [],
  option_count: 2,
  rank_key: "a",
  lifecycle: "active",
  revision: 3,
  created_at: "2026-08-23T00:00:00.000Z",
  updated_at: "2026-08-23T00:00:00.000Z",
};

const enqueueDatabaseViewReference = (
  client: FakeCoreClient,
  properties: readonly (typeof priorityProperty)[] = [],
  commitHead = 23,
): void => {
  const config = upgradeDatabaseViewConfigV2({
    schemaKey: "nodex.database-view",
    schemaVersion: 2,
    filter: { kind: "group", operator: "and", children: [] },
    sort: [{ field: { kind: "manual" }, direction: "asc", nulls: "last" }],
    group: null,
    display: { propertyIds: [], showTitle: true },
  });
  const base = {
    contract_version: 10 as const,
    store_epoch: identity.storeEpoch,
    commit_head: commitHead,
  };
  client.enqueueDatabaseRead({
    ...base,
    value: {
      kind: "view_window",
      value: {
        database_id: "database:test",
        data_source_id: "source:test",
        view_id: "view:test",
        projection: {
          scope: {
            schema_version: 1,
            canonical_key: "scope:view:test",
            scope: {
              kind: "database_view",
              project_id: projectId,
              database_id: "database:test",
              data_source_id: "source:test",
              view_id: "view:test",
            },
          },
          revision: commitHead,
          covered_commit_seq: commitHead,
          effect_hash: "a".repeat(64),
        },
        rows: {
          items: [],
          next_cursor: null,
          authority: { projection_revision: commitHead },
        },
      },
    },
  });
  client.enqueueDatabaseRead({
    ...base,
    value: {
      kind: "view",
      value: {
        view_id: "view:test",
        database_id: "database:test",
        data_source_id: "source:test",
        name: "All tasks",
        layout: "list",
        definition: { rules: config.rules, presentation: config.presentation },
        is_default: true,
        revision: 2,
        rank_key: "a",
        lifecycle: "active",
        created_at: "2026-08-23T00:00:00.000Z",
        updated_at: "2026-08-23T00:00:00.000Z",
      },
    },
  });
  client.enqueueDatabaseRead({
    ...base,
    value: { kind: "database", value: { database: coreDatabase() } },
  });
  client.enqueueDatabaseRead({
    ...base,
    value: {
      kind: "data_source_window",
      data_sources: {
        items: [],
        next_cursor: null,
        authority: { projection_revision: commitHead },
      },
    },
  });
  client.enqueueDatabaseRead({
    ...base,
    value: {
      kind: "view_descriptor_window",
      views: { items: [], next_cursor: null, authority: { projection_revision: commitHead } },
    },
  });
  client.enqueueDatabaseRead({
    ...base,
    value: {
      kind: "data_source",
      value: {
        data_source: {
          data_source_id: "source:test",
          library_id: identity.libraryId,
          home_database_id: "database:test",
          name: "Tasks",
          schema_key: "nodex.database",
          schema_revision: 1,
          lifecycle: "active",
          rank_key: "a",
          created_at: "2026-08-23T00:00:00.000Z",
          updated_at: "2026-08-23T00:00:00.000Z",
        },
      },
    },
  });
  client.enqueueDatabaseRead({
    ...base,
    value: {
      kind: "property_window",
      properties: {
        items: [...properties],
        next_cursor: null,
        authority: { projection_revision: commitHead },
      },
    },
  });
};

const withDatabaseModule = <A, E, R>(
  client: FakeCoreClient,
  run: (
    database: DatabaseModule["Service"],
    projectScopes: Array<string | null | undefined>,
  ) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const projectScopes: Array<string | null | undefined> = [];
    const handshake = createFakeCoreHandshake(identity);
    const generationClient = Object.assign(client, {
      handshake,
      forProject: () => generationClient,
      health: () =>
        Promise.resolve({
          pid: 1,
          start_nonce: handshake.generation.start_nonce,
          status: "ready" as const,
        }),
      shutdown: () => Promise.resolve({ status: "draining" as const }),
    }) as unknown as CoreGenerationClient;
    const access = CoreSessionAccess.of({
      use: (_operation, task, options) =>
        Effect.promise((signal) => {
          projectScopes.push(options?.projectId);
          return task(generationClient, signal);
        }),
      handshake: Effect.succeed(handshake),
    });
    const authority = CoreAuthority.of({ identity } as CoreAuthority["Service"]);
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      live.pipe(
        Layer.provide(
          Layer.merge(
            Layer.succeed(CoreAuthority, authority),
            Layer.succeed(CoreSessionAccess, access),
          ),
        ),
      ),
      scope,
    );
    const database = Context.get(context, DatabaseModule);
    const result = yield* run(database, projectScopes);
    yield* Scope.close(scope, Exit.void);
    return result;
  });

it.effect("routes canonical Project and Library reads through their exact Core scopes", () => {
  const client = new FakeCoreClient();
  enqueueDatabaseDescriptor(client, 1);
  enqueueDatabaseDescriptor(client, 2);

  return withDatabaseModule(client, (database, projectScopes) =>
    Effect.gen(function* () {
      const project = yield* database.read({
        projectId,
        read: { target: { kind: "project_default" }, mode: "database" },
      });
      const library = yield* database.readLibrary({
        read: {
          target: { kind: "database", databaseId: parseDatabaseId("database:test") },
          mode: "database",
        },
      });

      assert.deepEqual(projectScopes, [projectId, undefined]);
      assert.isTrue(project.ok);
      if (project.ok) assert.strictEqual(project.value.projectId, projectId);
      assert.isTrue(library.ok);
      if (library.ok) {
        assert.deepEqual(library.value.routingContext, { kind: "library" });
        assert.strictEqual(library.value.commitSeq, 2);
      }
    }),
  );
});

it.effect("waits for the causal commit before projecting bounded View groups", () => {
  const client = new FakeCoreClient();
  client.enqueueDatabaseRead(viewGroupsSnapshot(1));
  client.enqueueDatabaseRead(viewGroupsSnapshot(3));

  return withDatabaseModule(client, (database, projectScopes) =>
    Effect.gen(function* () {
      const fiber = yield* database
        .viewGroups(
          { kind: "project", projectId },
          {
            databaseViewId: "view:test",
            minimumCommitCursor: { storeEpoch: identity.storeEpoch, commitSeq: 3 },
          },
        )
        .pipe(Effect.forkChild);

      yield* TestClock.adjust("5 millis");
      const groups = yield* Fiber.join(fiber);

      assert.deepEqual(projectScopes, [projectId, projectId]);
      assert.strictEqual(groups.commitSeq, 3);
      assert.strictEqual(groups.totalRows, 7);
      assert.deepEqual(groups.groups, [
        { groupKey: "triage", subgroupKey: null, totalRows: 4 },
        { groupKey: null, subgroupKey: null, totalRows: 3 },
      ]);
    }),
  );
});

it.effect("resolves a Database View reference from one bounded authoritative window", () => {
  const client = new FakeCoreClient();
  enqueueDatabaseViewReference(client);

  return withDatabaseModule(client, (database, projectScopes) =>
    Effect.gen(function* () {
      const reference = yield* database.resolveDatabaseViewReference({
        routingContext: { kind: "project", projectId },
        databaseViewId: "view:test",
      });

      assert.isNotNull(reference);
      if (reference === null) return;
      assert.strictEqual(reference.commitSeq, 23);
      assert.strictEqual(reference.dataSourceId, "source:test");
      assert.strictEqual(reference.view.id, "view:test");
      assert.strictEqual(reference.view.databaseBlockId, "database:test");
      assert.strictEqual(reference.view.projectId, projectId);
      assert.strictEqual(reference.view.name, "All tasks");
      assert.isTrue(reference.view.isPrimary);
      assert.deepEqual(reference.rows, []);
      assert.deepEqual(projectScopes, [projectId, projectId, projectId, projectId]);
      assert.deepEqual(
        client.databaseReads.map(({ kind }) => kind),
        [
          "view_window",
          "view",
          "database",
          "data_source_window",
          "view_descriptor_window",
          "data_source",
          "property_window",
        ],
      );
    }),
  );
});

it.effect(
  "names the groups of a window from the first read, once for each Property revision",
  () => {
    const client = new FakeCoreClient();
    enqueueDatabaseViewReference(client, [priorityProperty]);
    client.enqueueDatabaseRead({
      contract_version: 10,
      store_epoch: identity.storeEpoch,
      commit_head: 23,
      value: {
        kind: "option_window",
        options: {
          items: [
            { id: "p0-critical", name: "Drop everything", selected_page_count: 0 },
            { id: "p1-high", name: "Soon", color: "orange", selected_page_count: 4 },
          ],
          next_cursor: null,
          authority: { projection_revision: 23 },
        },
      },
    });

    return withDatabaseModule(client, (database) =>
      Effect.gen(function* () {
        const read = database.viewWindow(
          { kind: "project", projectId },
          {
            databaseViewId: "view:test",
            preferencesOverride: {
              rulesOverride: {},
              presentationOverride: { group: { propertyId: "priority" } },
            },
          },
        );
        const first = yield* read;
        enqueueDatabaseViewReference(client, [priorityProperty], 24);
        const second = yield* read;

        const options = [
          { id: "p0-critical", name: "Drop everything" },
          { id: "p1-high", name: "Soon", color: "orange" },
        ];
        assert.deepEqual(first.query.properties.map(readDatabasePropertyOptions), [options]);
        assert.deepEqual(second.query.properties.map(readDatabasePropertyOptions), [options]);
        assert.lengthOf(
          client.databaseReads.filter(({ kind }) => kind === "option_window"),
          1,
        );
      }),
    );
  },
);

it.effect("reads a causally fenced Database row through the Project authority", () => {
  const client = new FakeCoreClient();
  client.enqueueDatabaseRead(rowDetailSnapshot(31));

  return withDatabaseModule(client, (database, projectScopes) =>
    Effect.gen(function* () {
      const page = yield* database.readRowPage({
        projectId,
        pageId: "page:test",
        status: "done",
        minimumCommitCursor: { storeEpoch: identity.storeEpoch, commitSeq: 31 },
      });

      assert.isNotNull(page);
      assert.strictEqual(page?.id, "page:test");
      assert.strictEqual(page?.description, "Canonical details");
      assert.strictEqual(page?.status, "done");
      assert.deepEqual(projectScopes, [projectId]);
      assert.deepEqual(
        client.databaseReads.map(({ kind }) => kind),
        ["row_detail"],
      );
    }),
  );
});
