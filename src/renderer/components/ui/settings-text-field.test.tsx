import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { NodexSettingsTextField } from "./settings";

test("a settings text field keeps what was typed when it closes without losing focus first", () => {
  const onCommit = vi.fn(async (_next: string) => undefined);
  const field = <NodexSettingsTextField aria-label="Text" value="Saved" onCommit={onCommit} />;
  const view = render(field);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Saved, then more" } });
  expect(onCommit).not.toHaveBeenCalled();

  view.unmount();
  expect(onCommit.mock.calls).toEqual([["Saved, then more"]]);

  // Nothing is pending in a field that was only read.
  onCommit.mockClear();
  render(field).unmount();
  expect(onCommit).not.toHaveBeenCalled();
});
