import { describe, expect, test, vi } from "vite-plus/test";
import * as Y from "yjs";
import { NfmHistoryLane } from "@/components/board/editor/nfm-editor-history";
import { acquireContentInteractionHistory } from "@/lib/content-interaction-history";
import { createInteractionHistory } from "@/lib/surface-history/owner";
import {
  parseDatabaseViewId,
  parseDataSourceId,
  parseDataSourcePropertyId,
} from "../../../shared/database-identities";
import type {
  DatabaseDataEditUndoRecipeV2,
  DatabaseListMoveUndoRecipeV2,
} from "../../../shared/database-module-v2";
import {
  DatabaseViewMutationError,
  type SendDatabaseViewOperations,
  type DatabaseViewMutationReceipt,
} from "@/lib/database-view-row-mutations";
import { localDatabaseEdits } from "@/lib/local-database-edits";
import { databaseViewHistoryScopeKey } from "./database-view-mutation-history";
import { mountedDatabaseViewHistory } from "./database-view-mutation-history.test-support";
import {
  interpretDatabaseViewHistoryReceipt,
  type DatabaseViewOperationsCommand,
} from "./database-view-history-adapter";

const model: DatabaseViewOperationsCommand["model"] = {
  libraryId: "library",
  routingContext: { kind: "project", projectId: "project" },
  storeEpoch: "epoch",
  databaseViewId: parseDatabaseViewId("view"),
  viewName: "Tasks",
};
const scope = { routingContext: model.routingContext, storeEpoch: model.storeEpoch };
const address = {
  pageId: "page",
  dataSourceId: parseDataSourceId("source"),
  propertyId: parseDataSourcePropertyId("p_0123abcd"),
};
const recipe = (before = "old", after = "new"): DatabaseDataEditUndoRecipeV2 => ({
  propertyStates: [
    {
      address,
      propertyType: "text",
      beforeValue: { kind: "text", value: before },
      afterValue: { kind: "text", value: after },
    },
  ],
  positionStates: [],
});
const receipt = (
  undoRecipe: DatabaseDataEditUndoRecipeV2 | null = recipe(),
): DatabaseViewMutationReceipt => ({
  operationId: "operation",
  projectId: "project",
  libraryId: "library",
  storeEpoch: "epoch",
  duplicate: false,
  operationKinds: ["edit_property_values"],
  operationOutcomes: [{ kind: "data_edit", operationIndex: 0, operationCount: 1, undoRecipe }],
  affectedDatabaseIds: [],
  affectedDataSourceIds: [address.dataSourceId],
  affectedPageIds: ["page"],
  affectedViewIds: [],
  committedRevisions: {},
  commitSeq: 1,
  committedAt: "2026-09-05T00:00:00Z",
});
const operations: DatabaseViewOperationsCommand["operations"] = [
  {
    kind: "edit_property_values",
    edits: [
      {
        ...address,
        edit: { kind: "replace", expectedValueRevision: 0, value: { kind: "text", value: "new" } },
      },
    ],
  },
];
const fixture = () => {
  const mounted = mountedDatabaseViewHistory(databaseViewHistoryScopeKey(model));
  const { history } = mounted;
  const commit = vi.fn<SendDatabaseViewOperations>(async () => receipt());
  const edit = () => history.executeOperations({ model, operations, sendOperations: commit });
  return { ...mounted, commit, edit };
};

describe("Database View semantic command history", () => {
  test("another View replays the originating View's edit and refreshes only its presentation", async () => {
    const realm = createInteractionHistory();
    const { history: first } = mountedDatabaseViewHistory(
      databaseViewHistoryScopeKey(model),
      realm,
    );
    const secondModel = { ...model, databaseViewId: parseDatabaseViewId("second-view") };
    const { history: second } = mountedDatabaseViewHistory(
      databaseViewHistoryScopeKey(secondModel),
      realm,
    );
    const refreshedFirst = vi.fn();
    const refreshedSecond = vi.fn();
    first.subscribeReplayCommitted(refreshedFirst);
    second.subscribeReplayCommitted(refreshedSecond);
    const commit = vi.fn<SendDatabaseViewOperations>(async () => receipt());
    await first.executeOperations({ model, operations, sendOperations: commit });
    expect(refreshedFirst).not.toHaveBeenCalled();
    expect(second.snapshot().undo.label).toBe("Change Properties");
    const resolution = await second.request("undo").result;
    expect(resolution).toEqual({ status: "committed", entryId: expect.any(Number) });
    expect(commit.mock.calls[1]?.[0].operations).toEqual([
      { kind: "reverse_data_edit", recipe: recipe() },
    ]);
    expect(refreshedFirst).toHaveBeenCalledOnce();
    expect(refreshedSecond).not.toHaveBeenCalled();
    realm.close();
  });

  test("a Project's Board, a List in the Library and a Page's text share one order of Undo", async () => {
    const done: string[] = [];
    const board = { ...model, libraryId: "mixed" };
    const list: typeof board = {
      ...board,
      routingContext: { kind: "library" },
      databaseViewId: parseDatabaseViewId("list"),
    };
    const page = { libraryId: "mixed", storeEpoch: model.storeEpoch };
    const leases = [board, list, page].map((scope) => acquireContentInteractionHistory(scope));
    const [boardView, listView] = [board, list].map((view, index) =>
      mountedDatabaseViewHistory(databaseViewHistoryScopeKey(view), leases[index]!.history),
    );
    const change = (name: string, view: typeof board, { history }: typeof boardView & object) =>
      history.executeOperations({
        model: view,
        operations,
        sendOperations: async (request) => {
          done.push(request.operations[0]?.kind === "reverse_data_edit" ? `${name} back` : name);
          return receipt();
        },
      });
    const document = new Y.Doc();
    const text = document.getText("body");
    const typing = {};
    let lane: NfmHistoryLane | undefined;
    const undoManager = new Y.UndoManager(text, {
      trackedOrigins: new Set([typing]),
      // Only what another surface did in between separates the two words.
      captureTimeout: 60_000,
      captureTransaction: (transaction) => {
        if (transaction.origin === typing) lane?.beforeLocalCapture();
        return true;
      },
    });
    lane = new NfmHistoryLane({ interactionHistory: leases[2]!.history, undoManager });
    const type = (word: string) => document.transact(() => text.insert(text.length, word), typing);
    try {
      await change("board", board, boardView!);
      type("one ");
      await change("list", list, listView!);
      type("two ");
      expect(done.splice(0)).toEqual(["board", "list"]);
      const state = async (step: () => Promise<string>) => [
        await step(),
        text.toString(),
        ...done.splice(0),
      ];
      const undoIn = [boardView!.undo, listView!.undo, boardView!.undo, listView!.undo];
      const undone = [];
      for (const undo of undoIn) undone.push(await state(undo));
      expect(undone).toEqual([
        ["committed", "one "],
        ["committed", "one ", "list back"],
        ["committed", ""],
        ["committed", "", "board back"],
      ]);
      const redone = [];
      for (const redo of [listView!.redo, listView!.redo, boardView!.redo, boardView!.redo])
        redone.push(await state(redo));
      expect(redone).toEqual([
        ["committed", "", "board back"],
        ["committed", "one "],
        ["committed", "one ", "list back"],
        ["committed", "one two "],
      ]);
    } finally {
      await lane.close();
      document.destroy();
      for (const lease of leases) lease.release();
    }
  });

  test("explicit content reset clears the shared interval without replaying another View's edits", async () => {
    const realm = createInteractionHistory();
    const { history: first, undo } = mountedDatabaseViewHistory(
      databaseViewHistoryScopeKey(model),
      realm,
    );
    const { history: second } = mountedDatabaseViewHistory("second-view", realm);
    const commit = vi.fn<SendDatabaseViewOperations>(async () => receipt());
    await first.executeOperations({ model, operations, sendOperations: commit });
    second.reset();
    expect(first.snapshot().undo.status).toBe("empty");
    expect(first.snapshot().redo.status).toBe("empty");
    expect(await undo()).toBe("noop");
    expect(commit).toHaveBeenCalledOnce();
    realm.close();
  });

  test("what was done in a View can be undone after it has left the screen, and refreshes it once it is back", async () => {
    const { history, timeline, commit, edit, unmount } = fixture();
    const refreshed = vi.fn();
    history.subscribeReplayCommitted(refreshed);
    await edit();
    unmount();
    expect(history.snapshot().undo.status).toBe("empty");
    expect((await history.request("undo").result).status).toBe("noop");
    expect((await timeline.request("undo").result).status).toBe("committed");
    expect(commit.mock.calls[1]?.[0].operations).toEqual([
      { kind: "reverse_data_edit", recipe: recipe() },
    ]);
    expect(refreshed).not.toHaveBeenCalled();
    const returned = mountedDatabaseViewHistory(databaseViewHistoryScopeKey(model), timeline);
    returned.history.subscribeReplayCommitted(refreshed);
    expect(await returned.redo()).toBe("committed");
    expect(refreshed).toHaveBeenCalledOnce();
    timeline.close();
  });

  test("List replay installs each authoritative inverse so Undo and Redo remain symmetric", async () => {
    const { history, commit, undo, redo } = fixture();
    const listRecipe: DatabaseListMoveUndoRecipeV2 = {
      viewId: model.databaseViewId,
      dataSourceId: address.dataSourceId,
      propertyStates: [],
      postParentGuards: [{ pageId: "page", parentPageId: null }],
      postOrderRuns: [{ pageIds: ["page"], parentPageId: null, beforePageId: "after" }],
      restoreRuns: [{ pageIds: ["page"], parentPageId: null, beforePageId: "before" }],
    };
    const inverse = {
      ...listRecipe,
      postOrderRuns: listRecipe.restoreRuns,
      restoreRuns: listRecipe.postOrderRuns,
    };
    commit.mockResolvedValueOnce({
      ...receipt(),
      operationKinds: ["undo_list_occurrence_move"],
      operationOutcomes: [
        {
          kind: "list_occurrence_move_undo",
          operationIndex: 0,
          restoredPageIds: ["page"],
          undoRecipe: listRecipe,
        },
      ],
    });
    await history.executeOperations({
      model,
      operations: [{ kind: "undo_list_occurrence_move", recipe: inverse }],
      sendOperations: commit,
    });
    commit.mockResolvedValueOnce({
      ...receipt(),
      operationKinds: ["undo_list_occurrence_move"],
      operationOutcomes: [
        {
          kind: "list_occurrence_move_undo",
          operationIndex: 0,
          restoredPageIds: ["page"],
          undoRecipe: inverse,
        },
      ],
    });
    expect(await undo()).toBe("committed");
    expect(history.snapshot().redo.status).toBe("ready");
    commit.mockResolvedValueOnce({
      ...receipt(),
      operationKinds: ["undo_list_occurrence_move"],
      operationOutcomes: [
        {
          kind: "list_occurrence_move_undo",
          operationIndex: 0,
          restoredPageIds: ["page"],
          undoRecipe: listRecipe,
        },
      ],
    });
    expect(await redo()).toBe("committed");
    expect(commit.mock.calls.slice(1).map(([request]) => request.operations)).toEqual([
      [{ kind: "undo_list_occurrence_move", recipe: listRecipe }],
      [{ kind: "undo_list_occurrence_move", recipe: inverse }],
    ]);
    expect(history.snapshot().undo.status).toBe("ready");
  });

  test("uncertain forward and inverse responses retain the exact request without exposing older history", async () => {
    const { history, commit, edit, undo } = fixture();
    await edit();
    commit.mockRejectedValueOnce(new Error("Reply lost"));
    await expect(edit()).rejects.toMatchObject({ status: "recovering" });
    expect(await undo()).toBe("blocked");
    expect(commit).toHaveBeenCalledTimes(2);
    await history.recover().result;
    expect(commit.mock.calls[2]?.[0]).toEqual(commit.mock.calls[1]?.[0]);
    commit.mockRejectedValueOnce(new Error("Inverse reply lost"));
    expect(await undo()).toBe("recovering");
    expect(history.snapshot().undo.status).toBe("waiting");
    commit.mockResolvedValueOnce({
      ...receipt(recipe("new", "old")),
      operationKinds: ["reverse_data_edit"],
    });
    await history.recover().result;
    expect(commit.mock.calls[4]?.[0]).toEqual(commit.mock.calls[3]?.[0]);
    expect(commit.mock.calls[4]?.[0].operations).toEqual([
      { kind: "reverse_data_edit", recipe: recipe() },
    ]);
    expect(history.snapshot().redo.status).toBe("ready");
  });

  test("saves the edits already on screen when the person leaves the View", async () => {
    const { commit, edit, unmount } = fixture();
    const answers: (() => void)[] = [];
    commit.mockImplementation(async () => {
      await new Promise<void>((resolve) => answers.push(resolve));
      return receipt();
    });
    const edits = [edit(), edit()];
    unmount();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]!();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!();
    await expect(Promise.all(edits)).resolves.toHaveLength(2);
    expect(commit).toHaveBeenCalledTimes(2);
  });

  test("an edit takes its turn at the gesture, ahead of a later edit made on the Page", async () => {
    const { commit, edit } = fixture();
    const sent: string[] = [];
    const answers: (() => void)[] = [];
    commit.mockImplementation(async () => {
      sent.push("board");
      await new Promise<void>((resolve) => answers.push(resolve));
      return receipt();
    });
    // The second waits for the first in history, but not behind the Page.
    const board = [edit(), edit()];
    const page = localDatabaseEdits.submit(
      {
        operationId: "page-edit",
        storeEpoch: model.storeEpoch,
        change: { kind: "write", operations, fields: [] },
      },
      {
        send: async () => void sent.push("page"),
        receiptOf: () => null,
        isUnconfirmed: () => false,
      },
    );
    for (const index of [0, 1]) {
      await vi.waitFor(() => expect(answers).toHaveLength(index + 1));
      answers[index]!();
    }
    await Promise.all([...board, page]);
    expect(sent).toEqual(["board", "board", "page"]);
  });

  test("a known forward rejection and no-op leave the older entry reachable", async () => {
    const { history, commit, edit, undo } = fixture();
    await edit();
    commit.mockRejectedValueOnce(
      new DatabaseViewMutationError({
        code: "revision_conflict",
        message: "Changed",
        retryable: true,
      }),
    );
    await expect(edit()).rejects.toMatchObject({ commandError: { code: "revision_conflict" } });
    commit.mockResolvedValueOnce(receipt(null));
    await edit();
    expect(await undo()).toBe("committed");
    expect(commit.mock.calls[3]?.[0].operations[0]?.kind).toBe("reverse_data_edit");
    expect(history.snapshot().undo.status).toBe("empty");
  });

  test("a command of another View, or of one that has left the screen, never starts", async () => {
    const { history, commit, edit, unmount } = fixture();
    await expect(
      history.executeOperations({
        model: { ...model, databaseViewId: parseDatabaseViewId("another-view") },
        operations,
        sendOperations: commit,
      }),
    ).rejects.toMatchObject({ status: "rejected" });
    unmount();
    await expect(edit()).rejects.toMatchObject({ status: "rejected" });
    expect(commit).not.toHaveBeenCalled();
  });

  test("an edit whose receipt has expired is never sent again under a new identity, and Undo passes it once told", async () => {
    const { history, commit, edit, undo } = fixture();
    await edit();
    commit.mockRejectedValueOnce(new Error("Reply lost"));
    await expect(edit()).rejects.toMatchObject({ status: "recovering" });
    commit.mockRejectedValueOnce(
      new DatabaseViewMutationError({
        code: "recovery_required",
        message: "The receipt window ended",
        retryable: false,
      }),
    );
    expect((await history.recover().result).status).toBe("blocked");
    expect(history.snapshot().undo.recoveryActions).toEqual(["reset"]);
    expect((await history.recover().result).status).toBe("noop");
    expect(await undo()).toBe("blocked");
    expect(commit).toHaveBeenCalledTimes(3);
    expect(await undo()).toBe("committed");
    expect(history.snapshot().undo.status).toBe("empty");
  });

  test("forward, Undo and Redo share the captured typed presentation port", async () => {
    const { history, commit, undo, redo } = fixture();
    commit.mockResolvedValueOnce(receipt(recipe("a", "b")));
    await history.executeOperations({
      model,
      operations,
      sendOperations: commit,
    });
    expect(commit.mock.calls[0]?.[0].operations).toEqual(operations);
    expect(await undo()).toBe("committed");
    expect(commit.mock.calls[1]?.[0].operations).toEqual([
      { kind: "reverse_data_edit", recipe: recipe("a", "b") },
    ]);
    expect(await redo()).toBe("committed");
    expect(commit.mock.calls[2]?.[0].operations).toEqual([
      { kind: "reverse_data_edit", recipe: recipe() },
    ]);
    expect(commit).toHaveBeenCalledTimes(3);
  });

  test("a recipe covers the entire gesture, or the gesture can't be undone", () => {
    const full = {
      ...receipt(),
      operationKinds: ["edit_property_values", "position_pages"] as const,
      operationOutcomes: [
        { kind: "data_edit" as const, operationIndex: 0, operationCount: 2, undoRecipe: recipe() },
      ],
    };
    expect(interpretDatabaseViewHistoryReceipt({ kind: "data", scope, receipt: full }).kind).toBe(
      "reversible",
    );
    expect(
      interpretDatabaseViewHistoryReceipt({
        kind: "data",
        scope,
        receipt: { ...full, operationOutcomes: receipt().operationOutcomes },
      }).kind,
    ).toBe("irreversible");
    expect(
      interpretDatabaseViewHistoryReceipt({ kind: "data", scope, receipt: receipt(null) }).kind,
    ).toBe("noop");
  });
});
