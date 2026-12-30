import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { dispatchFocusedHistory } from "@/lib/focused-history";
import type { HistoryReplayResolution } from "@/lib/surface-history/owner";
import { useDatabaseViewHistoryInput } from "./database-view-history-input";
import type { DatabaseViewMutationHistory } from "./database-view-mutation-history";

const mocks = vi.hoisted(() => ({ toastDanger: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({ toast: { danger: mocks.toastDanger } }));

const emptyCapability = {
  status: "empty",
  label: null,
  acceptsIntent: false,
  reason: null,
  recoveryActions: [],
} as const;

/** A View inside an editor, with a Page's row and a Property's field in it. */
const mountView = (resolution: HistoryReplayResolution = { status: "noop" }) => {
  const editor = document.createElement("div");
  editor.contentEditable = "true";
  const view = document.createElement("div");
  view.contentEditable = "false";
  const row = document.createElement("button");
  const field = document.createElement("input");
  view.append(row, field);
  editor.append(view);
  document.body.append(editor);
  const editorHistory = vi.fn();
  editor.addEventListener("beforeinput", editorHistory);
  const request = vi.fn<DatabaseViewMutationHistory["request"]>(() => ({
    accepted: resolution.status === "committed",
    entryId: null,
    result: Promise.resolve(resolution),
  }));
  const history = {
    request,
    snapshot: () => ({
      ownerId: "view",
      generation: 1,
      revision: 0,
      undo: emptyCapability,
      redo: emptyCapability,
    }),
    subscribe: () => () => {},
    subscribeReplayCommitted: () => () => {},
  } as Partial<DatabaseViewMutationHistory> as DatabaseViewMutationHistory;
  const element = { current: view };
  const { result } = renderHook(() =>
    useDatabaseViewHistoryInput(element, { viewId: "view", history }),
  );
  return { row, field, request, editorHistory, retainHistoryInput: result.current };
};
const pressUndo = (target: Element) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }),
  );

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  mocks.toastDanger.mockReset();
});

describe("Database View history input ownership", () => {
  test("Undo and Redo belong to the embedded View, not its outer editor, even with nothing to undo", () => {
    const { row, request, editorHistory } = mountView();
    row.focus();
    expect(pressUndo(row)).toBe(false);
    dispatchFocusedHistory("redo");
    expect(request.mock.calls).toEqual([["undo"], ["redo"]]);
    expect(editorHistory).not.toHaveBeenCalled();
  });

  test("a focused Property field keeps its own history", () => {
    const { field, request } = mountView();
    field.focus();
    expect(pressUndo(field)).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  test("a refused Undo says why, and one with nothing to undo says nothing", async () => {
    const empty = mountView();
    pressUndo(empty.row);
    await Promise.resolve();
    expect(mocks.toastDanger).not.toHaveBeenCalled();
    const refused = mountView({ status: "blocked", reason: "“Link Pages” can’t be undone." });
    pressUndo(refused.row);
    await vi.waitFor(() =>
      expect(mocks.toastDanger).toHaveBeenCalledExactlyOnceWith("“Link Pages” can’t be undone.", {
        id: "content-history",
      }),
    );
  });

  test("a drop that leaves the keyboard nowhere keeps Undo in its View until the person goes on", () => {
    const { field, request, retainHistoryInput } = mountView();
    expect(document.activeElement).toBe(document.body);
    expect(pressUndo(document.body)).toBe(true);
    act(retainHistoryInput);
    expect(pressUndo(document.body)).toBe(false);
    expect(request).toHaveBeenCalledExactlyOnceWith("undo");
    field.focus();
    field.blur();
    expect(pressUndo(document.body)).toBe(true);
    expect(request).toHaveBeenCalledOnce();
  });
});
