import { act, render, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { SideChatStageActions } from "@/features/local-conversation/view/side-chat-stage-actions";
import { createCommandKeymapState } from "../../../shared/command-keybindings";
import { AppShellTabs } from "./app-shell-tabs";
import "../../globals.css";

vi.mock("@/lib/use-reduced-motion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/use-reduced-motion")>()),
  useResolvedReducedMotion: () => true,
}));
vi.mock("@/lib/use-command-keymap-state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/use-command-keymap-state")>()),
  useResolvedCommandKeymapState: () => createCommandKeymapState({}, "macOS"),
}));

test("closes a newly shown tab without moving its close target during the press", async () => {
  await page.viewport(800, 600);
  const close = vi.fn();
  const view = render(
    <div style={{ width: 600, height: 300 }}>
      <AppShellTabs
        tabs={[
          { id: "older", title: "Older", closable: true, renderPanel: () => null },
          { id: "opening", title: "Side chat", closable: true, renderPanel: () => null },
        ]}
        activeTabId="opening"
        onSelect={() => {}}
        onCloseTab={close}
      />
    </div>,
  );
  const button = view.getByRole("button", { name: "Close Side chat tab" });
  const tab = button.closest<HTMLElement>("[data-app-shell-tab-controller]");
  if (!tab) throw new Error("Expected a tab controller");
  await waitFor(() => expect(tab.offsetWidth).toBe(240));
  // Opening and exiting tabs can have unequal widths. Hold a deterministic opening frame.
  await act(async () => {
    tab.style.maxWidth = "90px";
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await userEvent.click(button, { delay: 50 });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(close).toHaveBeenCalledExactlyOnceWith("opening");
});

test("a side chat's More menu offers its tab's actions on the tab's group", async () => {
  await page.viewport(800, 600);
  const close = vi.fn();
  const view = render(
    <div style={{ width: 600, height: 300 }}>
      <AppShellTabs
        tabs={[
          { id: "older", title: "Older", closable: true, renderPanel: () => null },
          {
            id: "side",
            title: "Side chat",
            closable: true,
            renderPanel: () => <SideChatStageActions summary={null} />,
          },
          { id: "newer", title: "Newer", closable: true, renderPanel: () => null },
        ]}
        activeTabId="side"
        onSelect={() => {}}
        onCloseTab={close}
      />
    </div>,
  );
  const more = view.getByRole("button", { name: "Chat actions" });
  // The strip measures itself after mounting.
  await waitFor(() => expect(more.offsetWidth).toBeGreaterThan(0));
  await act(async () => {
    await userEvent.click(more);
  });
  const closeOthers = await view.findByRole("menuitem", { name: "Close other tabs" });
  expect(view.getByRole("menuitem", { name: "Close tabs to the right" })).toBeTruthy();
  await act(async () => {
    await userEvent.click(closeOthers);
  });
  expect(close.mock.calls).toEqual([["newer"], ["older"]]);
});

test("a tab's mark acts on its content, until the tab is too narrow to press anywhere else", async () => {
  await page.viewport(800, 600);
  const select = vi.fn();
  const mute = vi.fn();
  const station = "A station with a name longer than its tab";
  // The titlebar holding the strip turns pointer events back on for every button in it.
  const strip = (width: number) => (
    <div className="[&_button]:pointer-events-auto" style={{ width, height: 300 }}>
      <AppShellTabs
        tabs={["Shown", station, "Notes", "Docs"].map((title) => ({
          id: title,
          title,
          closable: true,
          status: {
            label: "Playing audio",
            icon: null,
            action: { label: `Mute ${title}`, onSelect: () => mute(title) },
          },
          renderPanel: () => null,
        }))}
        activeTabId="Shown"
        onSelect={select}
        onCloseTab={() => {}}
      />
    </div>
  );
  const view = render(strip(780));
  const radio = view.getByRole("tab", { name: `${station}, Playing audio` });
  const radioMark = view.getByRole("button", { name: `Mute ${station}` });
  await waitFor(() => expect(radio.offsetWidth).toBeGreaterThan(140));
  await act(async () => {
    await userEvent.click(radioMark);
  });
  expect(mute).toHaveBeenCalledExactlyOnceWith(station);
  expect(select).not.toHaveBeenCalled();
  // The pointer is on the tab, and the title still ends before the mark.
  expect(within(radio).getByText(station).getBoundingClientRect().right).toBeLessThanOrEqual(
    radioMark.getBoundingClientRect().left,
  );

  view.rerender(strip(380));
  await waitFor(() => expect(radio.offsetWidth).toBeLessThan(100));
  await act(async () => {
    await userEvent.click(radio);
  });
  expect(select).toHaveBeenCalledExactlyOnceWith(station);
  await act(async () => {
    await userEvent.click(view.getByRole("button", { name: "Mute Shown" }));
  });
  expect(mute.mock.calls).toEqual([[station], ["Shown"]]);
});

test("the strip fades only the end that has clipped tabs", async () => {
  await page.viewport(800, 600);
  const strip = (width: number, count: number, markEnd = false) => (
    <div style={{ width, height: 300, marginLeft: 0.3 }}>
      <AppShellTabs
        tabs={Array.from({ length: count }, (_, index) => ({
          id: `tab-${index}`,
          title: `Tab ${index}`,
          closable: true,
          renderPanel: () => null,
        }))}
        activeTabId="tab-0"
        onSelect={() => {}}
        onCloseTab={() => {}}
        afterTabsInline={<span style={{ width: 28.4 }} />}
        panelTabDnd={{
          sessionId: "session",
          leafId: "leaf",
          activeDragId: null,
          previewIntent: markEnd
            ? { kind: "tab-row", leafId: "leaf", targetIndex: count, markerLeft: width }
            : null,
        }}
      />
    </div>
  );
  const view = render(strip(700, 1));
  const row = view.getByRole("tablist").parentElement;
  if (!row) throw new Error("Expected the tabs to sit in their scrolling row");
  const fades = async () => {
    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    return ["--left-fade", "--right-fade"].map((name) =>
      Number.parseFloat(getComputedStyle(row).getPropertyValue(name)),
    );
  };

  // One tab at its widest leaves room; the others fill the row exactly.
  for (const [width, count] of [
    [700, 1],
    [230, 1],
    [500.4, 3],
    [611.7, 4],
  ] as const) {
    view.rerender(strip(width, count));
    expect([width, count, ...(await fades())]).toEqual([width, count, 0, 0]);
    view.rerender(strip(width, count, true));
    expect(["marked end", width, count, ...(await fades())]).toEqual([
      "marked end",
      width,
      count,
      0,
      0,
    ]);
  }

  // Closing a tab holds the width each tab had, which must still fit.
  await act(async () => {
    await userEvent.hover(view.getByRole("tab", { name: "Tab 3" }));
    await userEvent.click(view.getByRole("button", { name: "Close Tab 3 tab" }));
  });
  expect(row.dataset.appShellTabCloseMode).toBe("true");
  expect(await fades()).toEqual([0, 0]);

  view.rerender(strip(300, 4));
  await act(async () => {
    await userEvent.unhover(row);
  });
  expect(await fades()).toEqual([0, 40]);
  row.scrollLeft = 20;
  expect(await fades()).toEqual([40, 40]);
  row.scrollLeft = row.scrollWidth;
  expect(await fades()).toEqual([40, 0]);
});
