import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { registerBlockDocumentStructuralMutationParticipant } from "@/lib/block-document-mutation-registry";
import { parseDatabaseViewId } from "../../../shared/database-identities";
import { databaseViewHistoryScopeKey } from "./database-view-mutation-history";
import { mountedDatabaseViewHistory } from "./database-view-mutation-history.test-support";
import type { DatabaseViewMutationHistory } from "./database-view-mutation-history";
import {
  commitDatabaseViewBlockDrop,
  type CommitDatabaseViewBlockDropInput,
} from "./database-view-block-drop-command";
import type { LocalBlockDragSession } from "./block-transfer/cross-surface-drag";

const mocks = vi.hoisted(() => ({
  transferBlocks: vi.fn(),
  planBlockTransferPresentation: vi.fn(),
  undoBlockTransfer: vi.fn(),
  applyLibraryModule: vi.fn(),
  control: vi.fn(),
  toastDanger: vi.fn(),
  toastInfo: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  transferBlocks: mocks.transferBlocks,
  planBlockTransferPresentation: mocks.planBlockTransferPresentation,
  undoBlockTransfer: mocks.undoBlockTransfer,
  applyLibraryModule: mocks.applyLibraryModule,
  applyDatabaseModule: vi.fn(),
  applyLibraryDatabaseModule: vi.fn(),
}));
vi.mock("@/components/ui/toast", () => ({
  toast: { danger: mocks.toastDanger, info: mocks.toastInfo, success: mocks.toastSuccess },
}));
vi.mock("@/lib/renderer-command", () => ({ invokeRendererControl: mocks.control }));

const session: LocalBlockDragSession = {
  sessionId: "drag-session-missing-participant",
  sourceSurfaceId: "surface-missing-participant",
  payload: {
    version: 2,
    kind: "block_transfer",
    sessionId: "drag-session-missing-participant",
    sourceSurfaceId: "surface-missing-participant",
    projectId: "project-1",
    storeEpoch: "epoch-1",
    source: { kind: "page", pageId: "page-source" },
    rootBlockIds: ["block-source"],
    displayHints: ["paragraph"],
  },
};

const model: CommitDatabaseViewBlockDropInput["model"] = {
  libraryId: "library-1",
  routingContext: { kind: "project", projectId: "project-1" },
  storeEpoch: "epoch-1",
  databaseViewId: parseDatabaseViewId("view-1"),
  viewName: "Tasks",
};
const mountedHistory = () => mountedDatabaseViewHistory(databaseViewHistoryScopeKey(model));
const inputFor = (
  mutationHistory: DatabaseViewMutationHistory,
): CommitDatabaseViewBlockDropInput => ({
  model,
  session,
  dataSourceId: "data-source-1",
  placement: {
    kind: "direct",
    viewId: "view-1",
    preferencesOverride: { rulesOverride: {}, presentationOverride: {} },
    groupKey: null,
  },
  altKey: false,
  shiftKey: false,
  mutationHistory,
});
const documentCommits = [
  {
    documentId: "document-source",
    generation: 1,
    baseHeadSeq: 1,
    headSeq: 2,
    updateId: "commit",
    update: new Uint8Array(),
    stateVector: new Uint8Array(),
  },
];
const success = (operationId: string) => ({
  ok: true,
  value: {
    operationId,
    projectId: "project-1",
    storeEpoch: "epoch-1",
    undoToken: {
      transferOperationId: operationId,
      recipeHash: "recipe:" + operationId,
      storeEpoch: "epoch-1",
    },
    history: {
      recipeOperationId: operationId,
      recipeHash: "recipe:" + operationId,
      storeEpoch: "epoch-1",
    },
    transformationEvidence: [{ promotion: { kind: "no_match" } }],
    documentCommits,
  },
  localCommit: { status: "committed", commit: { store_epoch: "epoch-1", commit_seq: 3 } },
});
const source = () =>
  registerBlockDocumentStructuralMutationParticipant(session.sourceSurfaceId, {
    documentId: "document-source",
    prepareAndFence: async () => ({
      documentId: "document-source",
      storeEpoch: "epoch-1",
      generation: 1,
      expectedHeadSeq: 2,
    }),
  });

describe("Database View Block drop command", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.control.mockResolvedValue({ accepted: true });
    mocks.planBlockTransferPresentation.mockResolvedValue({
      ok: true,
      value: {
        operationId: "planned",
        mode: "move",
        roots: [],
      },
    });
  });

  test("publishes final local source and target semantics before source fencing or durable submit", async () => {
    const order: string[] = [];
    let releaseFence:
      | ((value: {
          documentId: string;
          storeEpoch: string;
          generation: number;
          expectedHeadSeq: number;
        }) => void)
      | undefined;
    const prepareAndFence = vi.fn(
      () =>
        new Promise<{
          documentId: string;
          storeEpoch: string;
          generation: number;
          expectedHeadSeq: number;
        }>((resolve) => {
          order.push("prepare");
          releaseFence = resolve;
        }),
    );
    const presentRemoval = vi.fn(() => {
      order.push("source");
    });
    const unregister = registerBlockDocumentStructuralMutationParticipant(session.sourceSurfaceId, {
      documentId: "document-source",
      prepareAndFence,
      presentRemoval,
    });
    const { history, timeline } = mountedHistory();
    const presentation = {
      accept: vi.fn(() => {
        order.push("target");
      }),
    };
    mocks.planBlockTransferPresentation.mockImplementation(() => {
      order.push("plan");
      return new Promise(() => undefined);
    });
    mocks.transferBlocks.mockImplementation(async (_projectId, request) => {
      order.push("submit");
      return success(request.operationId);
    });
    try {
      const pending = commitDatabaseViewBlockDrop({ ...inputFor(history), presentation });

      expect(order.slice(0, 3)).toEqual(["plan", "target", "source"]);
      expect(presentation.accept).toHaveBeenCalledOnce();
      expect(presentRemoval).toHaveBeenCalledOnce();
      expect(mocks.transferBlocks).not.toHaveBeenCalled();

      await Promise.resolve();
      expect(prepareAndFence).toHaveBeenCalledOnce();
      expect(order).toEqual(["plan", "target", "source", "prepare"]);

      releaseFence?.({
        documentId: "document-source",
        storeEpoch: "epoch-1",
        generation: 1,
        expectedHeadSeq: 2,
      });
      expect(await pending).toBe(true);
      expect(order.at(-1)).toBe("submit");
    } finally {
      timeline.close();
      unregister();
    }
  });

  test.each(["project-1", null])(
    "the View in route %s reverses each authoritative opposite without resubmitting the drop",
    async (projectId) => {
      const unregister = source();
      const shown: typeof model = {
        ...model,
        routingContext: projectId === null ? { kind: "library" } : { kind: "project", projectId },
      };
      const { history, timeline } = mountedDatabaseViewHistory(databaseViewHistoryScopeKey(shown));
      mocks.transferBlocks.mockResolvedValue({
        ...success("promotion"),
        value: { ...success("promotion").value, projectId },
      });
      mocks.applyLibraryModule.mockImplementation(async (_access, request) => ({
        ok: true,
        value: {
          structuralEdit: {
            documentCommits,
            history: {
              recipeOperationId: `inverse:${request.operation.token.recipeOperationId}`,
              recipeHash: "recipe:inverse",
              storeEpoch: "epoch-1",
            },
          },
        },
      }));
      try {
        expect(await commitDatabaseViewBlockDrop({ ...inputFor(history), model: shown })).toBe(
          true,
        );
        for (const direction of ["undo", "redo", "undo"] as const) {
          expect((await history.request(direction).result).status).toBe("committed");
        }
        expect(
          mocks.applyLibraryModule.mock.calls.map(([access, request]) => ({
            access,
            token: request.operation.token.recipeOperationId,
          })),
        ).toEqual([
          {
            access: projectId === null ? { kind: "library" } : { kind: "project", projectId },
            token: "promotion",
          },
          {
            access: projectId === null ? { kind: "library" } : { kind: "project", projectId },
            token: "inverse:promotion",
          },
          {
            access: projectId === null ? { kind: "library" } : { kind: "project", projectId },
            token: "inverse:inverse:promotion",
          },
        ]);
        expect(mocks.transferBlocks).toHaveBeenCalledTimes(1);
        expect(mocks.undoBlockTransfer).not.toHaveBeenCalled();
        expect(mocks.control).not.toHaveBeenCalled();
        timeline.close();
        await vi.waitFor(() =>
          expect(mocks.control).toHaveBeenCalledWith(
            "editor-history:release",
            projectId === null ? { kind: "library" } : { kind: "project", projectId },
            expect.objectContaining({
              operation: {
                kind: "apply_structural_edit",
                command: {
                  kind: "release_history",
                  tokens: [
                    {
                      recipeOperationId: "inverse:inverse:inverse:promotion",
                      recipeHash: "recipe:inverse",
                      storeEpoch: "epoch-1",
                    },
                  ],
                },
              },
            }),
          ),
        );
      } finally {
        unregister();
      }
    },
  );

  test("each Undo and Redo waits for pending local Document saves before replacing addresses", async () => {
    let completeSave = () => {};
    let pendingSave = Promise.resolve();
    let saved = true;
    const prepareAndFence = vi.fn(async () => {
      await pendingSave;
      saved = true;
      return {
        documentId: "document-source",
        storeEpoch: "epoch-1",
        generation: 1,
        expectedHeadSeq: 3,
      };
    });
    const unregister = registerBlockDocumentStructuralMutationParticipant(session.sourceSurfaceId, {
      documentId: "document-source",
      prepareAndFence,
    });
    const { history, timeline } = mountedHistory();
    mocks.transferBlocks.mockResolvedValue(success("promotion"));
    mocks.applyLibraryModule.mockImplementation(async (_access, request) => {
      expect(saved).toBe(true);
      return {
        ok: true,
        value: {
          structuralEdit: {
            documentCommits,
            history: {
              ...request.operation.token,
              recipeOperationId: `inverse:${request.operation.token.recipeOperationId}`,
            },
          },
        },
      };
    });
    try {
      expect(await commitDatabaseViewBlockDrop(inputFor(history))).toBe(true);
      for (const [index, direction] of (["undo", "redo"] as const).entries()) {
        saved = false;
        pendingSave = new Promise<void>((resolve) => {
          completeSave = resolve;
        });
        const replay = history.request(direction);
        await vi.waitFor(() => expect(prepareAndFence).toHaveBeenCalledTimes(index + 2));
        expect(mocks.applyLibraryModule).toHaveBeenCalledTimes(index);
        completeSave();
        expect((await replay.result).status).toBe("committed");
      }
      expect(mocks.transferBlocks).toHaveBeenCalledOnce();
      expect(mocks.applyLibraryModule).toHaveBeenCalledTimes(2);
    } finally {
      completeSave();
      timeline.close();
      unregister();
    }
  });

  test("a partial transfer capability is released, and Undo says so before it goes on with the drop before", async () => {
    const unregister = source();
    const { history, timeline, undo } = mountedHistory();
    const unsupported = success("partial");
    mocks.transferBlocks.mockResolvedValueOnce(success("older")).mockResolvedValueOnce({
      ...unsupported,
      value: { ...unsupported.value, history: null },
    });
    mocks.applyLibraryModule.mockResolvedValue({
      ok: true,
      value: { structuralEdit: { history: null, documentCommits } },
    });
    try {
      await commitDatabaseViewBlockDrop(inputFor(history));
      expect(await commitDatabaseViewBlockDrop(inputFor(history))).toBe(true);
      expect(history.snapshot().undo.status).toBe("blocked");
      expect(mocks.toastSuccess.mock.calls[1]?.[1]?.action).toBeUndefined();
      expect(await undo()).toBe("blocked");
      expect(mocks.applyLibraryModule).not.toHaveBeenCalled();
      expect(await undo()).toBe("committed");
      expect(mocks.applyLibraryModule.mock.calls[0]?.[1].operation.token.recipeOperationId).toBe(
        "older",
      );
      const released = () =>
        mocks.control.mock.calls
          .filter(([channel]) => channel === "editor-history:release")
          .flatMap(([, , { operation }]) => operation.command.tokens)
          .map(({ recipeOperationId }) => recipeOperationId);
      await vi.waitFor(() => expect(released()).toEqual(["partial"]));
    } finally {
      timeline.close();
      unregister();
    }
  });

  test("fails closed when the mounted source editor cannot prepare a causal head", async () => {
    const { history } = mountedHistory();
    expect(await commitDatabaseViewBlockDrop(inputFor(history))).toBe(false);
    expect(mocks.transferBlocks).not.toHaveBeenCalled();
    expect(history.snapshot().undo.status).toBe("empty");
    expect(mocks.toastDanger).toHaveBeenCalledWith(
      "The dragged Page editor changed; start the drag again.",
    );
  });
  test.each(["forward", "inverse"] as const)(
    "closing the content hands an unknown %s to Main without releasing it early",
    async (phase) => {
      const unregister = source();
      const { history, timeline, unmount } = mountedHistory();
      const unknown = {
        ok: false,
        error: {
          code: "unknown",
          message: "Response lost",
          retryable: true,
          reloadRequired: false,
        },
      };
      mocks.transferBlocks.mockResolvedValue(phase === "forward" ? unknown : success("promotion"));
      mocks.applyLibraryModule.mockResolvedValue(unknown);
      try {
        await commitDatabaseViewBlockDrop(inputFor(history));
        if (phase === "inverse")
          expect((await history.request("undo").result).status).toBe("recovering");
        // The View may leave the screen meanwhile; its window goes on asking.
        unmount();
        expect(mocks.control).not.toHaveBeenCalled();
        timeline.close();
        const call =
          phase === "forward"
            ? mocks.transferBlocks.mock.calls[0]!
            : mocks.applyLibraryModule.mock.calls[0]!;
        await vi.waitFor(() =>
          expect(mocks.control).toHaveBeenCalledExactlyOnceWith(
            phase === "forward" ? "editor-history:abandon-transfer" : "editor-history:abandon",
            call[0],
            call[1],
          ),
        );
      } finally {
        unregister();
      }
    },
  );

  test("the success toast cannot bypass newer editor typing in the shared history", async () => {
    const unregister = source();
    mocks.transferBlocks
      .mockResolvedValueOnce(success("first"))
      .mockResolvedValueOnce(success("later"));
    try {
      const { history, timeline } = mountedHistory();
      const editor = timeline.bind<string, string, string, string>({
        adapter: {
          describe: () => "Typing",
          prepare: async (intent) => ({ kind: "complete", receipt: intent }),
          prepareInverse: async (inverse) => ({ kind: "complete", receipt: inverse }),
          submit: async (request) => ({ kind: "committed", receipt: request }),
          interpret: (inverse) => ({ kind: "reversible", inverse }),
        },
      });
      expect(await commitDatabaseViewBlockDrop(inputFor(history))).toBe(true);
      expect(history.snapshot().undo).toMatchObject({ status: "ready", label: "Move to Database" });
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Moved as a Page",
        expect.objectContaining({
          id: "block-transfer:first",
          action: expect.objectContaining({ label: "Undo" }),
        }),
      );
      const action = mocks.toastSuccess.mock.calls[0]?.[1]?.action as { onClick: () => void };
      editor.capture("typing", "typing");
      action.onClick();
      await vi.waitFor(() =>
        expect(mocks.toastInfo).toHaveBeenCalledWith(
          "This transfer is no longer the latest undoable action.",
        ),
      );
      expect(mocks.undoBlockTransfer).not.toHaveBeenCalled();
      expect(mocks.applyLibraryModule).not.toHaveBeenCalled();
      expect(history.snapshot().undo.label).toBe("Typing");
      timeline.close();
    } finally {
      unregister();
    }
  });

  test("the success toast takes the drop back after its View has left the screen, and tells why it can't", async () => {
    const unregister = source();
    mocks.transferBlocks.mockResolvedValue(success("promotion"));
    mocks.applyLibraryModule.mockResolvedValue({
      ok: false,
      error: {
        code: "revision_conflict",
        message: "The Page changed.",
        retryable: true,
        reloadRequired: false,
      },
    });
    const { history, timeline, unmount } = mountedHistory();
    const retainHistoryInput = vi.fn();
    try {
      await commitDatabaseViewBlockDrop({ ...inputFor(history), retainHistoryInput });
      // The drop leaves the keyboard nowhere, and so does the toast's button.
      expect(retainHistoryInput).toHaveBeenCalledOnce();
      unmount();
      mocks.toastSuccess.mock.calls[0]?.[1]?.action.onClick();
      expect(retainHistoryInput).toHaveBeenCalledTimes(2);
      await vi.waitFor(() =>
        expect(mocks.toastDanger).toHaveBeenCalledWith("The Page changed.", {
          id: "content-history",
        }),
      );
      expect(mocks.applyLibraryModule.mock.calls[0]?.[1].operation.token.recipeOperationId).toBe(
        "promotion",
      );
    } finally {
      timeline.close();
      unregister();
    }
  });

  test("an unknown Promotion cannot expose the older transfer to Undo", async () => {
    const unregister = source();
    mocks.transferBlocks.mockResolvedValueOnce(success("older")).mockResolvedValue({
      ok: false,
      error: { code: "unknown", message: "Response lost", retryable: true, reloadRequired: false },
    });
    try {
      const { history, undo } = mountedHistory();
      await commitDatabaseViewBlockDrop(inputFor(history));
      expect(await commitDatabaseViewBlockDrop(inputFor(history))).toBe(false);
      expect(await undo()).toBe("blocked");
      expect(mocks.undoBlockTransfer).not.toHaveBeenCalled();
      expect(history.snapshot().undo.status).toBe("waiting");

      mocks.transferBlocks.mockResolvedValueOnce(success("newer"));
      expect((await history.recover().result).status).toBe("committed");
      expect(mocks.transferBlocks.mock.calls[2]?.[1]).toEqual(
        mocks.transferBlocks.mock.calls[1]?.[1],
      );
      mocks.applyLibraryModule.mockResolvedValue({
        ok: true,
        value: { structuralEdit: { history: null, documentCommits } },
      });
      expect(await undo()).toBe("committed");
      expect(mocks.applyLibraryModule.mock.calls[0]?.[1].operation.token.recipeOperationId).toBe(
        "newer",
      );
    } finally {
      unregister();
    }
  });
});
