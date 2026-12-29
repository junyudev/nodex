import { act, waitFor } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";
import { renderWithAppMaitai } from "../../test/app-maitai";
import { useSidebarScrollChrome } from "./use-sidebar-scroll-chrome";

function Sidebar({
  destination = "home",
  rows,
}: {
  destination?: WorkbenchPrimaryDestination;
  rows: number;
}) {
  const { scrollAreaRef, onScroll, scrolledContentUnderHeader } =
    useSidebarScrollChrome(destination);
  return (
    <div
      ref={scrollAreaRef}
      data-testid={destination}
      data-scrolled={scrolledContentUnderHeader}
      onScroll={onScroll}
      style={{ height: 100, overflowY: "auto" }}
    >
      {rows > 0 ? <div style={{ height: rows * 30 }} /> : null}
    </div>
  );
}

const settle = () =>
  act(async () => {
    for (let frame = 0; frame < 3; frame += 1)
      await new Promise((resolve) => requestAnimationFrame(resolve));
  });

async function scrollTo(element: HTMLElement, top: number) {
  element.scrollTop = top;
  await settle();
}

test("a sidebar returns to its own position each time it shows, whichever placement shows it", async () => {
  const view = renderWithAppMaitai(<Sidebar key="pinned" rows={40} />);
  await scrollTo(view.getByTestId("home"), 420);

  view.rerender(<></>);
  view.rerender(<Sidebar key="peek" rows={40} />);
  // The first paint is already in place, edge fades included.
  expect(view.getByTestId("home").scrollTop).toBe(420);
  expect(view.getByTestId("home").dataset.scrolled).toBe("true");

  view.rerender(<Sidebar key="space" destination="space" rows={40} />);
  expect(view.getByTestId("space").scrollTop).toBe(0);
  await scrollTo(view.getByTestId("space"), 90);

  view.rerender(<Sidebar key="pinned-again" rows={40} />);
  await settle();
  expect(view.getByTestId("home").scrollTop).toBe(420);
});

test("a returning sidebar follows rows that are still loading down to its position", async () => {
  const view = renderWithAppMaitai(<Sidebar key="first" rows={40} />);
  await scrollTo(view.getByTestId("home"), 600);

  view.rerender(<Sidebar key="second" rows={0} />);
  await settle();
  view.rerender(<Sidebar key="second" rows={10} />);
  await waitFor(() => expect(view.getByTestId("home").scrollTop).toBe(200));
  view.rerender(<Sidebar key="second" rows={40} />);
  await waitFor(() => expect(view.getByTestId("home").scrollTop).toBe(600));
});

test("rows that arrive after the reader takes over never move the sidebar", async () => {
  const view = renderWithAppMaitai(<Sidebar key="first" rows={40} />);
  await scrollTo(view.getByTestId("home"), 600);

  view.rerender(<Sidebar key="second" rows={10} />);
  const sidebar = view.getByTestId("home");
  await settle();
  sidebar.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -40 }));
  await scrollTo(sidebar, 160);
  view.rerender(<Sidebar key="second" rows={40} />);
  await settle();
  expect(sidebar.scrollTop).toBe(160);

  view.rerender(<Sidebar key="third" rows={40} />);
  expect(view.getByTestId("home").scrollTop).toBe(160);
});
