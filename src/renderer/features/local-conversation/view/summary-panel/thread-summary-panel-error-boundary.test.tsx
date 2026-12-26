import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { render } from "../../../../test/dom";
import { ThreadSummaryPanelBoundary } from "./thread-summary-panel-error-boundary";

function BrokenSummary(): never {
  throw new Error("Summary panel exploded");
}

describe("ThreadSummaryPanelBoundary", () => {
  afterEach(() => vi.restoreAllMocks());

  test("a failed summary takes the panel's place only while the panel shows", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const panel = (mounted: boolean, open: boolean) => (
      <ThreadSummaryPanelBoundary mounted={mounted} open={open} threadId="thread-1">
        <BrokenSummary />
      </ThreadSummaryPanelBoundary>
    );
    const { container, rerender } = render(panel(true, true));
    const obstacle = () =>
      container.querySelector<HTMLElement>('[data-pip-obstacle="thread-summary-panel"]');
    expect(obstacle()?.style.width).toBe("300px");

    rerender(panel(false, true));
    expect(obstacle()).toBeNull();
    rerender(panel(true, false));
    expect(obstacle()).toBeNull();
  });
});
