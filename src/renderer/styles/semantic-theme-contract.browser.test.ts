import { describe, expect, test } from "vite-plus/test";
import { parseComputedColor } from "@/test/color-contrast";
import { cdp } from "vite-plus/test/browser";
import {
  applyRendererThemeForTest,
  installRendererThemeFixture,
  readRendererThemeColor,
} from "@/test/renderer-theme";
import { workbenchMainSurfaceClassName } from "@/components/workbench/workbench-route-host";
import { darkAppearanceScope } from "@/lib/appearance-scope";
import { getCodexThemeVariantStyle, resolveEffectiveCodexAccent } from "@/lib/codex-theme-variant";

import "@/globals.css";

installRendererThemeFixture();

interface ChromiumMediaEmulationSession {
  send(
    method: "Emulation.setEmulatedMedia",
    params: {
      features: Array<{
        name: "prefers-reduced-motion";
        value: "no-preference" | "reduce";
      }>;
    },
  ): Promise<unknown>;
}

const mountRole = (className: string): HTMLDivElement => {
  const element = document.createElement("div");
  element.className = className;
  document.body.append(element);
  return element;
};

const setWindowTheme = (windowType: "browser" | "electron", scheme: "light" | "dark") => {
  applyRendererThemeForTest(scheme, { windowType });
};

describe("semantic theme contract in the renderer build", () => {
  test("resolves semantic text and status roles from their canonical variables", () => {
    document.body.style.setProperty("--color-text-danger", "rgb(201, 32, 18)");
    document.body.style.setProperty("--color-text-info", "rgb(18, 105, 201)");
    document.body.style.setProperty("--color-text-tertiary", "rgb(101, 102, 103)");
    document.body.style.setProperty("--color-text-secondary", "rgb(71, 72, 73)");

    expect(getComputedStyle(mountRole("text-danger")).color).toBe("rgb(201, 32, 18)");
    expect(getComputedStyle(mountRole("text-info")).color).toBe("rgb(18, 105, 201)");
    expect(getComputedStyle(mountRole("text-tertiary")).color).toBe("rgb(101, 102, 103)");
    expect(getComputedStyle(mountRole("text-secondary")).color).toBe("rgb(71, 72, 73)");
  });

  test("paints text roles through variants, and secondary text apart from the control surface", () => {
    document.body.style.setProperty("--color-secondary", "rgb(220, 10, 10)");
    document.body.style.setProperty("--color-text-secondary", "rgb(10, 120, 40)");
    document.body.style.setProperty("--color-text-tertiary", "rgb(101, 102, 103)");

    expect(getComputedStyle(mountRole("text-secondary")).color).toBe("rgb(10, 120, 40)");
    expect(getComputedStyle(mountRole("bg-secondary")).backgroundColor).toBe("rgb(220, 10, 10)");
    const button = mountRole("[&>svg]:text-tertiary");
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    button.append(icon);
    expect(getComputedStyle(icon).color).toBe("rgb(101, 102, 103)");
  });

  test("keeps editor interaction paint neutral with a blue semantic accent", () => {
    const editorHighlight = mountRole("bg-accent");

    expect(readRendererThemeColor("--color-accent")).toBe("rgb(58, 131, 247)");
    expect(getComputedStyle(editorHighlight).backgroundColor).toBe(
      readRendererThemeColor("--color-background-primary-ghost-hover"),
    );
  });

  test.each([
    { windowType: "electron", scheme: "light" },
    { windowType: "electron", scheme: "dark" },
    { windowType: "browser", scheme: "light" },
    { windowType: "browser", scheme: "dark" },
  ] as const)(
    "preserves the secondary text alpha through the $windowType $scheme theme cascade",
    ({ windowType, scheme }) => {
      setWindowTheme(windowType, scheme);
      const foreground = getComputedStyle(document.documentElement).getPropertyValue(
        "--app-color-text-foreground",
      );
      const secondary = mountRole("text-secondary");
      const expected = mountRole("");
      expected.style.color = `color-mix(in srgb, ${foreground} 65%, transparent)`;
      expect(getComputedStyle(secondary).color).toBe(getComputedStyle(expected).color);

      document.documentElement.style.setProperty(
        "--app-color-text-secondary",
        "rgb(20 40 60 / 0.4)",
      );
      expect(getComputedStyle(secondary).color).toBe("rgba(20, 40, 60, 0.4)");
    },
  );

  test("resolves semantic border and progress roles", () => {
    document.body.style.setProperty("--color-border", "rgb(42, 43, 44)");
    document.body.style.setProperty("--color-text", "rgb(18, 105, 201)");
    document.body.style.setProperty("--color-text-info", "rgb(18, 105, 201)");
    const border = mountRole("border border-default");
    const fill = mountRole("bg-text-info");
    const track = mountRole("bg-text/10");

    expect(getComputedStyle(border).borderTopColor).toBe("rgb(42, 43, 44)");
    expect(getComputedStyle(fill).backgroundColor).toBe("rgb(18, 105, 201)");
    expect(getComputedStyle(track).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("keeps production radii and electron layout dimensions resolvable", () => {
    setWindowTheme("electron", "light");
    const rounded = mountRole("rounded-lg");
    const sidebarWidth = mountRole("w-token-sidebar");

    expect(Number.parseFloat(getComputedStyle(rounded).borderTopLeftRadius)).toBeGreaterThan(0);
    expect(Number.parseFloat(getComputedStyle(sidebarWidth).width)).toBeGreaterThanOrEqual(240);
    const rootStyle = getComputedStyle(document.documentElement);
    expect(rootStyle.getPropertyValue("--spacing-token-sidebar")).toContain("300px");
    expect(rootStyle.getPropertyValue("--height-toolbar").trim()).toBe("46px");
  });

  test.each(["light", "dark"] as const)(
    "keeps shared neutral surfaces on the active %s palette",
    (scheme) => {
      setWindowTheme("electron", scheme);
      for (const [alias, role] of [
        ["--card-foreground", "--color-text"],
        ["--popover-foreground", "--color-text"],
        ["--sidebar-foreground", "--color-text"],
        ["--sidebar-accent", "--color-background-primary-ghost-hover"],
        ["--sidebar-border", "--app-color-border"],
        ["--border", "--app-color-border"],
        ["--border-secondary", "--app-color-border-light"],
        ["--border-strong", "--app-color-border-heavy"],
        ["--input", "--app-color-border"],
        ["--popover", "--color-surface-elevated-secondary"],
        ["--muted", "--color-surface-secondary"],
      ] as const) {
        expect(readRendererThemeColor(alias), alias).toBe(readRendererThemeColor(role));
      }
    },
  );

  test("resolves shared elevation from the generated foundation rather than framework defaults", () => {
    setWindowTheme("electron", "light");
    for (const [role, shadow] of [
      ["--shadow-sm", "rgba(0, 0, 0, 0.08) 0px 1px 2px -1px"],
      ["--shadow-md", "rgba(0, 0, 0, 0.08) 0px 2px 4px -1px"],
      ["--shadow-lg", "rgba(0, 0, 0, 0.1) 0px 4px 8px -2px"],
      ["--shadow-xl", "rgba(0, 0, 0, 0.12) 0px 8px 16px -4px"],
    ] as const) {
      const surface = mountRole("");
      surface.style.boxShadow = `var(${role})`;
      expect(getComputedStyle(surface).boxShadow, role).toBe(shadow);
    }
  });

  test("keeps the browser toolbar override independent from the electron default", () => {
    setWindowTheme("browser", "light");

    expect(
      getComputedStyle(document.documentElement).getPropertyValue("--height-toolbar").trim(),
    ).toBe("56px");
  });

  test("resolves both icon dimensions and heading sizes through the extracted utility cascade", () => {
    setWindowTheme("electron", "light");
    for (const [className, size] of [
      ["icon-xxs", "12px"],
      ["icon-2xs", "14px"],
      ["icon-xs", "16px"],
      ["icon-sm", "18px"],
      ["icon-base", "20px"],
    ]) {
      const style = getComputedStyle(mountRole(className));
      expect(style.width, className).toBe(size);
      expect(style.height, className).toBe(size);
    }
    expect(getComputedStyle(mountRole("heading-lg")).fontSize).toBe("24px");
  });

  test("uses the dark primary foreground without weakening secondary text roles", () => {
    setWindowTheme("electron", "dark");

    expect(readRendererThemeColor("--app-color-text-foreground")).toBe("rgb(252, 252, 252)");
    expect(getComputedStyle(mountRole("text-token-foreground")).color).toBe("rgb(252, 252, 252)");
    // Thread links are the accent tinted halfway to white, matching the desktop app.
    const link = parseComputedColor(
      getComputedStyle(mountRole("text-token-text-link-foreground")).color,
    );
    // The desktop app paints #9dc1fb; mixing rounds the red channel either way.
    for (const [channel, expected] of [
      [link.red, 157],
      [link.green, 193],
      [link.blue, 251],
    ] as const) {
      expect(Math.abs(channel - expected)).toBeLessThanOrEqual(1);
    }
    expect(readRendererThemeColor("--app-color-text-foreground-secondary")).toBe(
      "rgba(252, 252, 252, 0.71)",
    );
    expect(readRendererThemeColor("--app-color-text-foreground-tertiary")).toBe(
      "rgba(252, 252, 252, 0.498)",
    );
  });

  test.each([
    {
      outer: "light",
      inner: "dark",
      danger: "rgb(224, 46, 42)",
      surface: "rgb(17, 17, 17)",
    },
    {
      outer: "dark",
      inner: "light",
      danger: "rgb(145, 30, 27)",
      surface: "rgb(255, 255, 255)",
    },
  ] as const)(
    "resolves an $inner inspection surface inside an $outer window",
    ({ outer, inner, danger, surface }) => {
      applyRendererThemeForTest(outer, {
        accents: {
          light: { kind: "custom", color: "#365b9d" },
          dark: { kind: "custom", color: "#df5142" },
        },
      });
      const inspection = mountRole("");
      inspection.dataset.theme = inner;
      const status = mountRole("text-danger bg-surface");
      inspection.append(status);

      expect(getComputedStyle(status).color).toBe(danger);
      expect(getComputedStyle(status).backgroundColor).toBe(surface);
      const accent = document.createElement("span");
      accent.style.color = "var(--codex-base-accent)";
      inspection.append(accent);
      expect(getComputedStyle(accent).color).toBe(
        inner === "dark" ? "rgb(223, 81, 66)" : "rgb(54, 91, 157)",
      );
    },
  );

  test.each([
    { windowType: "electron", outer: "light", inner: "dark" },
    { windowType: "electron", outer: "dark", inner: "light" },
    { windowType: "browser", outer: "light", inner: "dark" },
    { windowType: "browser", outer: "dark", inner: "light" },
  ] as const)(
    "lets the runtime palette own every role it publishes in a $windowType $outer window and its $inner region",
    ({ windowType, outer, inner }) => {
      applyRendererThemeForTest(outer, { windowType });
      const region = mountRole("");
      region.dataset.theme = inner;
      for (const [scope, variant] of [
        [document.documentElement, outer],
        [region, inner],
      ] as const) {
        // Resolve both in the same scope so nested var() references and light-dark() resolve alike.
        const actual = document.createElement("span");
        const expected = document.createElement("span");
        scope.append(actual, expected);
        const palettes = {
          light: getCodexThemeVariantStyle("light", resolveEffectiveCodexAccent()),
          dark: getCodexThemeVariantStyle("dark", resolveEffectiveCodexAccent()),
        };
        for (const [name, value] of Object.entries(palettes[variant])) {
          if (value === palettes[variant === "light" ? "dark" : "light"][name]) {
            expected.style.setProperty("--expected-role", value);
            expect(getComputedStyle(actual).getPropertyValue(name).trim(), name).toBe(
              getComputedStyle(expected).getPropertyValue("--expected-role").trim(),
            );
            continue;
          }
          // A role that differs by appearance is a color; compare what it paints here.
          actual.style.color = `var(${name})`;
          expected.style.color = value;
          expect(getComputedStyle(actual).color, `${variant} ${name}`).toBe(
            getComputedStyle(expected).color,
          );
        }
        actual.remove();
        expected.remove();
      }
    },
  );

  test.each([
    { windowType: "electron", outer: "light", inner: "dark" },
    { windowType: "electron", outer: "dark", inner: "light" },
    { windowType: "browser", outer: "light", inner: "dark" },
    { windowType: "browser", outer: "dark", inner: "light" },
  ] as const)(
    "resolves every theme variable in a $inner scope of a $windowType $outer window as a $inner window does",
    ({ windowType, outer, inner }) => {
      // Aliases resolve their var() references where they are declared, often only at the root.
      // A scope still reads its own appearance when each role that differs is a light-dark() color
      // its color-scheme picks, or a declaration the scope itself matches.
      const names = new Set<string>();
      const collect = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule) {
            for (const name of Array.from(rule.style)) if (name.startsWith("--")) names.add(name);
          }
          if ("cssRules" in rule) collect((rule as CSSGroupingRule).cssRules);
        }
      };
      for (const sheet of Array.from(document.styleSheets)) collect(sheet.cssRules);
      expect(names.size).toBeGreaterThan(500);

      const readScope = (window: "light" | "dark") => {
        applyRendererThemeForTest(window, { windowType });
        const scope = mountRole(inner === "dark" ? darkAppearanceScope().className : "");
        scope.dataset.theme = inner;
        const style = getComputedStyle(scope.appendChild(document.createElement("span")));
        const values = new Map(
          [...names].map((name) => [name, style.getPropertyValue(name).trim()]),
        );
        scope.remove();
        return values;
      };
      const nested = readScope(outer);
      const native = readScope(inner);
      expect(
        [...names]
          .filter((name) => nested.get(name) !== native.get(name))
          .map((name) => `${name}: ${nested.get(name)} instead of ${native.get(name)}`),
      ).toEqual([]);
    },
  );

  test("keeps main content, legacy content, and conversation roles aligned across theme changes", () => {
    // The one opaque content surface every route renders inside.
    const main = mountRole(`${workbenchMainSurfaceClassName(false)} text-token-foreground`);
    const legacy = mountRole("bg-background text-foreground");
    const legacyControl = mountRole("bg-token-bg-fog");
    const bubble = mountRole("bg-user-message text-user-message");
    const composer = mountRole("bg-composer-primary text-composer-primary");

    for (const scheme of ["dark", "light", "dark"] as const) {
      setWindowTheme("electron", scheme);
      const isDark = scheme === "dark";
      const surface = isDark ? "rgb(17, 17, 17)" : "rgb(255, 255, 255)";
      const ink = isDark ? "rgb(252, 252, 252)" : "rgb(13, 13, 13)";

      expect(getComputedStyle(main).backgroundColor).toBe(surface);
      expect(getComputedStyle(main).color).toBe(ink);
      expect(getComputedStyle(legacy).backgroundColor).toBe(surface);
      expect(getComputedStyle(legacy).color).toBe(ink);
      expect(getComputedStyle(legacyControl).backgroundColor).toBe(
        readRendererThemeColor("--color-background-secondary-soft"),
      );
      expect(getComputedStyle(bubble).backgroundColor).toBe(
        readRendererThemeColor("--color-background-user-message"),
      );
      expect(getComputedStyle(bubble).color).toBe(
        readRendererThemeColor("--color-text-user-message"),
      );
      expect(getComputedStyle(composer).backgroundColor).toBe(
        readRendererThemeColor("--color-background-composer-primary"),
      );
      expect(getComputedStyle(composer).color).toBe(
        readRendererThemeColor("--color-text-composer-primary"),
      );
    }
  });

  test.each(["light", "dark"] as const)(
    "keeps secondary controls translucent when the %s native window becomes opaque",
    (scheme) => {
      setWindowTheme("electron", scheme);
      const secondary = readRendererThemeColor("--app-color-background-elevated-secondary");
      document.documentElement.classList.add("electron-opaque");
      try {
        expect(readRendererThemeColor("--app-color-background-elevated-primary")).toBe(
          readRendererThemeColor("--app-color-background-elevated-primary-opaque"),
        );
        expect(readRendererThemeColor("--app-color-background-elevated-secondary")).toBe(secondary);
        expect(readRendererThemeColor("--color-background-primary-soft-alpha")).toBe(secondary);
      } finally {
        document.documentElement.classList.remove("electron-opaque");
      }
    },
  );

  test.each(["light", "dark"] as const)(
    "paints the %s Page frame and loading shimmer",
    (scheme) => {
      setWindowTheme("electron", scheme);
      const shimmer = mountRole("loading-shimmer-pure-text");
      const frame = mountRole("");
      frame.setAttribute("data-app-shell-frame", "");
      frame.dataset.appShellPageSurface = "true";
      const backing = mountRole("");
      backing.style.backgroundColor =
        scheme === "light"
          ? "color-mix(in oklab, var(--color-surface-secondary) 85%, transparent)"
          : "color-mix(in oklab, var(--color-surface-tertiary) 80%, transparent)";

      expect(getComputedStyle(shimmer).backgroundImage).not.toBe("none");
      expect(getComputedStyle(shimmer).webkitTextFillColor).toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(backing).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(frame).backgroundColor).toBe(
        getComputedStyle(backing).backgroundColor,
      );
    },
  );

  test("keeps extension secondary surfaces rooted in their own appearance scale", () => {
    const root = document.documentElement;
    root.dataset.codexWindowType = "extension";
    root.dataset.theme = "light";

    const light = mountRole("");
    const dark = document.createElement("div");
    dark.dataset.theme = "dark";
    light.append(dark);

    for (const [scope, tone] of [
      [light, "--gray-50"],
      [dark, "--gray-100"],
    ] as const) {
      const secondary = document.createElement("span");
      const expected = document.createElement("span");
      secondary.style.backgroundColor = "var(--color-surface-secondary)";
      expected.style.backgroundColor = `var(${tone})`;
      scope.append(secondary, expected);

      expect(getComputedStyle(expected).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(secondary).backgroundColor).toBe(
        getComputedStyle(expected).backgroundColor,
      );
    }
  });

  test("keeps search matches visible and distinguishes the active match in both schemes", () => {
    const match = document.createElement("mark");
    match.className = "codex-thread-find-match";
    const active = document.createElement("mark");
    active.className = "codex-thread-find-match codex-thread-find-active";
    document.body.append(match, active);

    for (const scheme of ["light", "dark"] as const) {
      setWindowTheme("electron", scheme);
      const matchBackground = getComputedStyle(match).backgroundColor;
      const activeBackground = getComputedStyle(active).backgroundColor;

      expect(matchBackground).not.toBe("rgba(0, 0, 0, 0)");
      expect(activeBackground).not.toBe("rgba(0, 0, 0, 0)");
      expect(activeBackground).not.toBe(matchBackground);
    }
  });

  test("keeps production shimmer visible but static under reduced motion", async () => {
    const session = cdp() as unknown as ChromiumMediaEmulationSession;
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });

    try {
      setWindowTheme("electron", "dark");
      const shimmerStyle = getComputedStyle(mountRole("loading-shimmer-pure-text"));

      expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
      expect(shimmerStyle.animationName).toBe("none");
      expect(shimmerStyle.backgroundImage).not.toBe("none");
    } finally {
      await session.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
      });
    }
  });
});
