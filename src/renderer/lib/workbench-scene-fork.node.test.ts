import { describe, expect, test } from "vite-plus/test";
import { WorkbenchSceneSnapshotSchema } from "../../shared/schemas/workbench-scene";
import {
  findWorkbenchPanelLeafForTab,
  flattenWorkbenchPanelTabIds,
  listWorkbenchPanelLeaves,
} from "../../shared/workbench-panel-layout";
import {
  activateWorkbenchSceneSurface,
  createWorkbenchSceneSurface,
  materializeInitialWorkbenchScene,
  patchWorkbenchScenePanel,
  splitWorkbenchSceneLeaf,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../shared/workbench-scene";
import { forkWorkbenchSessionScene, inheritForkedWorkbenchScene } from "./workbench-scene-fork";

const SOURCE = { kind: "session", sessionId: "source" } as const;

function identities() {
  let next = 0;
  return { createId: (kind: string) => `${kind}-${++next}` };
}

function surface<Kind extends WorkbenchSurfaceDescriptor["kind"]>(
  id: string,
  kind: Kind,
  config: Extract<WorkbenchSurfaceDescriptor, { kind: Kind }>["config"],
  state: unknown = null,
): WorkbenchSurfaceDescriptor {
  return { id, kind, config, titleSnapshot: id, stateKey: 3, state } as WorkbenchSurfaceDescriptor;
}

const page = surface("page", "page_stage", { pageId: "page-1" });
const file = surface(
  "file",
  "files",
  {
    projectId: "project",
    hostId: "local",
    workspaceRoot: "/repo",
    cwd: "/repo",
    path: "/repo/src/a.ts",
  },
  {
    draft: { path: "/repo/src/a.ts", content: "unsaved", baseMtimeMs: 1, updatedAt: "now" },
    pendingReveal: { line: 4 },
    wordWrap: true,
    comparison: { path: "/repo/src/a.ts", visible: true, source: null },
  },
);
const outsideFile = surface("outside", "files", {
  projectId: "project",
  hostId: "local",
  workspaceRoot: "/repo",
  cwd: "/repo",
  path: "/notes/todo.md",
});
const terminal = surface("terminal", "terminal", {
  terminalSessionId: "terminal-source",
  context: { kind: "session", sessionId: "source" },
});
const drivenBrowser = surface("browser", "browser", {
  browserTabId: "browser-source",
  browserStorageId: "storage-source",
  browserUseSource: { codexSessionId: "source" },
  url: "http://localhost:3000/",
  title: "App",
});
const sideChat = surface("side-chat", "side_chat", { sessionId: "side-child" });
const review = surface("review", "review", { projectId: "project" }, { pendingReviewOpen: {} });
const threadApp = surface("app", "plugin_app", {
  kind: "thread",
  pluginId: "plugin@market",
  entryId: "entry",
  projectId: "project",
  sessionId: "source",
});

/** Right: [page, file, outside file, terminal] beside [browser, side chat*]; bottom: [review]. */
function workingScene(): WorkbenchSceneSnapshot {
  const factory = identities();
  let scene = materializeInitialWorkbenchScene(SOURCE, { identityFactory: factory });
  for (const tab of [page, file, outsideFile, terminal, drivenBrowser, sideChat, threadApp])
    scene = createWorkbenchSceneSurface(scene, { panelId: "right", surface: tab });
  const leafId = scene.panels.right.layout.activeLeafId;
  scene = splitWorkbenchSceneLeaf(scene, {
    panelId: "right",
    leafId,
    side: "right",
    surfaceId: drivenBrowser.id,
    identityFactory: factory,
  });
  const besideId = findWorkbenchPanelLeafForTab(scene.panels.right.layout, drivenBrowser.id)!.id;
  scene = createWorkbenchSceneSurface(scene, {
    panelId: "right",
    targetLeafId: besideId,
    surface: surface("side-chat-2", "side_chat", { sessionId: "side-child-2" }),
  });
  scene = activateWorkbenchSceneSurface(scene, "right", besideId, "side-chat-2");
  scene = createWorkbenchSceneSurface(scene, { panelId: "bottom", surface: review });
  return patchWorkbenchScenePanel(scene, "right", {
    collapsed: false,
    size: { widthPx: 720, fullWidth: true },
  });
}

function tabsOf(scene: WorkbenchSceneSnapshot, panelId: "right" | "bottom") {
  return listWorkbenchPanelLeaves(scene.panels[panelId].layout).map((leaf) =>
    leaf.tabIds.map((id) => scene.panelSurfacesById[id]!),
  );
}

describe("forking a chat's side panel", () => {
  test("carries each tab the fork can use, rebound to the fork and its worktree", () => {
    const source = workingScene();
    const fork = forkWorkbenchSessionScene(source, {
      targetSessionId: "fork",
      relocation: { from: "/repo", to: "/worktrees/fork/repo" },
      identityFactory: identities(),
    });

    expect(WorkbenchSceneSnapshotSchema.parse(fork)).toEqual(fork);
    expect(fork.owner).toEqual({ kind: "session", sessionId: "fork" });
    expect(fork.primary).toMatchObject({ kind: "conversation", config: { sessionId: "fork" } });

    const [first, beside] = tabsOf(fork, "right");
    expect(first!.map((tab) => tab.kind)).toEqual([
      "page_stage",
      "files",
      "files",
      "terminal",
      "plugin_app",
    ]);
    const [forkPage, forkFile, forkOutside, forkTerminal, forkApp] = first!;
    expect(forkPage!.config).toEqual(page.config);
    expect(forkFile).toMatchObject({
      id: "file:local:/worktrees/fork/repo/src/a.ts",
      config: {
        workspaceRoot: "/worktrees/fork/repo",
        cwd: "/worktrees/fork/repo",
        path: "/worktrees/fork/repo/src/a.ts",
      },
      // How the file is viewed follows; unsaved edits and a pending reveal stay with the source.
      state: {
        wordWrap: true,
        comparison: { path: "/worktrees/fork/repo/src/a.ts", visible: true, source: null },
      },
    });
    expect(forkOutside!.config).toMatchObject({ path: "/notes/todo.md" });
    expect(forkTerminal).toMatchObject({
      titleSnapshot: "Terminal",
      config: { context: { kind: "session", sessionId: "fork" } },
      state: null,
    });
    expect(forkTerminal!.config).not.toMatchObject({ terminalSessionId: "terminal-source" });
    expect(forkApp!.config).toMatchObject({ kind: "thread", sessionId: "fork" });

    // The side chat belongs to the source; its group selects the Browser as if it were closed.
    expect(beside!.map((tab) => tab.kind)).toEqual(["browser"]);
    const forkBrowser = beside![0]!;
    expect(forkBrowser.config).toMatchObject({ url: "http://localhost:3000/", title: "App" });
    expect(forkBrowser.config).not.toHaveProperty("browserUseSource");
    expect(forkBrowser.config).not.toMatchObject({ browserTabId: "browser-source" });
    expect(forkBrowser.config).not.toMatchObject({ browserStorageId: "storage-source" });
    const besideLeaf = findWorkbenchPanelLeafForTab(fork.panels.right.layout, forkBrowser.id)!;
    expect(besideLeaf.activeTabId).toBe(forkBrowser.id);

    expect(tabsOf(fork, "bottom")).toEqual([[expect.objectContaining({ kind: "review" })]]);
    expect(tabsOf(fork, "bottom")[0]![0]!.state).toBeNull();
    expect(fork.panels.right).toMatchObject({
      collapsed: false,
      size: { widthPx: 720, fullWidth: true },
    });

    // No tab, group or runtime identity is shared with the source except a file's own path key.
    const sourceIds = new Set([
      ...Object.keys(source.panelSurfacesById),
      ...listWorkbenchPanelLeaves(source.panels.right.layout).map((leaf) => leaf.id),
    ]);
    for (const id of [
      ...Object.keys(fork.panelSurfacesById).filter((id) => !id.startsWith("file:")),
      ...listWorkbenchPanelLeaves(fork.panels.right.layout).map((leaf) => leaf.id),
    ])
      expect(sourceIds.has(id)).toBe(false);
  });

  test("a fork in the same folder keeps every path", () => {
    const fork = forkWorkbenchSessionScene(workingScene(), {
      targetSessionId: "fork",
      relocation: null,
      identityFactory: identities(),
    });
    const files = Object.values(fork.panelSurfacesById).filter((tab) => tab.kind === "files");
    expect(files.map((tab) => tab.config)).toEqual([file.config, outsideFile.config]);
  });

  test("a panel left with nothing closes and gives up focus", () => {
    let source = createWorkbenchSceneSurface(materializeInitialWorkbenchScene(SOURCE), {
      panelId: "bottom",
      surface: sideChat,
    });
    source = createWorkbenchSceneSurface(source, { panelId: "right", surface: page });
    source = activateWorkbenchSceneSurface(
      source,
      "bottom",
      source.panels.bottom.layout.activeLeafId,
      sideChat.id,
    );
    expect(source.lastFocusedPanelId).toBe("bottom");

    const fork = forkWorkbenchSessionScene(source, { targetSessionId: "fork", relocation: null });
    expect(flattenWorkbenchPanelTabIds(fork.panels.bottom.layout)).toEqual([]);
    expect(fork.panels.bottom.collapsed).toBe(true);
    expect(fork.lastFocusedPanelId).toBeNull();
    expect(fork.panels.right.collapsed).toBe(false);
  });

  test("only a fork with no tabs of its own in the window takes on the source's", () => {
    const source = workingScene();
    const input = { targetSessionId: "fork", relocation: null } as const;
    const fresh = materializeInitialWorkbenchScene({ kind: "session", sessionId: "fork" });
    expect(inheritForkedWorkbenchScene(source, undefined, input)).not.toBeNull();
    expect(inheritForkedWorkbenchScene(source, fresh, input)).not.toBeNull();

    const opened = createWorkbenchSceneSurface(fresh, { panelId: "right", surface: page });
    expect(inheritForkedWorkbenchScene(source, opened, input)).toBeNull();
    expect(inheritForkedWorkbenchScene(undefined, undefined, input)).toBeNull();
    expect(
      inheritForkedWorkbenchScene(materializeInitialWorkbenchScene(SOURCE), undefined, input),
    ).toBeNull();
    expect(
      inheritForkedWorkbenchScene(source, undefined, { ...input, targetSessionId: "source" }),
    ).toBeNull();
  });
});
