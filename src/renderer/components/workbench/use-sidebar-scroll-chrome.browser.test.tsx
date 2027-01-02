import { act, fireEvent, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { expect, test } from "vite-plus/test";
import { appScope, useScopeHandle } from "@/lib/maitai";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";
import { renderWithAppMaitai } from "../../test/app-maitai";
import { requestSidebarReveal, useSidebarScrollChrome } from "./use-sidebar-scroll-chrome";

/** Reports from inside the scroll area, as the lists do: its effects run before the sidebar's. */
function RowPlace({
  current,
  row,
  onPlace,
}: {
  current: number | null;
  row: number | null;
  onPlace: (current: string | null, list: string | null) => void;
}) {
  useLayoutEffect(
    () => onPlace(String(current), row === null ? null : `list:${row}`),
    [current, onPlace, row],
  );
  return null;
}

function Sidebar({
  destination = "home",
  rows,
  current = null,
  row: at = current,
  leaving = false,
}: {
  destination?: WorkbenchPrimaryDestination;
  rows: number;
  current?: number | null;
  /** Where the current item's row sits, for one that moves to another list. */
  row?: number | null;
  /** Whether the list the row came from is still folding away, its old row in it. */
  leaving?: boolean;
}) {
  const { scrollAreaRef, onScroll, scrolledContentUnderHeader, followCurrent } =
    useSidebarScrollChrome(destination, current === null ? null : String(current));
  return (
    <div
      ref={scrollAreaRef}
      data-testid={destination}
      data-scrolled={scrolledContentUnderHeader}
      onScroll={onScroll}
      style={{ height: 100, overflowY: "auto", scrollPadding: "10px 0 20px" }}
    >
      <RowPlace current={current} row={at} onPlace={followCurrent} />
      {rows > 0 ? (
        <div>
          {Array.from({ length: rows }, (_, row) => (
            <div key={row} aria-current={row === at ? "page" : undefined} style={{ height: 30 }} />
          ))}
          {leaving ? (
            <div inert>
              <div aria-current="page" style={{ height: 30 }} />
            </div>
          ) : null}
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

test("a newly current row comes into view, among its neighbours when it was far away, then the reader's position wins", async () => {
  const view = renderWithAppMaitai(<Sidebar key="pinned" rows={40} current={0} />);
  const sidebar = view.getByTestId("home");
  view.rerender(<Sidebar key="pinned" rows={40} current={20} />);
  // Row 20 runs from 600 to 630, in the middle of what the paddings leave.
  expect(sidebar.scrollTop).toBe(570);
  // Its neighbours take the smallest move, or none.
  view.rerender(<Sidebar key="pinned" rows={40} current={21} />);
  expect(sidebar.scrollTop).toBe(580);
  view.rerender(<Sidebar key="pinned" rows={40} current={20} />);
  expect(sidebar.scrollTop).toBe(580);
  view.rerender(<Sidebar key="pinned" rows={40} current={18} />);
  expect(sidebar.scrollTop).toBe(530);
  view.rerender(<Sidebar key="pinned" rows={40} current={10} />);
  expect(sidebar.scrollTop).toBe(270);

  sidebar.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
  await scrollTo(sidebar, 900);
  view.rerender(<></>);
  view.rerender(<Sidebar key="same" rows={40} current={10} />);
  expect(view.getByTestId("home").scrollTop).toBe(900);

  // Another chat opened while the sidebar was hidden.
  view.rerender(<></>);
  view.rerender(<Sidebar key="changed" rows={40} current={2} />);
  expect(view.getByTestId("home").scrollTop).toBe(30);
});

test("a current row still loading comes into view when it mounts", async () => {
  const view = renderWithAppMaitai(<Sidebar rows={2} current={30} />);
  await settle();
  expect(view.getByTestId("home").scrollTop).toBe(0);
  view.rerender(<Sidebar rows={40} current={30} />);
  await waitFor(() => expect(view.getByTestId("home").scrollTop).toBe(870));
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

test("a row still in view is followed to its new list, and one the reader left is not", async () => {
  const view = renderWithAppMaitai(<Sidebar rows={40} current={30} />);
  const sidebar = view.getByTestId("home");
  expect(sidebar.scrollTop).toBe(870);
  await settle();
  // The reader's own scroll ends the first reveal and leaves the row in view.
  sidebar.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -40 }));
  await scrollTo(sidebar, 840);
  // A settled chat reopens and its row moves to the top, out of a list that folds away.
  view.rerender(<Sidebar rows={40} current={30} row={2} leaving />);
  expect(sidebar.scrollTop).toBe(30);
  await settle();

  sidebar.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
  await scrollTo(sidebar, 600);
  view.rerender(<Sidebar rows={40} current={30} row={5} />);
  await settle();
  expect(sidebar.scrollTop).toBe(600);
});

test("asking for the current row brings it back, also in a sidebar that was hidden", async () => {
  function ShowInSidebar() {
    const app = useScopeHandle(appScope);
    return <button onClick={() => requestSidebarReveal(app, "home", { mark: true })}>Show</button>;
  }
  const sidebar = (key: string | null) => (
    <>
      <ShowInSidebar />
      {key === null ? null : <Sidebar key={key} rows={40} current={10} />}
    </>
  );
  const view = renderWithAppMaitai(sidebar("pinned"));
  const show = () => fireEvent.click(view.getByRole("button", { name: "Show" }));
  await settle();
  await scrollTo(view.getByTestId("home"), 900);
  show();
  expect(view.getByTestId("home").scrollTop).toBe(270);
  // The row says where it is even when the list has no need to move.
  const row = view.getByTestId("home").querySelector('[aria-current="page"]');
  expect(row?.getAnimations()).toHaveLength(1);

  await settle();
  await scrollTo(view.getByTestId("home"), 900);
  view.rerender(sidebar(null));
  show();
  view.rerender(sidebar("opened"));
  expect(view.getByTestId("home").scrollTop).toBe(270);
  // Answered once: hiding and showing the sidebar again keeps the reader's place.
  await settle();
  await scrollTo(view.getByTestId("home"), 900);
  view.rerender(sidebar(null));
  view.rerender(sidebar("again"));
  await settle();
  expect(view.getByTestId("home").scrollTop).toBe(900);
});
