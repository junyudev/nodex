import { QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { committedLocalCommit, noOpLocalCommit } from "../../shared/testing/local-commit";
import { reviewKey } from "./review-decision";

const acceptPageWork = vi.hoisted(() =>
  vi.fn<typeof import("./page-turn-runtime").acceptPageWork>(),
);
vi.mock("./page-turn-runtime", () => ({ acceptPageWork }));

import {
  ACCEPT_UNDO_WINDOW_MS,
  flushPendingAccepts,
  scheduleAccept,
  useReviewAccepted,
  useReviewDecisions,
} from "./page-accept-undo";

const committed = { value: undefined, acknowledgement: committedLocalCommit("epoch:one", 42) };

// Accepted episodes stay decided across renders, so each case starts a fresh review.
async function acceptReview(episode: string) {
  const review = { page_id: "page-login", episode };
  const { result } = renderHook(() => ({
    accepted: useReviewAccepted(review),
    decision: useReviewDecisions().get(reviewKey(review)),
  }));
  let accept!: ReturnType<typeof scheduleAccept>;
  await act(async () => {
    accept = scheduleAccept(review, { queryClient: new QueryClient() });
  });
  return { result, accept };
}

describe("accepting a review with Undo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    acceptPageWork.mockReset().mockResolvedValue(committed);
  });
  afterEach(async () => {
    await act(async () => {
      flushPendingAccepts();
      await vi.runAllTimersAsync();
    });
    vi.useRealTimers();
  });

  it("waits out its Undo window before it reaches Core, then sends the episode the reader saw", async () => {
    const { result } = await acceptReview("episode-review");
    expect(result.current.accepted).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACCEPT_UNDO_WINDOW_MS - 1);
    });
    expect(acceptPageWork).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(acceptPageWork).toHaveBeenCalledExactlyOnceWith("page-login", "episode-review");
    expect(result.current.accepted).toBe(true);
  });

  it("takes an accept back entirely when Undo comes within the window", async () => {
    const { result, accept } = await acceptReview("episode-undo");
    await act(async () => {
      expect(accept.undo()).toBe(true);
    });
    expect(result.current.accepted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACCEPT_UNDO_WINDOW_MS * 2);
    });
    expect(acceptPageWork).not.toHaveBeenCalled();
  });

  it("ends Undo on send and keeps the review decided through Core's acknowledgement", async () => {
    let answer!: (value: typeof committed) => void;
    acceptPageWork.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { result, accept } = await acceptReview("episode-commit");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACCEPT_UNDO_WINDOW_MS);
    });
    expect(accept.undo()).toBe(false);
    expect(result.current.accepted).toBe(true);
    expect(result.current.decision?.commit).toBeNull();
    await act(async () => {
      answer(committed);
      await Promise.resolve();
    });
    expect(result.current.accepted).toBe(true);
    expect(result.current.decision?.commit).toEqual({ storeEpoch: "epoch:one", commitSeq: 42 });
  });

  it("uses Core's observed head when accepting needs no new commit", async () => {
    acceptPageWork.mockResolvedValueOnce({
      value: undefined,
      acknowledgement: noOpLocalCommit("epoch:two", 53),
    });
    const { result, accept } = await acceptReview("episode-observed");
    await act(async () => {
      accept.commit();
      await Promise.resolve();
    });
    expect(result.current.decision?.commit).toEqual({ storeEpoch: "epoch:two", commitSeq: 53 });
  });

  it("offers the review again when Core rejects the accept", async () => {
    acceptPageWork.mockRejectedValueOnce(new Error("Review rejected"));
    const { result, accept } = await acceptReview("episode-rejected");
    expect(result.current.accepted).toBe(true);
    await act(async () => {
      accept.commit();
      await Promise.resolve();
    });
    expect(result.current.accepted).toBe(false);
  });

  it("sends the reader's decision when the window closes before Undo runs out", async () => {
    await acceptReview("episode-leave");
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await Promise.resolve();
    });
    expect(acceptPageWork).toHaveBeenCalledExactlyOnceWith("page-login", "episode-leave");
  });
});
