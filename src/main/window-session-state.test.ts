import { describe, expect, test } from "vite-plus/test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDefaultWorkbenchLayoutSnapshot,
  createDefaultWorkbenchLayoutSnapshotV3,
  createDefaultWorkbenchLayoutSnapshotV4,
  type WorkbenchLayoutSnapshot,
  type WorkbenchSceneLocation,
} from "../shared/workbench-layout";
import { ALL_HOME_SCOPE, chosenHomeScope } from "../shared/home-scope";
import { getWorkbenchPanelActiveLeaf } from "../shared/workbench-panel-layout";
import {
  createWorkbenchSessionViewTab,
  materializeInitialWorkbenchSessionView,
} from "../shared/workbench-session-view";
import {
  createWorkbenchSceneSurface,
  makeWorkbenchSceneKey,
  maximizeWorkbenchSceneLeaf,
  materializeInitialWorkbenchScene,
  splitWorkbenchSceneLeaf,
} from "../shared/workbench-scene";
import { WindowSessionState, windowSessionStateTestHelpers } from "./window-session-state";

type LaunchWindowSessionState = (
  ...args: ConstructorParameters<typeof WindowSessionState>
) => Promise<WindowSessionState>;

/** Each launch starts the application again, so every store launched before it quits first. */
async function withTempUserData(
  run: (userDataPath: string, launch: LaunchWindowSessionState) => void | Promise<void>,
): Promise<void> {
  const userDataPath = mkdtempSync(join(tmpdir(), "nodex-window-sessions-"));
  const launched: WindowSessionState[] = [];
  const quit = () => Promise.all(launched.map((state) => state.flush()));
  const launch: LaunchWindowSessionState = async (...args) => {
    await quit();
    const state = new WindowSessionState(...args);
    launched.push(state);
    return state;
  };
  try {
    await run(userDataPath, launch);
  } finally {
    await quit();
    rmSync(userDataPath, { recursive: true, force: true });
  }
}

function createClock(start = "2026-07-24T00:00:00.000Z") {
  let current = Date.parse(start);
  return {
    now: () => new Date(current),
    advance: (milliseconds = 1_000) => {
      current += milliseconds;
    },
  };
}

function makeLayout(_legacyStage: string, dbProjectId: string): WorkbenchLayoutSnapshot {
  return {
    ...createDefaultWorkbenchLayoutSnapshot(),
    location: {
      kind: "project",
      projectId: dbProjectId,
    },
  };
}

function getActiveProjectId(layout: WorkbenchLayoutSnapshot): string | null {
  const location =
    layout.location.kind === "settings" || layout.location.kind === "automations"
      ? layout.location.returnTo
      : layout.location;
  if (location.kind === "project") return location.projectId;
  if (location.kind === "session") return location.projectContextId;
  return null;
}

function saveLayout(
  state: WindowSessionState,
  webContentsId: number,
  sessionId: string,
  revision: number,
  layout: WorkbenchLayoutSnapshot,
) {
  return state.saveLayout(webContentsId, {
    sessionId,
    revision,
    layout,
  });
}

describe("WindowSessionState", () => {
  test("restores separate Space layouts in one catalog and refuses a previous Space's save", async () => {
    await withTempUserData(async (directory, launch) => {
      const state = await launch(directory);
      const session = state.createFreshSession();
      state.attachWindow(1, session.id);
      state.saveLayout(1, {
        sessionId: session.id,
        revision: 1,
        layout: makeLayout("db", "personal-project"),
        spaceId: null,
      });
      const team = state.bootstrap(1, "personal");
      expect(getActiveProjectId(team.layout)).toBeNull();
      state.saveLayout(1, {
        sessionId: session.id,
        revision: team.layoutRevision + 1,
        layout: makeLayout("db", "team-project"),
        spaceId: "personal",
      });
      const personal = state.bootstrap(1, null);
      expect(getActiveProjectId(personal.layout)).toBe("personal-project");
      expect(() =>
        state.saveLayout(1, {
          sessionId: session.id,
          revision: personal.layoutRevision + 1,
          layout: makeLayout("db", "wrong-project"),
          spaceId: "personal",
        }),
      ).toThrow("cannot cross Spaces");
      const restarted = await launch(directory);
      restarted.attachWindow(2, session.id);
      expect(getActiveProjectId(restarted.bootstrap(2, "personal").layout)).toBe("team-project");
      expect(restarted.readCatalog()?.sessions).toHaveLength(1);
      const cloned = restarted.cloneSessionForWindow(2);
      expect(cloned.activeSpaceId).toBe("personal");
      restarted.attachWindow(3, cloned.id);
      expect(getActiveProjectId(restarted.bootstrap(3, null).layout)).toBe("personal-project");
      expect(restarted.readCatalog()?.sessions).toHaveLength(2);
    });
  });
  test("canonicalizes dormant Automations routes without losing their Space or return route", async () => {
    await withTempUserData(async (directory, launch) => {
      const state = await launch(directory);
      const session = state.createFreshSession();
      state.attachWindow(1, session.id);
      const personalLayout = {
        ...makeLayout("db", "personal-project"),
        location: {
          kind: "automations" as const,
          path: "/automations?automationId=same-automation",
          returnTo: { kind: "project" as const, projectId: "personal-project" },
        },
      };
      state.saveLayout(1, {
        sessionId: session.id,
        revision: 1,
        spaceId: null,
        layout: personalLayout,
      });
      state.bootstrap(1, "team");
      state.bootstrap(1, null);
      const catalog = state.readCatalog()!;
      // The application quits before its catalog is rewritten outside it.
      await state.flush();
      const teamLayout = {
        ...makeLayout("db", "team-project"),
        location: {
          kind: "automations",
          path: "/scheduled/edit/same-automation",
          returnTo: { kind: "project", projectId: "team-project" },
        },
      };
      writeFileSync(
        join(directory, windowSessionStateTestHelpers.stateFileName),
        JSON.stringify({
          ...catalog,
          sessions: catalog.sessions.map((entry) => ({
            ...entry,
            spaceLayouts: {
              ...entry.spaceLayouts,
              [JSON.stringify("team")]: { layout: teamLayout },
            },
          })),
        }),
      );
      const restarted = await launch(directory);
      restarted.attachWindow(2, session.id);
      expect(restarted.bootstrap(2, null).layout.location).toEqual(personalLayout.location);
      expect(restarted.bootstrap(2, "team").layout.location).toEqual({
        kind: "automations",
        path: "/automations?automationId=same-automation&automationMode=edit",
        returnTo: { kind: "project", projectId: "team-project" },
      });
      expect(restarted.readCatalog()?.sessions).toHaveLength(1);
    });
  });

  test("creates a fresh open versioned Window Session", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath);
      const session = state.createFreshSession();
      const catalog = state.readCatalog();

      expect(session.lifecycle).toEqual({ state: "open" });
      expect(session.layoutRevision).toBe(0);
      expect(session.layout.version).toBe(12);
      expect(getActiveProjectId(session.layout)).toBeNull();
      expect(catalog?.version).toBe(3);
      expect(catalog?.sessions).toHaveLength(1);
      expect(catalog?.lastActiveSessionId).toBe(session.id);
    });
  });

  test("restores all open sessions without reopening deliberately closed history", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const clock = createClock();
      const state = await launch(userDataPath, { now: clock.now });
      const first = state.createFreshSession();
      const second = state.createFreshSession();
      state.attachWindow(1, first.id);
      state.attachWindow(2, second.id);
      clock.advance();
      state.detachWindow(2, { disposition: "user-close" });

      const restored = (
        await launch(userDataPath, {
          now: clock.now,
        })
      ).selectStartupSessions("all");

      expect(restored.map((session) => session.id)).toEqual([first.id]);
      expect(
        state.readCatalog()?.sessions.find((session) => session.id === second.id)?.lifecycle.state,
      ).toBe("closed");
    });
  });

  test("restores the last-active open session first", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const clock = createClock();
      const state = await launch(userDataPath, { now: clock.now });
      const first = state.createFreshSession();
      const second = state.createFreshSession();
      state.attachWindow(1, first.id);
      state.attachWindow(2, second.id);
      clock.advance();
      state.markFocused(1);

      const restored = (
        await launch(userDataPath, {
          now: clock.now,
        })
      ).selectStartupSessions("all");

      expect(restored.map((session) => session.id)).toEqual([first.id, second.id]);
    });
  });

  test("last-window demotes other open sessions into recoverable history", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const clock = createClock();
      const state = await launch(userDataPath, { now: clock.now });
      const first = state.createFreshSession();
      clock.advance();
      const second = state.createFreshSession();
      state.attachWindow(1, first.id);
      state.attachWindow(2, second.id);
      clock.advance();
      state.markFocused(1);

      const restarted = await launch(userDataPath, { now: clock.now });
      clock.advance();
      const restored = restarted.selectStartupSessions("last-window");
      const catalog = restarted.readCatalog();

      expect(restored.map((session) => session.id)).toEqual([first.id]);
      expect(catalog?.sessions.find((session) => session.id === first.id)?.lifecycle).toEqual({
        state: "open",
      });
      expect(
        catalog?.sessions.find((session) => session.id === second.id)?.lifecycle,
      ).toMatchObject({ state: "closed" });
      expect(restarted.reopenMostRecentlyClosedSession()?.session.id).toBe(second.id);
    });
  });

  test("none starts fresh while preserving prior windows as closed history", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const clock = createClock();
      const state = await launch(userDataPath, { now: clock.now });
      const first = state.createFreshSession();
      clock.advance();
      const second = state.createFreshSession();

      const fresh = state.selectStartupSessions("none");
      const catalog = state.readCatalog();

      expect(fresh).toHaveLength(1);
      expect(fresh[0]?.id).not.toBe(first.id);
      expect(fresh[0]?.id).not.toBe(second.id);
      expect(fresh[0]?.lifecycle).toEqual({ state: "open" });
      expect(
        catalog?.sessions
          .filter((session) => session.lifecycle.state === "closed")
          .map((session) => session.id),
      ).toEqual([first.id, second.id]);
    });
  });

  test.each(["all", "last-window"] as const)(
    "%s recovers the latest closed session when no open session remains",
    async (policy) => {
      await withTempUserData(async (userDataPath, launch) => {
        const clock = createClock();
        const state = await launch(userDataPath, { now: clock.now });
        const first = state.createFreshSession();
        state.attachWindow(1, first.id);
        clock.advance();
        state.detachWindow(1, { disposition: "user-close" });
        const second = state.createFreshSession();
        state.attachWindow(2, second.id);
        clock.advance();
        state.detachWindow(2, { disposition: "user-close" });

        const restored = (
          await launch(userDataPath, {
            now: clock.now,
          })
        ).selectStartupSessions(policy);

        expect(restored.map((session) => session.id)).toEqual([second.id]);
        expect(restored[0]?.lifecycle).toEqual({ state: "open" });
      });
    },
  );

  test("closes and reopens the exact Window Session and nested view identities", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const clock = createClock();
      const state = await launch(userDataPath, { now: clock.now });
      const session = state.createFreshSession();
      state.attachWindow(1, session.id);
      const owner = {
        kind: "session",
        sessionId: "project-session-1",
      } as const;
      const sessionScene = createWorkbenchSceneSurface(materializeInitialWorkbenchScene(owner), {
        panelId: "right",
        surface: {
          id: "database-surface",
          kind: "db_view",
          titleSnapshot: "Database",
          config: {
            routingContext: { kind: "project", projectId: "project-1" },
            target: {
              kind: "database-view",
              databaseViewId: "view-1",
            },
          },
          stateKey: 0,
          state: null,
        },
      });
      const sceneKey = makeWorkbenchSceneKey(owner);
      const layout = {
        ...makeLayout("threads", "project-1"),
        location: {
          kind: "session" as const,
          sessionId: "project-session-1",
          projectContextId: "project-1",
        },
        scenesByOwnerKey: {
          [sceneKey]: sessionScene,
        },
      };
      saveLayout(state, 1, session.id, 1, layout);
      const sourceSurfaceIds = Object.keys(sessionScene.panelSurfacesById);

      clock.advance();
      const closed = state.detachWindow(1, {
        disposition: "user-close",
        bounds: {
          x: 10,
          y: 20,
          width: 1_200,
          height: 800,
          mode: "normal",
        },
      });
      const reopened = state.reopenMostRecentlyClosedSession();

      expect(closed?.id).toBe(session.id);
      expect(closed?.lifecycle).toEqual({
        state: "closed",
        closedAt: "2026-07-24T00:00:01.000Z",
      });
      expect(reopened?.session.id).toBe(session.id);
      expect(reopened?.session.lifecycle).toEqual({ state: "open" });
      expect(
        Object.keys(reopened?.session.layout.scenesByOwnerKey[sceneKey]?.panelSurfacesById ?? {}),
      ).toEqual(sourceSurfaceIds);
      expect(reopened?.session.bounds).toMatchObject({ x: 10, y: 20 });
      expect(state.reopenMostRecentlyClosedSession()).toBeNull();
    });
  });

  test("reopens multiple windows in reverse close order", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const clock = createClock();
      const state = await launch(userDataPath, { now: clock.now });
      const first = state.createFreshSession();
      const second = state.createFreshSession();
      state.attachWindow(1, first.id);
      state.attachWindow(2, second.id);
      clock.advance();
      state.detachWindow(1, { disposition: "user-close" });
      clock.advance();
      state.detachWindow(2, { disposition: "user-close" });

      expect(state.reopenMostRecentlyClosedSession()?.session.id).toBe(second.id);
      expect(state.reopenMostRecentlyClosedSession()?.session.id).toBe(first.id);
      expect(state.reopenMostRecentlyClosedSession()).toBeNull();
    });
  });

  test("acquires a closed session before cloning the requesting window", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const clock = createClock();
      const state = await launch(userDataPath, { now: clock.now });
      const first = state.createFreshSession();
      const second = state.createFreshSession();
      state.attachWindow(1, first.id);
      state.attachWindow(2, second.id);
      saveLayout(state, 2, second.id, 1, makeLayout("threads", "project-2"));
      clock.advance();
      state.detachWindow(2, { disposition: "user-close" });

      const acquired = state.acquireSessionForNewWindow(1);

      expect(acquired.kind).toBe("reopened");
      expect(acquired.session.id).toBe(second.id);
      expect(getActiveProjectId(acquired.session.layout)).toBe("project-2");
      expect(state.readCatalog()?.sessions).toHaveLength(2);
    });
  });

  test("acquires a clone when no closed session remains and fresh state without a source", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath);
      const source = state.createFreshSession();
      state.attachWindow(1, source.id);
      saveLayout(state, 1, source.id, 1, makeLayout("files", "project-1"));

      const cloned = state.acquireSessionForNewWindow(1);
      const fresh = state.acquireSessionForNewWindow();

      expect(cloned.kind).toBe("cloned");
      expect(cloned.session.id).not.toBe(source.id);
      expect(getActiveProjectId(cloned.session.layout)).toBe("project-1");
      expect(fresh.kind).toBe("fresh");
      expect(getActiveProjectId(fresh.session.layout)).toBeNull();
    });
  });

  test("rolls a failed reopen back to its exact closed record", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const clock = createClock();
      const state = await launch(userDataPath, { now: clock.now });
      const session = state.createFreshSession();
      state.attachWindow(1, session.id);
      clock.advance();
      state.detachWindow(1, { disposition: "user-close" });
      const reopened = state.reopenMostRecentlyClosedSession();
      if (!reopened) throw new Error("Expected a reopen candidate");

      clock.advance();
      const rolledBack = state.rollbackReopenSession(reopened.previousRecord);

      expect(rolledBack).toEqual(reopened.previousRecord);
      expect(state.reopenMostRecentlyClosedSession()?.session.id).toBe(session.id);
    });
  });

  test("app quit and unexpected teardown keep sessions open for recovery", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath);
      const first = state.createFreshSession();
      const second = state.createFreshSession();
      state.attachWindow(1, first.id);
      state.attachWindow(2, second.id);

      state.detachWindow(1, { disposition: "app-quit" });
      state.detachWindow(2, { disposition: "unexpected" });

      expect(state.readCatalog()?.sessions.map((session) => session.lifecycle.state)).toEqual([
        "open",
        "open",
      ]);
      expect(state.getSessionForWindow(1)).toBeNull();
      expect(state.getSessionForWindow(2)).toBeNull();
    });
  });

  test("rejects attaching one session twice or replacing a window assignment", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath);
      const first = state.createFreshSession();
      const second = state.createFreshSession();
      state.attachWindow(1, first.id);

      expect(() => state.attachWindow(2, first.id)).toThrow(/already attached/);
      expect(() => state.attachWindow(1, second.id)).toThrow(/already owns/);
      expect(state.attachWindow(1, first.id).id).toBe(first.id);
    });
  });

  test("clones the requesting window, remints view identities, then diverges", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath);
      const source = state.createFreshSession();
      state.attachWindow(1, source.id);
      const owner = {
        kind: "session",
        sessionId: "project-session-1",
      } as const;
      const sessionScene = createWorkbenchSceneSurface(materializeInitialWorkbenchScene(owner), {
        panelId: "right",
        surface: {
          id: "database-surface",
          kind: "db_view",
          titleSnapshot: "Database",
          config: {
            routingContext: { kind: "project", projectId: "project-1" },
            target: {
              kind: "database-view",
              databaseViewId: "view-1",
            },
          },
          stateKey: 0,
          state: null,
        },
      });
      const sceneKey = makeWorkbenchSceneKey(owner);
      const chosen = chosenHomeScope(["project-2", "project-1", null]);
      const sourceLayout = {
        ...makeLayout("threads", "project-1"),
        homeScope: chosen,
        lastChosenHomeScope: chosen,
        location: {
          kind: "session" as const,
          sessionId: "project-session-1",
          projectContextId: "project-1",
        },
        scenesByOwnerKey: {
          [sceneKey]: sessionScene,
        },
      };
      saveLayout(state, 1, source.id, 1, sourceLayout);

      const clone = state.cloneSessionForWindow(1, {
        activeProjectSessionId: "project-session-1",
        activeProjectId: "project-1",
      });
      const sourceSurfaceIds = Object.keys(
        sourceLayout.scenesByOwnerKey[sceneKey]!.panelSurfacesById,
      );
      const cloneSurfaceIds = Object.keys(
        clone.layout.scenesByOwnerKey[sceneKey]!.panelSurfacesById,
      );
      expect(clone.lifecycle).toEqual({ state: "open" });
      expect(cloneSurfaceIds).not.toEqual(sourceSurfaceIds);
      expect(getActiveProjectId(clone.layout)).toBe("project-1");
      expect(clone.layoutRevision).toBe(0);
      expect(clone.layout.homeScope).toEqual(chosen);
      expect(clone.layout.lastChosenHomeScope).toEqual(chosen);

      state.attachWindow(2, clone.id);
      const cloneScene = clone.layout.scenesByOwnerKey[sceneKey]!;
      const divergentScene = createWorkbenchSceneSurface(cloneScene, {
        panelId: "bottom",
        surface: {
          id: "clone-only-tab",
          kind: "page_stage",
          titleSnapshot: "Clone only",
          config: {
            pageId: "page-1",
          },
          stateKey: 0,
          state: null,
        },
      });
      saveLayout(state, 2, clone.id, 1, {
        ...clone.layout,
        homeScope: ALL_HOME_SCOPE,
        scenesByOwnerKey: {
          ...clone.layout.scenesByOwnerKey,
          [sceneKey]: divergentScene,
        },
      });

      const reloaded = (await launch(userDataPath)).readCatalog();
      const reloadedSource = reloaded?.sessions.find((entry) => entry.id === source.id);
      const reloadedClone = reloaded?.sessions.find((entry) => entry.id === clone.id);
      expect(reloadedSource?.layout).toMatchObject({
        homeScope: chosen,
        lastChosenHomeScope: chosen,
      });
      expect(reloadedClone?.layout).toMatchObject({
        homeScope: ALL_HOME_SCOPE,
        lastChosenHomeScope: chosen,
      });
      expect(
        reloadedSource?.layout.scenesByOwnerKey[sceneKey]?.panelSurfacesById["clone-only-tab"],
      ).toBeUndefined();
      expect(
        reloadedClone?.layout.scenesByOwnerKey[sceneKey]?.panelSurfacesById["clone-only-tab"],
      ).toBeDefined();
    });
  });

  test.each<WorkbenchSceneLocation>([
    { kind: "project", projectId: "project-1" },
    { kind: "session", sessionId: "session-1", projectContextId: "project-1" },
    { kind: "session", sessionId: "session-1", projectContextId: null },
  ])(
    "opens a new Browser window in its $kind Scene with independent identities",
    async (location) => {
      if (location.kind !== "project" && location.kind !== "session") {
        throw new Error("Expected a Project or Session Scene");
      }
      await withTempUserData(async (userDataPath, launch) => {
        const state = await launch(userDataPath);
        const source = state.createFreshSession();
        state.attachWindow(1, source.id);
        const owner =
          location.kind === "project"
            ? location
            : { kind: "session" as const, sessionId: location.sessionId };
        const sceneKey = makeWorkbenchSceneKey(owner);
        const sourceScene = createWorkbenchSceneSurface(materializeInitialWorkbenchScene(owner), {
          panelId: "right",
          surface: {
            id: "source-browser",
            kind: "browser",
            titleSnapshot: "Existing browser",
            config: {
              browserTabId: "source-browser-tab",
              browserStorageId: "source-browser-storage",
              url: "https://example.com/existing",
            },
            stateKey: 0,
            state: null,
          },
        });
        const saved = saveLayout(state, 1, source.id, 1, {
          ...source.layout,
          location,
          scenesByOwnerKey: { [sceneKey]: sourceScene },
        });
        const browserUrl = "https://example.com/new-window";

        const clone = state.cloneSessionForWindow(1, { browserUrl });

        expect(clone.id).not.toBe(source.id);
        expect(clone.layout.location).toEqual(location);
        const scene = clone.layout.scenesByOwnerKey[sceneKey]!;
        expect(scene.owner).toEqual(owner);
        expect(scene.lastFocusedPanelId).toBe("right");
        expect(scene.panels.right.collapsed).toBe(false);
        const activeId = getWorkbenchPanelActiveLeaf(scene.panels.right.layout).activeTabId!;
        const activeSurface = scene.panelSurfacesById[activeId];
        expect(activeSurface?.kind).toBe("browser");
        if (activeSurface?.kind !== "browser") throw new Error("Expected an active Browser");
        expect(activeSurface.config.url).toBe(browserUrl);
        const browsers = Object.values(scene.panelSurfacesById).filter(
          (surface) => surface.kind === "browser",
        );
        expect(browsers).toHaveLength(2);
        expect(new Set(browsers.map((surface) => surface.config.browserTabId)).size).toBe(2);
        expect(new Set(browsers.map((surface) => surface.config.browserStorageId)).size).toBe(2);
        for (const browser of browsers) {
          expect(browser.id).not.toBe("source-browser");
          expect(browser.config.browserTabId).not.toBe("source-browser-tab");
          expect(browser.config.browserStorageId).toBeTruthy();
          expect(browser.config.browserStorageId).not.toBe("source-browser-storage");
        }
        expect(state.getSessionForWindow(1)?.layout).toEqual(saved.layout);
        const persisted = (await launch(userDataPath)).readCatalog();
        expect(persisted?.sessions.find((session) => session.id === clone.id)?.layout).toEqual(
          clone.layout,
        );
      });
    },
  );

  test.each([{ kind: "library" } as const, { kind: "project", projectId: "project-1" } as const])(
    "opens a Page in its $kind Scene in a new Window Session",
    async (routingContext) => {
      await withTempUserData(async (userDataPath, launch) => {
        const state = await launch(userDataPath);
        const fresh = state.createFreshSession();
        state.attachWindow(1, fresh.id);
        const source = state.bootstrap(1, "team-space");
        const homeLocation = { kind: "inbox" } as const;
        const sessionLocation = {
          kind: "session",
          sessionId: "session-1",
          projectContextId: "project-1",
        } as const;
        const sessionOwner = { kind: "session", sessionId: sessionLocation.sessionId } as const;
        const sceneKey = makeWorkbenchSceneKey(routingContext);
        const page = { pageId: "page-1", titleSnapshot: "Roadmap" };
        const existing = {
          id: "source-page",
          kind: "page_stage",
          titleSnapshot: "Old title",
          config: { ...page, titleSnapshot: "Old title" },
          stateKey: 0,
          state: null,
        } as const;
        const sessionScene = createWorkbenchSceneSurface(
          materializeInitialWorkbenchScene(sessionOwner),
          { panelId: "right", surface: existing },
        );
        // The Project's existing tab starts hidden behind a maximized group.
        const projectScene =
          routingContext.kind === "project"
            ? createWorkbenchSceneSurface(materializeInitialWorkbenchScene(routingContext), {
                panelId: "right",
                surface: existing,
              })
            : null;
        const splitScene = projectScene
          ? splitWorkbenchSceneLeaf(projectScene, {
              panelId: "right",
              leafId: projectScene.panels.right.layout.activeLeafId,
              side: "right",
              surfaceId: existing.id,
            })
          : null;
        const maximizedScene =
          splitScene && projectScene
            ? maximizeWorkbenchSceneLeaf(splitScene, {
                panelId: "right",
                leafId: projectScene.panels.right.layout.activeLeafId,
              })
            : null;
        const saved = state.saveLayout(1, {
          sessionId: source.id,
          revision: source.layoutRevision + 1,
          spaceId: "team-space",
          layout: {
            ...source.layout,
            location: { kind: "settings", path: "/general", returnTo: sessionLocation },
            homeLocation,
            scenesByOwnerKey: {
              [makeWorkbenchSceneKey(sessionOwner)]: sessionScene,
              ...(maximizedScene ? { [sceneKey]: maximizedScene } : {}),
            },
          },
        });

        const clone = state.cloneSessionForWindow(1, {
          page,
          ...(routingContext.kind === "project" ? { pageDestination: routingContext } : {}),
        });

        expect(clone.id).not.toBe(source.id);
        expect(clone.activeSpaceId).toBe("team-space");
        expect(clone.layout.location).toEqual(routingContext);
        expect(clone.layout.homeLocation).toEqual(
          routingContext.kind === "project" ? routingContext : saved.layout.homeLocation,
        );
        const scene = clone.layout.scenesByOwnerKey[sceneKey]!;
        expect(scene.owner).toEqual(routingContext);
        expect(scene.lastFocusedPanelId).toBe("right");
        const activeLeaf = getWorkbenchPanelActiveLeaf(scene.panels.right.layout);
        const { maximizedLeafId } = scene.panels.right.layout;
        expect(maximizedLeafId ?? activeLeaf.id).toBe(activeLeaf.id);
        const activeId = activeLeaf.activeTabId!;
        expect(activeId).not.toBe(existing.id);
        const openedPage = { kind: "page_stage", titleSnapshot: "Roadmap", config: page };
        expect(scene.panelSurfacesById[activeId]).toMatchObject(openedPage);
        expect(
          Object.values(scene.panelSurfacesById).filter((surface) => surface.kind === "page_stage"),
        ).toHaveLength(1);
        expect(state.getSessionForWindow(1)).toEqual(saved);
        const persisted = (await launch(userDataPath)).readCatalog();
        expect(persisted?.sessions.find((session) => session.id === clone.id)?.layout).toEqual(
          clone.layout,
        );
      });
    },
  );

  test("materializes and selects the Scene behind Settings for a Browser window", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath);
      const source = state.createFreshSession();
      state.attachWindow(1, source.id);
      const location = { kind: "project" as const, projectId: "project-1" };
      saveLayout(state, 1, source.id, 1, {
        ...source.layout,
        location: { kind: "settings", path: "/general", returnTo: location },
      });

      const clone = state.cloneSessionForWindow(1, { browserUrl: "https://example.com/" });

      expect(clone.layout.location).toEqual(location);
      const scene = clone.layout.scenesByOwnerKey[makeWorkbenchSceneKey(location)]!;
      const activeId = getWorkbenchPanelActiveLeaf(scene.panels.right.layout).activeTabId!;
      expect(scene.panelSurfacesById[activeId]).toMatchObject({
        kind: "browser",
        config: { url: "https://example.com/" },
      });
      expect(scene.owner).toEqual(location);
      expect(state.getSessionForWindow(1)?.layout.location.kind).toBe("settings");
    });
  });

  test.each<WorkbenchSceneLocation>([{ kind: "library" }, { kind: "inbox" }, { kind: "empty" }])(
    "rejects a Browser window from an unsupported $kind Scene without creating a session",
    async (location) => {
      await withTempUserData(async (userDataPath, launch) => {
        const state = await launch(userDataPath);
        const source = state.createFreshSession();
        state.attachWindow(1, source.id);
        saveLayout(state, 1, source.id, 1, { ...source.layout, location });

        expect(() =>
          state.cloneSessionForWindow(1, {
            activeProjectSessionId: "session-override",
            browserUrl: "https://example.com/",
          }),
        ).toThrow(/requires a Project or Session Scene/);
        expect(state.readCatalog()?.sessions).toHaveLength(1);
      });
    },
  );

  test("rejects stale and cross-window layout saves", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath);
      const session = state.createFreshSession();
      state.attachWindow(1, session.id);

      const accepted = saveLayout(state, 1, session.id, 8, makeLayout("pages", "new"));
      const stale = saveLayout(state, 1, session.id, 7, makeLayout("files", "stale"));

      expect(accepted.layoutRevision).toBe(8);
      expect(stale.layoutRevision).toBe(8);
      expect(getActiveProjectId(stale.layout)).toBe("new");
      expect(() => saveLayout(state, 2, session.id, 9, makeLayout("files", "wrong"))).toThrow(
        /does not match/,
      );
    });
  });

  test("migrates v2 records as open and preserves the source file", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const legacyPath = join(userDataPath, windowSessionStateTestHelpers.legacyV2FileName);
      writeFileSync(
        legacyPath,
        JSON.stringify({
          version: 2,
          lastActiveSessionId: "legacy-window",
          sessions: [
            {
              id: "legacy-window",
              layoutRevision: 7,
              layout: {
                ...createDefaultWorkbenchLayoutSnapshotV3(),
                dbProjectId: "legacy",
                focusedStage: "files",
              },
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-02T00:00:00.000Z",
              focusedAt: "2026-01-03T00:00:00.000Z",
              bounds: {
                x: 10,
                y: 20,
                width: 1_200,
                height: 800,
                mode: "normal",
              },
            },
          ],
        }),
      );

      const migrating = await launch(userDataPath);
      const migrated = migrating.readCatalog();
      await migrating.flush();

      expect(migrated?.version).toBe(3);
      expect(migrated?.sessions[0]).toMatchObject({
        id: "legacy-window",
        lifecycle: { state: "open" },
        layoutRevision: 7,
        layout: {
          version: 12,
          location: {
            kind: "project",
            projectId: "legacy",
          },
        },
        bounds: { x: 10, y: 20 },
      });
      expect(existsSync(legacyPath)).toBe(true);
      expect(readdirSync(userDataPath)).toContain(windowSessionStateTestHelpers.stateFileName);
    });
  });

  test("migrates v1 layouts once and preserves them as recovery input", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const legacyLayout: Record<string, unknown> = {
        ...createDefaultWorkbenchLayoutSnapshotV3(),
        dbProjectId: "legacy",
        focusedStage: "files",
        version: 2,
      };
      delete legacyLayout.sessionViewsBySessionId;
      const legacyPath = join(userDataPath, windowSessionStateTestHelpers.legacyV1FileName);
      writeFileSync(
        legacyPath,
        JSON.stringify({
          version: 1,
          lastActiveSessionId: "legacy-window",
          sessions: [
            {
              id: "legacy-window",
              layout: legacyLayout,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              focusedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      );

      const migrating = await launch(userDataPath);
      const migrated = migrating.readCatalog();
      await migrating.flush();

      expect(migrated?.version).toBe(3);
      expect(migrated?.sessions[0]).toMatchObject({
        id: "legacy-window",
        lifecycle: { state: "open" },
        layoutRevision: 0,
        layout: {
          version: 12,
          location: {
            kind: "project",
            projectId: "legacy",
          },
          scenesByOwnerKey: {},
        },
      });
      expect(readFileSync(legacyPath, "utf8")).toContain('"version":1');
      expect(readdirSync(userDataPath)).toContain(windowSessionStateTestHelpers.stateFileName);
    });
  });

  test("migrates Browser storage identity once per Window Session", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      let view = materializeInitialWorkbenchSessionView({
        id: "project-session-1",
        projectId: "project-1",
        databaseViewId: null,
      });
      view = createWorkbenchSessionViewTab(view, {
        panelId: "right",
        tab: {
          id: "browser-tab",
          kind: "browser",
          titleSnapshot: "Browser",
          config: {
            browserTabId: "shared-browser-tab",
            url: "https://example.com",
          },
          stateKey: 0,
          state: null,
        },
      });
      const legacyView = {
        ...view,
        version: 1,
      };
      const layout = {
        ...createDefaultWorkbenchLayoutSnapshotV4(),
        sessionViewsBySessionId: {
          "project-session-1": legacyView,
        },
      };
      const timestamp = "2026-07-29T00:00:00.000Z";
      writeFileSync(
        join(userDataPath, windowSessionStateTestHelpers.stateFileName),
        JSON.stringify({
          version: 3,
          lastActiveSessionId: "window-a",
          sessions: ["window-a", "window-b"].map((id) => ({
            id,
            lifecycle: { state: "open" },
            layoutRevision: 1,
            layout,
            createdAt: timestamp,
            updatedAt: timestamp,
            focusedAt: timestamp,
          })),
        }),
      );

      const migrated = (await launch(userDataPath)).readCatalog();
      const storageIds = migrated?.sessions.map((session) => {
        const surface =
          session.layout.scenesByOwnerKey["session:project-session-1"]?.panelSurfacesById[
            "browser-tab"
          ];
        return surface?.kind === "browser" ? surface.config.browserStorageId : undefined;
      });

      expect(storageIds?.[0]).toMatch(/^browser:migrated:[a-f0-9]{64}$/u);
      expect(storageIds?.[1]).toMatch(/^browser:migrated:[a-f0-9]{64}$/u);
      expect(storageIds?.[0]).not.toBe(storageIds?.[1]);
    });
  });

  test("preserves a malformed v3 catalog and recovers with a fresh one", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const statePath = join(userDataPath, windowSessionStateTestHelpers.stateFileName);
      writeFileSync(statePath, "{not-json");
      const state = await launch(userDataPath);

      const catalog = state.readOrCreateCatalog();
      await state.flush();
      const files = readdirSync(userDataPath);

      expect(catalog.version).toBe(3);
      expect(catalog.sessions).toHaveLength(1);
      expect(files.some((file) => file.endsWith(".corrupt"))).toBe(true);
      expect(files).toContain(windowSessionStateTestHelpers.stateFileName);
    });
  });

  test("retains only the newest closed sessions without evicting open ones", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const clock = createClock();
      const state = await launch(userDataPath, {
        now: clock.now,
        maxClosedSessions: 2,
      });
      const closedIds: string[] = [];
      for (let index = 0; index < 3; index += 1) {
        const session = state.createFreshSession();
        state.attachWindow(index + 1, session.id);
        clock.advance();
        state.detachWindow(index + 1, { disposition: "user-close" });
        closedIds.push(session.id);
      }
      const open = state.createFreshSession();
      const catalog = state.readCatalog();

      expect(catalog?.sessions.some((session) => session.id === closedIds[0])).toBe(false);
      expect(
        catalog?.sessions
          .filter((session) => session.lifecycle.state === "closed")
          .map((session) => session.id),
      ).toEqual(closedIds.slice(1));
      expect(catalog?.sessions.find((session) => session.id === open.id)?.lifecycle).toEqual({
        state: "open",
      });
    });
  });

  test("evicts oldest closed history to keep an open catalog within its byte bound", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath, {
        maxFileBytes: 1_000,
      });
      const closed = state.createFreshSession();
      state.attachWindow(1, closed.id);
      state.detachWindow(1, { disposition: "user-close" });

      const open = state.createFreshSession();
      const catalog = state.readCatalog();
      const statePath = join(userDataPath, windowSessionStateTestHelpers.stateFileName);
      await state.flush();

      expect(catalog?.sessions.map((session) => session.id)).toEqual([open.id]);
      expect(catalog?.sessions[0]?.lifecycle).toEqual({ state: "open" });
      expect(statSync(statePath).size).toBeLessThanOrEqual(1_000);
    });
  });

  test("keeps a moving window's bounds off the disk until the application quits", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath, { persistDelayMs: 60_000 });
      const session = state.createFreshSession();
      state.attachWindow(1, session.id);
      await state.flush();
      const statePath = join(userDataPath, windowSessionStateTestHelpers.stateFileName);
      const persisted = readFileSync(statePath, "utf8");

      for (let x = 0; x < 60; x += 1)
        state.updateBounds(1, { x, y: 0, width: 1_200, height: 800, mode: "normal" });

      expect(state.getSessionForWindow(1)?.bounds?.x).toBe(59);
      expect(readFileSync(statePath, "utf8")).toBe(persisted);
      const relaunched = await launch(userDataPath);
      expect(relaunched.readCatalog()?.sessions[0]?.bounds?.x).toBe(59);
    });
  });

  test("bootstraps the assigned session and normalizes bounds during saves", async () => {
    await withTempUserData(async (userDataPath, launch) => {
      const state = await launch(userDataPath);
      const session = state.createFreshSession();
      state.attachWindow(7, session.id);
      expect(state.bootstrap(7).id).toBe(session.id);

      const saved = state.saveLayout(
        7,
        {
          sessionId: session.id,
          revision: 1,
          layout: makeLayout("files", "bounded"),
        },
        {
          x: 10.2,
          y: 20.7,
          width: 1000.4,
          height: 800.8,
          mode: "normal",
        },
      );

      expect(saved.bounds).toMatchObject({
        x: 10,
        y: 21,
        width: 1000,
        height: 801,
      });
      expect(getActiveProjectId(saved.layout)).toBe("bounded");
    });
  });

  test("validates saved window bounds against displays", () => {
    const visible = windowSessionStateTestHelpers.isWindowSessionBoundsVisible(
      { x: 10, y: 10, width: 1000, height: 800, mode: "normal" },
      [{ bounds: { x: 0, y: 0, width: 1440, height: 900 } }],
    );
    const offscreen = windowSessionStateTestHelpers.isWindowSessionBoundsVisible(
      { x: 3000, y: 3000, width: 1000, height: 800, mode: "normal" },
      [{ bounds: { x: 0, y: 0, width: 1440, height: 900 } }],
    );

    expect(visible).toBe(true);
    expect(offscreen).toBe(false);
  });
});
