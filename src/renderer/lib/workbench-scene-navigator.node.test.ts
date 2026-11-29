import { WorkbenchRendererObservationSchema } from "../../shared/nodex-app-tools/workbench";
import { readWorkbenchAgentContext } from "./workbench-agent-context";
import {
  activeCustomizeItem,
  isCustomizeItemSurface,
  updateCustomizeSurface,
} from "./workbench-customize-surface";
import { parseGitHubThreadUrl } from "../../shared/github-thread";
import { updateWorkbenchPageFileConfig } from "./workbench-page-file-surface-state";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { createDefaultWorkbenchLayoutSnapshot } from "../../shared/workbench-layout";
import { WorkbenchSceneSnapshotSchema } from "../../shared/schemas/workbench-scene";
import { openWorkbenchSceneFile } from "./workbench-scene-file-opener";
import {
  createMaitaiStore,
  createScopeHandle,
  disposeMaitaiStore,
  getMaitaiRootView,
} from "./maitai/maitai-store";
import { getWorkbenchWindowOwner } from "./workbench-window-owner";
import { createWorkbenchSceneCommands } from "./workbench-scene-commands";
import { openOrFocusAgentsTab } from "./workbench-agents-tab";
import { createWorkbenchSceneSurfacePresenter } from "./workbench-scene-surface-presenter";
import {
  listWorkbenchScenePreviewEntries,
  orderWorkbenchScenePreview,
  projectWorkbenchScenePreviews,
  makeWorkbenchScenePreviewSlotKey,
} from "./workbench-scene-preview";
import {
  findNearestWorkbenchPanelLeafToRight,
  findWorkbenchPanelLeafForTab,
  listWorkbenchPanelLeaves,
} from "../../shared/workbench-panel-layout";
import {
  CUSTOMIZE_SCENE_OWNER,
  cloneWorkbenchSceneLayoutForNewWindow,
  moveWorkbenchSceneSurface,
  getWorkbenchSurfaceReuseKey,
  insertWorkbenchSceneLeaf,
  patchWorkbenchScenePanel,
  updateWorkbenchSceneSurface,
  makeWorkbenchSceneKey,
  materializeInitialWorkbenchScene,
} from "../../shared/workbench-scene";
import {
  createWorkbenchSceneNavigator,
  type WorkbenchScenePreviewEntry,
  type WorkbenchSceneNavigatorPort,
} from "./workbench-scene-navigator";

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
});

function createHarness(
  options: {
    readonly sessionHasConversation?: boolean;
    readonly prepareReplace?: NonNullable<WorkbenchSceneNavigatorPort["preview"]>["prepareReplace"];
  } = {},
) {
  const store = createMaitaiStore();
  disposers.push(() => disposeMaitaiStore(store));
  const windowOwner = getWorkbenchWindowOwner(
    createScopeHandle(getMaitaiRootView(store)),
    createDefaultWorkbenchLayoutSnapshot(),
  );
  windowOwner.initialize();
  let layoutRevision = 0;
  windowOwner.registerPersistenceCommit(async (snapshot) => ({
    ...snapshot,
    sessionId: "test-window",
    layoutRevision: ++layoutRevision,
  }));
  const executor = createWorkbenchSceneCommands(windowOwner, {
    prepareClose: async () => true,
    close: async () => {},
  });
  const selectLocation: WorkbenchSceneNavigatorPort["selectLocation"] = vi.fn((location) =>
    windowOwner.navigate(location),
  );
  const setSceneAndSelect: WorkbenchSceneNavigatorPort["setSceneAndSelect"] = vi.fn(
    (owner, update, location) => {
      windowOwner.setSceneAndNavigate(owner, update, location);
    },
  );
  const port: WorkbenchSceneNavigatorPort = {
    getScene: (owner) =>
      windowOwner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)],
    presentDurable: createWorkbenchSceneSurfacePresenter(windowOwner, executor),
    hasConversation: () => options.sessionHasConversation ?? true,
    setScene(owner, update) {
      windowOwner.setScene(owner, update);
    },
    selectLocation,
    setSceneAndSelect,
    preview: {
      prepareReplace: options.prepareReplace,
      list(owner) {
        const state = windowOwner.read();
        const scene = state.windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)];
        return scene
          ? listWorkbenchScenePreviewEntries(
              scene,
              state.ephemeralPanels.previewSurfacesByPanel,
              state.ephemeralPanels.tabOrderByPanelGroup,
            )
          : [];
      },
      set(owner, panelId, leafId, surface, targetIndex) {
        const scene = windowOwner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)];
        if (surface && scene && targetIndex !== undefined)
          windowOwner.dispatchEphemeral({
            type: "update",
            field: "tabOrderByPanelGroup",
            update: (current) =>
              orderWorkbenchScenePreview(scene, panelId, leafId, surface.id, targetIndex, current),
          });
        const key = makeWorkbenchScenePreviewSlotKey(owner, panelId, leafId);
        windowOwner.dispatchEphemeral({
          type: "update",
          field: "previewSurfacesByPanel",
          update: (current) => {
            const next = { ...current };
            if (surface) next[key] = surface;
            else delete next[key];
            return next;
          },
        });
      },
    },
  };
  let nextId = 0;
  const navigator = createWorkbenchSceneNavigator(port, {
    createId(kind) {
      return `${kind}:${++nextId}`;
    },
  });
  return {
    navigator,
    executor,
    windowOwner,
    get previews(): Record<string, WorkbenchScenePreviewEntry> {
      const state = windowOwner.read();
      return Object.fromEntries(
        Object.values(state.windowState.scenesByOwnerKey).flatMap((scene) =>
          listWorkbenchScenePreviewEntries(
            scene,
            state.ephemeralPanels.previewSurfacesByPanel,
            state.ephemeralPanels.tabOrderByPanelGroup,
          ).map((entry) => [
            makeWorkbenchScenePreviewSlotKey(scene.owner, entry.panelId, entry.leafId),
            entry,
          ]),
        ),
      );
    },
    get scenes() {
      return windowOwner.read().windowState.scenesByOwnerKey;
    },
    selectLocation,
    setSceneAndSelect,
  };
}

describe("WorkbenchSceneNavigator", () => {
  test.each([
    { owner: { kind: "inbox" }, projectId: null, existingSplit: true },
    { owner: { kind: "project", projectId: "alpha" }, projectId: "alpha", existingSplit: false },
  ] as const)(
    "opens one Aerial view beside the $owner.kind Home",
    async ({ owner, projectId, existingSplit }) => {
      const harness = createHarness();
      const key = makeWorkbenchSceneKey(owner);
      const initial = materializeInitialWorkbenchScene(owner);
      const home = initial.primary!;
      const homeLeafId = initial.panels.right.layout.activeLeafId;
      const neighbor = existingSplit
        ? insertWorkbenchSceneLeaf(initial, { panelId: "right", leafId: homeLeafId, side: "right" })
        : null;
      harness.windowOwner.setScene(owner, () => neighbor?.scene ?? initial);

      expect(await openOrFocusAgentsTab(harness.navigator, initial, null)).toBe(true);

      const opened = harness.scenes[key]!;
      const tabs = Object.values(opened.panelSurfacesById);
      expect(tabs).toHaveLength(1);
      const agents = tabs[0]!;
      expect(agents).toMatchObject({ kind: "agents", config: { projectId } });
      const layout = opened.panels.right.layout;
      const agentsLeaf = findWorkbenchPanelLeafForTab(layout, agents.id);
      expect(findNearestWorkbenchPanelLeafToRight(layout, homeLeafId)).toBe(agentsLeaf?.id);
      if (neighbor) expect(agentsLeaf?.id).toBe(neighbor.leafId);
      expect(agentsLeaf?.activeTabId).toBe(agents.id);
      expect(findWorkbenchPanelLeafForTab(layout, home.id)?.activeTabId).toBe(home.id);

      harness.windowOwner.setScene(owner, (scene) =>
        updateWorkbenchSceneSurface(scene!, agents.id, { config: { projectId: "saved" } }),
      );
      const other = await harness.navigator.presentPanelSurface({
        owner,
        request: {
          kind: "page_stage",
          config: { pageId: "page-1" },
        },
        target: { panelId: "right", leafId: agentsLeaf!.id },
        mode: "durable",
        navigation: "background",
      });
      expect(other.status).toBe("presented");
      expect(
        await openOrFocusAgentsTab(harness.navigator, opened, null, {
          scope: { projectId: "requested" },
        }),
      ).toBe(true);

      const focused = harness.scenes[key]!;
      expect(
        Object.values(focused.panelSurfacesById).filter((tab) => tab.kind === "agents"),
      ).toEqual([{ ...agents, config: { projectId: "saved" } }]);
      expect(
        findWorkbenchPanelLeafForTab(focused.panels.right.layout, agents.id)?.activeTabId,
      ).toBe(agents.id);
      expect(listWorkbenchPanelLeaves(focused.panels.right.layout)).toHaveLength(2);
    },
  );

  test.each([
    { projectId: "alpha", panelId: "right", options: undefined, expectedScope: "alpha" },
    { projectId: null, panelId: "right", options: undefined, expectedScope: null },
    {
      projectId: "alpha",
      panelId: "bottom",
      options: { panelId: "bottom", scope: { projectId: null } },
      expectedScope: null,
    },
  ] as const)(
    "opens the Session $panelId panel with scope $expectedScope",
    async ({ projectId, panelId, options, expectedScope }) => {
      const harness = createHarness();
      const owner = { kind: "session", sessionId: "chat" } as const;
      const scene = patchWorkbenchScenePanel(materializeInitialWorkbenchScene(owner), panelId, {
        collapsed: true,
      });
      harness.windowOwner.setScene(owner, () => scene);
      expect(await openOrFocusAgentsTab(harness.navigator, scene, projectId, options)).toBe(true);
      const opened = harness.scenes[makeWorkbenchSceneKey(owner)]!;
      const panel = opened.panels[panelId];
      expect(panel.collapsed).toBe(false);
      const tabId = listWorkbenchPanelLeaves(panel.layout)[0]?.activeTabId;
      expect(opened.panelSurfacesById[tabId!]).toMatchObject({
        kind: "agents",
        config: { projectId: expectedScope },
      });
    },
  );

  test.each([
    { owner: { kind: "library" }, mode: "preview" },
    {
      owner: { kind: "project", projectId: "alpha" },
      mode: "durable",
    },
    {
      owner: { kind: "session", sessionId: "chat" },
      mode: "durable",
    },
  ] as const)("opens another Page tab to the right in $owner.kind", async ({ owner, mode }) => {
    const harness = createHarness();
    const input = {
      owner,
      request: { kind: "page_stage", config: { pageId: "roadmap" } },
      target: { panelId: "right" },
      mode,
      navigation: "select-owner",
    } as const;
    const source = await harness.navigator.presentPanelSurface(input);
    if (source.status !== "presented") throw new Error(source.reason);

    const beside = {
      ...input,
      mode: "durable",
      target: {
        ...input.target,
        placement: { kind: "adjacent-right", sourceSurfaceId: source.surfaceId },
      },
    } as const;
    const opened = await harness.navigator.presentPanelSurface(beside);
    if (opened.status !== "presented") throw new Error(opened.reason);
    const repeated = await harness.navigator.presentPanelSurface(beside);

    expect(opened.surfaceId).not.toBe(source.surfaceId);
    expect(repeated).toMatchObject({
      status: "presented",
      reused: true,
      surfaceId: opened.surfaceId,
    });
    const scene = harness.scenes[makeWorkbenchSceneKey(owner)]!;
    const layout = scene.panels.right.layout;
    const sourceGroup =
      mode === "preview"
        ? Object.values(harness.previews).find((entry) => entry.surface.id === source.surfaceId)
            ?.leafId
        : findWorkbenchPanelLeafForTab(layout, source.surfaceId)?.id;
    const newGroup = findWorkbenchPanelLeafForTab(layout, opened.surfaceId);
    expect(sourceGroup).toBeDefined();
    expect(newGroup?.activeTabId).toBe(opened.surfaceId);
    expect(findNearestWorkbenchPanelLeafToRight(layout, sourceGroup!)).toBe(newGroup?.id);
    expect(scene.panelSurfacesById[opened.surfaceId]).toMatchObject(input.request);
  });
  test("opens a Mod app in the group to the right of its Page and restores its binding", async () => {
    const harness = createHarness();
    const owner = { kind: "library" } as const;
    const pageId = "field-notes";
    const page = await harness.navigator.presentPanelSurface({
      owner,
      request: { kind: "page_stage", config: { pageId } },
      target: { panelId: "right" },
      mode: "preview",
      navigation: "select-owner",
    });
    if (page.status !== "presented") throw new Error(page.reason);
    const request = {
      kind: "plugin_app",
      titleSnapshot: "Field Notes",
      config: {
        kind: "page",
        pluginId: "field@nodex-mods",
        entryId: "notes",
        projectId: null,
        pageId,
      },
    } as const;
    const side = await harness.navigator.presentPanelSurface({
      owner,
      request,
      target: {
        panelId: "right",
        placement: { kind: "adjacent-right", sourceSurfaceId: page.surfaceId },
      },
      mode: "durable",
      navigation: "background",
    });
    if (side.status !== "presented") throw new Error(side.reason);

    const restored = WorkbenchSceneSnapshotSchema.parse(
      JSON.parse(JSON.stringify(harness.scenes[makeWorkbenchSceneKey(owner)])),
    );
    const layout = restored.panels.right.layout;
    const pageGroup = findWorkbenchPanelLeafForTab(layout, page.surfaceId);
    if (!pageGroup) throw new Error("Opening the app lost its Page");
    const appGroup = findWorkbenchPanelLeafForTab(layout, side.surfaceId);
    expect(appGroup?.id).toBe(findNearestWorkbenchPanelLeafToRight(layout, pageGroup.id));
    expect(restored.panelSurfacesById[side.surfaceId]).toMatchObject(request);
  });
  test("materializes and deduplicates a Project resource without creating a Session", async () => {
    const harness = createHarness();
    const owner = { kind: "project" as const, projectId: "alpha" };
    const input = {
      owner,
      request: {
        kind: "page_stage" as const,
        config: {
          pageId: "page:one",
        },
        titleSnapshot: "Page One",
      },
      target: { panelId: "right" as const },
      mode: "durable" as const,
      navigation: "background" as const,
    };

    const first = await harness.navigator.presentPanelSurface(input);
    const second = await harness.navigator.presentPanelSurface(input);

    expect(first).toMatchObject({ status: "presented", reused: false });
    expect(second).toMatchObject({
      status: "presented",
      reused: true,
      surfaceId: first.status === "presented" ? first.surfaceId : "",
    });
    const scene = harness.scenes[makeWorkbenchSceneKey(owner)];
    expect(scene.primary?.kind).toBe("inbox");
    expect(scene.panels.right.collapsed).toBe(false);
    expect(Object.values(scene.panelSurfacesById)).toHaveLength(1);
  });

  test("keeps Scene previews ephemeral, replaces them per leaf, and promotes the same identity", async () => {
    const harness = createHarness();
    const owner = { kind: "project" as const, projectId: "alpha" };
    const present = (pageId: string, mode: "preview" | "durable" = "preview") =>
      harness.navigator.presentPanelSurface({
        owner,
        request: {
          kind: "page_stage" as const,
          config: {
            pageId,
          },
          titleSnapshot: pageId,
        },
        target: { panelId: "right" as const },
        mode,
        navigation: "background" as const,
      });

    const first = await present("page:one");
    const second = await present("page:two");
    const sceneBeforePin = harness.scenes[makeWorkbenchSceneKey(owner)];
    const previewBeforePin = Object.values(harness.previews)[0];

    expect(first).toMatchObject({ status: "presented", reused: false });
    expect(second).toMatchObject({ status: "presented", reused: false });
    expect(Object.values(sceneBeforePin.panelSurfacesById)).toEqual([]);
    expect(Object.values(harness.previews)).toHaveLength(1);
    expect(previewBeforePin?.surface).toMatchObject({
      id: second.status === "presented" ? second.surfaceId : "",
      kind: "page_stage",
      config: { pageId: "page:two" },
    });

    const pinned = await present("page:two", "durable");
    const sceneAfterPin = harness.scenes[makeWorkbenchSceneKey(owner)];

    expect(pinned).toMatchObject({
      status: "presented",
      reused: true,
      surfaceId: previewBeforePin?.surface.id,
    });
    expect(harness.previews).toEqual({});
    expect(sceneAfterPin.panelSurfacesById[previewBeforePin!.surface.id]).toMatchObject({
      kind: "page_stage",
      config: { pageId: "page:two" },
    });

    await present("page:two", "preview");
    expect(harness.previews).toEqual({});
    expect(Object.values(sceneAfterPin.panelSurfacesById)).toHaveLength(1);
  });

  test("pins and closes a Scene preview through the explicit preview commands", async () => {
    const harness = createHarness();
    const owner = { kind: "library" as const };
    const result = await harness.navigator.presentPanelSurface({
      owner,
      request: {
        kind: "page_stage",
        config: {
          pageId: "page:one",
        },
      },
      target: { panelId: "right" },
      mode: "preview",
      navigation: "background",
    });
    if (result.status !== "presented") throw new Error("Expected preview");
    const entry = Object.values(harness.previews)[0];
    if (!entry) throw new Error("Expected preview entry");

    expect(
      harness.navigator.clearPreview({
        owner,
        panelId: entry.panelId,
        leafId: entry.leafId,
        surfaceId: "another-surface",
      }),
    ).toBe(false);
    expect(
      harness.navigator.pinPreview({
        owner,
        panelId: entry.panelId,
        leafId: entry.leafId,
        surfaceId: result.surfaceId,
      }),
    ).toBe(true);
    expect(harness.previews).toEqual({});
    expect(harness.scenes.library?.panelSurfacesById[result.surfaceId]).toMatchObject({
      kind: "page_stage",
    });
  });

  test("rejects Conversation panel surfaces for every Scene owner", async () => {
    const harness = createHarness();
    const owners = [
      { kind: "project" as const, projectId: "alpha" },
      { kind: "session" as const, sessionId: "session-1" },
    ];

    for (const owner of owners) {
      await expect(
        harness.navigator.presentPanelSurface({
          owner,
          request: {
            kind: "conversation",
            sessionId: "session-1",
          },
          target: { panelId: "right" },
          mode: "durable",
          navigation: "background",
        }),
      ).resolves.toEqual({
        status: "unavailable",
        reason: "Conversation is the Session Scene primary, not a panel surface",
      });
    }
    expect(harness.scenes).toEqual({});
  });

  test("rejects Review surfaces in a Project Scene", async () => {
    const harness = createHarness();

    await expect(
      harness.navigator.presentPanelSurface({
        owner: { kind: "project", projectId: "alpha" },
        request: {
          kind: "review",
          config: { projectId: "alpha" },
        },
        target: { panelId: "right" },
        mode: "durable",
        navigation: "background",
      }),
    ).resolves.toEqual({
      status: "unavailable",
      reason: "Review requires an attached Session",
    });
    expect(harness.scenes).toEqual({});
  });

  test("rejects Review surfaces in a threadless Session Scene", async () => {
    const harness = createHarness({ sessionHasConversation: false });

    await expect(
      harness.navigator.presentPanelSurface({
        owner: { kind: "session", sessionId: "session-1" },
        request: {
          kind: "review",
          config: { projectId: "alpha" },
        },
        target: { panelId: "right" },
        mode: "durable",
        navigation: "background",
      }),
    ).resolves.toEqual({
      status: "unavailable",
      reason: "Review requires a started conversation",
    });
    expect(harness.scenes).toEqual({});
  });

  test("opens Project Home database pages in an adjacent right group", async () => {
    const harness = createHarness();
    const owner = { kind: "project" as const, projectId: "alpha" };
    const ownerKey = makeWorkbenchSceneKey(owner);
    let nextSeedId = 0;
    const initial = materializeInitialWorkbenchScene(owner, {
      identityFactory: {
        createId(kind) {
          nextSeedId += 1;
          return `seed:${kind}:${nextSeedId}`;
        },
      },
    });
    harness.windowOwner.setScene(initial.owner, initial);
    if (!initial.primary) throw new Error("Expected Project primary");
    const primaryId = initial.primary.id;
    const sourceLeaf = findWorkbenchPanelLeafForTab(initial.panels.right.layout, primaryId);
    if (!sourceLeaf) throw new Error("Expected Project Home source leaf");

    const presentPage = (pageId: string) =>
      harness.navigator.presentPanelSurface({
        owner,
        request: {
          kind: "page_stage",
          config: {
            pageId,
          },
          titleSnapshot: pageId,
        },
        target: {
          panelId: "right",
          placement: {
            kind: "adjacent-right",
            sourceSurfaceId: primaryId,
          },
        },
        mode: "durable",
        navigation: "background",
      });

    const first = await presentPage("page:one");
    expect(first).toMatchObject({ status: "presented", reused: false });
    const afterFirst = harness.scenes[ownerKey];
    const afterFirstLeaves = listWorkbenchPanelLeaves(afterFirst.panels.right.layout);
    expect(afterFirstLeaves).toHaveLength(2);
    const firstSurface = Object.values(afterFirst.panelSurfacesById).find(
      (surface) => surface.kind === "page_stage" && surface.config.pageId === "page:one",
    );
    if (!firstSurface) throw new Error("Expected first Page surface");
    const firstPageLeaf = findWorkbenchPanelLeafForTab(
      afterFirst.panels.right.layout,
      firstSurface.id,
    );
    expect(firstPageLeaf?.id).toBe(
      findNearestWorkbenchPanelLeafToRight(afterFirst.panels.right.layout, sourceLeaf.id),
    );

    await presentPage("page:two");
    const afterSecond = harness.scenes[ownerKey];
    expect(listWorkbenchPanelLeaves(afterSecond.panels.right.layout)).toHaveLength(2);
    const secondSurface = Object.values(afterSecond.panelSurfacesById).find(
      (surface) => surface.kind === "page_stage" && surface.config.pageId === "page:two",
    );
    if (!secondSurface) throw new Error("Expected second Page surface");
    const secondPageLeaf = findWorkbenchPanelLeafForTab(
      afterSecond.panels.right.layout,
      secondSurface.id,
    );
    expect(secondPageLeaf?.id).toBe(firstPageLeaf?.id);
    expect(secondPageLeaf?.tabIds).toEqual([firstSurface.id, secondSurface.id]);
  });

  test("keeps source-relative Page navigation in the source tab group", async () => {
    const harness = createHarness();
    const owner = { kind: "library" as const };
    const request = (pageId: string) => ({
      kind: "page_stage" as const,
      config: {
        pageId,
      },
      titleSnapshot: pageId,
    });
    const source = await harness.navigator.presentPanelSurface({
      owner,
      request: request("page:source"),
      target: { panelId: "right" },
      mode: "durable",
      navigation: "background",
    });
    if (source.status !== "presented") throw new Error("Expected source Page");
    const distractor = await harness.navigator.presentPanelSurface({
      owner,
      request: request("page:distractor"),
      target: {
        panelId: "right",
        placement: {
          kind: "adjacent-right",
          sourceSurfaceId: source.surfaceId,
        },
      },
      mode: "durable",
      navigation: "background",
    });
    if (distractor.status !== "presented") throw new Error("Expected distractor Page");

    const child = await harness.navigator.presentPanelSurface({
      owner,
      request: request("page:child"),
      target: {
        panelId: "right",
        placement: {
          kind: "same-group",
          sourceSurfaceId: source.surfaceId,
        },
      },
      mode: "durable",
      navigation: "background",
    });
    if (child.status !== "presented") throw new Error("Expected child Page");

    const scene = harness.scenes.library!;
    const sourceLeaf = findWorkbenchPanelLeafForTab(scene.panels.right.layout, source.surfaceId);
    const distractorLeaf = findWorkbenchPanelLeafForTab(
      scene.panels.right.layout,
      distractor.surfaceId,
    );
    const childLeaf = findWorkbenchPanelLeafForTab(scene.panels.right.layout, child.surfaceId);
    expect(sourceLeaf?.id).not.toBe(distractorLeaf?.id);
    expect(childLeaf?.id).toBe(sourceLeaf?.id);
    expect(childLeaf?.tabIds).toEqual([source.surfaceId, child.surfaceId]);
  });

  test("resolves same-group navigation from an ephemeral Page preview", async () => {
    const harness = createHarness();
    const owner = { kind: "library" as const };
    const request = (pageId: string) => ({
      kind: "page_stage" as const,
      config: {
        pageId,
      },
      titleSnapshot: pageId,
    });
    const anchor = await harness.navigator.presentPanelSurface({
      owner,
      request: request("page:anchor"),
      target: { panelId: "right" },
      mode: "durable",
      navigation: "background",
    });
    if (anchor.status !== "presented") throw new Error("Expected anchor Page");
    const other = await harness.navigator.presentPanelSurface({
      owner,
      request: request("page:other"),
      target: {
        panelId: "right",
        placement: { kind: "adjacent-right", sourceSurfaceId: anchor.surfaceId },
      },
      mode: "durable",
      navigation: "background",
    });
    if (other.status !== "presented") throw new Error("Expected other Page");
    const sceneBeforePreview = harness.scenes.library!;
    const anchorLeaf = findWorkbenchPanelLeafForTab(
      sceneBeforePreview.panels.right.layout,
      anchor.surfaceId,
    );
    if (!anchorLeaf) throw new Error("Expected anchor leaf");
    const preview = await harness.navigator.presentPanelSurface({
      owner,
      request: request("page:preview"),
      target: { panelId: "right", leafId: anchorLeaf.id },
      mode: "preview",
      navigation: "background",
    });
    if (preview.status !== "presented") throw new Error("Expected preview Page");

    const child = await harness.navigator.presentPanelSurface({
      owner,
      request: request("page:child"),
      target: {
        panelId: "right",
        placement: { kind: "same-group", sourceSurfaceId: preview.surfaceId },
      },
      mode: "durable",
      navigation: "background",
    });
    if (child.status !== "presented") throw new Error("Expected child Page");

    const scene = harness.scenes.library!;
    expect(findWorkbenchPanelLeafForTab(scene.panels.right.layout, child.surfaceId)?.id).toBe(
      anchorLeaf.id,
    );
    expect(findWorkbenchPanelLeafForTab(scene.panels.right.layout, other.surfaceId)?.id).not.toBe(
      anchorLeaf.id,
    );
  });

  test("preserves Project context when selecting a Session owner", () => {
    const harness = createHarness();

    harness.navigator.openSession({ id: "session:one", projectId: "alpha" });

    expect(harness.windowOwner.read().windowState.location).toEqual({
      kind: "session",
      sessionId: "session:one",
      projectContextId: "alpha",
    });
  });

  test("presents a Page in a selected Session owner without creating a Thread", async () => {
    const harness = createHarness();
    const owner = { kind: "session" as const, sessionId: "session:one" };
    const input = {
      owner,
      request: {
        kind: "page_stage" as const,
        config: {
          pageId: "page:one",
        },
        titleSnapshot: "Page One",
      },
      target: { panelId: "right" as const },
      mode: "durable" as const,
      navigation: "select-owner" as const,
    };

    const first = await harness.navigator.presentPanelSurface(input);
    const second = await harness.navigator.presentPanelSurface(input);
    const scene = harness.scenes[makeWorkbenchSceneKey(owner)];

    expect(first).toMatchObject({ status: "presented", reused: false });
    expect(second).toMatchObject({
      status: "presented",
      reused: true,
      surfaceId: first.status === "presented" ? first.surfaceId : "",
    });
    expect(scene.primary?.kind).toBe("conversation");
    expect(scene.panels.right.collapsed).toBe(false);
    expect(scene.panels.right.size.fullWidth).toBe(false);
    expect(Object.values(scene.panelSurfacesById)).toHaveLength(1);
    expect(harness.windowOwner.read().windowState.location).toEqual({
      kind: "session",
      sessionId: "session:one",
      projectContextId: null,
    });
  });

  test("puts Pages beside another Session in order, the first active, without leaving", async () => {
    const harness = createHarness();
    harness.navigator.openLibrary();
    const owner = { kind: "session" as const, sessionId: "session:new" };
    const present = (pageId: string, tab: "activate" | "background") =>
      harness.navigator.presentPanelSurface({
        owner,
        request: {
          kind: "page_stage",
          config: { pageId },
          titleSnapshot: pageId,
        },
        target: { panelId: "right" },
        mode: "durable",
        navigation: "background",
        tab,
      });

    const first = await present("page:first", "activate");
    const second = await present("page:second", "background");
    const scene = harness.scenes[makeWorkbenchSceneKey(owner)];
    const [leaf] = listWorkbenchPanelLeaves(scene.panels.right.layout);

    expect([first.status, second.status]).toEqual(["presented", "presented"]);
    expect(leaf.tabIds.map((id) => scene.panelSurfacesById[id].titleSnapshot)).toEqual([
      "page:first",
      "page:second",
    ]);
    expect(scene.panelSurfacesById[leaf.activeTabId!].titleSnapshot).toBe("page:first");
    expect(scene.panels.right.collapsed).toBe(false);
    expect(harness.windowOwner.read().windowState.location).toEqual({ kind: "library" });
  });

  test("opens the singleton Library Scene", () => {
    const harness = createHarness();

    harness.navigator.openLibrary();

    expect(harness.windowOwner.read().windowState.location).toEqual({
      kind: "library",
    });
  });

  test("opens and focuses Library targets in one Library tablist", async () => {
    const harness = createHarness();
    const owner = { kind: "library" as const };
    const present = (pageId: string) =>
      harness.navigator.presentPanelSurface({
        owner,
        request: {
          kind: "page_stage" as const,
          config: {
            pageId,
          },
          titleSnapshot: pageId,
        },
        target: { panelId: "right" as const },
        mode: "durable" as const,
        navigation: "select-owner" as const,
      });

    const first = await present("page:one");
    await present("page:two");
    const reused = await present("page:one");

    expect(first).toMatchObject({ status: "presented", reused: false });
    expect(reused).toMatchObject({ status: "presented", reused: true });
    expect(Object.keys(harness.scenes)).toEqual(["library"]);
    expect(Object.values(harness.scenes.library!.panelSurfacesById)).toHaveLength(2);
    expect(harness.windowOwner.read().windowState.location).toEqual({ kind: "library" });
    expect(harness.windowOwner.read().windowState.history.backStack.length).toBeGreaterThan(0);
  });

  test("keeps nested Library navigation with a bottom-panel source", async () => {
    const harness = createHarness();
    const owner = { kind: "library" as const };
    const request = (pageId: string) => ({
      kind: "page_stage" as const,
      config: {
        pageId,
      },
      titleSnapshot: pageId,
    });
    const first = await harness.navigator.presentPanelSurface({
      owner,
      request: request("page:parent"),
      target: { panelId: "bottom" },
      mode: "durable",
      navigation: "background",
    });
    if (first.status !== "presented") throw new Error("Expected parent Page");

    const second = await harness.navigator.presentPanelSurface({
      owner,
      request: request("page:child"),
      target: {
        panelId: "right",
        placement: { kind: "same-group", sourceSurfaceId: first.surfaceId },
      },
      mode: "durable",
      navigation: "background",
    });
    if (second.status !== "presented") throw new Error("Expected child Page");

    const scene = harness.scenes.library!;
    expect(
      findWorkbenchPanelLeafForTab(scene.panels.bottom.layout, second.surfaceId)?.tabIds,
    ).toEqual([first.surfaceId, second.surfaceId]);
    expect(findWorkbenchPanelLeafForTab(scene.panels.right.layout, second.surfaceId)).toBeNull();
  });

  test("rejects execution-only surfaces in the Library Scene", async () => {
    const harness = createHarness();
    const owner = {
      kind: "library" as const,
    };

    await expect(
      harness.navigator.presentPanelSurface({
        owner,
        request: {
          kind: "terminal",
          config: {},
        },
        target: { panelId: "right" },
        mode: "durable",
        navigation: "background",
      }),
    ).resolves.toEqual({
      status: "unavailable",
      reason: "This surface requires a Project or chat",
    });
    expect(harness.scenes).toEqual({});
  });
});

test("opens host files in Project, Library, and Inbox Scenes without a Session", async () => {
  for (const owner of [
    { kind: "project" as const, projectId: "alpha" },
    { kind: "library" as const },
    { kind: "inbox" as const },
  ]) {
    const harness = createHarness();
    const opened = await openWorkbenchSceneFile({
      owner,
      navigator: harness.navigator,
      projects: [],
      input: {
        hostId: "remote",
        path: "/work/src/code.ts",
        title: "code.ts",
        panelId: "bottom",
        workspaceRoot: "/work",
        location: { line: 12, column: 8 },
      },
    });
    expect(opened).toBe(true);
    expect(Object.keys(harness.scenes)).toEqual([makeWorkbenchSceneKey(owner)]);
    const preview = Object.values(harness.previews)[0]!;
    expect(preview.panelId).toBe("bottom");
    expect(preview.surface).toMatchObject({
      kind: "files",
      config: {
        hostId: "remote",
        path: "/work/src/code.ts",
        projectId: owner.kind === "project" ? "alpha" : null,
      },
      state: { pendingReveal: { line: 12, column: 8 } },
    });
    expect(harness.scenes[makeWorkbenchSceneKey(owner)]!.primary?.kind).not.toBe("conversation");
  }
});

test("reuses a moved GitHub tab across link variants and delivers a fresh reveal", async () => {
  const harness = createHarness();
  const owner = { kind: "library" } as const;
  const key = makeWorkbenchSceneKey(owner);
  const open = (url: string) => {
    const { ref, kind, reveal } = parseGitHubThreadUrl(url)!;
    return harness.navigator.presentPanelSurface({
      owner,
      request: {
        kind: "github_thread",
        config: { thread: ref, kind },
        reveal: { kind: "github_thread", ...reveal },
      },
      target: { panelId: "right" },
      mode: "durable",
      navigation: "background",
    });
  };
  const first = await open("https://GitHub.com/Org/Repo/issues/9#issuecomment-7");
  if (first.status !== "presented") throw new Error(first.reason);
  expect(
    harness.windowOwner.read().ephemeralPanels.gitHubThreadRevealsByScene[key]?.[first.surfaceId]
      ?.target,
  ).toMatchObject({ view: "overview", anchor: "issuecomment-7" });
  harness.windowOwner.setScene(
    owner,
    moveWorkbenchSceneSurface(harness.scenes[key]!, {
      surfaceId: first.surfaceId,
      targetPanelId: "bottom",
    }),
  );
  expect(await open("https://github.com/org/repo/pull/9/files#r20")).toEqual({
    status: "presented",
    surfaceId: first.surfaceId,
    reused: true,
  });
  const scene = harness.scenes[key]!;
  expect(Object.keys(scene.panelSurfacesById)).toEqual([first.surfaceId]);
  expect(
    findWorkbenchPanelLeafForTab(scene.panels.bottom.layout, first.surfaceId)?.activeTabId,
  ).toBe(first.surfaceId);
  const surface = scene.panelSurfacesById[first.surfaceId]!;
  expect(surface).toMatchObject({ config: { kind: "issue" }, state: { view: "overview" } });
  expect(
    harness.windowOwner.read().ephemeralPanels.gitHubThreadRevealsByScene[key]?.[first.surfaceId]
      ?.target,
  ).toMatchObject({ view: "files", anchor: "discussion_r20" });
  const cloned = cloneWorkbenchSceneLayoutForNewWindow({ scenesByOwnerKey: { [key]: scene } });
  const clonedSurface = Object.values(cloned.scenesByOwnerKey[key]!.panelSurfacesById)[0]!;
  expect(clonedSurface.id).not.toBe(first.surfaceId);
  expect(getWorkbenchSurfaceReuseKey(clonedSurface)).toBe(getWorkbenchSurfaceReuseKey(surface));
});

test("reuses a file preview and durable tab while delivering each precise reveal", async () => {
  const harness = createHarness();
  const owner = { kind: "library" as const };
  const open = (line: number, mode: "preview" | "durable" = "preview") =>
    openWorkbenchSceneFile({
      owner,
      navigator: harness.navigator,
      projects: [],
      input: {
        path: "/work/file.ts",
        title: "file.ts",
        panelId: "right",
        mode,
        location: { line, column: 3, endLine: line, endColumn: 7 },
      },
    });
  expect(await open(10)).toBe(true);
  const first = Object.values(harness.previews)[0]!.surface;
  expect(await open(20)).toBe(true);
  const second = Object.values(harness.previews)[0]!.surface;
  expect(second.id).toBe(first.id);
  expect(second.stateKey).toBeGreaterThan(first.stateKey);
  expect(second.state).toMatchObject({
    pendingReveal: { line: 20, column: 3, endLine: 20, endColumn: 7 },
  });
  expect(await open(30, "durable")).toBe(true);
  expect(harness.previews).toEqual({});
  const third = harness.scenes.library!.panelSurfacesById[first.id]!;
  expect(third.state).toMatchObject({ pendingReveal: { line: 30, column: 3 } });
  expect(await open(40)).toBe(true);
  const final = harness.scenes.library!;
  expect(Object.keys(final.panelSurfacesById)).toEqual([first.id]);
  expect(final.panelSurfacesById[first.id]!.state).toMatchObject({
    pendingReveal: { line: 40, column: 3 },
  });
  expect(WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(final)))).toEqual(final);
});

test("a failed save or revoked file opening cannot replace the current Scene preview", async () => {
  const prepareReplace = vi
    .fn<NonNullable<NonNullable<WorkbenchSceneNavigatorPort["preview"]>["prepareReplace"]>>()
    .mockResolvedValue(false);
  const harness = createHarness({ prepareReplace });
  const owner = { kind: "inbox" as const };
  const open = (path: string, isCurrent?: () => boolean) =>
    openWorkbenchSceneFile({
      owner,
      navigator: harness.navigator,
      projects: [],
      input: { path, title: path, panelId: "right", isCurrent },
    });
  expect(await open("/work/first.ts")).toBe(true);
  await expect(open("/work/second.ts")).rejects.toThrow("Save pending changes");
  expect(Object.values(harness.previews)[0]!.surface).toMatchObject({
    config: { path: "/work/first.ts" },
  });
  let finish!: (result: boolean) => void;
  prepareReplace.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  let current = true;
  const pending = open("/work/third.ts", () => current);
  await Promise.resolve();
  current = false;
  finish(true);
  expect(await pending).toBe(false);
  expect(Object.values(harness.previews)[0]!.surface).toMatchObject({
    config: { path: "/work/first.ts" },
  });
});

describe("Page File Scene navigation", () => {
  test.each(["project", "library", "inbox"] as const)(
    "keeps the Page beside its File preview, then pins and deduplicates it in a %s Scene",
    async (kind) => {
      const h = createHarness();
      const owner = kind === "project" ? { kind, projectId: "alpha" } : { kind };
      const page = await h.navigator.presentPanelSurface({
        owner,
        request: {
          kind: "page_stage",
          config: { pageId: "report" },
          titleSnapshot: "Report",
        },
        target: { panelId: "bottom" },
        mode: "durable",
        navigation: "background",
      });
      if (page.status !== "presented") throw new Error("Page unavailable");
      const sibling = await h.navigator.presentPanelSurface({
        owner,
        request: {
          kind: "page_stage",
          config: { pageId: "sibling" },
        },
        target: { panelId: "bottom" },
        mode: "durable",
        navigation: "background",
        tab: "background",
      });
      if (sibling.status !== "presented") throw new Error("Sibling unavailable");
      const input = {
        owner,
        request: {
          kind: "page_file" as const,
          config: {
            pageId: "report",
            fileId: "file",
            logicalPath: "report.html",
            titleSnapshot: "report.html",
          },
        },
        target: {
          panelId: "right" as const,
          placement: { kind: "same-group" as const, sourceSurfaceId: page.surfaceId },
        },
        mode: "preview" as const,
        navigation: "background" as const,
      };
      const opened = await h.navigator.presentPanelSurface(input);
      if (opened.status !== "presented") throw new Error("File unavailable");
      const state = h.windowOwner.read();
      const scene = h.scenes[makeWorkbenchSceneKey(owner)]!;
      const projection = projectWorkbenchScenePreviews(
        scene,
        state.ephemeralPanels.previewSurfacesByPanel,
        state.ephemeralPanels.tabOrderByPanelGroup,
      ).scene;
      const leaf = findWorkbenchPanelLeafForTab(projection.panels.bottom.layout, opened.surfaceId)!;
      expect(leaf.tabIds).toEqual([page.surfaceId, opened.surfaceId, sibling.surfaceId]);
      expect(scene.panelSurfacesById[page.surfaceId]?.kind).toBe("page_stage");
      expect(scene.panelSurfacesById[opened.surfaceId]).toBeUndefined();
      expect(await h.navigator.presentPanelSurface(input)).toMatchObject({
        surfaceId: opened.surfaceId,
        reused: true,
      });
      expect(await h.navigator.presentPanelSurface({ ...input, mode: "durable" })).toMatchObject({
        surfaceId: opened.surfaceId,
        reused: true,
      });
      const pinned = h.scenes[makeWorkbenchSceneKey(owner)]!;
      expect(
        findWorkbenchPanelLeafForTab(pinned.panels.bottom.layout, opened.surfaceId)?.tabIds,
      ).toEqual(leaf.tabIds);
      expect(Object.values(h.previews)).toHaveLength(0);
      expect(WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(pinned)))).toEqual(
        pinned,
      );
    },
  );
  test("replaces only the destination preview slot", async () => {
    const h = createHarness();
    const owner = { kind: "library" as const };
    const input = {
      owner,
      request: {
        kind: "page_file" as const,
        config: {
          pageId: "page",
          fileId: "first",
          logicalPath: null,
        },
      },
      target: { panelId: "right" as const },
      mode: "preview" as const,
      navigation: "background" as const,
    };
    const first = await h.navigator.presentPanelSurface(input);
    const next = await h.navigator.presentPanelSurface({
      ...input,
      request: { ...input.request, config: { ...input.request.config, fileId: "next" } },
    });
    expect(next).not.toEqual(first);
    expect(Object.values(h.previews)).toHaveLength(1);
    expect(Object.values(h.previews)[0]?.surface).toMatchObject({
      kind: "page_file",
      config: { fileId: "next" },
    });
  });
});

test("renames and retargets a Page File preview before and after pinning", async () => {
  const h = createHarness();
  const owner = { kind: "library" as const };
  const opened = await h.navigator.presentPanelSurface({
    owner,
    request: {
      kind: "page_file",
      config: {
        pageId: "page",
        fileId: "old",
        logicalPath: "old.html",
      },
    },
    target: { panelId: "right" },
    mode: "preview",
    navigation: "background",
  });
  if (opened.status !== "presented") throw new Error("File unavailable");
  updateWorkbenchPageFileConfig(h.windowOwner, owner, opened.surfaceId, {
    fileId: "replacement",
    logicalPath: "output/new.html",
    titleSnapshot: "new.html",
  });
  const preview = Object.values(h.previews)[0]!;
  expect(preview.surface).toMatchObject({
    titleSnapshot: "new.html",
    config: {
      pageId: "page",
      fileId: "replacement",
      logicalPath: "output/new.html",
      titleSnapshot: "new.html",
    },
  });
  expect(
    h.navigator.pinPreview({
      owner,
      panelId: preview.panelId,
      leafId: preview.leafId,
      surfaceId: opened.surfaceId,
    }),
  ).toBe(true);
  updateWorkbenchPageFileConfig(h.windowOwner, owner, opened.surfaceId, {
    logicalPath: "final.html",
    titleSnapshot: "final.html",
  });
  const restored = WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(h.scenes.library)));
  expect(restored.panelSurfacesById[opened.surfaceId]).toMatchObject({
    titleSnapshot: "final.html",
    config: { fileId: "replacement", logicalPath: "final.html", titleSnapshot: "final.html" },
  });
});

test("opening a File from a Page preview pins the source Page first", async () => {
  const h = createHarness();
  const owner = { kind: "library" as const };
  const source = await h.navigator.presentPanelSurface({
    owner,
    request: {
      kind: "page_stage",
      titleSnapshot: "Page",
      config: { pageId: "page" },
    },
    target: { panelId: "right" },
    mode: "preview",
    navigation: "background",
  });
  if (source.status !== "presented") throw new Error("Page unavailable");
  const result = await h.navigator.presentPanelSurface({
    owner,
    request: {
      kind: "page_file",
      config: {
        pageId: "page",
        fileId: "file",
        logicalPath: null,
      },
    },
    target: {
      panelId: "right",
      placement: { kind: "same-group", sourceSurfaceId: source.surfaceId },
    },
    mode: "preview",
    navigation: "background",
  });
  if (result.status !== "presented") throw new Error("File unavailable");
  expect(h.scenes.library?.panelSurfacesById[source.surfaceId]?.kind).toBe("page_stage");
  expect(Object.values(h.previews)).toHaveLength(1);
  const state = h.windowOwner.read();
  const projected = projectWorkbenchScenePreviews(
    h.scenes.library!,
    state.ephemeralPanels.previewSurfacesByPanel,
    state.ephemeralPanels.tabOrderByPanelGroup,
  ).scene;
  expect(
    findWorkbenchPanelLeafForTab(projected.panels.right.layout, result.surfaceId)?.tabIds,
  ).toEqual([source.surfaceId, result.surfaceId]);
});

test.each([
  { kind: "session", sessionId: "session-a" },
  { kind: "project", projectId: "project-a" },
  { kind: "library" },
  { kind: "inbox" },
] as const)(
  "opens a skill in a $kind Scene and focuses the existing placement on reopening",
  async (owner) => {
    const harness = createHarness();
    const config = {
      hostId: "local",
      projectId: "project-a",
      skillId: "inspect",
      manifestPath: "/skills/inspect/SKILL.md",
    };
    const input = {
      owner,
      request: { kind: "skill", config, titleSnapshot: "Inspect" },
      target: { panelId: "right" },
      mode: "durable",
      navigation: "select-owner",
    } as const;
    const opened = await harness.navigator.presentPanelSurface(input);
    if (opened.status !== "presented") throw new Error(opened.reason);
    const reused = await harness.navigator.presentPanelSurface({
      ...input,
      request: { ...input.request, config: { ...config, projectId: null } },
    });
    expect(reused).toMatchObject({
      status: "presented",
      reused: true,
      surfaceId: opened.surfaceId,
    });
    const scene = WorkbenchSceneSnapshotSchema.parse(harness.scenes[makeWorkbenchSceneKey(owner)]);
    expect(scene.panelSurfacesById[opened.surfaceId]).toMatchObject({ kind: "skill", config });
    expect(
      findWorkbenchPanelLeafForTab(scene.panels.right.layout, opened.surfaceId)?.activeTabId,
    ).toBe(opened.surfaceId);
  },
);

test("replaces Customize previews beside Home, updates and pins the same tab, and rejoins Home on close", async () => {
  const h = createHarness();
  const owner = CUSTOMIZE_SCENE_OWNER;
  const scene = materializeInitialWorkbenchScene(owner);
  const home = scene.primary!;
  const location = { kind: "customize", path: "/skills", projectId: "alpha" } as const;
  h.windowOwner.setSceneAndNavigate(owner, () => scene, location);
  const target = {
    panelId: "right",
    placement: { kind: "adjacent-right", sourceSurfaceId: home.id },
  } as const;
  const base = { owner, target, navigation: "background", mode: "preview" } as const;
  const instruction = await h.navigator.presentPanelSurface({
    ...base,
    request: {
      kind: "instruction",
      config: { instructionId: "personal" },
    },
  });
  const skill = await h.navigator.presentPanelSurface({
    ...base,
    request: {
      kind: "skill",
      config: { hostId: "local", projectId: "alpha", skillId: "inspect", manifestPath: null },
    },
  });
  if (instruction.status !== "presented" || skill.status !== "presented")
    throw new Error("Preview unavailable");
  const [entry] = Object.values(h.previews);
  expect(entry?.surface.id).toBe(skill.surfaceId);
  expect(Object.keys(h.previews)).toHaveLength(1);
  expect(Object.values(h.scenes.customize!.panelSurfacesById)).toEqual([]);
  const layout = h.scenes.customize!.panels.right.layout;
  const homeLeaf = findWorkbenchPanelLeafForTab(layout, home.id)!;
  expect(findNearestWorkbenchPanelLeafToRight(layout, homeLeaf.id)).toBe(entry?.leafId);
  const project = () => {
    const state = h.windowOwner.read();
    return projectWorkbenchScenePreviews(
      h.scenes.customize!,
      state.ephemeralPanels.previewSurfacesByPanel,
    ).scene;
  };
  expect(activeCustomizeItem(project())).toMatchObject({ kind: "skill", skillId: "inspect" });
  const opened = entry?.surface;
  if (!isCustomizeItemSurface(opened) || opened.kind !== "skill") throw new Error("Missing Skill");
  updateCustomizeSurface(h.windowOwner, owner, opened, {
    kind: "skill",
    config: { ...opened.config, skillId: "review" },
    titleSnapshot: "Review",
  });
  updateCustomizeSurface(h.windowOwner, owner, opened, { titleSnapshot: "Stale name" });
  expect(activeCustomizeItem(project())).toMatchObject({ kind: "skill", skillId: "review" });
  const observation = WorkbenchRendererObservationSchema.parse(
    readWorkbenchAgentContext(h.windowOwner.read(), owner),
  );
  expect(observation.tabs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        protected: true,
        surface: expect.objectContaining({ kind: "customize" }),
      }),
      expect.objectContaining({
        preview: true,
        surface: expect.objectContaining({ kind: "skill" }),
      }),
    ]),
  );
  expect(
    h.navigator.pinPreview({
      owner,
      panelId: "right",
      leafId: entry!.leafId,
      surfaceId: skill.surfaceId,
    }),
  ).toBe(true);
  expect(h.scenes.customize?.panelSurfacesById[skill.surfaceId]?.titleSnapshot).toBe("Review");
  expect(h.previews).toEqual({});

  const receipt = await h.executor.execute({
    sceneOwner: owner,
    operationId: "close-customize-skill",
    expectedPresentationRevision: h.windowOwner.read().presentationRevision,
    command: { kind: "close_tab", tabId: skill.surfaceId },
  });
  expect(receipt.error).toBeNull();
  expect(
    listWorkbenchPanelLeaves(h.scenes.customize!.panels.right.layout).map((leaf) => leaf.tabIds),
  ).toEqual([[home.id]]);
  expect(h.scenes.customize?.panels.right.size.fullWidth).toBe(true);
  expect(h.windowOwner.read().windowState.location).toEqual(location);
});

test("opens Agent instructions durably beside a Session conversation", async () => {
  const h = createHarness();
  const owner = { kind: "session", sessionId: "chat" } as const;
  const config = { hostId: "local", projectId: "alpha", agentId: "codex" };
  const result = await h.navigator.presentPanelSurface({
    owner,
    request: { kind: "agent_instructions", config },
    target: { panelId: "right" },
    mode: "durable",
    navigation: "background",
  });
  if (result.status !== "presented") throw new Error("Session tab unavailable");
  const scene = h.scenes["session:chat"]!;
  expect(scene.panelSurfacesById[result.surfaceId]).toMatchObject({
    kind: "agent_instructions",
    config,
  });
  expect(findWorkbenchPanelLeafForTab(scene.panels.right.layout, result.surfaceId)).not.toBeNull();
  expect(h.previews).toEqual({});
});
