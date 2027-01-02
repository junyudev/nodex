import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { isAppLocale } from "../../../../shared/i18n/locales";
import { MOD_PREVIEW_DRAW, type ModPreviewPicture } from "../../../../shared/mods/ui/preview";
import { CodexSidebarSection } from "@/components/workbench/codex-sidebar";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { activateAppLocale } from "@/lib/app-locale";
import { applyCodexDocumentTheme } from "@/lib/codex-theme-variant";
import { createMaitaiStore, MaitaiProvider } from "@/lib/maitai";
import { localizeModContribution } from "../../../../shared/mods/localize";
import { createNodexQueryClient } from "@/lib/query-client";
import { readAccentColorPreferences, resolveAccentColorPreference } from "@/lib/theme-preferences";
import { ModUiStore } from "./mod-ui-store";
import { ModUiView } from "./mod-ui-view";

type Draw = (picture: ModPreviewPicture) => Promise<number>;

function applyTheme(theme: ModPreviewPicture["theme"]) {
  const root = document.documentElement;
  const accents = readAccentColorPreferences();
  // The picture is of Nodex's own window, which this page otherwise is not.
  root.dataset.codexWindowType = "electron";
  root.dataset.theme = theme;
  for (const [name, on] of [
    ["dark", theme === "dark"],
    ["electron-dark", theme === "dark"],
    ["electron-light", theme === "light"],
    ["electron-opaque", true],
  ] as const)
    root.classList.toggle(name, on);
  applyCodexDocumentTheme(document, theme, {
    light: resolveAccentColorPreference(accents, "light"),
    dark: resolveAccentColorPreference(accents, "dark"),
  });
}

/** React may hold back a part that loaded late for 300 ms, so less quiet than this proves nothing. */
const STEADY_MS = 360;
const STEADY_LIMIT_MS = 3_000;
const MEASURE_EVERY_MS = 60;

/** Resolves once fonts, highlighted code and images no longer change how tall the view is. */
async function settledHeight(element: HTMLElement): Promise<number> {
  await document.fonts.ready;
  let height = -1;
  let steady = 0;
  for (let waited = 0; steady < STEADY_MS && waited < STEADY_LIMIT_MS; waited += MEASURE_EVERY_MS) {
    await new Promise((resolve) => setTimeout(resolve, MEASURE_EVERY_MS));
    const next = element.getBoundingClientRect().height;
    steady = next === height ? steady + MEASURE_EVERY_MS : 0;
    height = next;
  }
  return height;
}

const ignore = () => {};

/** Draws one checked tree the way Nodex shows it in its place, for a picture nobody touches. */
export function ModPreviewPage() {
  const frame = useRef<HTMLDivElement>(null);
  const [maitai] = useState(() => createMaitaiStore());
  // Nodex's own provider keeps the app's queries current over the preload, which this page lacks.
  const [queries] = useState(() => createNodexQueryClient());
  const [store] = useState(() => new ModUiStore({ send: ignore, report: ignore }));
  const [picture, setPicture] = useState<ModPreviewPicture | null>(null);

  useEffect(() => {
    const draw: Draw = async (next) => {
      applyTheme(next.theme);
      if (isAppLocale(next.locale)) await activateAppLocale(next.locale);
      store.show(next.tree);
      setPicture(next);
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return frame.current ? settledHeight(frame.current) : 0;
    };
    Reflect.set(window, MOD_PREVIEW_DRAW, draw);
    return () => {
      Reflect.deleteProperty(window, MOD_PREVIEW_DRAW);
    };
  }, [store]);

  return (
    <MaitaiProvider store={maitai}>
      <QueryClientProvider client={queries}>
        <NodexTooltipProvider>
          <div ref={frame} className="absolute inset-x-0 top-0">
            {picture ? <PreviewedView picture={picture} store={store} /> : null}
          </div>
        </NodexTooltipProvider>
      </QueryClientProvider>
    </MaitaiProvider>
  );
}

function PreviewedView({
  picture: { surface, view, localizations, locale },
  store,
}: {
  readonly picture: ModPreviewPicture;
  readonly store: ModUiStore;
}) {
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const drawn = (
    <ModUiView store={store} surface={surface} openLink={ignore} actionsContainer={actions} />
  );
  return surface === "sidebar" ? (
    <div className="bg-token-side-bar-background py-2">
      <CodexSidebarSection
        heading={localizeModContribution(localizations, locale, "views", view)}
        collapsed={false}
        onToggle={ignore}
        actions={<span ref={setActions} className="contents" />}
      >
        {drawn}
      </CodexSidebarSection>
    </div>
  ) : (
    <div className="bg-surface">{drawn}</div>
  );
}
