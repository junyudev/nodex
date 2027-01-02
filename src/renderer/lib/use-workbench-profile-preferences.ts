import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  decodeHomeSoloGroup,
  homeScope,
  rememberRecentHomeSolo,
  type HomeScope,
  type HomeSoloGroup,
} from "../../shared/home-scope";
import { WorkbenchRecentPageSessionSchema } from "../../shared/schemas/workbench";
import type { WorkbenchRecentPageSession } from "./types";
import {
  CODEX_SIDEBAR_WIDTH_DEFAULT_PX,
  clampCodexSidebarWidth,
} from "./codex-sidebar-auto-reveal";
import {
  normalizeHiddenSidebarModSections,
  normalizeSidebarChatOrder,
  normalizeSidebarCollapsibleSectionsState,
  normalizeSidebarListExtraPages,
  withSidebarListExtraPages,
  type SidebarChatOrder,
  type SidebarDisclosureSectionId,
  type SidebarCollapsibleSectionsState,
  type SidebarListExtraPagesState,
  type SidebarListId,
  type SidebarModSectionId,
} from "./sidebar-section-prefs";
import {
  DEFAULT_SIDEBAR_AUTO_SETTLE_DAYS,
  DEFAULT_SIDEBAR_CHAT_PREVIEW_LINES,
  normalizeSidebarAutoSettleDays,
  normalizeSidebarChatPreviewLines,
  normalizeSidebarHiddenShelves,
  normalizeSidebarOrganize,
  type SidebarAutoSettleDays,
  type SidebarChatPreviewLines,
  type SidebarOptionalShelf,
  type SidebarOrganize,
} from "./sidebar-chat-lifecycle";
import { appScope, scopedAtom, useScopedAtom } from "./maitai";
import { WORKBENCH_PERSIST_DEBOUNCE_MS } from "./timing";

export type RecentPageSession = WorkbenchRecentPageSession;
export type {
  SidebarChatOrder,
  SidebarCollapsibleSectionId,
  SidebarDisclosureSectionId,
  SidebarCollapsibleSectionsState,
  SidebarListExtraPagesState,
  SidebarListId,
} from "./sidebar-section-prefs";

export interface WorkbenchSidebarPreferences {
  readonly collapsed: boolean;
  readonly width: number;
  readonly collapsibleSections: SidebarCollapsibleSectionsState;
  readonly listExtraPages: SidebarListExtraPagesState;
  readonly chatOrder: SidebarChatOrder;
  readonly organize: SidebarOrganize;
  readonly recentHomeSolos: readonly HomeSoloGroup[];
  /** The lists Attention view leaves out. */
  readonly hiddenShelves: readonly SidebarOptionalShelf[];
  /** The sections of Mods the person took out of Home. */
  readonly hiddenModSections: readonly SidebarModSectionId[];
  /** The lines Attention view's rows give to what each chat is about. */
  readonly previewLines: SidebarChatPreviewLines;
  /** Whether Projects show their solo and mute switches and say when they are soloed or muted. */
  readonly soloMute: boolean;
  readonly autoSettleDays: SidebarAutoSettleDays;
}

export type DatabaseViewTabDisplayMode = "icon_and_text" | "text_only" | "icon_only";

export interface WorkbenchDatabaseViewTabPreferences {
  readonly displayModeByDatabaseId: Readonly<Record<string, DatabaseViewTabDisplayMode>>;
  readonly ruleBarOpenByViewId: Readonly<Record<string, boolean>>;
}

export interface WorkbenchProfilePreferences {
  readonly sidebar: WorkbenchSidebarPreferences;
  readonly databaseViewTabs: WorkbenchDatabaseViewTabPreferences;
  readonly recentPageSessions: RecentPageSession[];
}

const WORKBENCH_PROFILE_PREFERENCES_STORAGE_KEY = "nodex-workbench-profile-preferences-v2";
const LEGACY_WORKBENCH_PROFILE_PREFERENCES_STORAGE_KEY = "nodex-workbench-profile-preferences-v1";
const MAX_RECENT_PAGE_SESSIONS = 10;
const workbenchProfilePreferencesAtom = scopedAtom<WorkbenchProfilePreferences | null>(
  appScope,
  null,
  { debugLabel: "workbench-profile-preferences" },
);

function makeDefaultWorkbenchProfilePreferences(): WorkbenchProfilePreferences {
  return {
    sidebar: {
      collapsed: false,
      width: CODEX_SIDEBAR_WIDTH_DEFAULT_PX,
      collapsibleSections: normalizeSidebarCollapsibleSectionsState(undefined),
      listExtraPages: {},
      chatOrder: "activity",
      organize: normalizeSidebarOrganize(undefined),
      recentHomeSolos: [],
      hiddenShelves: [],
      hiddenModSections: [],
      previewLines: DEFAULT_SIDEBAR_CHAT_PREVIEW_LINES,
      soloMute: false,
      autoSettleDays: DEFAULT_SIDEBAR_AUTO_SETTLE_DAYS,
    },
    databaseViewTabs: { displayModeByDatabaseId: {}, ruleBarOpenByViewId: {} },
    recentPageSessions: [],
  };
}

function readRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function normalizeRecentHomeSolos(value: unknown): readonly HomeSoloGroup[] {
  if (!Array.isArray(value)) return [];
  return value.reduceRight<readonly HomeSoloGroup[]>((recent, candidate: unknown) => {
    const group = decodeHomeSoloGroup(candidate);
    return group ? rememberRecentHomeSolo(recent, homeScope(group)) : recent;
  }, []);
}

function normalizeRecentPageSessions(value: unknown): RecentPageSession[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((candidate) => {
      const parsed = WorkbenchRecentPageSessionSchema.safeParse(candidate);
      return parsed.success ? [parsed.data] : [];
    })
    .slice(0, MAX_RECENT_PAGE_SESSIONS);
}

const DATABASE_VIEW_TAB_DISPLAY_MODES: ReadonlySet<string> = new Set([
  "icon_and_text",
  "text_only",
  "icon_only",
]);

function normalizeDatabaseViewTabDisplayModes(
  value: unknown,
): Readonly<Record<string, DatabaseViewTabDisplayMode>> {
  const record = readRecord(value);
  if (!record) return {};
  return Object.fromEntries(
    Object.entries(record).flatMap(([databaseId, mode]) =>
      typeof mode === "string" && DATABASE_VIEW_TAB_DISPLAY_MODES.has(mode)
        ? [[databaseId, mode as DatabaseViewTabDisplayMode]]
        : [],
    ),
  );
}

function normalizeRuleBarOpenStates(value: unknown): Readonly<Record<string, boolean>> {
  const states = readRecord(value);
  if (!states) return {};
  return Object.fromEntries(
    Object.entries(states)
      .filter(
        (entry): entry is [string, boolean] => Boolean(entry[0]) && typeof entry[1] === "boolean",
      )
      .slice(-128),
  );
}

export function normalizeWorkbenchProfilePreferences(value: unknown): WorkbenchProfilePreferences {
  return normalizeWorkbenchProfilePreferencesAtBoundary(value);
}

export function normalizeLegacyWorkbenchProfilePreferences(
  value: unknown,
): WorkbenchProfilePreferences {
  return normalizeWorkbenchProfilePreferencesAtBoundary(value);
}

function normalizeWorkbenchProfilePreferencesAtBoundary(
  value: unknown,
): WorkbenchProfilePreferences {
  const defaults = makeDefaultWorkbenchProfilePreferences();
  const record = readRecord(value);
  if (!record) return defaults;
  const sidebar = readRecord(record.sidebar);
  const databaseViewTabs = readRecord(record.databaseViewTabs);

  return {
    sidebar: {
      collapsed:
        typeof sidebar?.collapsed === "boolean" ? sidebar.collapsed : defaults.sidebar.collapsed,
      width: clampCodexSidebarWidth(
        typeof sidebar?.width === "number" ? sidebar.width : defaults.sidebar.width,
      ),
      collapsibleSections: normalizeSidebarCollapsibleSectionsState(sidebar?.collapsibleSections),
      listExtraPages: normalizeSidebarListExtraPages(sidebar?.listExtraPages),
      chatOrder: normalizeSidebarChatOrder(sidebar?.chatOrder),
      organize: normalizeSidebarOrganize(sidebar?.organize),
      recentHomeSolos: normalizeRecentHomeSolos(sidebar?.recentHomeSolos),
      hiddenShelves: normalizeSidebarHiddenShelves(sidebar?.hiddenShelves),
      hiddenModSections: normalizeHiddenSidebarModSections(sidebar?.hiddenModSections),
      previewLines: normalizeSidebarChatPreviewLines(sidebar?.previewLines),
      soloMute: sidebar?.soloMute === true,
      autoSettleDays: normalizeSidebarAutoSettleDays(sidebar?.autoSettleDays),
    },
    databaseViewTabs: {
      displayModeByDatabaseId: normalizeDatabaseViewTabDisplayModes(
        databaseViewTabs?.displayModeByDatabaseId,
      ),
      ruleBarOpenByViewId: normalizeRuleBarOpenStates(databaseViewTabs?.ruleBarOpenByViewId),
    },
    recentPageSessions: normalizeRecentPageSessions(record.recentPageSessions),
  };
}

type WorkbenchPreferenceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function loadWorkbenchProfilePreferencesFromStorage(
  storage: WorkbenchPreferenceStorage,
): WorkbenchProfilePreferences {
  try {
    const raw = storage.getItem(WORKBENCH_PROFILE_PREFERENCES_STORAGE_KEY);
    if (raw) return normalizeWorkbenchProfilePreferences(JSON.parse(raw));

    const legacyRaw = storage.getItem(LEGACY_WORKBENCH_PROFILE_PREFERENCES_STORAGE_KEY);
    if (!legacyRaw) return makeDefaultWorkbenchProfilePreferences();
    const migrated = normalizeLegacyWorkbenchProfilePreferences(JSON.parse(legacyRaw));
    if (persistWorkbenchProfilePreferences(migrated, storage)) {
      try {
        storage.removeItem(LEGACY_WORKBENCH_PROFILE_PREFERENCES_STORAGE_KEY);
      } catch {
        // A retained v1 value is safe and can be retried on the next load.
      }
    }
    return migrated;
  } catch {
    return makeDefaultWorkbenchProfilePreferences();
  }
}

function loadWorkbenchProfilePreferences(): WorkbenchProfilePreferences {
  return loadWorkbenchProfilePreferencesFromStorage(localStorage);
}

function persistWorkbenchProfilePreferences(
  preferences: WorkbenchProfilePreferences,
  storage: Pick<Storage, "setItem"> = localStorage,
): boolean {
  try {
    storage.setItem(WORKBENCH_PROFILE_PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
    return true;
  } catch {
    // Preferences remain valid for the current renderer lifetime.
    return false;
  }
}

export function recordRecentPageLeaveInPreferences(
  recentPageSessions: readonly RecentPageSession[],
  input: {
    readonly id: string;
    readonly projectId: string | null;
    readonly pageId: string;
    readonly titleSnapshot: string;
    readonly lastOpenedAt: string;
  },
): RecentPageSession[] {
  const existing = recentPageSessions.find((session) => session.pageId === input.pageId);
  if (existing) {
    return recentPageSessions.map((session) =>
      session.id === existing.id
        ? {
            ...session,
            projectId: input.projectId,
            titleSnapshot: input.titleSnapshot,
            lastOpenedAt: input.lastOpenedAt,
          }
        : session,
    );
  }

  return [
    {
      id: input.id,
      projectId: input.projectId,
      pageId: input.pageId,
      titleSnapshot: input.titleSnapshot,
      lastOpenedAt: input.lastOpenedAt,
    },
    ...recentPageSessions,
  ].slice(0, MAX_RECENT_PAGE_SESSIONS);
}

/** The Mod sections Home leaves out. Home hides one; the Mod's own page shows it again. */
export function useHiddenSidebarModSections() {
  const [stored, setStored] = useScopedAtom(workbenchProfilePreferencesAtom);
  const hidden = stored?.sidebar.hiddenModSections;
  const setHidden = useCallback(
    (sectionId: SidebarModSectionId, hide: boolean) =>
      setStored((current) => {
        if (!current) return current;
        const others = current.sidebar.hiddenModSections.filter((id) => id !== sectionId);
        const hiddenModSections = normalizeHiddenSidebarModSections(
          hide ? [...others, sectionId] : others,
        );
        return { ...current, sidebar: { ...current.sidebar, hiddenModSections } };
      }),
    [setStored],
  );
  return { isHidden: (id: SidebarModSectionId) => hidden?.includes(id) ?? false, setHidden };
}

export function useWorkbenchProfilePreferences() {
  const [storedPreferences, setStoredPreferences] = useScopedAtom(workbenchProfilePreferencesAtom);
  const [initialPreferences] = useState(loadWorkbenchProfilePreferences);
  const preferences = storedPreferences ?? initialPreferences;

  useLayoutEffect(() => {
    setStoredPreferences((current) => current ?? initialPreferences);
  }, [initialPreferences, setStoredPreferences]);

  const pendingPersistRef = useRef<WorkbenchProfilePreferences | null>(null);
  const persistTimerRef = useRef<number | null>(null);
  const flush = useCallback(() => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    const pending = pendingPersistRef.current;
    if (!pending) return;
    pendingPersistRef.current = null;
    persistWorkbenchProfilePreferences(pending);
  }, []);

  useEffect(() => {
    pendingPersistRef.current = preferences;
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = window.setTimeout(flush, WORKBENCH_PERSIST_DEBOUNCE_MS);
  }, [flush, preferences]);

  useEffect(() => {
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [flush]);

  const update = useCallback(
    (transform: (current: WorkbenchProfilePreferences) => WorkbenchProfilePreferences) => {
      setStoredPreferences((current) => transform(current ?? initialPreferences));
    },
    [initialPreferences, setStoredPreferences],
  );

  const setSidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      update((current) => {
        if (current.sidebar.collapsed === collapsed) return current;
        return {
          ...current,
          sidebar: { ...current.sidebar, collapsed },
        };
      });
    },
    [update],
  );

  const setSidebarWidth = useCallback(
    (width: number) => {
      const next = clampCodexSidebarWidth(width);
      update((current) => {
        if (current.sidebar.width === next) return current;
        return {
          ...current,
          sidebar: { ...current.sidebar, width: next },
        };
      });
    },
    [update],
  );

  const setSidebarCollapsibleSectionCollapsed = useCallback(
    (sectionId: SidebarDisclosureSectionId, collapsed: boolean) => {
      update((current) => {
        if (current.sidebar.collapsibleSections[sectionId] === collapsed) {
          return current;
        }
        return {
          ...current,
          sidebar: {
            ...current.sidebar,
            collapsibleSections: {
              ...current.sidebar.collapsibleSections,
              [sectionId]: collapsed,
            },
          },
        };
      });
    },
    [update],
  );

  const setSidebarListExtraPages = useCallback(
    (listId: SidebarListId, extraPages: number) => {
      update((current) => {
        const listExtraPages = withSidebarListExtraPages(
          current.sidebar.listExtraPages,
          listId,
          extraPages,
        );
        if (listExtraPages === current.sidebar.listExtraPages) return current;
        return { ...current, sidebar: { ...current.sidebar, listExtraPages } };
      });
    },
    [update],
  );

  const setSidebarChatOrder = useCallback(
    (chatOrder: SidebarChatOrder) => {
      update((current) => {
        if (current.sidebar.chatOrder === chatOrder) return current;
        return { ...current, sidebar: { ...current.sidebar, chatOrder } };
      });
    },
    [update],
  );

  const setSidebarOrganize = useCallback(
    (organize: SidebarOrganize) => {
      update((current) => {
        if (current.sidebar.organize === organize) return current;
        return { ...current, sidebar: { ...current.sidebar, organize } };
      });
    },
    [update],
  );

  const rememberHomeSolo = useCallback(
    (scope: HomeScope) => {
      update((current) => {
        const previous = current.sidebar.recentHomeSolos;
        const recentHomeSolos = rememberRecentHomeSolo(previous, scope);
        if (recentHomeSolos === previous) return current;
        return { ...current, sidebar: { ...current.sidebar, recentHomeSolos } };
      });
    },
    [update],
  );

  const setSidebarHiddenShelves = useCallback(
    (hiddenShelves: readonly SidebarOptionalShelf[]) => {
      update((current) => {
        const next = normalizeSidebarHiddenShelves(hiddenShelves);
        const previous = current.sidebar.hiddenShelves;
        if (next.length === previous.length && next.every((shelf, i) => shelf === previous[i])) {
          return current;
        }
        return { ...current, sidebar: { ...current.sidebar, hiddenShelves: next } };
      });
    },
    [update],
  );

  const setSidebarSoloMute = useCallback(
    (soloMute: boolean) => {
      update((current) => {
        if (current.sidebar.soloMute === soloMute) return current;
        return { ...current, sidebar: { ...current.sidebar, soloMute } };
      });
    },
    [update],
  );

  const setSidebarPreviewLines = useCallback(
    (previewLines: SidebarChatPreviewLines) => {
      update((current) => {
        if (current.sidebar.previewLines === previewLines) return current;
        return { ...current, sidebar: { ...current.sidebar, previewLines } };
      });
    },
    [update],
  );

  const setSidebarAutoSettleDays = useCallback(
    (autoSettleDays: SidebarAutoSettleDays) => {
      update((current) => {
        if (current.sidebar.autoSettleDays === autoSettleDays) return current;
        return { ...current, sidebar: { ...current.sidebar, autoSettleDays } };
      });
    },
    [update],
  );

  const setDatabaseViewTabDisplayMode = useCallback(
    (databaseId: string, mode: DatabaseViewTabDisplayMode) => {
      update((current) => {
        if (current.databaseViewTabs.displayModeByDatabaseId[databaseId] === mode) return current;
        return {
          ...current,
          databaseViewTabs: {
            ...current.databaseViewTabs,
            displayModeByDatabaseId: {
              ...current.databaseViewTabs.displayModeByDatabaseId,
              [databaseId]: mode,
            },
          },
        };
      });
    },
    [update],
  );

  const setDatabaseViewRuleBarOpen = useCallback(
    (viewId: string, open: boolean) => {
      update((current) => {
        if (current.databaseViewTabs.ruleBarOpenByViewId[viewId] === open) return current;
        const entries = Object.entries(current.databaseViewTabs.ruleBarOpenByViewId).filter(
          ([candidate]) => candidate !== viewId,
        );
        const next = Object.fromEntries([...entries.slice(-127), [viewId, open]]);
        return {
          ...current,
          databaseViewTabs: { ...current.databaseViewTabs, ruleBarOpenByViewId: next },
        };
      });
    },
    [update],
  );

  const recordRecentPageLeave = useCallback(
    (projectId: string | null, pageId: string, titleSnapshot: string): string => {
      const id = crypto.randomUUID();
      const lastOpenedAt = new Date().toISOString();
      let selectedId: string = id;
      update((current) => {
        const existing = current.recentPageSessions.find((session) => session.pageId === pageId);
        selectedId = existing?.id ?? id;
        return {
          ...current,
          recentPageSessions: recordRecentPageLeaveInPreferences(current.recentPageSessions, {
            id,
            projectId,
            pageId,
            titleSnapshot,
            lastOpenedAt,
          }),
        };
      });
      return selectedId;
    },
    [update],
  );

  return useMemo(
    () => ({
      sidebar: preferences.sidebar,
      databaseViewTabs: preferences.databaseViewTabs,
      recentPageSessions: preferences.recentPageSessions,
      setSidebarCollapsed,
      setSidebarWidth,
      setSidebarCollapsibleSectionCollapsed,
      setSidebarListExtraPages,
      setSidebarChatOrder,
      setSidebarOrganize,
      rememberHomeSolo,
      setSidebarHiddenShelves,
      setSidebarPreviewLines,
      setSidebarSoloMute,
      setSidebarAutoSettleDays,
      setDatabaseViewTabDisplayMode,
      setDatabaseViewRuleBarOpen,
      recordRecentPageLeave,
      flush,
    }),
    [
      flush,
      preferences,
      recordRecentPageLeave,
      setSidebarCollapsed,
      setSidebarCollapsibleSectionCollapsed,
      setSidebarListExtraPages,
      setSidebarChatOrder,
      setSidebarOrganize,
      rememberHomeSolo,
      setSidebarHiddenShelves,
      setSidebarPreviewLines,
      setSidebarSoloMute,
      setSidebarAutoSettleDays,
      setDatabaseViewTabDisplayMode,
      setDatabaseViewRuleBarOpen,
      setSidebarWidth,
    ],
  );
}

export const workbenchProfilePreferencesStorageKey = WORKBENCH_PROFILE_PREFERENCES_STORAGE_KEY;
export const legacyWorkbenchProfilePreferencesStorageKey =
  LEGACY_WORKBENCH_PROFILE_PREFERENCES_STORAGE_KEY;
