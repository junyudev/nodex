import { act, render, within } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";
import { AppUpdateStatusProvider } from "../../app-providers";
import type { AppUpdateStatus } from "@/lib/types";
import { WorkbenchRailUpdateButton } from "./workbench-rail-update-button";
import { deferred } from "./agent-instance-settings.test-fixtures";
import { WorkbenchAppRail } from "./workbench-app-rail";

test("rail entries remain keyboard reachable and reflect the selected destination", async () => {
  const onHome = vi.fn();
  const onSpace = vi.fn();
  const onCalendar = vi.fn();
  const onAutomations = vi.fn();
  const onInsights = vi.fn();
  const onCustomize = vi.fn();

  function RailHarness() {
    const [destination, setDestination] = useState<WorkbenchPrimaryDestination>("home");
    return (
      <WorkbenchAppRail
        destination={destination}
        onInsights={() => {
          onInsights();
          setDestination("insights");
        }}
        onHome={() => {
          onHome();
          setDestination("home");
        }}
        onSpace={() => {
          onSpace();
          setDestination("space");
        }}
        onCalendar={() => {
          onCalendar();
          setDestination("calendar");
        }}
        onAutomations={() => {
          onAutomations();
          setDestination("automations");
        }}
        onCustomize={() => {
          onCustomize();
          setDestination("customize");
        }}
      />
    );
  }

  const view = render(<RailHarness />);
  const home = view.getByRole("button", { name: "Home" });
  const space = view.getByRole("button", { name: "Space" });
  const calendar = view.getByRole("button", { name: "Calendar" });
  const automations = view.getByRole("button", { name: "Automations" });
  const insights = view.getByRole("button", { name: "Insights" });
  const plugins = view.getByRole("button", { name: "Customize" });
  const current = () =>
    [home, space, calendar, automations, insights, plugins]
      .filter((button) => button.getAttribute("aria-current") === "page")
      .map((button) => button.getAttribute("aria-label"));
  expect(current()).toEqual(["Home"]);

  await act(async () => {
    await userEvent.tab();
  });
  expect(document.activeElement).toBe(home);

  await act(async () => {
    await userEvent.tab();
    await userEvent.keyboard(" ");
  });
  expect(document.activeElement).toBe(space);
  expect(onSpace).toHaveBeenCalledOnce();
  expect(onHome).not.toHaveBeenCalled();
  expect(current()).toEqual(["Space"]);

  await act(async () => {
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
  });
  expect(document.activeElement).toBe(calendar);
  expect(onCalendar).toHaveBeenCalledOnce();
  expect(current()).toEqual(["Calendar"]);

  await act(async () => {
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
  });
  expect(document.activeElement).toBe(automations);
  expect(onAutomations).toHaveBeenCalledOnce();
  expect(current()).toEqual(["Automations"]);

  // Places come first; Insights reads across them below the hairline.
  expect(plugins.querySelector("path")?.getAttribute("stroke")).toBe("currentColor");
  await act(async () => {
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
  });
  expect(document.activeElement).toBe(plugins);
  expect(onCustomize).toHaveBeenCalledOnce();
  expect(current()).toEqual(["Customize"]);
  expect(plugins.querySelector("path")?.getAttribute("fill")).toBe("currentColor");
  expect(plugins.querySelector("path")?.getAttribute("stroke")).toBeNull();

  expect(insights.querySelector("rect")?.getAttribute("stroke")).toBe("currentColor");
  await act(async () => {
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
  });
  expect(document.activeElement).toBe(insights);
  expect(onInsights).toHaveBeenCalledOnce();
  expect(current()).toEqual(["Insights"]);
  expect(plugins.querySelector("path")?.getAttribute("stroke")).toBe("currentColor");
  expect(insights.querySelector("path")?.getAttribute("fill")).toBe("currentColor");
  expect(insights.querySelector("[stroke]")).toBeNull();

  await act(async () => {
    await userEvent.tab({ shift: true });
    await userEvent.tab({ shift: true });
    await userEvent.tab({ shift: true });
    await userEvent.tab({ shift: true });
    await userEvent.tab({ shift: true });
    await userEvent.keyboard("{Enter}");
  });
  expect(document.activeElement).toBe(home);
  expect(onHome).toHaveBeenCalledOnce();
  expect(current()).toEqual(["Home"]);
});

test("a hovered download becomes actionable in place, including from the keyboard", async () => {
  const update: AppUpdateStatus = {
    status: "downloading",
    progressPercent: 42,
    currentVersion: "1.0",
    availableVersion: "1.1",
    releaseName: null,
    releaseNotes: null,
    releaseDate: null,
    transferredBytes: null,
    totalBytes: null,
    checkedAt: null,
    message: null,
    channel: "stable",
    supported: true,
    channelChangeAllowed: false,
  };
  const events = new EventTarget();
  const accepted = deferred<boolean>();
  const install = vi.fn(() => accepted.promise);
  vi.stubGlobal("api", {
    on: (channel: string, receive: (status: AppUpdateStatus) => void) => {
      const listener = (event: Event) => receive((event as CustomEvent<AppUpdateStatus>).detail);
      events.addEventListener(channel, listener);
      return () => events.removeEventListener(channel, listener);
    },
    invoke: (channel: string) =>
      channel === "app:update:install" ? install() : Promise.resolve(update),
  });
  try {
    const view = render(
      <AppUpdateStatusProvider>
        <button type="button">Before update</button>
        <WorkbenchRailUpdateButton />
        <button type="button">After update</button>
      </AppUpdateStatusProvider>,
    );
    const trigger = await view.findByRole("button", { name: /Downloading update/ });
    await act(async () => {
      await userEvent.hover(trigger);
    });
    const tip = await view.findByRole("tooltip");
    expect(within(tip).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");

    // No pointer movement when the download finishes.
    await act(async () => {
      events.dispatchEvent(
        new CustomEvent("app:update-status", { detail: { ...update, status: "downloaded" } }),
      );
      await Promise.resolve();
    });
    expect(view.getByRole("tooltip")).toBe(tip);
    expect(within(tip).getByText("Downloaded · Click to restart and update")).toBeTruthy();
    await act(async () => {
      await userEvent.click(view.getByRole("button", { name: "Before update" }));
      await userEvent.tab();
    });
    expect(document.activeElement).toBe(trigger);
    await view.findByRole("tooltip");
    await act(async () => {
      await userEvent.tab();
    });
    expect(document.activeElement).toBe(view.getByRole("button", { name: "After update" }));
    await act(async () => {
      await userEvent.tab({ shift: true });
      await userEvent.keyboard("{Enter}{Enter}");
    });
    expect(install).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(view.getByRole("button", { name: "Installing update…" }));
    await act(async () => {
      accepted.resolve(true);
      await accepted.promise;
    });
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
  } finally {
    vi.unstubAllGlobals();
  }
});
