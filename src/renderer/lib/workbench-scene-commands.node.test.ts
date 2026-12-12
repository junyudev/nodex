import { WorkbenchSceneSnapshotSchema } from "../../shared/schemas/workbench-scene";
import {
  WorkbenchSubmitPresentationSchema,
  WorkbenchObservedPanelSchema,
} from "../../shared/nodex-app-tools/workbench";
import {
  makePreviewWorkspaceFileTab,
  makePreviewWorkbenchTabProjection,
  makeWorkbenchTabProjectionDraft,
} from "./workbench-panel-preview";
import { makeTestWorkbenchSession } from "../components/workbench/workbench-testkit/panel-fixtures";
import { readWorkbenchSubmitPresentation } from "./workbench-agent-context";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  WORKBENCH_COMMAND_MAX_RECEIPTS,
  WorkbenchCommandEnvelopeSchema,
  type WorkbenchCommand,
  type WorkbenchCommandEnvelope,
} from "../../shared/nodex-app-tools/workbench-commands";
import { createDefaultWorkbenchLayoutSnapshot } from "../../shared/workbench-layout";
import {
  createWorkbenchSceneSurface,
  makeWorkbenchSceneKey,
  materializeInitialWorkbenchScene,
  patchWorkbenchScenePanel,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../shared/workbench-scene";
import {
  createMaitaiStore,
  createScopeHandle,
  disposeMaitaiStore,
  getMaitaiRootView,
} from "./maitai/maitai-store";
import { createWorkbenchAgentCommands } from "./workbench-agent-commands";
import { readWorkbenchAgentContext } from "./workbench-agent-context";
import { makeWorkbenchPanelSlotKey } from "./workbench-panel-slot-key";
import { presentWorkbenchSessionPanelsWithScene } from "./workbench-scene-presentation";
import { createWorkbenchPanelTabOpenerStore } from "./workbench-panel-tab-opener-state";
import { workbenchSceneCommandOpenerLifecycle } from "./workbench-scene-command-opener";
import {
  createWorkbenchSceneCommands,
  type WorkbenchSceneCommandLifecycle,
} from "./workbench-scene-commands";
import {
  getWorkbenchWindowOwner,
  type WorkbenchWindowPersistenceReceipt,
} from "./workbench-window-owner";

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
});

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Value>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function page(id: string): WorkbenchSurfaceDescriptor {
  return {
    id,
    kind: "page_stage",
    titleSnapshot: id,
    stateKey: 0,
    state: null,
    config: { pageId: `page:${id}` },
  };
}
function browser(id: string): WorkbenchSurfaceDescriptor {
  return {
    id,
    kind: "browser",
    titleSnapshot: id,
    stateKey: 0,
    state: null,
    config: { browserTabId: `browser:${id}` },
  };
}
function seededScene(
  sceneOwner: WorkbenchSceneOwner,
  surfaces: readonly WorkbenchSurfaceDescriptor[],
) {
  return surfaces.reduce(
    (scene, surface) => createWorkbenchSceneSurface(scene, { panelId: "right", surface }),
    materializeInitialWorkbenchScene(sceneOwner),
  );
}

function fixture(scene: WorkbenchSceneSnapshot) {
  const store = createMaitaiStore();
  disposers.push(() => disposeMaitaiStore(store));
  const owner = getWorkbenchWindowOwner(createScopeHandle(getMaitaiRootView(store)), {
    ...createDefaultWorkbenchLayoutSnapshot(),
    scenesByOwnerKey: { [makeWorkbenchSceneKey(scene.owner)]: scene },
  });
  owner.initialize();
  let layoutRevision = 0;
  const commit = vi.fn<
    (
      snapshot: Parameters<Parameters<typeof owner.registerPersistenceCommit>[0]>[0],
    ) => Promise<WorkbenchWindowPersistenceReceipt>
  >(async (snapshot) => ({ ...snapshot, sessionId: "window-a", layoutRevision: ++layoutRevision }));
  owner.registerPersistenceCommit(commit);
  const lifecycle = {
    prepareClose: vi.fn<WorkbenchSceneCommandLifecycle["prepareClose"]>(async () => true),
    close: vi.fn<WorkbenchSceneCommandLifecycle["close"]>(async () => {}),
  };
  const executor = createWorkbenchSceneCommands(owner, lifecycle);
  let nextOperation = 0;
  const envelope = (command: WorkbenchCommand): WorkbenchCommandEnvelope => ({
    operationId: `operation-${++nextOperation}`,
    sceneOwner: scene.owner,
    expectedPresentationRevision: owner.read().presentationRevision,
    command,
  });
  const execute = (command: WorkbenchCommand) => executor.execute(envelope(command));
  const observe = () => readWorkbenchAgentContext(owner.read(), scene.owner)!;
  return { owner, commit, lifecycle, executor, envelope, execute, observe };
}

describe("shared Workbench Scene executor", () => {
  test.each(["left", "right"] as const)(
    "sets Session physical side to %s with a side-only command",
    async (side) => {
      const scene = seededScene({ kind: "session", sessionId: "session-a" }, [page("a")]);
      const subject = fixture(scene);
      const receipt = await subject.execute({ kind: "set_panel_state", panelId: "right", side });
      expect(receipt).toMatchObject({ applied: true, persisted: true, error: null });
      const stored = subject.owner.read().windowState.scenesByOwnerKey["session:session-a"]!;
      expect(stored.panels.right.side).toBe(side);
      const observedPanel = subject.observe().panels.find((panel) => panel.panelId === "right");
      expect(WorkbenchObservedPanelSchema.parse(observedPanel).side).toBe(side);
      expect(WorkbenchSceneSnapshotSchema.parse(stored)).toEqual(stored);
    },
  );

  test.each([
    { owner: { kind: "session", sessionId: "session-a" }, panelId: "bottom" },
    { owner: { kind: "project", projectId: "project-a" }, panelId: "right" },
    { owner: { kind: "inbox" }, panelId: "right" },
    { owner: { kind: "library" }, panelId: "right" },
  ] as const)(
    "rejects side on $owner.kind $panelId without changing the Scene",
    async ({ owner, panelId }) => {
      const subject = fixture(materializeInitialWorkbenchScene(owner));
      const before = subject.owner.read().windowState;
      const receipt = await subject.execute({ kind: "set_panel_state", panelId, side: "left" });
      expect(receipt).toMatchObject({
        applied: false,
        persisted: false,
        error: "invalid_placement",
      });
      expect(subject.owner.read().windowState).toBe(before);
      expect(subject.commit).not.toHaveBeenCalled();
    },
  );

  test.each([false, true])(
    "closing the final content tab preserves fullWidth=%s",
    async (fullWidth) => {
      const scene = patchWorkbenchScenePanel(
        seededScene({ kind: "session", sessionId: "session-a" }, [page("last")]),
        "right",
        { collapsed: false, size: { fullWidth } },
      );
      const subject = fixture(scene);
      subject.owner.navigate({ kind: "session", sessionId: "session-a", projectContextId: null });
      expect(await subject.execute({ kind: "close_tab", tabId: "last" })).toMatchObject({
        applied: true,
        persisted: true,
        error: null,
      });
      const stored = subject.owner.read().windowState.scenesByOwnerKey["session:session-a"]!;
      expect(stored.panelSurfacesById).toEqual({});
      expect(stored.panels.right).toMatchObject({ collapsed: true, size: { fullWidth } });
      expect(subject.observe().tabs.find((tab) => tab.protected)).toMatchObject({ visible: true });
    },
  );

  test.each([false, true])(
    "selects a retained tab and fullWidth=%s atomically after preview save succeeds",
    async (fullWidth) => {
      const scene = patchWorkbenchScenePanel(
        seededScene({ kind: "session", sessionId: "session-a" }, [page("target")]),
        "right",
        { collapsed: true },
      );
      const subject = fixture(scene);
      const groupId = scene.panels.right.layout.activeLeafId;
      const slot = makeWorkbenchPanelSlotKey("session:session-a", "right", groupId);
      const preview = makePreviewWorkspaceFileTab(
        makeTestWorkbenchSession({ id: "session-a", projectId: "project-a" }),
        "right",
        {
          path: "/workspace/draft.ts",
          title: "Draft",
          cwd: "/workspace",
          workspaceRoot: "/workspace",
          leafId: groupId,
        },
      );
      subject.owner.dispatchEphemeral({
        type: "update",
        field: "previewTabsByPanel",
        update: { [slot]: preview },
      });
      const requestedScene = () =>
        patchWorkbenchScenePanel(
          subject.owner.read().windowState.scenesByOwnerKey["session:session-a"]!,
          "right",
          { collapsed: false, size: { fullWidth } },
        );
      const before = subject.owner.read();
      subject.lifecycle.prepareClose.mockResolvedValueOnce(false);
      expect(
        await subject.executor.execute(
          subject.envelope({ kind: "activate_tab", tabId: "target" }),
          () => true,
          { preparedScene: requestedScene() },
        ),
      ).toMatchObject({ applied: false, error: "save_failed" });
      expect(subject.owner.read()).toBe(before);
      expect(subject.commit).not.toHaveBeenCalled();

      const publications: Array<{
        fullWidth: boolean;
        collapsed: boolean;
        selected: string | null;
      }> = [];
      const release = subject.owner.subscribe(() => {
        const current = subject.owner.read().windowState.scenesByOwnerKey["session:session-a"]!;
        publications.push({
          fullWidth: current.panels.right.size.fullWidth === true,
          collapsed: current.panels.right.collapsed,
          selected:
            current.panels.right.layout.root.type === "leaf"
              ? current.panels.right.layout.root.activeTabId
              : null,
        });
      });
      try {
        expect(
          await subject.executor.execute(
            subject.envelope({ kind: "activate_tab", tabId: "target" }),
            () => true,
            { preparedScene: requestedScene() },
          ),
        ).toMatchObject({ applied: true, persisted: true, error: null });
        expect(publications).toEqual([{ fullWidth, collapsed: false, selected: "target" }]);
        expect(subject.commit).toHaveBeenCalledOnce();
        expect(subject.owner.read().ephemeralPanels.previewTabsByPanel).toEqual({});
      } finally {
        release();
      }
    },
  );

  test("reactivates the existing runtime tab without duplicating its surface", async () => {
    const subject = fixture(seededScene({ kind: "session", sessionId: "session" }, []));
    const opened = await subject.execute({
      kind: "open_surface",
      panelId: "bottom",
      surface: {
        kind: "terminal",
        titleSnapshot: "Terminal",
        config: {
          terminalSessionId: "terminal",
          context: { kind: "session", sessionId: "session" },
        },
      },
    });
    expect(opened).toMatchObject({ applied: true, error: null });
    const before = subject.observe().tabs.map((tab) => tab.tabId);
    const activated = await subject.execute({ kind: "activate_surface", tabId: opened.tabId! });
    expect(activated).toMatchObject({ tabId: opened.tabId, error: null });
    expect(subject.observe().tabs.map((tab) => tab.tabId)).toEqual(before);
  });

  test("opens a file at a line in a hidden Session without changing location, then navigates through the same receipt boundary", async () => {
    const subject = fixture(seededScene({ kind: "library" }, [page("visible")]));
    subject.owner.selectLibrary();
    const sceneOwner = { kind: "session" as const, sessionId: "hidden" };
    const ledger = createWorkbenchAgentCommands(subject.owner, subject.executor);
    const input: WorkbenchCommandEnvelope = {
      operationId: "open-file",
      sceneOwner,
      expectedPresentationRevision: subject.owner.read().presentationRevision,
      command: {
        kind: "open_surface",
        panelId: "right",
        surface: {
          kind: "files",
          titleSnapshot: "app.ts",
          config: {
            projectId: null,
            hostId: "local",
            cwd: "/workspace",
            workspaceRoot: "/workspace",
            path: "/workspace/app.ts",
          },
        },
        reveal: { kind: "file", line: 12 },
      },
    };
    const opened = await ledger.execute(input, () => true);
    expect(opened).toMatchObject({ applied: true, persisted: true, error: null });
    expect(subject.owner.read().windowState.location).toMatchObject({ kind: "library" });
    const scene =
      subject.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(sceneOwner)]!;
    expect(scene.panelSurfacesById[opened.tabId!]).toMatchObject({
      kind: "files",
      state: { pendingReveal: { line: 12 } },
    });
    const revision = subject.owner.read().presentationRevision;
    expect(
      await ledger.execute({ ...input, expectedPresentationRevision: revision }, () => true),
    ).toBe(opened);
    expect(subject.owner.read().presentationRevision).toBe(revision);
    expect(
      await ledger.execute(
        {
          ...input,
          command: { ...input.command, reveal: { kind: "file", line: 20 } } as WorkbenchCommand,
        },
        () => true,
      ),
    ).toMatchObject({ error: "operation_id_reused" });
    const navigated = await ledger.execute(
      {
        operationId: "navigate",
        sceneOwner,
        expectedPresentationRevision: revision,
        command: { kind: "navigate_session", projectId: null },
      },
      () => true,
    );
    expect(navigated).toMatchObject({ applied: true, persisted: true, error: null });
    expect(subject.owner.read().windowState.location).toEqual({
      kind: "session",
      sessionId: "hidden",
      projectContextId: null,
    });
    expect(Object.keys(subject.owner.read().windowState.scenesByOwnerKey)).toContain("library");
  });

  test("seeds an Agent's fork with its source chat's panel once, without moving the window", async () => {
    const source = seededScene({ kind: "session", sessionId: "source" }, [
      page("notes"),
      browser("preview"),
    ]);
    const subject = fixture(source);
    subject.owner.selectLibrary();
    const ledger = createWorkbenchAgentCommands(subject.owner, subject.executor);
    const forkOwner = { kind: "session" as const, sessionId: "fork" };
    const inherit = (operationId: string, sourceSessionId = "source") =>
      ledger.execute(
        {
          operationId,
          sceneOwner: forkOwner,
          expectedPresentationRevision: subject.owner.read().presentationRevision,
          command: { kind: "inherit_fork_scene", sourceSessionId, relocation: null },
        },
        () => true,
      );

    expect(await inherit("unknown-source", "elsewhere")).toMatchObject({
      applied: false,
      error: null,
    });
    expect(subject.owner.read().windowState.scenesByOwnerKey["session:fork"]).toBeUndefined();

    expect(await inherit("fork-scene")).toMatchObject({
      applied: true,
      persisted: true,
      error: null,
    });
    expect(subject.owner.read().windowState.location).toMatchObject({ kind: "library" });
    const fork = subject.owner.read().windowState.scenesByOwnerKey["session:fork"]!;
    const tabs = Object.values(fork.panelSurfacesById);
    expect(tabs.map((tab) => tab.kind)).toEqual(["page_stage", "browser"]);
    expect(tabs[1]!.config).not.toMatchObject({ browserTabId: "browser:preview" });

    // A later request never replaces what the fork already has.
    expect(await inherit("fork-scene-again")).toMatchObject({ applied: false, error: null });
    expect(subject.owner.read().windowState.scenesByOwnerKey["session:fork"]).toBe(fork);
  });

  test("rejects stale Session presentation and mismatched reveals before changing a Scene", async () => {
    const subject = fixture(seededScene({ kind: "session", sessionId: "session" }, []));
    const input = subject.envelope({
      kind: "open_surface",
      panelId: "right",
      surface: { kind: "browser", titleSnapshot: "Browser", config: { browserTabId: "browser" } },
      reveal: { kind: "file", line: 1 },
    });
    expect(await subject.executor.execute(input)).toMatchObject({
      error: "invalid_command",
      applied: false,
    });
    expect(subject.commit).not.toHaveBeenCalled();
    expect(
      await subject.executor.execute({
        ...input,
        expectedPresentationRevision: input.expectedPresentationRevision + 1,
      }),
    ).toMatchObject({ error: "stale_presentation", applied: false });
    expect(
      await subject.executor.execute(
        subject.envelope({ kind: "navigate_session", projectId: null }),
        () => false,
      ),
    ).toMatchObject({ error: "revoked_generation", applied: false });
    const ledger = createWorkbenchAgentCommands(subject.owner, subject.executor);
    const navigation = subject.envelope({ kind: "navigate_session", projectId: null });
    expect(
      await ledger.execute(
        {
          ...navigation,
          expectedPresentationRevision: navigation.expectedPresentationRevision + 1,
        },
        () => true,
      ),
    ).toMatchObject({ error: "stale_presentation", applied: false });
    expect(await ledger.execute(navigation, () => true)).toMatchObject({
      error: null,
      applied: true,
    });
  });

  test("keeps background Browser insertion and opener close routing on the shared executor", async () => {
    const scene = seededScene({ kind: "session", sessionId: "session-a" }, [
      browser("parent"),
      browser("unrelated"),
    ]);
    const subject = fixture(scene);
    const opener = createWorkbenchPanelTabOpenerStore();
    const executor = createWorkbenchSceneCommands(subject.owner, {
      ...subject.lifecycle,
      ...workbenchSceneCommandOpenerLifecycle(opener),
    });
    const execute = (command: WorkbenchCommand, options?: Parameters<typeof executor.execute>[2]) =>
      executor.execute(subject.envelope(command), undefined, options);
    await execute({ kind: "activate_tab", tabId: "parent" });
    const groupId = scene.panels.right.layout.activeLeafId;
    await execute(
      {
        kind: "open_tab",
        panelId: "right",
        groupId,
        surface: {
          kind: "browser",
          titleSnapshot: "Child",
          config: { browserTabId: "child-runtime" },
        },
      },
      {
        surfaceId: "child",
        open: { presentation: "background", targetIndex: 1, openerTabId: "parent" },
      },
    );
    expect(subject.observe().groups.find((group) => group.groupId === groupId)).toMatchObject({
      tabIds: ["parent", "child", "unrelated"],
      selectedTabId: "parent",
    });
    await execute({ kind: "activate_tab", tabId: "child" });
    await execute({ kind: "close_tab", tabId: "child" });
    expect(subject.observe().groups.find((group) => group.groupId === groupId)?.selectedTabId).toBe(
      "parent",
    );
  });

  test.each([
    {
      kind: "page_stage",
      titleSnapshot: "Library Page",
      config: { pageId: "page-a" },
    },
    {
      kind: "canvas_stage",
      titleSnapshot: "Library Canvas",
      config: { routingContext: { kind: "library" }, canvasBlockId: "canvas-a" },
    },
    {
      kind: "db_view",
      titleSnapshot: "Library View",
      config: {
        routingContext: { kind: "library" },
        target: { kind: "database-view", databaseViewId: "view-a" },
      },
    },
    {
      kind: "db_view",
      titleSnapshot: "Project default",
      config: {
        routingContext: { kind: "project", projectId: "project-a" },
        target: { kind: "project-default" },
      },
    },
  ] as const)(
    "opens $titleSnapshot in a Session without changing its resource authority",
    async (surface) => {
      const scene = materializeInitialWorkbenchScene({ kind: "session", sessionId: "session-a" });
      const subject = fixture(scene);
      const result = await subject.execute({
        kind: "open_tab",
        panelId: "right",
        groupId: scene.panels.right.layout.activeLeafId,
        surface,
      });
      expect(result).toMatchObject({ applied: true });
      const updated =
        subject.owner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(scene.owner)]!;
      const projection = presentWorkbenchSessionPanelsWithScene(
        { id: "session-a", projectId: "other-project" },
        updated,
      );
      expect(projection.tabs).toHaveLength(1);
      expect(projection.tabs[0]).toMatchObject({ kind: surface.kind, config: surface.config });
      expect(subject.commit).toHaveBeenCalledOnce();
    },
  );

  test("changes a hidden Scene and reports the exact queued layout even when navigation advances", async () => {
    const scene = seededScene({ kind: "library" }, [page("a"), page("b")]);
    const subject = fixture(scene);
    const acknowledgement = deferred<WorkbenchWindowPersistenceReceipt>();
    subject.commit.mockImplementationOnce(() => acknowledgement.promise);
    const before = subject.owner.read().windowState.location;
    const command = subject.execute({
      kind: "reorder_tabs",
      panelId: "right",
      groupId: scene.panels.right.layout.activeLeafId,
      tabIds: ["b", "a"],
    });
    expect(subject.owner.read().windowState.location).toBe(before);
    expect(subject.observe().groups.find((group) => group.panelId === "right")?.tabIds).toEqual([
      "b",
      "a",
    ]);
    const captured = subject.commit.mock.calls[0]![0];
    subject.owner.selectProject("another-project");
    acknowledgement.resolve({ ...captured, sessionId: "window-a", layoutRevision: 31 });
    expect(await command).toMatchObject({
      applied: true,
      persisted: true,
      presentationRevision: captured.presentationRevision,
      layoutRevision: 31,
      error: null,
    });
    expect(subject.owner.read().presentationRevision).toBeGreaterThan(
      captured.presentationRevision,
    );
  });

  test.each(["revision", "generation"] as const)(
    "checks %s after asynchronous save preparation before removing a tab",
    async (fence) => {
      const subject = fixture(seededScene({ kind: "library" }, [page("a")]));
      const save = deferred<boolean>();
      subject.lifecycle.prepareClose.mockImplementationOnce(() => save.promise);
      let current = true;
      const result = subject.executor.execute(
        subject.envelope({ kind: "close_tab", tabId: "a" }),
        () => current,
      );
      expect(subject.lifecycle.prepareClose).toHaveBeenCalledOnce();
      if (fence === "revision") subject.owner.selectProject("another-project");
      else current = false;
      save.resolve(true);
      expect(await result).toMatchObject({
        applied: false,
        persisted: false,
        error: fence === "revision" ? "stale_presentation" : "revoked_generation",
      });
      expect(subject.observe().tabs.some((tab) => tab.tabId === "a")).toBe(true);
      expect(subject.lifecycle.close).not.toHaveBeenCalled();
      expect(subject.commit).not.toHaveBeenCalled();
    },
  );

  test("vetoes failed saves and distinguishes an applied change whose persistence failed", async () => {
    const subject = fixture(seededScene({ kind: "library" }, [page("a")]));
    subject.lifecycle.prepareClose.mockResolvedValueOnce(false);
    expect(await subject.execute({ kind: "close_tab", tabId: "a" })).toMatchObject({
      applied: false,
      error: "save_failed",
    });
    expect(subject.observe().tabs.map((tab) => tab.tabId)).toEqual(["a"]);
    subject.commit.mockRejectedValueOnce(new Error("layout rejected"));
    expect(await subject.execute({ kind: "close_tab", tabId: "a" })).toMatchObject({
      applied: true,
      persisted: false,
      layoutRevision: null,
      error: "persistence_failed",
    });
    expect(subject.observe().tabs).toEqual([]);
    expect(subject.lifecycle.close).toHaveBeenCalledOnce();
  });

  test("closes an existing preview without pinning it or claiming a durable tab change", async () => {
    const scene = materializeInitialWorkbenchScene({ kind: "project", projectId: "project-a" });
    const subject = fixture(scene);
    const groupId = scene.panels.right.layout.activeLeafId;
    const slot = makeWorkbenchPanelSlotKey(makeWorkbenchSceneKey(scene.owner), "right", groupId);
    subject.owner.dispatchEphemeral({
      type: "update",
      field: "previewSurfacesByPanel",
      update: { [slot]: page("preview") },
    });
    const before = subject.owner.snapshotForPersistence();
    expect(await subject.execute({ kind: "close_tab", tabId: "preview" })).toMatchObject({
      applied: true,
      persisted: false,
      error: null,
    });
    expect(subject.owner.snapshotForPersistence()).toEqual(before);
    expect(subject.owner.read().ephemeralPanels.previewSurfacesByPanel).toEqual({});
    expect(subject.lifecycle.prepareClose.mock.calls[0]?.[1].observed).toMatchObject({
      preview: true,
      persisted: false,
    });
    expect(subject.commit.mock.calls[0]?.[0].layout).toEqual(before);
  });

  test("requires complete mixed membership and preserves the protected primary's first position", async () => {
    const scene = seededScene({ kind: "project", projectId: "project-a" }, [
      browser("a"),
      browser("b"),
    ]);
    const subject = fixture(scene);
    const groupId = scene.panels.right.layout.activeLeafId;
    const primaryId = scene.primary!.id;
    for (const command of [
      { kind: "close_tab", tabId: primaryId },
      {
        kind: "move_tab",
        tabId: primaryId,
        panelId: "bottom",
        groupId: scene.panels.bottom.layout.activeLeafId,
        index: 0,
      },
      { kind: "reorder_tabs", panelId: "right", groupId, tabIds: ["a", primaryId, "b"] },
    ] satisfies WorkbenchCommand[])
      expect(await subject.execute(command)).toMatchObject({
        applied: false,
        error: "protected_primary",
      });
    for (const tabIds of [
      [primaryId, "a"],
      [primaryId, "a", "a"],
      [primaryId, "a", "unknown"],
    ]) {
      expect(
        await subject.execute({ kind: "reorder_tabs", panelId: "right", groupId, tabIds }),
      ).toMatchObject({ applied: false, error: "invalid_order" });
    }
    expect(subject.commit).not.toHaveBeenCalled();
    expect(
      await subject.execute({
        kind: "reorder_tabs",
        panelId: "right",
        groupId,
        tabIds: [primaryId, "b", "a"],
      }),
    ).toMatchObject({ applied: true, persisted: true, error: null });
    expect(subject.observe().groups[0]?.tabIds).toEqual([primaryId, "b", "a"]);
  });

  test("reorders and selects auxiliary Session tabs through the same render projection", async () => {
    const scene = seededScene({ kind: "session", sessionId: "session-a" }, [
      browser("a"),
      browser("b"),
    ]);
    const subject = fixture(scene);
    const groupId = scene.panels.right.layout.activeLeafId;
    subject.owner.dispatchEphemeral({
      type: "update",
      field: "sideChatTabsBySession",
      update: {
        "session-a": [
          {
            sideChat: true,
            id: "side-chat",
            sessionId: "session-a",
            panelId: "right",
            leafId: groupId,
            parentThreadId: "parent",
            parentNavigationPath: "session:session-a",
            threadId: "child",
            title: "Side chat",
            status: "ready",
            stateKey: 0,
          },
        ],
      },
    });
    expect(
      await subject.execute({
        kind: "reorder_tabs",
        panelId: "right",
        groupId,
        tabIds: ["side-chat", "b", "a"],
      }),
    ).toMatchObject({ applied: true, persisted: true, error: null });
    expect(subject.observe().groups[0]?.tabIds).toEqual(["side-chat", "b", "a"]);
    await subject.execute({ kind: "activate_tab", tabId: "side-chat" });
    expect(subject.observe().groups[0]?.selectedTabId).toBe("side-chat");
    expect(await subject.execute({ kind: "close_tab", tabId: "side-chat" })).toMatchObject({
      applied: true,
      error: null,
    });
    expect(subject.observe().groups[0]?.tabIds).toEqual(["b", "a"]);
    expect(subject.lifecycle.close.mock.calls[0]?.[1].auxiliary).toMatchObject({
      id: "side-chat",
      threadId: "child",
    });
  });

  test("opens, reuses, moves, splits, merges, and applies panel state without selecting the hidden Scene", async () => {
    const scene = seededScene({ kind: "library" }, [page("a"), page("b")]);
    const subject = fixture(scene);
    const initialLocation = subject.owner.read().windowState.location;
    const groupId = scene.panels.right.layout.activeLeafId;
    const open: WorkbenchCommand = {
      kind: "open_tab",
      panelId: "right",
      groupId,
      surface: {
        kind: "page_stage",
        titleSnapshot: "C",
        config: { pageId: "page:c" },
      },
    };
    const opened = await subject.execute(open);
    expect(opened).toMatchObject({ applied: true, persisted: true, error: null });
    expect((await subject.execute(open)).tabId).toBe(opened.tabId);
    const split = await subject.execute({
      kind: "split_group",
      panelId: "right",
      groupId,
      side: "right",
      tabId: "b",
    });
    expect(split.groupId).not.toBe(groupId);
    expect(
      subject.observe().groups.find((group) => group.groupId === split.groupId)?.tabIds,
    ).toEqual(["b"]);
    expect(
      await subject.execute({
        kind: "move_tab",
        panelId: "right",
        groupId: split.groupId!,
        tabId: "a",
        index: 1,
      }),
    ).toMatchObject({ applied: true, error: null });
    expect(
      subject.observe().groups.find((group) => group.groupId === split.groupId)?.tabIds,
    ).toEqual(["b", "a"]);
    await subject.execute({
      kind: "set_panel_state",
      panelId: "right",
      maximizedGroupId: split.groupId!,
      size: { widthPx: 840 },
      collapsed: false,
    });
    expect(subject.observe().panels[0]).toMatchObject({
      maximizedGroupId: split.groupId,
      size: { widthPx: 840 },
      collapsed: false,
    });
    expect(
      await subject.execute({ kind: "merge_group", panelId: "right", groupId: split.groupId! }),
    ).toMatchObject({ applied: true, error: null });
    expect(subject.observe().groups.filter((group) => group.panelId === "right")).toHaveLength(1);
    expect(subject.owner.read().windowState.location).toBe(initialLocation);
  });

  test("keeps a preview's identity when an explicit open makes it durable", async () => {
    const scene = materializeInitialWorkbenchScene({ kind: "library" });
    const subject = fixture(scene);
    const groupId = scene.panels.right.layout.activeLeafId;
    const slot = makeWorkbenchPanelSlotKey("library", "right", groupId);
    subject.owner.dispatchEphemeral({
      type: "update",
      field: "previewSurfacesByPanel",
      update: { [slot]: page("preview") },
    });
    const opened = await subject.execute({
      kind: "open_tab",
      panelId: "right",
      groupId,
      surface: {
        kind: "page_stage",
        titleSnapshot: "Preview",
        config: { pageId: "page:preview" },
      },
    });
    expect(opened).toMatchObject({ tabId: "preview", applied: true, persisted: true, error: null });
    expect(subject.observe().tabs).toMatchObject([
      { tabId: "preview", preview: false, persisted: true },
    ]);
    expect(subject.lifecycle.close).not.toHaveBeenCalled();
  });

  test("rejects auxiliary placement outside its supported panel without changing its owner slot", async () => {
    const scene = materializeInitialWorkbenchScene({ kind: "session", sessionId: "session-a" });
    const subject = fixture(scene);
    subject.owner.dispatchEphemeral({
      type: "update",
      field: "processOutputTabsBySession",
      update: {
        "session-a": [
          {
            processOutputPanel: true,
            id: "output",
            sessionId: "session-a",
            projectId: null,
            panelId: "right",
            title: "Process",
            stateKey: 0,
            threadId: "thread-a",
            turnId: null,
            itemId: "item-a",
            command: "echo hi",
            cwd: null,
            terminalSessionId: null,
          },
        ],
      },
    });
    expect(
      await subject.execute({
        kind: "move_tab",
        tabId: "output",
        panelId: "bottom",
        groupId: scene.panels.bottom.layout.activeLeafId,
        index: 0,
      }),
    ).toMatchObject({ applied: false, error: "invalid_placement" });
    expect(subject.commit).not.toHaveBeenCalled();
    expect(subject.observe().tabs.find((tab) => tab.tabId === "output")?.panelId).toBe("right");
  });
});

describe("dragging renderer-only Session tabs", () => {
  const sessionOwner = { kind: "session", sessionId: "session-a" } as const;
  function withSideChat(scene: WorkbenchSceneSnapshot, leafId: string) {
    const subject = fixture(scene);
    subject.owner.dispatchEphemeral({
      type: "update",
      field: "sideChatTabsBySession",
      update: {
        "session-a": [
          {
            sideChat: true,
            id: "side-chat",
            sessionId: "session-a",
            panelId: "right",
            leafId,
            parentThreadId: "parent",
            parentNavigationPath: "session:session-a",
            threadId: "child",
            title: "Side chat",
            status: "ready",
            stateKey: 0,
          },
        ],
      },
    });
    return subject;
  }
  const groupsOf = (subject: ReturnType<typeof fixture>, panelId: "right" | "bottom") =>
    subject
      .observe()
      .groups.filter((group) => group.panelId === panelId)
      .map((group) => group.tabIds);

  test("drops a tab on a group edge to split it into a new group", async () => {
    const scene = seededScene(sessionOwner, [browser("a"), browser("b")]);
    const subject = fixture(scene);
    const groupId = scene.panels.right.layout.activeLeafId;
    const result = await subject.execute({
      kind: "move_tab",
      tabId: "b",
      panelId: "right",
      groupId,
      index: 0,
      splitSide: "right",
    });
    expect(result).toMatchObject({ applied: true, error: null, tabId: "b" });
    expect(result.groupId).not.toBe(groupId);
    expect(groupsOf(subject, "right")).toEqual([["a"], ["b"]]);
  });

  test("moves a side chat between groups and panels, closing a group it leaves empty", async () => {
    const scene = seededScene(sessionOwner, [browser("a"), browser("b")]);
    const groupId = scene.panels.right.layout.activeLeafId;
    const subject = withSideChat(scene, groupId);

    const split = await subject.execute({
      kind: "move_tab",
      tabId: "side-chat",
      panelId: "right",
      groupId,
      index: 0,
      splitSide: "down",
    });
    expect(split).toMatchObject({ applied: true, error: null });
    expect(groupsOf(subject, "right")).toEqual([["a", "b"], ["side-chat"]]);
    expect(
      subject.observe().groups.find((group) => group.groupId === split.groupId)?.selectedTabId,
    ).toBe("side-chat");

    const bottomGroupId = scene.panels.bottom.layout.activeLeafId;
    expect(
      await subject.execute({
        kind: "move_tab",
        tabId: "side-chat",
        panelId: "bottom",
        groupId: bottomGroupId,
        index: 0,
      }),
    ).toMatchObject({ applied: true, error: null });
    expect(groupsOf(subject, "right")).toEqual([["a", "b"]]);
    expect(groupsOf(subject, "bottom")).toEqual([["side-chat"]]);
    expect(subject.observe().panels.find((panel) => panel.panelId === "bottom")).toMatchObject({
      collapsed: false,
    });
  });

  test("keeps a group that presents only a side chat when durable tabs leave or close", async () => {
    const scene = seededScene(sessionOwner, [browser("a"), browser("b"), browser("c")]);
    const groupId = scene.panels.right.layout.activeLeafId;
    const subject = withSideChat(scene, groupId);
    const split = await subject.execute({
      kind: "split_group",
      panelId: "right",
      groupId,
      side: "right",
      tabId: "side-chat",
    });
    expect(groupsOf(subject, "right")).toEqual([["a", "b", "c"], ["side-chat"]]);

    await subject.execute({
      kind: "move_tab",
      tabId: "a",
      panelId: "bottom",
      groupId: scene.panels.bottom.layout.activeLeafId,
      index: 0,
    });
    await subject.execute({ kind: "close_tab", tabId: "b" });
    expect(groupsOf(subject, "right")).toEqual([["c"], ["side-chat"]]);
    expect(subject.observe().groups.some((group) => group.groupId === split.groupId)).toBe(true);
  });

  test("keeps another panel's side-chat group when a durable tab closes", async () => {
    const scene = seededScene(sessionOwner, [browser("a"), browser("b")]);
    const subject = withSideChat(scene, scene.panels.right.layout.activeLeafId);
    const bottomGroupId = scene.panels.bottom.layout.activeLeafId;
    await subject.execute({
      kind: "move_tab",
      tabId: "b",
      panelId: "bottom",
      groupId: bottomGroupId,
      index: 0,
    });
    await subject.execute({
      kind: "move_tab",
      tabId: "side-chat",
      panelId: "bottom",
      groupId: bottomGroupId,
      index: 0,
      splitSide: "right",
    });
    expect(groupsOf(subject, "bottom")).toEqual([["b"], ["side-chat"]]);
    await subject.execute({ kind: "close_tab", tabId: "a" });
    expect(groupsOf(subject, "bottom")).toEqual([["b"], ["side-chat"]]);
  });

  test("shows a durable tab moved into a group whose side chat is selected", async () => {
    const scene = seededScene(sessionOwner, [browser("a"), browser("b")]);
    const groupId = scene.panels.right.layout.activeLeafId;
    const subject = withSideChat(scene, groupId);
    const split = await subject.execute({
      kind: "move_tab",
      tabId: "side-chat",
      panelId: "right",
      groupId,
      index: 0,
      splitSide: "right",
    });
    expect(
      subject.observe().groups.find((group) => group.groupId === split.groupId)?.selectedTabId,
    ).toBe("side-chat");
    await subject.execute({
      kind: "move_tab",
      tabId: "a",
      panelId: "right",
      groupId: split.groupId!,
      index: 1,
    });
    expect(subject.observe().groups.find((group) => group.groupId === split.groupId)).toMatchObject(
      { tabIds: ["side-chat", "a"], selectedTabId: "a" },
    );
  });

  test("refuses to split a group's only tab beside itself", async () => {
    const scene = seededScene(sessionOwner, [browser("a")]);
    const subject = fixture(scene);
    const groupId = scene.panels.right.layout.activeLeafId;
    expect(
      await subject.execute({
        kind: "move_tab",
        tabId: "a",
        panelId: "right",
        groupId,
        index: 0,
        splitSide: "left",
      }),
    ).toMatchObject({ applied: false, error: "invalid_placement" });
    expect(groupsOf(subject, "right")).toEqual([["a"]]);
  });

  test("splits off an empty group when no tab is named", async () => {
    const scene = seededScene(sessionOwner, [browser("a")]);
    const subject = fixture(scene);
    const groupId = scene.panels.right.layout.activeLeafId;
    expect(
      await subject.execute({ kind: "split_group", panelId: "right", groupId, side: "down" }),
    ).toMatchObject({ applied: true, error: null });
    expect(groupsOf(subject, "right")).toEqual([["a"], []]);
  });
});

describe("generation-local Workbench operation receipts", () => {
  test("canonicalizes equivalent payloads and does not replay applied-but-unpersisted commands", async () => {
    const subject = fixture(seededScene({ kind: "library" }, [page("a")]));
    subject.commit.mockRejectedValueOnce(new Error("disk"));
    const ledger = createWorkbenchAgentCommands(subject.owner, subject.executor);
    const input = subject.envelope({ kind: "close_tab", tabId: "a" });
    const first = await ledger.execute(input, () => true);
    const equivalent = {
      command: { tabId: "a", kind: "close_tab" as const },
      expectedPresentationRevision: input.expectedPresentationRevision,
      sceneOwner: input.sceneOwner,
      operationId: input.operationId,
    };
    expect(await ledger.execute(equivalent, () => true)).toBe(first);
    expect(first).toMatchObject({ applied: true, persisted: false, error: "persistence_failed" });
    expect(subject.lifecycle.close).toHaveBeenCalledOnce();
    expect(
      await ledger.execute({ ...input, command: { kind: "activate_tab", tabId: "a" } }, () => true),
    ).toMatchObject({ applied: false, error: "operation_id_reused" });
  });

  test("shares an in-flight receipt and refuses an old generation after async digest preparation", async () => {
    const subject = fixture(seededScene({ kind: "library" }, [page("a")]));
    const save = deferred<boolean>();
    subject.lifecycle.prepareClose.mockImplementation(() => save.promise);
    const ledger = createWorkbenchAgentCommands(subject.owner, subject.executor);
    const input = subject.envelope({ kind: "close_tab", tabId: "a" });
    const first = ledger.execute(input, () => true);
    const second = ledger.execute(input, () => true);
    await vi.waitFor(() => expect(subject.lifecycle.prepareClose).toHaveBeenCalledOnce());
    save.resolve(true);
    expect(await second).toBe(await first);
    const revoked = ledger.execute(
      subject.envelope({
        kind: "open_tab",
        panelId: "right",
        groupId: subject.observe().panels[0]!.activeGroupId,
        surface: {
          kind: "page_stage",
          titleSnapshot: "B",
          config: { pageId: "b" },
        },
      }),
      () => false,
    );
    expect(await revoked).toMatchObject({ applied: false, error: "revoked_generation" });
  });

  test("keeps its bound without evicting a receipt and replaying an old operation", async () => {
    const subject = fixture(materializeInitialWorkbenchScene({ kind: "library" }));
    const ledger = createWorkbenchAgentCommands(subject.owner, subject.executor);
    const first = subject.envelope({ kind: "close_tab", tabId: "absent" });
    const receipt = await ledger.execute(first, () => true);
    for (let index = 1; index < WORKBENCH_COMMAND_MAX_RECEIPTS; index += 1)
      await ledger.execute(subject.envelope({ kind: "close_tab", tabId: "absent" }), () => true);
    expect(
      await ledger.execute(subject.envelope({ kind: "close_tab", tabId: "absent" }), () => true),
    ).toMatchObject({ error: "receipt_capacity" });
    expect(await ledger.execute(first, () => true)).toBe(receipt);
  });

  test("the command grammar excludes arbitrary saved state and unknown patch properties", () => {
    const base = {
      operationId: "op",
      sceneOwner: { kind: "library" },
      expectedPresentationRevision: 0,
    };
    expect(
      WorkbenchCommandEnvelopeSchema.safeParse({
        ...base,
        command: { kind: "open_tab", panelId: "right", groupId: "leaf", surface: { ...page("a") } },
      }).success,
    ).toBe(false);
    expect(
      WorkbenchCommandEnvelopeSchema.safeParse({
        ...base,
        command: { kind: "set_panel_state", panelId: "right", arbitraryProperty: true },
      }).success,
    ).toBe(false);
  });
});

describe("resource-preserving preview promotion", () => {
  test("opens, keeps, moves and serializes a long Unicode file without changing its identity", async () => {
    const scene = materializeInitialWorkbenchScene({ kind: "session", sessionId: "session-a" });
    const subject = fixture(scene);
    const session = makeTestWorkbenchSession({
      id: "session-a",
      projectId: "project-a",
    });
    const groupId = scene.panels.right.layout.activeLeafId;
    const path = `/workspace/${"nested-directory/".repeat(30)}设计说明.ts`;
    const preview = makePreviewWorkspaceFileTab(session, "right", {
      path,
      title: "设计说明.ts",
      cwd: "/workspace",
      workspaceRoot: "/workspace",
      leafId: groupId,
      state: { pendingReveal: { line: 17 } },
    });
    const slot = makeWorkbenchPanelSlotKey("session:session-a", "right", groupId);
    subject.owner.dispatchEphemeral({
      type: "update",
      field: "previewTabsByPanel",
      update: { [slot]: preview },
    });
    const opened = await subject.execute({
      kind: "open_tab",
      panelId: "right",
      groupId,
      surface: { kind: "files", titleSnapshot: preview.title, config: preview.config },
    });
    expect(opened).toMatchObject({ tabId: preview.id, persisted: true, error: null });
    const moved = await subject.execute({
      kind: "move_tab",
      tabId: preview.id,
      panelId: "bottom",
      groupId: scene.panels.bottom.layout.activeLeafId,
      index: 0,
    });
    expect(moved).toMatchObject({ tabId: preview.id, persisted: true, error: null });
    const stored = subject.owner.read().windowState.scenesByOwnerKey["session:session-a"]!;
    const restored = WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(stored)));
    expect(restored.panelSurfacesById[preview.id]).toMatchObject({
      id: preview.id,
      config: { path },
      state: { pendingReveal: { line: 17 } },
    });
    const captured = readWorkbenchSubmitPresentation(subject.owner.read(), "renderer-a");
    expect(WorkbenchSubmitPresentationSchema.safeParse(captured).success).toBe(true);
    // Focusing the same file elsewhere cannot duplicate or rename the original resource.
    const reopened = await subject.execute({
      kind: "open_tab",
      panelId: "right",
      groupId,
      surface: {
        kind: "files",
        titleSnapshot: preview.title,
        config: {
          ...preview.config,
          path: path.replace("/nested-directory/", "/./nested-directory/"),
        },
      },
    });
    expect(reopened).toMatchObject({ tabId: preview.id, error: null });
    expect(subject.observe().tabs.filter((tab) => tab.surface?.kind === "files")).toHaveLength(1);
  });

  test("keeps Browser runtime configuration and pending view state when promoting a preview", async () => {
    const scene = materializeInitialWorkbenchScene({ kind: "session", sessionId: "session-a" });
    const subject = fixture(scene);
    const session = makeTestWorkbenchSession({ id: "session-a" });
    const draft = makeWorkbenchTabProjectionDraft(session, "browser")!;
    const original = makePreviewWorkbenchTabProjection(session, "right", draft);
    if (original.kind !== "browser") throw new Error("Expected Browser preview");
    const preview = {
      ...original,
      stateKey: 3,
      state: { scroll: 71 },
      config: { ...original.config, url: "https://example.test", faviconUrl: "large-icon" },
    };
    const groupId = scene.panels.right.layout.activeLeafId;
    subject.owner.dispatchEphemeral({
      type: "update",
      field: "previewTabsByPanel",
      update: { [makeWorkbenchPanelSlotKey("session:session-a", "right", groupId)]: preview },
    });
    const opened = await subject.execute({
      kind: "open_tab",
      panelId: "right",
      groupId,
      surface: {
        kind: "browser",
        titleSnapshot: "Browser",
        config: { browserTabId: preview.browserTabId! },
      },
    });
    expect(opened).toMatchObject({ tabId: preview.id, persisted: true, error: null });
    expect(
      subject.owner.read().windowState.scenesByOwnerKey["session:session-a"]!.panelSurfacesById[
        preview.id
      ],
    ).toMatchObject({
      stateKey: 3,
      state: { scroll: 71 },
      config: {
        browserTabId: preview.browserTabId,
        browserStorageId: preview.config.browserStorageId,
        url: "https://example.test",
        faviconUrl: "large-icon",
      },
    });
    expect(subject.lifecycle.close).not.toHaveBeenCalled();
  });

  test("retains a failed promotion as a live preview and permits retry", async () => {
    const scene = materializeInitialWorkbenchScene({ kind: "library" });
    const subject = fixture(scene);
    const groupId = scene.panels.right.layout.activeLeafId;
    const preview = { ...page("preview"), state: { selection: "pending" } };
    subject.owner.dispatchEphemeral({
      type: "update",
      field: "previewSurfacesByPanel",
      update: { [makeWorkbenchPanelSlotKey("library", "right", groupId)]: preview },
    });
    const command: WorkbenchCommand = {
      kind: "open_tab",
      panelId: "right",
      groupId,
      surface: {
        kind: "page_stage",
        titleSnapshot: "Preview",
        config: { pageId: "page:preview" },
      },
    };
    subject.commit.mockRejectedValueOnce(new Error("disk unavailable"));
    expect(await subject.execute(command)).toMatchObject({
      applied: false,
      persisted: false,
      error: "persistence_failed",
    });
    expect(subject.observe().tabs).toMatchObject([{ tabId: preview.id, preview: true }]);
    expect(subject.lifecycle.close).not.toHaveBeenCalled();
    expect(await subject.execute(command)).toMatchObject({
      tabId: preview.id,
      persisted: true,
      error: null,
    });
    expect(
      subject.owner.read().windowState.scenesByOwnerKey.library!.panelSurfacesById.preview?.state,
    ).toEqual({ selection: "pending" });
  });
});

test.each([false, true])(
  "opens a Page File after its Page in the authored group order (Page preview: %s)",
  async (preview) => {
    const sceneOwner = { kind: "library" as const };
    const source = page("source");
    const scene = seededScene(sceneOwner, preview ? [page("sibling")] : [source, page("sibling")]);
    const subject = fixture(scene);
    const groupId = scene.panels.right.layout.activeLeafId;
    const slot = makeWorkbenchPanelSlotKey("library", "right", groupId);
    if (preview) {
      subject.owner.dispatchEphemeral({
        type: "update",
        field: "previewSurfacesByPanel",
        update: { [slot]: source },
      });
      subject.owner.dispatchEphemeral({
        type: "update",
        field: "tabOrderByPanelGroup",
        update: { [slot]: ["source", "sibling"] },
      });
    }
    const receipt = await subject.execute({
      kind: "open_tab",
      panelId: "right",
      groupId,
      surface: {
        kind: "page_file",
        titleSnapshot: "report.html",
        config: {
          pageId: "page:source",
          fileId: "file",
          logicalPath: "report.html",
        },
      },
    });
    expect(receipt).toMatchObject({ applied: true, persisted: true, error: null });
    expect(subject.observe().groups.find((group) => group.groupId === groupId)?.tabIds).toEqual([
      "source",
      receipt.tabId,
      "sibling",
    ]);
    const persisted = subject.owner.read().windowState.scenesByOwnerKey.library!;
    expect(persisted.panelSurfacesById.source?.kind).toBe("page_stage");
    expect(subject.lifecycle.close).not.toHaveBeenCalled();
    expect(
      WorkbenchSceneSnapshotSchema.parse(JSON.parse(JSON.stringify(persisted))).panelSurfacesById[
        receipt.tabId!
      ],
    ).toMatchObject({ kind: "page_file", config: { fileId: "file" } });
  },
);

test("Page Files honor an explicit source tab ahead of the default parent-Page placement", async () => {
  const scene = seededScene({ kind: "library" }, [page("parent"), page("source"), page("sibling")]);
  const subject = fixture(scene);
  const groupId = scene.panels.right.layout.activeLeafId;
  const receipt = await subject.executor.execute(
    subject.envelope({
      kind: "open_tab",
      panelId: "right",
      groupId,
      surface: {
        kind: "page_file",
        titleSnapshot: "File",
        config: {
          pageId: "page:parent",
          fileId: "file",
          logicalPath: null,
        },
      },
    }),
    () => true,
    { open: { targetIndex: 2, openerTabId: "source" } },
  );
  expect(receipt.error).toBeNull();
  expect(subject.observe().groups.find((group) => group.groupId === groupId)?.tabIds).toEqual([
    "parent",
    "source",
    receipt.tabId,
    "sibling",
  ]);
});
