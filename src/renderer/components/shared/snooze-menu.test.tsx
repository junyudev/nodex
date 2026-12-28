import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";

import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { NodexModalHost } from "@/lib/modal-registry";
import { TestQueryProvider } from "../../test/query";
import { renderWithMaitai } from "../../test/thread-maitai";

import { SnoozeMenu } from "./snooze-menu";

// Wednesday, Nov 25 2026, 2:15 PM local time.
const NOW = new Date(2026, 10, 25, 14, 15);

function SnoozeRow({
  showRow,
  onChoose,
  onOpenChange,
  onRowPointerDown,
}: {
  readonly showRow: boolean;
  readonly onChoose: (until: string) => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRowPointerDown: () => void;
}) {
  return (
    <TestQueryProvider>
      <NodexTooltipProvider>
        {showRow ? (
          <div data-testid="row" onPointerDown={onRowPointerDown}>
            <SnoozeMenu onChoose={onChoose} onOpenChange={onOpenChange} />
          </div>
        ) : null}
        <NodexModalHost />
      </NodexTooltipProvider>
    </TestQueryProvider>
  );
}

describe("Custom snooze", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("goes on from the menu, outlives its row, and snoozes until a typed time", async () => {
    const onChoose = vi.fn();
    const onOpenChange = vi.fn();
    const onRowPointerDown = vi.fn();
    const row = { onChoose, onOpenChange, onRowPointerDown };
    const view = renderWithMaitai(<SnoozeRow showRow {...row} />);

    await act(async () => {
      fireEvent.mouseDown(screen.getByRole("button", { name: "Snooze" }), { button: 0 });
      await Promise.resolve();
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Snooze until…" }));

    const dialog = await screen.findByRole("dialog", { name: "Snooze until" });
    // It starts at the next morning, and its clicks never reach the row that offered it.
    const field = await within(dialog).findByRole("combobox", { name: "Time" });
    expect(field).toHaveProperty("value", "9:00 AM");
    expect(within(dialog).getByText("Returns in 18 hours 45 min")).toBeTruthy();
    expect(onRowPointerDown).not.toHaveBeenCalled();
    // The row stays in use while its time is being picked.
    expect(onOpenChange.mock.calls).toEqual([[true]]);

    view.rerender(<SnoozeRow showRow={false} {...row} />);
    expect(screen.getByRole("dialog", { name: "Snooze until" })).toBe(dialog);

    const snooze = within(dialog).getByRole("button", { name: "Snooze" });
    fireEvent.change(field, { target: { value: "soon" } });
    expect(within(dialog).getByText("Couldn’t read that time")).toBeTruthy();
    expect(snooze).toHaveProperty("disabled", true);
    fireEvent.change(field, { target: { value: "15:20" } });
    expect(snooze).toHaveProperty("disabled", false);

    // Editing the options happens in place, and the unfinished choice is still there after it.
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit options" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Back" }));
    expect(await within(dialog).findByRole("combobox", { name: "Time" })).toHaveProperty(
      "value",
      "3:20 PM",
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Snooze" }));
    expect(onChoose).toHaveBeenCalledWith(new Date(2026, 10, 26, 15, 20).toISOString());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });
});
