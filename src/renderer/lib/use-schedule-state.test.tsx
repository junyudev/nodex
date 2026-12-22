import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { useScheduleState, type PageScheduleSource } from "./use-schedule-state";

const page: PageScheduleSource = {
  id: "page",
  scheduledStart: new Date("2026-11-03T09:00:00Z"),
  reminders: [],
};

test.each(["complete", "skip"] as const)(
  "keeps %s busy until settlement and propagates failure after cleanup",
  async (kind) => {
    let fail!: (error: Error) => void;
    const callback = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const view = renderHook(() =>
      useScheduleState({
        page,
        saveProperty: vi.fn(),
        ...(kind === "complete"
          ? { onCompleteOccurrence: callback }
          : { onSkipOccurrence: callback }),
      }),
    );
    let operation!: Promise<void>;
    await act(async () => {
      operation =
        kind === "complete"
          ? view.result.current.handleCompleteThisOccurrence()
          : view.result.current.handleSkipThisOccurrence();
    });
    expect(view.result.current.occurrenceBusy).toBe(true);
    expect(callback).toHaveBeenCalledWith(page.id, page.scheduledStart);
    const error = new Error("occurrence unavailable");
    await act(async () => {
      fail(error);
      await expect(operation).rejects.toBe(error);
    });
    expect(view.result.current.occurrenceBusy).toBe(false);
    callback.mockResolvedValueOnce(undefined);
    await act(async () => {
      await (kind === "complete"
        ? view.result.current.handleCompleteThisOccurrence()
        : view.result.current.handleSkipThisOccurrence());
    });
    expect(callback).toHaveBeenCalledTimes(2);
    expect(view.result.current.occurrenceBusy).toBe(false);
  },
);

test("switches a schedule between timed and whole local days", async () => {
  const saveProperty = vi.fn();
  const timed: PageScheduleSource = {
    ...page,
    scheduledStart: new Date("2026-03-10T16:00:00Z"),
    scheduledEnd: new Date("2026-03-12T04:00:00Z"),
  };
  const view = renderHook(() => useScheduleState({ page: timed, saveProperty }));

  await act(async () => view.result.current.applyScheduleState(timed));
  await act(async () => view.result.current.handleToggleAllDay());
  expect(saveProperty).toHaveBeenLastCalledWith({
    scheduledStart: new Date("2026-03-10T00:00:00Z"),
    scheduledEnd: new Date("2026-03-12T00:00:00Z"),
    isAllDay: true,
  });
  expect(view.result.current.scheduleSummary?.duration).toBe("2 days");

  await act(async () => view.result.current.handleToggleAllDay());
  expect(saveProperty).toHaveBeenLastCalledWith({
    scheduledStart: new Date("2026-03-10T09:00:00Z"),
    scheduledEnd: new Date("2026-03-10T10:00:00Z"),
    isAllDay: false,
  });
});
