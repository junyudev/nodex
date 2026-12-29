import { act, waitFor } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";
import { renderWithAppMaitai } from "../../test/app-maitai";
import { useSidebarScrollChrome } from "./use-sidebar-scroll-chrome";

function Sidebar({
  destination = "home",
  rows,
  current = null,
}: {
  destination?: WorkbenchPrimaryDestination;
  rows: number;
  current?: number | null;
}) {
  const { scrollAreaRef, onScroll, scrolledContentUnderHeader } = useSidebarScrollChrome(
    destination,
    current === null ? null : String(current),
  );
  return (
    <div
      ref={scrollAreaRef}
      data-testid={destination}
      data-scrolled={scrolledContentUnderHeader}
      onScroll={onScroll}
      style={{ height: 100, overflowY: "auto", scrollPadding: "10px 0 20px" }}
    >
      {rows > 0 ? (
        <div>
          {Array.from({ length: rows }, (_, row) => (
            <div
              key={row}
              aria-current={row === current ? "page" : undefined}
              style={{ height: 30 }}
            />
          ))}
        </div>
      ) : null}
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

test("a newly current row comes into view by the smallest move, then the reader's position wins", async () => {
  const view = renderWithAppMaitai(<Sidebar key="pinned" rows={40} current={0} />);
  const sidebar = view.getByTestId("home");
  view.rerender(<Sidebar key="pinned" rows={40} current={20} />);
  // Row 20 ends at 630, and the bottom padding keeps it 20 above the edge.
  expect(sidebar.scrollTop).toBe(550);
  view.rerender(<Sidebar key="pinned" rows={40} current={19} />);
  expect(sidebar.scrollTop).toBe(550);
  view.rerender(<Sidebar key="pinned" rows={40} current={10} />);
  expect(sidebar.scrollTop).toBe(290);

  sidebar.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
  await scrollTo(sidebar, 900);
  view.rerender(<></>);
  view.rerender(<Sidebar key="same" rows={40} current={10} />);
  expect(view.getByTestId("home").scrollTop).toBe(900);

  // Another chat opened while the sidebar was hidden.
  view.rerender(<></>);
  view.rerender(<Sidebar key="changed" rows={40} current={2} />);
  expect(view.getByTestId("home").scrollTop).toBe(50);
});

test("a current row still loading comes into view when it mounts", async () => {
  const view = renderWithAppMaitai(<Sidebar rows={2} current={30} />);
  await settle();
  expect(view.getByTestId("home").scrollTop).toBe(0);
  view.rerender(<Sidebar rows={40} current={30} />);
  await waitFor(() => expect(view.getByTestId("home").scrollTop).toBe(850));
});

test("a press in the list never moves the rows under the pointer, and the next key may", async () => {
  const view = renderWithAppMaitai(<Sidebar rows={40} current={0} />);
  const sidebar = view.getByTestId("home");
  sidebar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  view.rerender(<Sidebar rows={40} current={3} />);
  await settle();
  expect(sidebar.scrollTop).toBe(0);

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  view.rerender(<Sidebar rows={40} current={4} />);
  expect(sidebar.scrollTop).toBe(70);
});
