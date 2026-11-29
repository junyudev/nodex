import { synchronizeWindowAppearance } from "./application-menu";
import type { ModThemeEntry } from "../../shared/agent-plugins/ipc";
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  type ReactNode,
} from "react";
import { applyCodexDocumentTheme, type CodexAccent } from "./codex-theme-variant";
import {
  ACCENT_COLOR_STORAGE_KEY,
  THEME_STORAGE_KEY,
  readAccentColorPreferences,
  readThemePreference,
  resolveAccentColorPreference,
  updateAccentColorPreference,
  writeAccentColorPreferences,
  writeThemePreference,
  type AccentColorChoice,
  type ResolvedTheme,
  type ThemePreference,
} from "./theme-preferences";
import {
  appScope,
  atomWithExternalStore,
  scopedAtomWithInitializer,
  scopedDerivedAtom,
  useScopedAtom,
  useScopedAtomValue,
} from "./maitai";

interface ThemeContextValue {
  theme: ThemePreference;
  resolved: ResolvedTheme;
  accent: CodexAccent;
  setTheme: (theme: ThemePreference) => void;
  setAccent: (accent: CodexAccent) => void;
}

const ModThemesContext = createContext<readonly ModThemeEntry[]>([]);
const emptyModThemes: readonly ModThemeEntry[] = [];

const MEDIA_QUERY = "(prefers-color-scheme: dark)";

const themePreferenceAtom = scopedAtomWithInitializer(appScope, readThemePreference, {
  debugLabel: "theme-preference",
});

const accentColorPreferenceAtom = scopedAtomWithInitializer(appScope, readAccentColorPreferences, {
  debugLabel: "accent-color-preference",
});

const systemDarkAtom = atomWithExternalStore(appScope, {
  debugLabel: "system-dark-preference",
  getSnapshot: () => window.matchMedia(MEDIA_QUERY).matches,
  subscribe: (listener) => {
    const mediaQuery = window.matchMedia(MEDIA_QUERY);
    mediaQuery.addEventListener("change", listener);
    return () => mediaQuery.removeEventListener("change", listener);
  },
});

const resolvedThemeAtom = scopedDerivedAtom(
  appScope,
  (get): ResolvedTheme => {
    const theme = get(themePreferenceAtom);
    if (theme !== "system") return theme;
    return get(systemDarkAtom) ? "dark" : "light";
  },
  { debugLabel: "resolved-theme" },
);

function syncDocumentThemeClasses(
  resolved: ResolvedTheme,
  accents: Record<ResolvedTheme, CodexAccent>,
): void {
  const root = document.documentElement;
  const isDark = resolved === "dark";

  root.classList.toggle("dark", isDark);
  applyCodexDocumentTheme(document, resolved, accents);

  if (root.dataset.codexWindowType !== "electron") return;

  root.classList.toggle("electron-dark", isDark);
  root.classList.toggle("electron-light", !isDark);
}

export function useAppearanceAccent(variant: ResolvedTheme) {
  const [preferences, setAccentPreferences] = useScopedAtom(accentColorPreferenceAtom);
  const themes = useContext(ModThemesContext);
  const accent = resolveAccentColorPreference(preferences, variant, themes);
  const setAccent = useCallback(
    (next: AccentColorChoice) => {
      setAccentPreferences((previous) =>
        writeAccentColorPreferences(
          updateAccentColorPreference(readAccentColorPreferences(previous), variant, next),
        ),
      );
    },
    [variant, setAccentPreferences],
  );
  return { accent, choice: preferences[variant], themes, setAccent };
}

function useThemeInternal(): ThemeContextValue {
  const [theme, setThemeState] = useScopedAtom(themePreferenceAtom);
  const resolved = useScopedAtomValue(resolvedThemeAtom);
  const { accent, setAccent } = useAppearanceAccent(resolved);
  const setTheme = useCallback(
    (next: ThemePreference) => {
      setThemeState(writeThemePreference(next));
    },
    [setThemeState],
  );

  return { theme, resolved, accent, setTheme, setAccent };
}

export function ThemeProvider({
  children,
  modThemes = emptyModThemes,
}: {
  children: ReactNode;
  modThemes?: readonly ModThemeEntry[];
}) {
  const value = useThemeInternal();
  const [, setThemeState] = useScopedAtom(themePreferenceAtom);
  const [accentPreferences, setAccentPreferences] = useScopedAtom(accentColorPreferenceAtom);
  useLayoutEffect(() => {
    syncDocumentThemeClasses(value.resolved, {
      light: resolveAccentColorPreference(accentPreferences, "light", modThemes),
      dark: resolveAccentColorPreference(accentPreferences, "dark", modThemes),
    });
  }, [value.resolved, accentPreferences, modThemes]);

  useEffect(() => {
    if (document.documentElement.dataset.codexOs !== "win32" || !window.api) return;
    const shellZoom =
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--codex-window-zoom"),
      ) || 1;
    void synchronizeWindowAppearance({ theme: value.theme, shellZoom }).catch(() => {});
  }, [value.theme]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === THEME_STORAGE_KEY) {
        setThemeState(readThemePreference());
      }
      if (event.key === null || event.key === ACCENT_COLOR_STORAGE_KEY) {
        setAccentPreferences(readAccentColorPreferences());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [setAccentPreferences, setThemeState]);
  return <ModThemesContext.Provider value={modThemes}>{children}</ModThemesContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useThemeInternal();
}
