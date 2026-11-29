import { act } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { createMaitaiStore, disposeMaitaiStore, MaitaiProvider } from "./maitai";
import { readRendererThemeColor } from "@/test/renderer-theme";
import { ACCENT_COLOR_STORAGE_KEY, THEME_STORAGE_KEY } from "./theme-preferences";
import { initializeApplicationAppearance } from "../bootstrap/application-appearance";
import { ThemeProvider, useAppearanceAccent, useTheme } from "./use-theme";
import "@/globals.css";

const stores: ReturnType<typeof createMaitaiStore>[] = [];

function Controls({ customColor }: { customColor: string }) {
  const { accent, resolved, setAccent, setTheme } = useTheme();
  const { setAccent: setDarkAccent } = useAppearanceAccent("dark");
  return (
    <>
      <output aria-label="Appearance">{resolved}</output>
      <output aria-label="Accent">{accent.kind === "preset" ? accent.name : accent.color}</output>
      <button onClick={() => setAccent({ kind: "preset", name: "green" })}>Green</button>
      <button onClick={() => setAccent({ kind: "preset", name: "default" })}>Default</button>
      <button onClick={() => setAccent({ kind: "preset", name: "black" })}>Black</button>
      <button onClick={() => setAccent({ kind: "custom", color: customColor })}>Custom</button>
      <button onClick={() => setTheme("dark")}>Dark</button>
      <button onClick={() => setTheme("light")}>Light</button>
      <button onClick={() => setDarkAccent({ kind: "preset", name: "green" })}>Dark green</button>
    </>
  );
}

function mountTheme(customColor = "#112233") {
  const store = createMaitaiStore();
  stores.push(store);
  return render(
    <MaitaiProvider store={store}>
      <ThemeProvider>
        <Controls customColor={customColor} />
      </ThemeProvider>
    </MaitaiProvider>,
  );
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await Promise.resolve();
  });
}

function mountDarkAccentProbe(): HTMLElement {
  const scope = document.body.appendChild(document.createElement("div"));
  scope.dataset.theme = "dark";
  const probe = scope.appendChild(document.createElement("span"));
  probe.style.color = "var(--codex-base-accent)";
  return probe;
}

afterEach(() => {
  cleanup();
  for (const store of stores.splice(0)) disposeMaitaiStore(store);
  vi.restoreAllMocks();
  localStorage.clear();
  document.head.querySelector("style[data-codex-app-themes]")?.remove();
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("class");
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-codex-window-type");
  document.body.removeAttribute("style");
});

describe("appearance preference application", () => {
  test("restores and reapplies Default as Blue while preserving the authored Default choice", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    initializeApplicationAppearance();
    expect(readRendererThemeColor("--color-background-composer-primary")).toBe("rgb(44, 103, 197)");
    mountTheme();
    expect(screen.getByLabelText("Accent").textContent).toBe("default");
    await click("Black");
    expect(readRendererThemeColor("--color-background-composer-primary")).toBe("rgb(0, 0, 0)");
    await click("Default");
    expect(screen.getByLabelText("Accent").textContent).toBe("default");
    expect(JSON.parse(localStorage.getItem(ACCENT_COLOR_STORAGE_KEY)!).light).toEqual({
      kind: "preset",
      name: "default",
    });
    expect(readRendererThemeColor("--color-background-composer-primary")).toBe("rgb(44, 103, 197)");
    expect(readRendererThemeColor("--color-background-user-message")).toBe("rgb(232, 243, 254)");
  });

  test("restores both saved accents before React mounts", () => {
    localStorage.setItem(
      ACCENT_COLOR_STORAGE_KEY,
      JSON.stringify({
        light: { kind: "preset", name: "green" },
        dark: { kind: "preset", name: "pink" },
      }),
    );
    initializeApplicationAppearance();
    expect(readRendererThemeColor("--color-background-composer-primary")).toBe("rgb(83, 181, 89)");
    const probe = mountDarkAccentProbe();
    expect(getComputedStyle(probe).color).toBe("rgb(240, 119, 175)");
    expect(document.documentElement.style.getPropertyValue("--codex-base-accent")).toBe("");
    expect(document.body.style.getPropertyValue("--cursor-interaction")).toBe("pointer");
  });

  test("retains independent colors and restores after remount", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    const view = mountTheme();
    await click("Green");
    await click("Custom");
    expect(screen.getByLabelText("Accent").textContent).toBe("#112233");
    await click("Dark");
    await waitFor(() => expect(screen.getByLabelText("Accent").textContent).toBe("default"));
    view.unmount();
    mountTheme();
    expect(screen.getByLabelText("Appearance").textContent).toBe("dark");
    expect(screen.getByLabelText("Accent").textContent).toBe("default");
    await click("Light");
    await waitFor(() => expect(screen.getByLabelText("Accent").textContent).toBe("#112233"));
  });

  test("updates the active appearance and accent when another window writes its preferences", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    mountTheme();
    await act(async () => {
      localStorage.setItem(THEME_STORAGE_KEY, "dark");
      localStorage.setItem(
        ACCENT_COLOR_STORAGE_KEY,
        JSON.stringify({ preset: "orange", light: null, dark: null }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", { key: ACCENT_COLOR_STORAGE_KEY, storageArea: localStorage }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", { key: THEME_STORAGE_KEY, storageArea: localStorage }),
      );
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByLabelText("Accent").textContent).toBe("orange"));
    expect(screen.getByLabelText("Appearance").textContent).toBe("dark");
    expect(readRendererThemeColor("--color-background-composer-primary")).toBe("rgb(210, 94, 40)");
  });

  test("preserves another window's custom color when its storage event has not arrived", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    const light = mountTheme("#112233");
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    const dark = mountTheme("#445566");

    await act(async () => {
      fireEvent.click(within(light.container).getByRole("button", { name: "Custom" }));
      await Promise.resolve();
    });
    expect(within(dark.container).getByLabelText("Accent").textContent).toBe("default");
    await act(async () => {
      fireEvent.click(within(dark.container).getByRole("button", { name: "Custom" }));
      await Promise.resolve();
    });
    expect(JSON.parse(localStorage.getItem(ACCENT_COLOR_STORAGE_KEY)!)).toEqual({
      light: { kind: "custom", color: "#112233" },
      dark: { kind: "custom", color: "#445566" },
    });
  });

  test("system appearance changes select the matching custom accent without changing preferences", async () => {
    const events = new window.EventTarget();
    let systemDark = false;
    const media = {
      get matches() {
        return systemDark;
      },
      media: "(prefers-color-scheme: dark)",
      onchange: null,
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: events.dispatchEvent.bind(events),
    } satisfies MediaQueryList;
    vi.spyOn(window, "matchMedia").mockReturnValue(media);
    const preferences = JSON.stringify({ preset: "green", light: "#112233", dark: "#445566" });
    localStorage.setItem(ACCENT_COLOR_STORAGE_KEY, preferences);
    mountTheme();
    expect(screen.getByLabelText("Accent").textContent).toBe("#112233");

    await act(async () => {
      systemDark = true;
      events.dispatchEvent(new Event("change"));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByLabelText("Accent").textContent).toBe("#445566"));
    expect(readRendererThemeColor("--codex-base-accent")).toBe("rgb(68, 85, 102)");
    expect(localStorage.getItem(ACCENT_COLOR_STORAGE_KEY)).toBe(preferences);
  });

  test("editing an inactive preset updates its nested palette without changing the active theme", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    mountTheme();
    const activeColor = readRendererThemeColor("--codex-base-accent");
    const probe = mountDarkAccentProbe();
    expect(getComputedStyle(probe).color).toBe("rgb(58, 131, 247)");
    await click("Dark green");
    expect(screen.getByLabelText("Appearance").textContent).toBe("light");
    expect(screen.getByLabelText("Accent").textContent).toBe("default");
    expect(readRendererThemeColor("--codex-base-accent")).toBe(activeColor);
    expect(getComputedStyle(probe).color).toBe("rgb(83, 181, 89)");
    await click("Dark");
    await waitFor(() => expect(screen.getByLabelText("Accent").textContent).toBe("green"));
  });
});
