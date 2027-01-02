import { act, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { ModUiEvent, ModUiWireNode } from "../../../../shared/mods/ui/protocol";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { renderWithMaitai as render } from "../../../test/thread-maitai";
import { TestQueryProvider } from "../../../test/query";
import { ModUiStore } from "./mod-ui-store";
import { ModUiView } from "./mod-ui-view";
import "../../../globals.css";

const node = (
  i: number,
  t: string,
  p: ModUiWireNode["p"] = {},
  ...c: readonly (ModUiWireNode | string)[]
): ModUiWireNode => ({ i, t, p, c });

function openView() {
  const events: ModUiEvent[] = [];
  const problems: string[] = [];
  const openLink = vi.fn();
  const store = new ModUiStore({
    send: (event) => events.push(event),
    report: ({ message }) => problems.push(message),
  });
  const draw = (ack: number, ...tree: readonly (ModUiWireNode | string)[]) =>
    act(async () => {
      store.receive({ tree, ack });
      await Promise.resolve();
    });
  return {
    store,
    events,
    problems,
    openLink,
    draw,
    show: () =>
      render(
        <TestQueryProvider>
          <NodexTooltipProvider>
            <ModUiView store={store} surface="page" openLink={openLink} />
          </NodexTooltipProvider>
        </TestQueryProvider>,
      ),
  };
}

test("nothing a view draws reaches the network or opens by itself", async () => {
  // The modules under test fill the default buffer before the view draws anything.
  performance.setResourceTimingBufferSize(10_000);
  const leak = (name: string) => `${location.origin}/mod-ui-leak/${name}`;
  const loaded = () =>
    performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => name.includes("/mod-ui-leak/"));
  const view = openView();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><image href="${leak("svg")}" width="9" height="9"/></svg>`;
  await view.draw(
    0,
    node(1, "Image", { src: leak("image"), alt: "Remote" }),
    node(2, "Image", { src: `data:image/svg+xml,${encodeURIComponent(svg)}`, alt: "Drawing" }),
    node(3, "Icon", { name: leak("icon") }),
    node(
      4,
      "Markdown",
      {},
      [
        `![Inline](${leak("markdown")})`,
        `![Reference][r]`,
        `[r]: ${leak("reference")}`,
        `<img src="${leak("html")}" alt="Raw">`,
        `<iframe src="${leak("frame")}"></iframe>`,
        `<style>@import url(${leak("style")});</style>`,
        `<div style="background:url(${leak("background")})">Styled</div>`,
        `<video src="${leak("video")}" poster="${leak("poster")}" autoplay></video>`,
        `![File](file:///etc/hosts)`,
        "[Site](https://example.com/page)",
        "[Script](javascript:alert(1))",
      ].join("\n\n"),
    ),
    node(5, "Code", { language: 'ts" onload="alert(1)' }, "const ready = 1;\n```\n![x](y)"),
    node(6, "Link", { href: "https://example.com/link" }, "Elsewhere"),
  );
  view.show();
  await waitFor(() => expect(page.getByText("Site").query()).not.toBeNull());
  await waitFor(() => expect(page.getByAltText("Drawing").query()).not.toBeNull());
  await waitFor(() =>
    expect(document.querySelector("pre")?.textContent).toContain("const ready = 1;\n```\n![x](y)"),
  );

  // Proof that a request would be seen here, and time for the ones above to start.
  const control = new Image();
  control.src = leak("control");
  await waitFor(() => expect(loaded()).toContain(leak("control")));
  expect(loaded()).toEqual([leak("control")]);
  expect(document.querySelector("iframe, video")).toBeNull();
  expect([...document.querySelectorAll("a")].map(({ href }) => href)).toEqual([
    "https://example.com/page",
  ]);

  expect(view.openLink).not.toHaveBeenCalled();
  await act(() => userEvent.click(page.getByText("Site")));
  await act(() => userEvent.click(page.getByText("Elsewhere")));
  expect(view.openLink.mock.calls).toEqual([
    ["https://example.com/page"],
    ["https://example.com/link"],
  ]);
});

test("a field keeps what the person types until the view answers", async () => {
  const view = openView();
  const input = (value: string) =>
    node(1, "Input", { label: "Task", value, onChange: true, onSubmit: true });
  await view.draw(0, input(""));
  view.show();
  const field = page.getByLabelText("Task");
  await act(() => userEvent.type(field, "abc"));
  expect(view.events.map(({ value }) => value)).toEqual(["a", "ab", "abc"]);
  await expect.element(field).toHaveValue("abc");

  // An answer to the first letter must not take back the others.
  await view.draw(1, input("a"));
  await expect.element(field).toHaveValue("abc");
  // The view has the last word once it has seen everything.
  await view.draw(3, input("ABC"));
  await expect.element(field).toHaveValue("ABC");

  await act(() => userEvent.type(field, "{Enter}"));
  expect(view.events.at(-1)).toEqual({ seq: 4, node: 1, name: "onSubmit", value: "ABC" });
  await view.draw(4, input(""));
  await expect.element(field).toHaveValue("");
});
