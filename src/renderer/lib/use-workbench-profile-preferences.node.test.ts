import { describe, expect, test } from "vite-plus/test";
import {
  legacyWorkbenchProfilePreferencesStorageKey,
  loadWorkbenchProfilePreferencesFromStorage,
  normalizeLegacyWorkbenchProfilePreferences,
  normalizeWorkbenchProfilePreferences,
  recordRecentPageLeaveInPreferences,
  workbenchProfilePreferencesStorageKey,
} from "./use-workbench-profile-preferences";

describe("Workbench profile preferences", () => {
  test("uses the default sidebar width only when storage has no valid explicit width", () => {
    expect(normalizeWorkbenchProfilePreferences(undefined).sidebar.width).toBe(288);
    expect(normalizeWorkbenchProfilePreferences({ sidebar: {} }).sidebar.width).toBe(288);
    expect(
      normalizeWorkbenchProfilePreferences({ sidebar: { width: Number.NaN } }).sidebar.width,
    ).toBe(288);
    expect(normalizeWorkbenchProfilePreferences({ sidebar: { width: 300 } }).sidebar.width).toBe(
      300,
    );
    expect(
      normalizeLegacyWorkbenchProfilePreferences({ sidebar: { width: 300 } }).sidebar.width,
    ).toBe(300);
  });

  test("fresh and malformed profile storage use the same default sidebar width", () => {
    const storage = (raw: string | null) => ({
      getItem: () => raw,
      setItem: () => {},
      removeItem: () => {},
    });
    expect(loadWorkbenchProfilePreferencesFromStorage(storage(null)).sidebar.width).toBe(288);
    expect(loadWorkbenchProfilePreferencesFromStorage(storage("malformed")).sidebar.width).toBe(
      288,
    );
  });

  test("normalizes persisted preferences at the storage boundary", () => {
    const preferences = normalizeWorkbenchProfilePreferences({
      viewsByProject: {
        "project-a": "calendar",
        "project-b": "unsupported",
      },
      sidebar: {
        collapsed: true,
        width: 9_000,
        collapsibleSections: {
          pinned: true,
          chats: true,
          "mod:focus@nodex-mods:today": true,
          "unknown:section": true,
        },
        listExtraPages: {
          pages: 2,
          chats: 0,
          projects: 1.5,
          pinned: "3",
          "project:alpha": 1,
          unknown: 4,
        },
        chatOrder: "manual",
        hiddenShelves: ["settled", "active", "working"],
        hiddenModSections: [
          "mod:focus@nodex-mods:today",
          "pinned",
          4,
          "mod:focus@nodex-mods:today",
        ],
        previewLines: 0,
        soloMute: "yes",
      },
      recentPageSessions: [
        {
          id: "recent-a",
          projectId: "project-a",
          pageId: "page-a",
          titleSnapshot: "Page A",
          lastOpenedAt: "2026-07-28T00:00:00.000Z",
        },
        { id: "invalid" },
      ],
      databaseViewTabs: {
        displayModeByDatabaseId: {
          "database-a": "icon_only",
          "database-b": "unsupported",
        },
        ruleBarOpenByViewId: {
          "view-a": true,
          "view-b": false,
          "view-invalid": "yes",
        },
      },
    });

    expect(preferences).not.toHaveProperty("viewsByProject");
    expect(preferences.sidebar).toEqual({
      collapsed: true,
      width: 520,
      collapsibleSections: {
        pinned: true,
        pages: false,
        projects: false,
        chats: true,
        // Lanes a stored Profile never chose start as a new one does: finished chats stay
        // folded, while Snoozed folds only the chats returning later.
        projectInboxes: false,
        active: false,
        working: false,
        snoozed: false,
        settled: true,
        "mod:focus@nodex-mods:today": true,
      },
      listExtraPages: { pages: 2, "project:alpha": 1 },
      chatOrder: "manual",
      // A Profile that never chose an arrangement keeps chats under their Projects.
      organize: "project",
      recentHomeSolos: [],
      // Active always shows, so only the lists that can hide stay hidden.
      hiddenShelves: ["working", "settled"],
      hiddenModSections: ["mod:focus@nodex-mods:today"],
      // Turning previews off is a choice of its own, not a missing value.
      previewLines: 0,
      // The solo and mute switches stay off until the person turns them on.
      soloMute: false,
      autoSettleDays: 7,
    });
    expect(preferences.recentPageSessions).toHaveLength(1);
    expect(preferences.databaseViewTabs.displayModeByDatabaseId).toEqual({
      "database-a": "icon_only",
    });
    expect(preferences.databaseViewTabs.ruleBarOpenByViewId).toEqual({
      "view-a": true,
      "view-b": false,
    });
  });

  test("loads the most recent distinct multi-place solo groups from Profile storage", () => {
    const mostRecent = ["beta", "alpha", null];
    const next = ["gamma", null];
    const third = ["delta", "epsilon"];
    const preferences = normalizeWorkbenchProfilePreferences({
      sidebar: {
        recentHomeSolos: [
          null,
          { kind: "invalid" },
          [],
          ["alpha"],
          mostRecent,
          ["gamma", 42, "gamma", null],
          ["alpha", "beta", null],
          third,
          ["old-a", "old-b"],
        ],
      },
    });

    expect(normalizeWorkbenchProfilePreferences(undefined).sidebar.recentHomeSolos).toEqual([]);
    expect(preferences.sidebar.recentHomeSolos).toEqual([mostRecent, next, third]);
  });

  test("orders chats by activity unless manual order was chosen", () => {
    expect(normalizeWorkbenchProfilePreferences(undefined).sidebar.chatOrder).toBe("activity");
    expect(
      normalizeWorkbenchProfilePreferences({ sidebar: { chatOrder: "created" } }).sidebar.chatOrder,
    ).toBe("activity");
    expect(
      normalizeWorkbenchProfilePreferences({ sidebar: { chatOrder: "manual" } }).sidebar.chatOrder,
    ).toBe("manual");
  });

  test("drops retired Database presentation preferences", () => {
    const preferences = normalizeLegacyWorkbenchProfilePreferences({
      dbViewPrefsByProject: {
        "project-a": {
          list: {
            rules: {
              filter: {
                any: [
                  {
                    all: [
                      {
                        field: "priority",
                        op: "in",
                        values: ["p4-later", "p3-low"],
                        includeEmpty: false,
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    });

    expect(preferences).not.toHaveProperty("dbViewPrefsByProject");
  });

  test("retains v1 profile preferences when the v2 write fails", () => {
    const values = new Map<string, string>([
      [
        legacyWorkbenchProfilePreferencesStorageKey,
        JSON.stringify({
          dbViewPrefsByProject: {
            "project-a": {
              list: {
                rules: {
                  filter: {
                    any: [
                      {
                        all: [
                          {
                            field: "priority",
                            op: "in",
                            values: ["p4-later"],
                            includeEmpty: false,
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          },
        }),
      ],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === workbenchProfilePreferencesStorageKey) {
          throw new Error("storage full");
        }
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };

    const loaded = loadWorkbenchProfilePreferencesFromStorage(storage);

    expect(loaded).not.toHaveProperty("dbViewPrefsByProject");
    expect(values.has(workbenchProfilePreferencesStorageKey)).toBe(false);
    expect(values.has(legacyWorkbenchProfilePreferencesStorageKey)).toBe(true);
  });

  test.each([
    ["project-a", "project-a"],
    [null, null],
    ["project-a", null],
  ])(
    "preserves recent Page identity when presentation changes from %s to %s",
    (previousProjectId, projectId) => {
      const recent = recordRecentPageLeaveInPreferences(
        [
          {
            id: "stable-session",
            projectId: previousProjectId,
            pageId: "page-a",
            titleSnapshot: "Old title",
            lastOpenedAt: "2026-07-27T00:00:00.000Z",
          },
        ],
        {
          id: "unused-new-id",
          projectId,
          pageId: "page-a",
          titleSnapshot: "New title",
          lastOpenedAt: "2026-07-28T00:00:00.000Z",
        },
      );

      expect(recent).toEqual([
        {
          id: "stable-session",
          projectId,
          pageId: "page-a",
          titleSnapshot: "New title",
          lastOpenedAt: "2026-07-28T00:00:00.000Z",
        },
      ]);
    },
  );

  test("keeps the recent Page list bounded", () => {
    const existing = Array.from({ length: 10 }, (_, index) => ({
      id: `recent-${index}`,
      projectId: "project-a",
      pageId: `page-${index}`,
      titleSnapshot: `Page ${index}`,
      lastOpenedAt: "2026-07-27T00:00:00.000Z",
    }));

    const recent = recordRecentPageLeaveInPreferences(existing, {
      id: "new-recent",
      projectId: "project-b",
      pageId: "new-page",
      titleSnapshot: "New Page",
      lastOpenedAt: "2026-07-28T00:00:00.000Z",
    });

    expect(recent).toHaveLength(10);
    expect(recent[0]?.id).toBe("new-recent");
    expect(recent.some((session) => session.id === "recent-9")).toBe(false);
  });
});
