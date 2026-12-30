import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  acquireContentInteractionHistory,
  type ContentInteractionHistoryScope,
} from "./content-interaction-history";
import { contentEditIssues } from "./content-edit-issues";
import type { HistoryCommandOutcome, InteractionHistory } from "./surface-history/owner";

afterEach(() => {
  vi.useRealTimers();
});

const scopeOf = (libraryId: string, storeEpoch = "epoch"): ContentInteractionHistoryScope => ({
  libraryId,
  storeEpoch,
});

/** Content that keeps the number it was last set to. */
const numberIn = (history: InteractionHistory) => {
  let value = 0;
  const submit = vi.fn(async (next: number): Promise<HistoryCommandOutcome<number>> => {
    const previous = value;
    value = next;
    return { kind: "committed", receipt: previous };
  });
  const { execute } = history.bind<number, number, number, number>({
    adapter: {
      describe: (next) => `Set ${next}`,
      prepare: async (request) => ({ kind: "submit", request }),
      prepareInverse: async (request) => ({ kind: "submit", request }),
      submit,
      interpret: (inverse) => ({ kind: "reversible", inverse }),
    },
  });
  return { set: (next: number) => execute(next).result, submit, value: () => value };
};

describe("content interaction history", () => {
  test("a window keeps what was done in a Library after everything of it has left the screen", async () => {
    const page = acquireContentInteractionHistory(scopeOf("kept"));
    const board = acquireContentInteractionHistory(scopeOf("kept"));
    const other = acquireContentInteractionHistory(scopeOf("other"));
    expect(board.history).toBe(page.history);
    expect(other.history).not.toBe(page.history);
    const card = numberIn(board.history);
    await card.set(1);
    page.release();
    board.release();
    const returned = acquireContentInteractionHistory(scopeOf("kept"));
    expect(returned.history).toBe(page.history);
    expect((await returned.history.request("undo").result).status).toBe("committed");
    expect(card.value()).toBe(0);
    returned.release();
    other.release();
  });

  test("a replaced Store ends its timeline when the last content of it closes", async () => {
    const before = acquireContentInteractionHistory(scopeOf("replaced", "first"));
    const card = numberIn(before.history);
    await card.set(1);
    const after = acquireContentInteractionHistory(scopeOf("replaced", "second"));
    expect(after.history).not.toBe(before.history);
    expect(before.history.snapshot().undo.status).toBe("ready");
    before.release();
    before.release();
    expect(before.history.snapshot().undo.status).toBe("empty");
    after.release();
    expect((await numberIn(after.history).set(1)).status).toBe("committed");
  });

  test("asks by itself about an edit nobody confirmed, less and less often, then lets later ones through", async () => {
    vi.useFakeTimers();
    const { history, release } = acquireContentInteractionHistory(scopeOf("unconfirmed"));
    const card = numberIn(history);
    const answer = card.submit.getMockImplementation()!;
    card.submit.mockImplementation(async () => ({ kind: "unknown", reason: "Reply lost." }));
    expect((await card.set(1)).status).toBe("recovering");
    // A later edit would overtake the one nobody knows about.
    expect((await card.set(2)).status).toBe("rejected");
    expect(contentEditIssues.getSnapshot()).toHaveLength(1);
    for (const [waited, asked] of [
      [1_999, 1],
      [1, 2],
      [3_999, 2],
      [1, 3],
      [8_000, 4],
    ] as const) {
      await vi.advanceTimersByTimeAsync(waited);
      expect(card.submit).toHaveBeenCalledTimes(asked);
    }
    card.submit.mockImplementation(answer);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(card.submit).toHaveBeenCalledTimes(5);
    expect(card.submit.mock.calls.map(([request]) => request)).toEqual([1, 1, 1, 1, 1]);
    expect(contentEditIssues.getSnapshot()).toEqual([]);
    expect((await card.set(2)).status).toBe("committed");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(card.submit).toHaveBeenCalledTimes(6);
    release();
  });
});
