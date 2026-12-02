import "../../globals.css";
import { installRendererThemeFixture, readRendererThemeColor } from "@/test/renderer-theme";
import { act, render, within } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import type { WorkbenchPrimaryDestination } from "../../../shared/workbench-layout";
import { WorkbenchAppRail, type WorkbenchAppRailProps } from "./workbench-app-rail";
import type { WorkbenchModRailNavigation } from "@/lib/workbench-mod-rail";
import { AppUpdateStatusProvider } from "../../app-providers";
import type { AppUpdateStatus } from "@/lib/types";
import { WorkbenchRailUpdateButton } from "./workbench-rail-update-button";
import { deferred } from "./agent-instance-settings.test-fixtures";

installRendererThemeFixture();

const notesView = {
  id: "notes",
  label: "Field Notes",
  binding: {
    kind: "global",
    pluginId: "notes@local",
    projectId: "field",
    entryId: "notes",
    presentation: {
      pluginName: "Field Notes",
      entryTitle: "Field Notes",
      glyphUrl:
        "data:image/svg+xml,%3Csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20viewBox=%270%200%2016%2016%27%3E%3Ccircle%20cx=%278%27%20cy=%278%27%20r=%276%27/%3E%3C/svg%3E",
    },
  },
} as const satisfies WorkbenchModRailNavigation["entries"][number];

test("rail entries remain keyboard reachable and reflect the selected destination", async () => {
  const onHome = vi.fn();
  const onSpace = vi.fn();
  const onAutomations = vi.fn();
  const onMod = vi.fn();
  const onCustomize = vi.fn();

  function RailHarness() {
    const [destination, setDestination] = useState<WorkbenchPrimaryDestination>("home");
    const [activePlugin, setActivePlugin] = useState<WorkbenchAppRailProps["activePlugin"]>();
    return (
      <WorkbenchAppRail
        destination={destination}
        activePlugin={activePlugin}
        modRail={{
          entries: [notesView],
          open: (binding, label) => {
            onMod(binding, label);
            setActivePlugin(binding);
          },
        }}
        onHome={() => {
          onHome();
          setActivePlugin(undefined);
          setDestination("home");
        }}
        onSpace={() => {
          onSpace();
          setDestination("space");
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
  const automations = view.getByRole("button", { name: "Automations" });
  const notes = view.getByRole("button", { name: "Field Notes" });
  const plugins = view.getByRole("button", { name: "Customize" });
  const current = () =>
    [home, space, automations, plugins, notes]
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
  expect(document.activeElement).toBe(automations);
  expect(onAutomations).toHaveBeenCalledOnce();
  expect(current()).toEqual(["Automations"]);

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

  const [divider] = view.getAllByRole("separator", { hidden: true });
  expect(divider?.compareDocumentPosition(notes)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  const glyph = notes.querySelector("span");
  if (!glyph) throw new Error("Missing the Mod rail glyph");
  expect(getComputedStyle(glyph).maskImage).toContain(notesView.binding.presentation.glyphUrl);
  expect(getComputedStyle(glyph).backgroundColor).toBe(getComputedStyle(notes).color);
  await act(async () => {
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
  });
  expect(document.activeElement).toBe(notes);
  expect(onMod).toHaveBeenCalledWith(notesView.binding, notesView.label);
  expect(current()).toEqual(["Field Notes"]);
  expect(plugins.querySelector("path")?.getAttribute("stroke")).toBe("currentColor");
  const restingColor = getComputedStyle(glyph).backgroundColor;
  expect(restingColor).toBe(getComputedStyle(notes).color);
  await act(async () => userEvent.hover(notes));
  const hoverColor = readRendererThemeColor("--color-text-secondary-ghost-hover");
  expect(restingColor).not.toBe(hoverColor);
  await expect.poll(() => getComputedStyle(glyph).backgroundColor).toBe(hoverColor);
  await act(async () => userEvent.unhover(notes));

  await act(async () => {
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
