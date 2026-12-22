import { act } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  parseDataSourceId,
  parseDataSourceOptionId,
  parseDataSourcePropertyId,
} from "../../../shared/database-identities";
import type { DataSourcePropertyRecordV2 } from "../../../shared/database-module-v2";
import { testPropertySemantics } from "../../../shared/testing/database-property-record";
import { localDatabaseEdits } from "@/lib/local-database-edits";
import { deferred } from "../workbench/agent-instance-settings.test-fixtures";
import { usePropertyOptionRegistries } from "./use-property-option-registries";

const optionRuntime = vi.hoisted(() => ({ readWindow: vi.fn() }));
vi.mock("@/lib/database-property-options-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/database-property-options-runtime")>()),
  readPropertyOptionWindow: optionRuntime.readWindow,
}));

const property: DataSourcePropertyRecordV2 = {
  propertyId: parseDataSourcePropertyId("tags"),
  dataSourceId: parseDataSourceId("source-1"),
  name: "Tags",
  ...testPropertySemantics("multi_select", 3),
  valueType: "multi_select",
  config: {},
  optionCount: 3,
  rankKey: "a",
  lifecycle: "active",
  revision: 1,
  createdAt: "2026-08-04T00:00:00.000Z",
  updatedAt: "2026-08-04T00:00:00.000Z",
};

describe("usePropertyOptionRegistries", () => {
  beforeEach(() => {
    optionRuntime.readWindow.mockReset();
    localDatabaseEdits.reset();
  });

  test("merges a continuation and restarts instead of merging another projection", async () => {
    optionRuntime.readWindow
      .mockResolvedValueOnce({
        options: [{ id: "o_AAAAAAAA", name: "First" }],
        nextCursor: "cursor-1",
        projectionRevision: 1,
      })
      .mockResolvedValueOnce({
        options: [{ id: "o_BBBBBBBB", name: "Second" }],
        nextCursor: "cursor-2",
        projectionRevision: 1,
      })
      .mockResolvedValueOnce({
        options: [{ id: "o_DDDDDDDD", name: "Must not merge" }],
        nextCursor: null,
        projectionRevision: 2,
      })
      .mockResolvedValueOnce({
        options: [{ id: "o_CCCCCCCC", name: "Refreshed" }],
        nextCursor: null,
        projectionRevision: 2,
      });
    const hook = renderHook(() =>
      usePropertyOptionRegistries({
        routingContext: { kind: "project", projectId: "project-1" },
        properties: [property],
      }),
    );

    await waitFor(() => expect(hook.result.current.states.tags).toBe("idle"));
    expect(optionRuntime.readWindow).not.toHaveBeenCalled();
    act(() => hook.result.current.requestOptions(property));
    await waitFor(() =>
      expect(hook.result.current.options.tags).toEqual([{ id: "o_AAAAAAAA", name: "First" }]),
    );
    expect(hook.result.current.hasMore.tags).toBe(true);

    act(() => hook.result.current.requestMoreOptions(property));
    await waitFor(() =>
      expect(hook.result.current.options.tags).toEqual([
        { id: "o_AAAAAAAA", name: "First" },
        { id: "o_BBBBBBBB", name: "Second" },
      ]),
    );
    expect(hook.result.current.hasMore.tags).toBe(true);

    act(() => hook.result.current.requestMoreOptions(property));
    await waitFor(() =>
      expect(hook.result.current.options.tags).toEqual([{ id: "o_CCCCCCCC", name: "Refreshed" }]),
    );
    expect(hook.result.current.hasMore.tags).toBe(false);
    expect(optionRuntime.readWindow.mock.calls.map(([, , after]) => after)).toEqual([
      null,
      "cursor-1",
      "cursor-2",
      null,
    ]);
  });

  test("drops a same-shaped registry when the Data Source identity changes", async () => {
    const nextProperty = {
      ...property,
      dataSourceId: parseDataSourceId("source-2"),
    };
    optionRuntime.readWindow
      .mockResolvedValueOnce({
        options: [{ id: "o_AAAAAAAA", name: "Source A" }],
        nextCursor: null,
        projectionRevision: 1,
      })
      .mockResolvedValueOnce({
        options: [{ id: "o_BBBBBBBB", name: "Source B" }],
        nextCursor: null,
        projectionRevision: 1,
      });
    const hook = renderHook(
      ({ currentProperty }) =>
        usePropertyOptionRegistries({
          routingContext: { kind: "project", projectId: "project-1" },
          properties: [currentProperty],
        }),
      { initialProps: { currentProperty: property } },
    );
    await waitFor(() => expect(hook.result.current.states.tags).toBe("idle"));
    act(() => hook.result.current.requestOptions(property));
    await waitFor(() => expect(hook.result.current.options.tags?.[0]?.name).toBe("Source A"));

    hook.rerender({ currentProperty: nextProperty });
    await waitFor(() => expect(hook.result.current.options.tags).toEqual([]));
    expect(hook.result.current.states.tags).toBe("idle");
    act(() => hook.result.current.requestOptions(nextProperty));
    await waitFor(() => expect(hook.result.current.options.tags?.[0]?.name).toBe("Source B"));
    expect(optionRuntime.readWindow.mock.calls.map(([, current]) => current.dataSourceId)).toEqual([
      parseDataSourceId("source-1"),
      parseDataSourceId("source-2"),
    ]);
  });

  test("preloads a registry whose labels are required by a closed surface", async () => {
    optionRuntime.readWindow
      .mockResolvedValueOnce({
        options: [
          { id: "o_AAAAAAAA", name: "First" },
          { id: "o_BBBBBBBB", name: "Second" },
        ],
        nextCursor: "page-2",
        projectionRevision: 1,
      })
      .mockResolvedValueOnce({
        options: [{ id: "o_CCCCCCCC", name: "Third" }],
        nextCursor: null,
        projectionRevision: 1,
      });

    const hook = renderHook(() =>
      usePropertyOptionRegistries({
        routingContext: { kind: "project", projectId: "project-1" },
        properties: [property],
        requiredOptionIds: { [property.propertyId]: ["o_CCCCCCCC"] },
      }),
    );

    await waitFor(() => expect(hook.result.current.states.tags).toBe("ready"));
    expect(hook.result.current.options.tags?.map((option) => option.name)).toEqual([
      "First",
      "Second",
      "Third",
    ]);
    expect(optionRuntime.readWindow).toHaveBeenCalledTimes(2);
  });

  test("preloads compact semantic registries before a picker opens", async () => {
    const statusProperty: DataSourcePropertyRecordV2 = {
      ...property,
      propertyId: parseDataSourcePropertyId("status"),
      name: "Status",
      ...testPropertySemantics("select", 5),
      valueType: "select",
      config: { options: [{ id: "doing", name: "In progress" }] },
      optionCount: 5,
    };
    optionRuntime.readWindow.mockResolvedValueOnce({
      options: [
        { id: "triage", name: "Triage" },
        { id: "plan", name: "Planned" },
        { id: "doing", name: "In progress" },
        { id: "review", name: "Review" },
        { id: "done", name: "Shipped" },
      ],
      nextCursor: null,
      projectionRevision: 1,
    });

    const hook = renderHook(() =>
      usePropertyOptionRegistries({
        routingContext: { kind: "project", projectId: "project-1" },
        properties: [statusProperty],
      }),
    );

    await waitFor(() => expect(hook.result.current.states.status).toBe("ready"));
    expect(hook.result.current.options.status).toHaveLength(5);
    expect(optionRuntime.readWindow).toHaveBeenCalledTimes(1);
  });

  // Settings asks before deleting an option that Pages use, so it needs the count.
  test("uses options that came with the rows, and still reads how many Pages use them", async () => {
    const carried = [
      { id: "o_AAAAAAAA", name: "First" },
      { id: "o_BBBBBBBB", name: "Second" },
      { id: "o_CCCCCCCC", name: "Third" },
    ];
    const grouped = { ...property, config: { options: carried } };
    optionRuntime.readWindow.mockResolvedValueOnce({
      options: carried.map((option) => ({ ...option, selectedPageCount: 2 })),
      nextCursor: null,
      projectionRevision: 1,
    });
    const hook = renderHook(() =>
      usePropertyOptionRegistries({
        routingContext: { kind: "project", projectId: "project-1" },
        properties: [grouped],
      }),
    );
    expect(hook.result.current.states.tags).toBe("ready");
    expect(hook.result.current.options.tags).toEqual(carried);
    expect(optionRuntime.readWindow).not.toHaveBeenCalled();

    act(() => hook.result.current.requestOptions(grouped));
    expect(hook.result.current.states.tags).toBe("ready");
    await waitFor(() => expect(hook.result.current.options.tags?.[0]?.selectedPageCount).toBe(2));
  });

  test("keeps its options on screen through a change, and shows this window's own at once", async () => {
    const first = { id: "o_AAAAAAAA", name: "First" };
    const window = (options: readonly object[], projectionRevision: number) => ({
      options,
      nextCursor: null,
      projectionRevision,
    });
    const reread = deferred<ReturnType<typeof window>>();
    optionRuntime.readWindow
      .mockResolvedValueOnce(window([first], 1))
      .mockReturnValueOnce(reread.promise);
    const hook = renderHook(
      ({ current }) =>
        usePropertyOptionRegistries({
          routingContext: { kind: "project", projectId: "project-1" },
          properties: [current],
        }),
      { initialProps: { current: property } },
    );
    act(() => hook.result.current.requestOptions(property));
    await waitFor(() => expect(hook.result.current.options.tags).toEqual([first]));

    const created = parseDataSourceOptionId({
      propertyId: property.propertyId,
      value: "o_BBBBBBBB",
    });
    const second = { id: String(created), name: "Second" };
    await act(async () => {
      const commit = localDatabaseEdits.submit(
        {
          operationId: "create-option",
          storeEpoch: "epoch",
          change: {
            kind: "write",
            fields: [],
            operations: [
              {
                kind: "put_option",
                dataSourceId: property.dataSourceId,
                propertyId: property.propertyId,
                optionId: created,
                name: "Second",
                expectedPropertyRevision: 1,
              },
            ],
          },
        },
        {
          send: async () => ({
            storeEpoch: "epoch",
            commitSeq: 2,
            committedRevisions: { [`property:${property.dataSourceId}:tags`]: 2 },
          }),
          receiptOf: (receipt) => receipt,
          isUnconfirmed: () => false,
        },
      );
      await commit;
    });
    expect(hook.result.current.options.tags).toEqual([first, second]);

    // The Property's new revision arrives before its options are read again.
    hook.rerender({ current: { ...property, revision: 2, optionCount: 4 } });
    expect(hook.result.current.options.tags).toEqual([first, second]);
    expect(hook.result.current.states.tags).toBe("ready");
    await act(async () => {
      reread.resolve(window([first, { ...second, name: "Second, as stored" }], 2));
      await reread.promise;
    });
    await waitFor(() =>
      expect(hook.result.current.options.tags?.[1]?.name).toBe("Second, as stored"),
    );
    expect(optionRuntime.readWindow).toHaveBeenCalledTimes(2);
  });
});
