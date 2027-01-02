import { describe, expect, test } from "vite-plus/test";
import { WorkbenchSceneSnapshotSchema } from "./schemas/workbench-scene";
import {
  flattenWorkbenchPanelTabIds,
  getWorkbenchPanelActiveLeaf,
  listWorkbenchPanelLeaves,
  moveWorkbenchPanelTab,
} from "./workbench-panel-layout";
import { LIBRARY_INBOX, projectInbox } from "./inbox";
import {
  CUSTOMIZE_SCENE_OWNER,
  WORKBENCH_SCENE_MAX_PANEL_SURFACES,
  WORKBENCH_SCENE_VERSION,
  activateWorkbenchSceneSurface,
  cloneWorkbenchSceneLayoutForNewWindow,
  collectWorkbenchScenePresentedPageIds,
  createWorkbenchSceneSurface,
  enforceWorkbenchSessionReviewEligibility,
  getWorkbenchSurfaceReuseKey,
  makeWorkbenchSceneKey,
  makeWorkbenchBrowserConversationId,
  resolveWorkbenchBrowserOwner,
  materializeInitialWorkbenchScene,
  mergeWorkbenchSceneLeaf,
  migrateWorkbenchSceneV1ToV4,
  migrateWorkbenchSceneV2ToV4,
  migrateWorkbenchSceneV3ToV4,
  migrateWorkbenchSceneV4ToV5,
  normalizeWorkbenchScene,
  patchWorkbenchScenePanel,
  inboxSurface,
  isWorkbenchScenePanelSurfaceAllowed,
  INBOX_SCENE_OWNER,
  LIBRARY_SCENE_OWNER,
  removeWorkbenchSceneSurface,
  reorderWorkbenchSceneSurfaces,
  splitWorkbenchSceneLeaf,
  type WorkbenchSceneIdentityFactory,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
  type WorkbenchSceneSnapshotV1,
  type WorkbenchSceneSnapshotV2,
  type WorkbenchSceneSnapshotV4,
  type WorkbenchSurfaceDescriptor,
  type WorkbenchSurfaceDescriptorV3,
} from "./workbench-scene";

function identityFactory(prefix: string): WorkbenchSceneIdentityFactory {
  let next = 0;
  return {
    createId(kind) {
      next += 1;
      return `${prefix}:${kind}:${next}`;
    },
  };
}

function projectScene(): WorkbenchSceneSnapshot {
  return materializeInitialWorkbenchScene(
    { kind: "project", projectId: "project-1" },
    {
      identityFactory: identityFactory("project"),
      touchedAt: "2026-07-31T00:00:00.000Z",
    },
  );
}

function browserSurface(id = "browser-surface"): WorkbenchSurfaceDescriptor {
  return {
    id,
    kind: "browser",
    titleSnapshot: "Browser",
    config: {
      browserTabId: "browser-runtime-1",
      browserStorageId: "browser-storage-1",
      url: "https://example.com",
    },
    stateKey: 0,
    state: null,
  };
}

function protectedPrimary(scene: WorkbenchSceneSnapshot): WorkbenchSurfaceDescriptor {
  if (!scene.primary) throw new Error("Expected a protected Scene primary");
  return scene.primary;
}

const projectDatabase = (id: string): WorkbenchSurfaceDescriptor => ({
  id,
  kind: "db_view",
  titleSnapshot: "Database",
  config: {
    routingContext: { kind: "project", projectId: "project-1" },
    target: { kind: "project-default" },
  },
  stateKey: 0,
  state: null,
});

/** Before v8 a Project Scene's Home was its default Database View. */
function databaseHome(scene: WorkbenchSceneSnapshot): WorkbenchSceneSnapshot {
  return { ...scene, primary: projectDatabase(protectedPrimary(scene).id) };
}

function sceneV2Fields(
  scene: WorkbenchSceneSnapshot,
): Omit<WorkbenchSceneSnapshotV2, "version" | "agentDock"> {
  if (scene.owner.kind !== "project" && scene.owner.kind !== "session") {
    throw new Error("Scene v2 only supported Projects and Sessions");
  }
  return {
    owner: scene.owner,
    primary: toLegacySurface(protectedPrimary(scene)),
    panelSurfacesById: Object.fromEntries(
      Object.entries(scene.panelSurfacesById).map(([surfaceId, surface]) => [
        surfaceId,
        toLegacySurface(surface),
      ]),
    ),
    panel: scene.panel,
    touchedAt: scene.touchedAt,
  };
}

function toLegacySurface(surface: WorkbenchSurfaceDescriptor): WorkbenchSurfaceDescriptorV3 {
  if (
    surface.kind === "image_editor" ||
    surface.kind === "page_file" ||
    surface.kind === "skill" ||
    surface.kind === "customize" ||
    surface.kind === "instruction" ||
    surface.kind === "system_prompt" ||
    surface.kind === "instruction_file" ||
    surface.kind === "agent_instructions" ||
    surface.kind === "plugin"
  ) {
    throw new Error(`Scene v3 did not support ${surface.kind} surfaces`);
  }
  if (
    surface.kind !== "db_view" &&
    surface.kind !== "page_stage" &&
    surface.kind !== "canvas_stage"
  ) {
    return surface;
  }
  if (surface.kind === "page_stage") {
    return { ...surface, config: { ...surface.config, projectId: "project-1" } };
  }
  if (surface.config.routingContext.kind !== "project") {
    throw new Error("Legacy Scenes only carried Project resource surfaces");
  }
  const { routingContext, ...config } = surface.config;
  return {
    ...surface,
    config: {
      ...config,
      projectId: routingContext.projectId,
      ...(surface.kind === "db_view" ? { view: "board" as const } : {}),
    },
  } as WorkbenchSurfaceDescriptorV3;
}

describe("WorkbenchScene", () => {
  test("materializes Project and Session owner-root primary surfaces", () => {
    const project = projectScene();
    const session = materializeInitialWorkbenchScene(
      { kind: "session", sessionId: "session-1" },
      {
        identityFactory: identityFactory("session"),
        touchedAt: "2026-07-31T00:00:00.000Z",
      },
    );

    // A Project's Home is its own Inbox.
    expect(project.primary).toMatchObject({
      kind: "inbox",
      titleSnapshot: "Inbox",
      config: { scope: { kind: "project", projectId: "project-1" } },
    });
    expect(session.primary).toMatchObject({
      kind: "conversation",
      config: { sessionId: "session-1" },
    });
    expect(project.panel.collapsed).toBe(false);
    expect(project.panel.size.fullWidth).toBe(true);
    expect(project.panel.layout.root).toMatchObject({
      type: "leaf",
      tabIds: [protectedPrimary(project).id],
      activeTabId: protectedPrimary(project).id,
    });
    expect(project.composerOverlay).toEqual({ visible: true });
    expect(session.composerOverlay).toEqual({ visible: true });
    expect(project.agentDock).toMatchObject({ binding: { kind: "new" } });
    expect(session.panel.collapsed).toBe(true);
    expect(session.agentDock).toBeNull();
    expect(makeWorkbenchSceneKey(project.owner)).toBe("project:project-1");
    expect(makeWorkbenchSceneKey(session.owner)).toBe("session:session-1");
    const library = materializeInitialWorkbenchScene(LIBRARY_SCENE_OWNER);
    expect(library.primary).toBeNull();
    expect(library.panelSurfacesById).toEqual({});
    expect(library.panel.collapsed).toBe(false);
    expect(library.panel.size.fullWidth).toBe(true);
    expect(library.composerOverlay.visible).toBe(false);
    expect(library.agentDock).toBeNull();
    expect(makeWorkbenchSceneKey(library.owner)).toBe("library");
    expect(WorkbenchSceneSnapshotSchema.parse(project)).toEqual(project);
    expect(WorkbenchSceneSnapshotSchema.parse(session)).toEqual(session);
    expect(WorkbenchSceneSnapshotSchema.parse(library)).toEqual(library);
  });

  test.each([
    { kind: "session", sessionId: "session-1" },
    { kind: "session", sessionId: "session:browser-requests" },
    { kind: "project", projectId: "project-1" },
    { kind: "project", projectId: "project:nested-id" },
  ] satisfies WorkbenchSceneOwner[])("round-trips a Browser owner: %j", (owner) => {
    expect(resolveWorkbenchBrowserOwner(makeWorkbenchBrowserConversationId(owner))).toEqual(owner);
  });

  test.each(["", "project:", "library", "inbox"])(
    "does not resolve a Browser owner from %j",
    (conversationId) => {
      expect(resolveWorkbenchBrowserOwner(conversationId)).toBeNull();
    },
  );

  test("the Library Inbox is the Home of its own Scene, with Library content beside it", () => {
    const inbox = materializeInitialWorkbenchScene(INBOX_SCENE_OWNER, {
      identityFactory: identityFactory("inbox"),
    });
    const home = protectedPrimary(inbox);
    expect(makeWorkbenchSceneKey(inbox.owner)).toBe("inbox");
    expect(home).toEqual(inboxSurface(home.id, LIBRARY_INBOX));
    expect(inbox.panel.layout.root).toMatchObject({ type: "leaf", tabIds: [home.id] });
    expect(inbox.composerOverlay.visible).toBe(false);
    expect(inbox.agentDock).toBeNull();

    const libraryPage: WorkbenchSurfaceDescriptor = {
      id: "library-page",
      kind: "page_stage",
      titleSnapshot: "Note",
      config: { pageId: "page-1" },
      stateKey: 0,
      state: null,
    };
    const withPage = createWorkbenchSceneSurface(inbox, { surface: libraryPage });
    expect(withPage.panel.layout.root).toMatchObject({
      tabIds: [home.id, "library-page"],
    });
    expect(WorkbenchSceneSnapshotSchema.parse(withPage)).toEqual(withPage);

    // Only Library content opens beside the Library Inbox.
    expect(createWorkbenchSceneSurface(inbox, { surface: browserSurface() })).toBe(inbox);
    // The Inbox Home cannot be closed.
    expect(removeWorkbenchSceneSurface(withPage, home.id)).toBe(withPage);
    expect(
      WorkbenchSceneSnapshotSchema.safeParse({
        ...inbox,
        primary: inboxSurface(home.id, projectInbox("project-1")),
      }).success,
    ).toBe(false);
  });

  test("a v8 Scene keeps its tabs as the Library Scene and names its Project Inbox", () => {
    const project = projectScene();
    const library = createWorkbenchSceneSurface(
      materializeInitialWorkbenchScene(LIBRARY_SCENE_OWNER, {
        identityFactory: identityFactory("library"),
      }),
      {
        surface: {
          id: "library-page",
          kind: "page_stage",
          titleSnapshot: "Note",
          config: { pageId: "page-1" },
          stateKey: 0,
          state: null,
        },
      },
    );
    const savedProject = {
      ...project,
      version: 8,
      primary: { ...protectedPrimary(project), config: { projectId: "project-1" } },
    };
    const savedLibrary = { ...library, version: 8, owner: { kind: "pages" } };

    expect(WorkbenchSceneSnapshotSchema.parse(savedProject)).toEqual(project);
    expect(WorkbenchSceneSnapshotSchema.parse(savedLibrary)).toEqual(library);
  });

  describe("a saved bottom panel", () => {
    const terminal = (id: string): WorkbenchSurfaceDescriptor => ({
      id,
      kind: "terminal",
      titleSnapshot: "Terminal",
      config: {
        terminalSessionId: `${id}:shell`,
        context: { kind: "session", sessionId: "session-1" },
      },
      stateKey: 0,
      state: null,
    });
    const leaf = (id: string, tabIds: string[], activeTabId = tabIds[0] ?? null) => ({
      version: 2,
      root: { id, type: "leaf", tabIds, activeTabId, mruTabIds: activeTabId ? [activeTabId] : [] },
      activeLeafId: id,
      mruLeafIds: [id],
      maximizedLeafId: null,
    });
    const saved = (input: {
      readonly right: string[];
      readonly bottom: string[];
      readonly bottomActive?: string;
      readonly rightCollapsed: boolean;
    }) => {
      const { panel: _panel, ...scene } = materializeInitialWorkbenchScene(
        { kind: "session", sessionId: "session-1" },
        { identityFactory: identityFactory("session") },
      );
      return {
        ...scene,
        version: 11,
        panelSurfacesById: Object.fromEntries(
          [...input.right, ...input.bottom].map((id) => [
            id,
            id.startsWith("shell") ? terminal(id) : browserSurface(id),
          ]),
        ),
        panels: {
          right: {
            collapsed: input.rightCollapsed,
            size: { widthPx: 480, fullWidth: false },
            layout: leaf("right-leaf", input.right),
          },
          bottom: {
            collapsed: false,
            size: { heightPx: 280 },
            layout: leaf("bottom-leaf", input.bottom, input.bottomActive),
          },
        },
        lastFocusedPanelId: "bottom",
      };
    };

    test("moves its tabs behind the content tabs, keeping what shows and the shells they run", () => {
      const migrated = WorkbenchSceneSnapshotSchema.parse(
        saved({ right: ["page-a"], bottom: ["shell-1", "shell-2"], rightCollapsed: true }),
      );

      expect(migrated.version).toBe(WORKBENCH_SCENE_VERSION);
      expect(migrated.panel).toMatchObject({ collapsed: true, size: { widthPx: 480 } });
      expect(migrated.panel.layout.root).toMatchObject({
        tabIds: ["page-a", "shell-1", "shell-2"],
        activeTabId: "page-a",
      });
      expect(migrated.panelSurfacesById["shell-2"]).toEqual(terminal("shell-2"));
      expect(migrated).not.toHaveProperty("panels");
      expect(WorkbenchSceneSnapshotSchema.parse(migrated)).toEqual(migrated);
    });

    test("leaves its own tab selected when the content panel was empty", () => {
      const migrated = WorkbenchSceneSnapshotSchema.parse(
        saved({
          right: [],
          bottom: ["shell-1", "shell-2"],
          bottomActive: "shell-2",
          rightCollapsed: true,
        }),
      );

      expect(migrated.panel.collapsed).toBe(true);
      expect(migrated.panel.layout.root).toMatchObject({
        tabIds: ["shell-1", "shell-2"],
        activeTabId: "shell-2",
      });
    });
  });

  test("owns each panel surface exactly once and never allows closing primary", () => {
    const initial = projectScene();
    const withBrowser = createWorkbenchSceneSurface(initial, {
      surface: browserSurface(),
    });

    expect(withBrowser.panelSurfacesById["browser-surface"]).toEqual(browserSurface());
    expect(withBrowser.panel.layout.root).toMatchObject({
      type: "leaf",
      tabIds: [protectedPrimary(initial).id, "browser-surface"],
    });
    expect(WorkbenchSceneSnapshotSchema.parse(withBrowser)).toEqual(withBrowser);
    expect(
      createWorkbenchSceneSurface(withBrowser, {
        surface: browserSurface(),
      }),
    ).toBe(withBrowser);
  });

  test("a saved Database Home becomes the Project's Inbox in the same place", () => {
    const saved = { ...databaseHome(projectScene()), version: 7 };

    const migrated = WorkbenchSceneSnapshotSchema.parse(saved);

    expect(migrated.version).toBe(WORKBENCH_SCENE_VERSION);
    expect(migrated.primary).toEqual(
      inboxSurface(protectedPrimary(migrated).id, projectInbox("project-1")),
    );
    expect(migrated.primary?.id).toBe(saved.primary?.id);
    expect(migrated.panel).toEqual(saved.panel);
    // A current Project Scene keeps only its Inbox as Home; a Database View is an ordinary tab.
    expect(WorkbenchSceneSnapshotSchema.safeParse(databaseHome(projectScene())).success).toBe(
      false,
    );
    const withBoard = createWorkbenchSceneSurface(projectScene(), {
      surface: projectDatabase("board"),
    });
    expect(WorkbenchSceneSnapshotSchema.parse(withBoard)).toEqual(withBoard);
  });

  test("persists image editors only through stable asset locators", () => {
    const session = materializeInitialWorkbenchScene({
      kind: "session",
      sessionId: "session-image",
    });
    const imageSurface = {
      id: "image-editor-surface",
      kind: "image_editor",
      titleSnapshot: "User attachment",
      config: {
        availableImageCount: 1,
        composerTarget: {
          channelId: "AppScope:app/ThreadScope:session:session-image::root",
          placement: "root",
        },
        entrypoint: "image_click",
        imageSource: "uploaded",
        images: [
          {
            id: "attachment-1",
            alt: "User attachment",
            source: "uploaded",
            attachmentId: "attachment-1",
            locator: {
              kind: "managed",
              source: "nodex://assets/image-1",
            },
          },
        ],
        initialImageId: "attachment-1",
        initialPlaygroundTool: "navigate",
        initialView: "single",
        projectId: null,
        threadId: null,
        tooltip: "User attachment",
      },
      stateKey: 0,
      state: null,
    };
    const durable = createWorkbenchSceneSurface(session, {
      surface: imageSurface as WorkbenchSurfaceDescriptor,
    });

    expect(WorkbenchSceneSnapshotSchema.parse(durable)).toEqual(durable);
    expect(getWorkbenchSurfaceReuseKey(imageSurface as WorkbenchSurfaceDescriptor)).toBeNull();

    const unsafe = structuredClone(durable) as unknown as Record<string, unknown>;
    const unsafeSurface = (unsafe.panelSurfacesById as Record<string, Record<string, unknown>>)[
      imageSurface.id
    ]!;
    const unsafeConfig = unsafeSurface.config as Record<string, unknown>;
    const unsafeImages = unsafeConfig.images as Array<Record<string, unknown>>;
    unsafeImages[0] = {
      ...unsafeImages[0],
      locator: { kind: "remote", url: "data:image/png;base64,AA==" },
    };
    expect(() => WorkbenchSceneSnapshotSchema.parse(unsafe)).toThrow();

    const malformedManaged = structuredClone(durable) as unknown as Record<string, unknown>;
    const malformedSurface = (
      malformedManaged.panelSurfacesById as Record<string, Record<string, unknown>>
    )[imageSurface.id]!;
    const malformedConfig = malformedSurface.config as Record<string, unknown>;
    const malformedImages = malformedConfig.images as Array<Record<string, unknown>>;
    malformedImages[0] = {
      ...malformedImages[0],
      locator: { kind: "managed", source: "nodex://assets/folder/image.png" },
    };
    expect(() => WorkbenchSceneSnapshotSchema.parse(malformedManaged)).toThrow();
  });

  test("treats every Pages surface as ordinary and permits an empty tablist", () => {
    const pages = materializeInitialWorkbenchScene(LIBRARY_SCENE_OWNER, {
      identityFactory: identityFactory("library"),
    });
    const withPage = createWorkbenchSceneSurface(pages, {
      surface: {
        id: "library-page",
        kind: "page_stage",
        titleSnapshot: "Library Page",
        config: {
          pageId: "page:library",
        },
        stateKey: 0,
        state: null,
      },
    });

    expect(withPage.primary).toBeNull();
    expect(withPage.panelSurfacesById["library-page"]).toBeDefined();
    expect(WorkbenchSceneSnapshotSchema.parse(withPage)).toEqual(withPage);

    const empty = removeWorkbenchSceneSurface(withPage, "library-page");
    expect(empty.panelSurfacesById).toEqual({});
    expect(WorkbenchSceneSnapshotSchema.parse(empty)).toEqual(empty);
  });

  test("keeps Scene close selection at the active tab's physical index", () => {
    const withMiddle = createWorkbenchSceneSurface(projectScene(), {
      surface: browserSurface("middle-browser"),
    });
    const withRight = createWorkbenchSceneSurface(withMiddle, {
      surface: {
        id: "right-page",
        kind: "page_stage",
        titleSnapshot: "Right Page",
        config: {
          pageId: "page:right",
        },
        stateKey: 0,
        state: null,
      },
    });
    const leafId = withRight.panel.layout.activeLeafId;
    const middleActive = activateWorkbenchSceneSurface(withRight, leafId, "middle-browser");

    const removed = removeWorkbenchSceneSurface(middleActive, "middle-browser");

    expect(getWorkbenchPanelActiveLeaf(removed.panel.layout).activeTabId).toBe("right-page");
  });

  test("collects Page presence only from visible active Scene tabs", () => {
    const pageSurface: WorkbenchSurfaceDescriptor = {
      id: "visible-page",
      kind: "page_stage",
      titleSnapshot: "Visible Page",
      config: {
        pageId: "page:visible",
      },
      stateKey: 0,
      state: null,
    };
    const withPage = createWorkbenchSceneSurface(projectScene(), {
      surface: pageSurface,
    });

    expect([...collectWorkbenchScenePresentedPageIds(withPage)]).toEqual(["page:visible"]);

    const withBackgroundPage = createWorkbenchSceneSurface(withPage, {
      surface: browserSurface(),
    });
    expect([...collectWorkbenchScenePresentedPageIds(withBackgroundPage)]).toEqual([]);

    const session = createWorkbenchSceneSurface(
      materializeInitialWorkbenchScene({ kind: "session", sessionId: "session-1" }),
      { surface: pageSurface },
    );
    expect([...collectWorkbenchScenePresentedPageIds(session)]).toEqual(["page:visible"]);
    const collapsed = patchWorkbenchScenePanel(session, { collapsed: true });
    expect([...collectWorkbenchScenePresentedPageIds(collapsed)]).toEqual([]);
  });

  test("keeps a migrated Resource primary when the Pages surface cap is full", () => {
    const seed = projectScene();
    const primary = protectedPrimary(seed);
    const surfaces = Object.fromEntries(
      Array.from({ length: WORKBENCH_SCENE_MAX_PANEL_SURFACES }, (_, index) => {
        const id = String(index + 1);
        return [
          id,
          {
            id,
            kind: "page_stage" as const,
            titleSnapshot: `Page ${index}`,
            config: {
              pageId: `page:${index}`,
            },
            stateKey: 0,
            state: null,
          },
        ];
      }),
    );
    const root = seed.panel.layout.root;
    if (root.type !== "leaf") throw new Error("Expected one right panel leaf");
    const legacy: WorkbenchSceneSnapshotV4 = {
      ...seed,
      version: 4,
      owner: {
        kind: "resource",
        root: { kind: "page", pageId: "page:root" },
      },
      primary: {
        ...primary,
        id: "library-root",
        kind: "page_stage",
        config: {
          pageId: "page:root",
        },
      },
      panelSurfacesById: surfaces,
      panel: {
        ...seed.panel,
        layout: {
          ...seed.panel.layout,
          root: {
            ...root,
            tabIds: ["library-root", ...Object.keys(surfaces)],
            activeTabId: "library-root",
          },
        },
      },
      composerOverlay: { visible: false },
      agentDock: null,
    };

    const migrated = migrateWorkbenchSceneV4ToV5(legacy);

    expect(Object.keys(migrated.panelSurfacesById)).toHaveLength(
      WORKBENCH_SCENE_MAX_PANEL_SURFACES,
    );
    expect(migrated.panelSurfacesById["library-root"]).toBeDefined();
    expect(flattenWorkbenchPanelTabIds(migrated.panel.layout)).toContain("library-root");
    expect(WorkbenchSceneSnapshotSchema.parse(migrated)).toEqual(migrated);
  });

  test("keeps Pages from a legacy Resource Scene and drops Browser tabs", () => {
    const seed = projectScene();
    const primary = protectedPrimary(seed);
    const root = seed.panel.layout.root;
    if (root.type !== "leaf") throw new Error("Expected one right panel leaf");
    const legacy: WorkbenchSceneSnapshotV4 = {
      ...seed,
      version: 4,
      owner: {
        kind: "resource",
        root: { kind: "page", pageId: "page:root" },
      },
      primary: {
        ...primary,
        id: "library-root",
        kind: "page_stage",
        config: {
          pageId: "page:root",
        },
      },
      panelSurfacesById: {
        "project-page": {
          id: "project-page",
          kind: "page_stage",
          titleSnapshot: "Project Page",
          config: {
            pageId: "page:project",
          },
          stateKey: 0,
          state: null,
        },
        browser: browserSurface("browser"),
      },
      panel: {
        ...seed.panel,
        layout: {
          ...seed.panel.layout,
          root: {
            ...root,
            tabIds: ["library-root", "project-page", "browser"],
            activeTabId: "project-page",
          },
        },
      },
      composerOverlay: { visible: false },
      agentDock: null,
    };

    const migrated = migrateWorkbenchSceneV4ToV5(legacy);

    expect(Object.keys(migrated.panelSurfacesById)).toEqual(["library-root", "project-page"]);
    expect(flattenWorkbenchPanelTabIds(migrated.panel.layout)).toEqual([
      "library-root",
      "project-page",
    ]);
    expect(WorkbenchSceneSnapshotSchema.parse(migrated)).toEqual(migrated);
  });

  test("rejects owner-root primary mismatches and tabs without a surface", () => {
    const project = projectScene();
    const mismatched = {
      ...project,
      owner: { kind: "project", projectId: "project-2" },
    };
    expect(() => WorkbenchSceneSnapshotSchema.parse(mismatched)).toThrow();

    const withBrowser = createWorkbenchSceneSurface(project, {
      surface: browserSurface(),
    });
    const orphaned = {
      ...withBrowser,
      panelSurfacesById: {},
    };
    expect(() => WorkbenchSceneSnapshotSchema.parse(orphaned)).toThrow();
  });

  test.each(["left", "right"] as const)(
    "retains Session content on the %s through schema, normalization and cloning",
    (side) => {
      const initial = materializeInitialWorkbenchScene({ kind: "session", sessionId: "session-1" });
      expect(initial.panel).not.toHaveProperty("side");
      const placed = patchWorkbenchScenePanel(initial, { side });
      const restored = normalizeWorkbenchScene(WorkbenchSceneSnapshotSchema.parse(placed));
      const cloned = cloneWorkbenchSceneLayoutForNewWindow(
        { scenesByOwnerKey: { "session:session-1": restored } },
        identityFactory("side-clone"),
      ).scenesByOwnerKey["session:session-1"]!;

      expect(restored.panel.side).toBe(side);
      expect(cloned.panel.side).toBe(side);
      expect(WorkbenchSceneSnapshotSchema.parse(cloned)).toEqual(cloned);
      expect(
        WorkbenchSceneSnapshotSchema.safeParse({
          ...placed,
          panel: { ...placed.panel, side: "up" },
        }).success,
      ).toBe(false);
    },
  );

  test.each([
    { kind: "project", projectId: "project-1" },
    INBOX_SCENE_OWNER,
    LIBRARY_SCENE_OWNER,
  ] as const)(
    "strips physical side from $kind Scenes and preserves their full-width stack",
    (owner) => {
      const initial = materializeInitialWorkbenchScene(owner);
      const restored = normalizeWorkbenchScene({
        ...initial,
        panel: { ...initial.panel, side: "left" },
      });
      const patched = patchWorkbenchScenePanel(restored, {
        side: "left",
        collapsed: true,
      });

      expect(restored.panel).not.toHaveProperty("side");
      expect(patched.panel).not.toHaveProperty("side");
      expect(patched.panel).toMatchObject({ collapsed: false, size: { fullWidth: true } });
      expect(WorkbenchSceneSnapshotSchema.parse(patched)).toEqual(patched);
    },
  );

  test.each([false, true])(
    "collapse and reopen preserve fullWidth=%s for a Session",
    (fullWidth) => {
      const initial = materializeInitialWorkbenchScene({ kind: "session", sessionId: "session-1" });
      const open = patchWorkbenchScenePanel(initial, {
        collapsed: false,
        size: { fullWidth },
      });
      const collapsed = patchWorkbenchScenePanel(open, { collapsed: true });
      const restored = normalizeWorkbenchScene(WorkbenchSceneSnapshotSchema.parse(collapsed));
      const reopened = patchWorkbenchScenePanel(restored, { collapsed: false });

      expect(restored.panel).toMatchObject({ collapsed: true, size: { fullWidth } });
      expect(reopened.panel).toMatchObject({ collapsed: false, size: { fullWidth } });
      const hidden = patchWorkbenchScenePanel(reopened, {
        collapsed: true,
        size: { fullWidth: false },
      });
      expect(hidden.panel).toMatchObject({ collapsed: true, size: { fullWidth: false } });
    },
  );

  test("keeps a Project right surface stack open and full width", () => {
    const project = projectScene();
    const maximized = patchWorkbenchScenePanel(project, {
      collapsed: false,
      size: { fullWidth: true },
    });
    const collapsed = patchWorkbenchScenePanel(maximized, {
      collapsed: true,
    });

    expect(maximized.panel.size.fullWidth).toBe(true);
    expect(collapsed.panel.collapsed).toBe(false);
    expect(collapsed.panel.size.fullWidth).toBe(true);
  });

  test("a Project keeps the group the person activates beside its Home group", () => {
    const withBrowser = createWorkbenchSceneSurface(projectScene(), {
      surface: browserSurface(),
    });
    const homeLeafId = withBrowser.panel.layout.activeLeafId;
    const split = splitWorkbenchSceneLeaf(withBrowser, {
      leafId: homeLeafId,
      side: "right",
      surfaceId: "browser-surface",
    });
    const siblingLeafId = listWorkbenchPanelLeaves(split.panel.layout).find(
      (leaf) => leaf.id !== homeLeafId,
    )!.id;

    const home = activateWorkbenchSceneSurface(split, homeLeafId);
    const sibling = activateWorkbenchSceneSurface(home, siblingLeafId);

    expect(home.panel.layout.activeLeafId).toBe(homeLeafId);
    expect(sibling.panel.layout.activeLeafId).toBe(siblingLeafId);
    expect(sibling.panel.layout.root).toMatchObject({
      first: { tabIds: [protectedPrimary(split).id] },
    });
  });

  test("protects the Project root surface through panel mutations", () => {
    const initial = createWorkbenchSceneSurface(projectScene(), {
      surface: browserSurface(),
    });
    const rootLeafId = initial.panel.layout.activeLeafId;

    expect(removeWorkbenchSceneSurface(initial, protectedPrimary(initial).id)).toBe(initial);
    expect(
      splitWorkbenchSceneLeaf(initial, {
        leafId: rootLeafId,
        side: "right",
        surfaceId: protectedPrimary(initial).id,
      }),
    ).toBe(initial);
    expect(
      mergeWorkbenchSceneLeaf(initial, {
        leafId: rootLeafId,
      }),
    ).toBe(initial);

    const reordered = reorderWorkbenchSceneSurfaces(initial, {
      leafId: rootLeafId,
      orderedSurfaceIds: ["browser-surface", protectedPrimary(initial).id],
    });
    expect(reordered.panel.layout.root).toMatchObject({
      type: "leaf",
      tabIds: [protectedPrimary(initial).id, "browser-surface"],
    });
    expect(WorkbenchSceneSnapshotSchema.parse(reordered)).toEqual(reordered);
  });

  test("migrates an active Project Conversation surface into Agent Dock", () => {
    const current = databaseHome(projectScene());
    if (current.panel.layout.root.type !== "leaf") {
      throw new Error("Expected a single Project root leaf");
    }
    const withoutDock = sceneV2Fields(current);
    const legacy: WorkbenchSceneSnapshotV1 = {
      ...withoutDock,
      version: 1,
      panelSurfacesById: {
        "conversation-1": {
          id: "conversation-1",
          kind: "conversation",
          titleSnapshot: "Investigate",
          config: { sessionId: "session-1" },
          stateKey: 0,
          state: null,
        },
      },
      panel: {
        ...current.panel,
        collapsed: true,
        size: { ...current.panel.size, fullWidth: false },
        layout: {
          ...current.panel.layout,
          root: {
            ...current.panel.layout.root,
            tabIds: ["conversation-1"],
            activeTabId: "conversation-1",
            mruTabIds: ["conversation-1"],
          },
        },
      },
    };

    const canonical = migrateWorkbenchSceneV1ToV4(legacy);

    expect(canonical.version).toBe(4);
    expect(canonical.composerOverlay).toEqual({ visible: true });
    expect(canonical.agentDock).toEqual({
      binding: { kind: "session", sessionId: "session-1" },
      newDraftId: `agent-draft:${canonical.primary.id}`,
    });
    const currentSnapshot = WorkbenchSceneSnapshotSchema.parse(canonical);
    expect(currentSnapshot.version).toBe(WORKBENCH_SCENE_VERSION);
    expect(currentSnapshot.primary?.kind).toBe("inbox");
    expect(WorkbenchSceneSnapshotSchema.parse(legacy)).toEqual(currentSnapshot);
  });

  test("migrates v2 composer visibility into the shared Scene presentation", () => {
    const project = projectScene();
    const legacyProject: WorkbenchSceneSnapshotV2 = {
      ...sceneV2Fields(project),
      version: 2,
      agentDock: {
        ...project.agentDock!,
        visible: false,
      },
    };
    const session = materializeInitialWorkbenchScene({
      kind: "session",
      sessionId: "session-1",
    });
    const legacySession: WorkbenchSceneSnapshotV2 = {
      ...sceneV2Fields(session),
      version: 2,
      agentDock: null,
    };

    expect(migrateWorkbenchSceneV2ToV4(legacyProject).composerOverlay).toEqual({ visible: false });
    expect(migrateWorkbenchSceneV2ToV4(legacySession).composerOverlay).toEqual({ visible: true });
  });

  test("migrates v3 resource configs to explicit Project access", () => {
    const current = databaseHome(projectScene());
    if (current.owner.kind !== "project") {
      throw new Error("Expected a Project Scene");
    }
    const legacy = {
      ...current,
      version: 3 as const,
      owner: current.owner,
      primary: toLegacySurface(protectedPrimary(current)),
      panelSurfacesById: Object.fromEntries(
        Object.entries(current.panelSurfacesById).map(([id, surface]) => [
          id,
          toLegacySurface(surface),
        ]),
      ),
    };

    const migrated = migrateWorkbenchSceneV3ToV4(legacy);

    expect(migrated.primary).toMatchObject({
      kind: "db_view",
      config: {
        routingContext: { kind: "project", projectId: "project-1" },
      },
    });
    expect(WorkbenchSceneSnapshotSchema.parse(legacy)).toEqual(
      WorkbenchSceneSnapshotSchema.parse(migrated),
    );
  });

  test("removes the v5 synthetic Database layout from Scene identity", () => {
    const board = projectDatabase("board");
    const current = createWorkbenchSceneSurface(projectScene(), {
      surface: board,
    });
    const legacy = {
      ...current,
      version: 5,
      panelSurfacesById: {
        board: { ...board, config: { ...board.config, view: "calendar" } },
      },
    };

    const migrated = WorkbenchSceneSnapshotSchema.parse(legacy);

    expect(migrated.version).toBe(WORKBENCH_SCENE_VERSION);
    expect(migrated.panelSurfacesById.board?.config).not.toHaveProperty("view");
    expect(WorkbenchSceneSnapshotSchema.parse(migrated)).toEqual(migrated);
  });

  test.each([
    {
      saved: {
        deviceToolbarVisible: true,
        deviceToolbarState: {
          responsiveViewportSize: { width: 500.4, height: 600 },
          toolbarState: { isEnabled: true, presetId: "responsive", width: 390, height: 844 },
        },
      },
      deviceToolbar: { visible: true, presetId: "responsive", size: { width: 500, height: 600 } },
    },
    {
      saved: {
        deviceToolbarState: {
          responsiveViewportSize: { width: 500, height: 600 },
          toolbarState: { isEnabled: false, presetId: "iphone-se", width: 375, height: 667 },
        },
      },
      deviceToolbar: { visible: false, presetId: "iphone-se", size: { width: 375, height: 667 } },
    },
    {
      saved: { deviceToolbarVisible: true },
      deviceToolbar: { visible: true, presetId: "responsive", size: { width: 390, height: 844 } },
    },
  ])("a saved Browser tab keeps the size its page was tried at ($deviceToolbar)", (input) => {
    const browser = browserSurface();
    const scene = createWorkbenchSceneSurface(projectScene(), {
      surface: browser,
    });
    const restored = WorkbenchSceneSnapshotSchema.parse({
      ...scene,
      panelSurfacesById: {
        [browser.id]: { ...browser, config: { ...browser.config, ...input.saved } },
      },
    });

    expect(restored.panelSurfacesById[browser.id]?.config).toEqual({
      ...browser.config,
      deviceToolbar: input.deviceToolbar,
    });
    expect(WorkbenchSceneSnapshotSchema.parse(restored)).toEqual(restored);
  });

  test("new-window clone remints presentation and Browser identities", () => {
    const original = createWorkbenchSceneSurface(
      {
        ...projectScene(),
        composerOverlay: { visible: false },
      },
      {
        surface: browserSurface(),
      },
    );
    const clone = cloneWorkbenchSceneLayoutForNewWindow(
      {
        scenesByOwnerKey: {
          [makeWorkbenchSceneKey(original.owner)]: original,
        },
      },
      identityFactory("clone"),
    ).scenesByOwnerKey["project:project-1"]!;
    const clonedBrowser = Object.values(clone.panelSurfacesById)[0];

    expect(clone.owner).toEqual(original.owner);
    expect(protectedPrimary(clone).id).not.toBe(protectedPrimary(original).id);
    expect(clone.agentDock?.newDraftId).not.toBe(original.agentDock?.newDraftId);
    expect(clone.composerOverlay).toEqual({ visible: false });
    expect(clonedBrowser?.id).not.toBe("browser-surface");
    expect(clonedBrowser?.kind).toBe("browser");
    if (clonedBrowser?.kind !== "browser") {
      throw new Error("Expected cloned Browser surface");
    }
    expect(clonedBrowser.config.browserTabId).not.toBe("browser-runtime-1");
    expect(clonedBrowser.config.browserStorageId).not.toBe("browser-storage-1");
    expect(WorkbenchSceneSnapshotSchema.parse(clone)).toEqual(clone);
  });

  test("keeps Project runtime surfaces but refuses Session-only Review", () => {
    const withTerminal = createWorkbenchSceneSurface(projectScene(), {
      surface: {
        id: "terminal-surface",
        kind: "terminal",
        titleSnapshot: "Terminal",
        config: {
          terminalSessionId: "terminal-runtime-1",
          context: { kind: "project", projectId: "project-1" },
        },
        stateKey: 0,
        state: null,
      },
    });
    const withReview = createWorkbenchSceneSurface(withTerminal, {
      surface: {
        id: "review-surface",
        kind: "review",
        titleSnapshot: "Review",
        config: { projectId: "project-1" },
        stateKey: 0,
        state: null,
      },
    });

    expect(withReview).toBe(withTerminal);
    expect(WorkbenchSceneSnapshotSchema.parse(withReview)).toEqual(withTerminal);
    expect(withReview.panelSurfacesById["terminal-surface"]?.config).toMatchObject({
      context: { kind: "project", projectId: "project-1" },
    });
    expect(withReview.panelSurfacesById["review-surface"]).toBeUndefined();
  });

  test("drops legacy Project Review surfaces while preserving the rest of the Scene", () => {
    const scene = projectScene();
    const reviewId = "legacy-project-review";
    const invalidPersistedScene = {
      ...scene,
      panelSurfacesById: {
        ...scene.panelSurfacesById,
        [reviewId]: {
          id: reviewId,
          kind: "review" as const,
          titleSnapshot: "Review",
          config: {
            projectId: "project-1",
            context: { kind: "project" as const, projectId: "project-1" },
          },
          stateKey: 0,
          state: null,
        },
      },
      panel: {
        ...scene.panel,
        layout: moveWorkbenchPanelTab(scene.panel.layout, {
          tabId: reviewId,
          targetLeafId: scene.panel.layout.activeLeafId,
        }),
      },
    };

    const recovered = WorkbenchSceneSnapshotSchema.parse(invalidPersistedScene);

    expect(recovered.panelSurfacesById[reviewId]).toBeUndefined();
    expect(flattenWorkbenchPanelTabIds(recovered.panel.layout)).not.toContain(reviewId);
    expect(recovered.primary).toEqual(scene.primary);
  });

  test("derives reuse keys from semantic resources and runtime identities", () => {
    const conversation = materializeInitialWorkbenchScene(
      { kind: "session", sessionId: "session-1" },
      { identityFactory: identityFactory("reuse") },
    );
    expect(getWorkbenchSurfaceReuseKey(protectedPrimary(conversation))).toBe(
      "conversation:session-1",
    );
    expect(getWorkbenchSurfaceReuseKey(protectedPrimary(projectScene()))).toBe(
      "inbox:project:project-1",
    );
    expect(getWorkbenchSurfaceReuseKey(projectDatabase("board"))).toBe(
      "db:project:project-1:default",
    );
    expect(
      getWorkbenchSurfaceReuseKey({
        id: "library-page",
        kind: "page_stage",
        titleSnapshot: "Page",
        config: {
          pageId: "page-1",
        },
        stateKey: 0,
        state: null,
      }),
    ).toBe("page:page-1");
    expect(
      getWorkbenchSurfaceReuseKey({
        id: "review-session",
        kind: "review",
        titleSnapshot: "Review",
        config: { projectId: "project-1" },
        stateKey: 0,
        state: null,
      }),
    ).toBe("review");
    expect(
      getWorkbenchSurfaceReuseKey({
        id: "review-projectless-session",
        kind: "review",
        titleSnapshot: "Review",
        config: { projectId: null },
        stateKey: 0,
        state: null,
      }),
    ).toBe("review");
    expect(getWorkbenchSurfaceReuseKey(browserSurface())).toBe("browser:browser-runtime-1");
  });

  test("prunes persisted Review surfaces when a Session no longer has a Thread", () => {
    const session = materializeInitialWorkbenchScene(
      { kind: "session", sessionId: "session-1" },
      {
        identityFactory: identityFactory("threadless"),
        touchedAt: "2026-08-26T00:00:00.000Z",
      },
    );
    const withReview = createWorkbenchSceneSurface(session, {
      surface: {
        id: "review-session",
        kind: "review",
        titleSnapshot: "Review",
        config: { projectId: "project-1" },
        stateKey: 0,
        state: null,
      },
    });

    expect(enforceWorkbenchSessionReviewEligibility(withReview, true)).toBe(withReview);
    const eligible = enforceWorkbenchSessionReviewEligibility(withReview, false);
    expect(eligible.panelSurfacesById["review-session"]).toBeUndefined();
    expect(flattenWorkbenchPanelTabIds(eligible.panel.layout)).not.toContain("review-session");
    expect(eligible.touchedAt).toBe(withReview.touchedAt);
  });
});

test("cloning a window preserves canonical file resources and gives their groups new identities", () => {
  const scene = materializeInitialWorkbenchScene({ kind: "session", sessionId: "session" });
  const id = "file:local:/workspace/file.ts";
  const original = createWorkbenchSceneSurface(scene, {
    surface: {
      id,
      kind: "files",
      titleSnapshot: "file.ts",
      stateKey: 4,
      state: { scroll: 20 },
      config: {
        hostId: "local",
        projectId: null,
        cwd: "/workspace",
        workspaceRoot: "/workspace",
        path: "/workspace/file.ts",
      },
    },
  });
  const cloned = cloneWorkbenchSceneLayoutForNewWindow({
    scenesByOwnerKey: { "session:session": original },
  }).scenesByOwnerKey["session:session"];
  expect(cloned.panelSurfacesById[id]).toEqual(original.panelSurfacesById[id]);
  expect(cloned.panel.layout.activeLeafId).not.toBe(original.panel.layout.activeLeafId);
  expect(WorkbenchSceneSnapshotSchema.safeParse(cloned).success).toBe(true);
});

test("Library and Inbox host files survive save, restore, move, and window cloning", () => {
  for (const owner of [LIBRARY_SCENE_OWNER, INBOX_SCENE_OWNER]) {
    const scene = materializeInitialWorkbenchScene(owner);
    const surface: WorkbenchSurfaceDescriptor = {
      id: "file:remote:/work/file.ts",
      kind: "files",
      titleSnapshot: "file.ts",
      stateKey: 2,
      state: { pendingReveal: { line: 4, column: 7 } },
      config: {
        projectId: null,
        hostId: "remote",
        cwd: "/work",
        workspaceRoot: "/work",
        path: "/work/file.ts",
      },
    };
    const opened = createWorkbenchSceneSurface(scene, { surface });
    const restored = WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(opened)));
    expect(restored.panelSurfacesById[surface.id]).toEqual(surface);
    expect(flattenWorkbenchPanelTabIds(restored.panel.layout)).toContain(surface.id);
    const key = makeWorkbenchSceneKey(owner);
    const cloned = cloneWorkbenchSceneLayoutForNewWindow({ scenesByOwnerKey: { [key]: restored } })
      .scenesByOwnerKey[key]!;
    expect(WorkbenchSceneSnapshotSchema.parse(cloned).panelSurfacesById[surface.id]).toEqual(
      surface,
    );
    expect(
      createWorkbenchSceneSurface(scene, {
        surface: { ...surface, config: { ...surface.config, projectId: "unrelated" } },
      }),
    ).toBe(scene);
  }
});

describe("Page File surfaces", () => {
  const surface: Extract<WorkbenchSurfaceDescriptor, { kind: "page_file" }> = {
    id: "surface:file",
    kind: "page_file",
    titleSnapshot: "report.html",
    stateKey: 0,
    state: null,
    config: {
      pageId: "page:report",
      fileId: "file:report",
      logicalPath: "profile/report.html",
      titleSnapshot: "report.html",
    },
  };
  test.each(["session", "project", "library", "inbox"] as const)(
    "round-trips Page Files in a %s Scene",
    (kind) => {
      const owner =
        kind === "session"
          ? { kind, sessionId: "session" }
          : kind === "project"
            ? { kind, projectId: "project" }
            : { kind };
      const scene = createWorkbenchSceneSurface(materializeInitialWorkbenchScene(owner), {
        surface,
      });
      const restored = WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(scene)));
      expect(restored.panelSurfacesById[surface.id]).toEqual(surface);
      expect(flattenWorkbenchPanelTabIds(restored.panel.layout)).toContain(surface.id);
      expect(normalizeWorkbenchScene(restored).panelSurfacesById[surface.id]).toEqual(surface);
    },
  );
  test("uses Page and File identity across title and path changes", () => {
    const key = getWorkbenchSurfaceReuseKey(surface);
    expect(
      getWorkbenchSurfaceReuseKey({
        ...surface,
        config: {
          ...surface.config,
          logicalPath: "renamed.html",
          titleSnapshot: "Renamed",
        },
      }),
    ).toBe(key);
    expect(
      getWorkbenchSurfaceReuseKey({
        ...surface,
        config: { ...surface.config, pageId: "other-page" },
      }),
    ).not.toBe(key);
    expect(
      getWorkbenchSurfaceReuseKey({
        ...surface,
        config: { ...surface.config, fileId: "other-file" },
      }),
    ).not.toBe(key);
  });
});

test("normalizes v9 Scenes without changing their resources or placement", () => {
  const current = projectScene();
  const restored = WorkbenchSceneSnapshotSchema.parse({ ...current, version: 9 });
  expect(restored).toEqual(current);
  expect(restored.version).toBe(WORKBENCH_SCENE_VERSION);
});

test("restores a Skill locator and keeps its selection when cloning the Scene", () => {
  const owner = LIBRARY_SCENE_OWNER;
  const surface = {
    kind: "skill",
    id: "skill-tab",
    titleSnapshot: "Inspect",
    config: {
      hostId: "local",
      projectId: "project-1",
      skillId: "inspect",
      manifestPath: "/skills/inspect/SKILL.md",
    },
    state: null,
    stateKey: 0,
  } as const;
  const initial = materializeInitialWorkbenchScene(owner);
  const created = createWorkbenchSceneSurface(initial, { surface });
  const scene = activateWorkbenchSceneSurface(
    created,
    created.panel.layout.activeLeafId!,
    surface.id,
  );
  const restored = WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(scene)));
  expect(restored.panelSurfacesById[surface.id]).toEqual(surface);
  expect(
    WorkbenchSceneSnapshotSchema.safeParse({
      ...restored,
      panelSurfacesById: {
        [surface.id]: { ...surface, config: { ...surface.config, skillId: "" } },
      },
    }).success,
  ).toBe(false);

  const key = makeWorkbenchSceneKey(owner);
  const clone = cloneWorkbenchSceneLayoutForNewWindow(
    { scenesByOwnerKey: { [key]: restored } },
    identityFactory("clone"),
  ).scenesByOwnerKey[key]!;
  const selected = getWorkbenchPanelActiveLeaf(clone.panel.layout)?.activeTabId;
  expect(selected).not.toBe(surface.id);
  expect(clone.panelSurfacesById[selected!]).toMatchObject({
    kind: "skill",
    config: surface.config,
  });
});

test("round trips a Project's plugin file tab with its host-qualified target", () => {
  const scene = projectScene();
  const surface = {
    id: "plugin-file",
    kind: "plugin_app",
    titleSnapshot: "Notes · Field Notes",
    stateKey: 0,
    state: null,
    config: {
      kind: "file",
      pluginId: "workbench-field-notes@nodex-local",
      entryId: '["notes","open_notes","file"]',
      projectId: "project-1",
      file: { hostId: "local", path: "/workspace/notes.fieldnote" },
    },
  } satisfies WorkbenchSurfaceDescriptor;
  const next = createWorkbenchSceneSurface(scene, { surface });
  const restored = WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(next)));
  expect(restored.panelSurfacesById[surface.id]).toEqual(surface);
  expect(
    WorkbenchSceneSnapshotSchema.safeParse({
      ...restored,
      panelSurfacesById: {
        [surface.id]: { ...surface, config: { ...surface.config, projectId: "other" } },
      },
    }).success,
  ).toBe(false);
});

test("round trips a thread app and rejects binding it to another chat", () => {
  const scene = materializeInitialWorkbenchScene({ kind: "session", sessionId: "chat" });
  const surface = {
    id: "thread-app",
    kind: "plugin_app",
    titleSnapshot: "Field Notes",
    stateKey: 0,
    state: null,
    config: {
      kind: "thread",
      pluginId: "workbench-field-notes@nodex-local",
      entryId: '["notes","open_notes","thread"]',
      projectId: null,
      sessionId: "chat",
    },
  } satisfies WorkbenchSurfaceDescriptor;
  const next = createWorkbenchSceneSurface(scene, { surface });
  const restored = WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(next)));
  expect(restored.panelSurfacesById[surface.id]).toEqual(surface);
  expect(
    WorkbenchSceneSnapshotSchema.safeParse({
      ...restored,
      panelSurfacesById: {
        [surface.id]: { ...surface, config: { ...surface.config, sessionId: "other" } },
      },
    }).success,
  ).toBe(false);
});

test("migrates legacy Page and File routes without collapsing adjacent copies", () => {
  const first = {
    id: "page-left",
    kind: "page_stage",
    titleSnapshot: "Left title",
    config: { pageId: "same-page", titleSnapshot: "Left title" },
    stateKey: 2,
    state: { scrollTop: 20 },
  } as const;
  const second = {
    ...first,
    id: "page-right",
    titleSnapshot: "Right title",
    config: { ...first.config, titleSnapshot: "Right title" },
  };
  const file = {
    id: "page-file",
    kind: "page_file",
    titleSnapshot: "Report",
    config: { pageId: "same-page", fileId: "report", logicalPath: "report.pdf" },
    stateKey: 0,
    state: null,
  } as const;
  const scene = createWorkbenchSceneSurface(projectScene(), { surface: first });
  const right = splitWorkbenchSceneLeaf(createWorkbenchSceneSurface(scene, { surface: second }), {
    side: "right",
    leafId: scene.panel.layout.activeLeafId,
    surfaceId: second.id,
  });
  const current = createWorkbenchSceneSurface(right, { surface: file });
  const legacy = {
    ...current,
    version: 10,
    panelSurfacesById: {
      [first.id]: {
        ...first,
        config: { ...first.config, routingContext: { kind: "project", projectId: "old" } },
      },
      [second.id]: { ...second, config: { ...second.config, routingContext: { kind: "library" } } },
      [file.id]: {
        ...file,
        config: { ...file.config, routingContext: { kind: "project", projectId: "old" } },
      },
    },
  };
  const restored = WorkbenchSceneSnapshotSchema.parse(legacy);
  expect(restored).toEqual(current);
  const leaves = listWorkbenchPanelLeaves(restored.panel.layout);
  expect(leaves.find((leaf) => leaf.tabIds.includes(first.id))?.id).not.toBe(
    leaves.find((leaf) => leaf.tabIds.includes(second.id))?.id,
  );
  expect(getWorkbenchSurfaceReuseKey(first)).toBe(getWorkbenchSurfaceReuseKey(second));
  expect(
    WorkbenchSceneSnapshotSchema.safeParse({ ...legacy, version: WORKBENCH_SCENE_VERSION }).success,
  ).toBe(false);
});

test("protects the Customize Home and restores and clones its item tabs", () => {
  const owner = CUSTOMIZE_SCENE_OWNER;
  const original = materializeInitialWorkbenchScene(owner);
  const home = protectedPrimary(original);
  expect(home.kind).toBe("customize");
  expect(original.agentDock).toBeNull();
  expect(original.composerOverlay.visible).toBe(false);

  const instruction = {
    id: "instruction-tab",
    kind: "instruction",
    config: { instructionId: "personal" },
    titleSnapshot: "Personal instructions",
    stateKey: 0,
    state: null,
  } as const;
  const file = {
    ...instruction,
    id: "file-tab",
    kind: "instruction_file",
    config: { hostId: "local", projectId: "alpha", fileId: "agents", path: "/work/AGENTS.md" },
  } as const;
  const plugin = {
    ...instruction,
    id: "plugin-tab",
    kind: "plugin",
    config: {
      hostId: "local",
      projectId: null,
      target: {
        pluginId: "plugin",
        pluginName: "Plugin",
        marketplace: { kind: "remote", remoteMarketplaceName: "directory" },
      },
    },
  } as const;
  const agents = {
    ...instruction,
    id: "agents-tab",
    kind: "agents",
    config: { projectId: null },
  } as const;
  expect(isWorkbenchScenePanelSurfaceAllowed(owner, agents)).toBe(false);
  expect(isWorkbenchScenePanelSurfaceAllowed(owner, browserSurface())).toBe(false);
  expect(isWorkbenchScenePanelSurfaceAllowed({ kind: "session", sessionId: "chat" }, file)).toBe(
    true,
  );
  expect(isWorkbenchScenePanelSurfaceAllowed({ kind: "session", sessionId: "chat" }, plugin)).toBe(
    false,
  );
  const withItems = [instruction, file, plugin].reduce(
    (scene, surface) => createWorkbenchSceneSurface(scene, { surface }),
    original,
  );
  expect(withItems.panel).toMatchObject({ collapsed: false, size: { fullWidth: true } });
  expect(flattenWorkbenchPanelTabIds(withItems.panel.layout)[0]).toBe(home.id);
  expect(removeWorkbenchSceneSurface(withItems, home.id)).toBe(withItems);
  const malformed = {
    ...withItems,
    panel: {
      ...withItems.panel,
      layout: {
        ...withItems.panel.layout,
        root: {
          ...getWorkbenchPanelActiveLeaf(withItems.panel.layout),
          tabIds: [file.id, home.id, instruction.id, plugin.id],
        },
      },
    },
  };
  expect(WorkbenchSceneSnapshotSchema.safeParse(malformed).success).toBe(false);
  const restored = WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(withItems)));
  const clone = cloneWorkbenchSceneLayoutForNewWindow(
    { scenesByOwnerKey: { customize: restored } },
    identityFactory("customize-clone"),
  ).scenesByOwnerKey.customize!;
  expect(clone.primary).toMatchObject({ kind: "customize", config: {} });
  expect(clone.primary?.id).not.toBe(home.id);
  const reuseKeys = (surfaces: readonly WorkbenchSurfaceDescriptor[]) =>
    surfaces
      .map((surface) => getWorkbenchSurfaceReuseKey(surface) ?? "")
      .toSorted((a, b) => a.localeCompare(b));
  expect(reuseKeys(Object.values(clone.panelSurfacesById))).toEqual(
    reuseKeys([instruction, file, plugin]),
  );
  expect(WorkbenchSceneSnapshotSchema.parse(clone)).toEqual(clone);
});
