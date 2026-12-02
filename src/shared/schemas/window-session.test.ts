import { describe, expect, test } from "vite-plus/test";

import {
  createDefaultWorkbenchLayoutSnapshot,
  createDefaultWorkbenchLayoutSnapshotV3,
} from "../workbench-layout";
import { WorkbenchSurfaceDescriptorSchema } from "./workbench-scene";
import { moveWorkbenchPanelTab } from "../workbench-panel-layout";
import {
  makeWorkbenchSceneKey,
  materializeInitialWorkbenchScene,
  type WorkbenchSceneOwner,
} from "../workbench-scene";
import {
  LegacyWindowSessionCatalogV1Schema,
  LegacyWindowSessionCatalogV2Schema,
  WindowSessionCatalogSchema,
  WindowSessionNewWindowRequestSchema,
} from "./window-session";

function record(
  lifecycle: { state: "open" } | { state: "closed"; closedAt: string } = {
    state: "open",
  },
) {
  return {
    id: "window-1",
    lifecycle,
    layoutRevision: 3,
    layout: createDefaultWorkbenchLayoutSnapshot(),
    createdAt: "2026-07-23T00:00:00.000Z",
    updatedAt: "2026-07-23T00:00:00.000Z",
    focusedAt: "2026-07-23T00:00:00.000Z",
  };
}

function catalogWithPanelSurfaces(
  owner: WorkbenchSceneOwner,
  panelId: "right" | "bottom",
  surfaces: readonly { id: string; kind: string; config: unknown; state?: unknown }[],
) {
  const session = record();
  const scene = materializeInitialWorkbenchScene(owner);
  const panel = scene.panels[panelId];
  const panelLayout = surfaces.reduce(
    (layout, tab) => moveWorkbenchPanelTab(layout, { tabId: tab.id }),
    panel.layout,
  );
  return {
    version: 3,
    lastActiveSessionId: session.id,
    sessions: [
      {
        ...session,
        layout: {
          ...session.layout,
          scenesByOwnerKey: {
            [makeWorkbenchSceneKey(owner)]: {
              ...scene,
              panels: { ...scene.panels, [panelId]: { ...panel, layout: panelLayout } },
              panelSurfacesById: Object.fromEntries(
                surfaces.map((tab) => [
                  tab.id,
                  { titleSnapshot: "Aerial view", stateKey: 0, state: null, ...tab },
                ]),
              ),
            },
          },
        },
      },
    ],
  };
}

const agentsTab = { id: "agents-tab", kind: "agents", config: { projectId: null } };

describe("WindowSession schemas", () => {
  test.each([
    { owner: { kind: "inbox" }, panelId: "right", projectId: null },
    { owner: { kind: "project", projectId: "alpha" }, panelId: "right", projectId: "beta" },
    { owner: { kind: "session", sessionId: "chat" }, panelId: "right", projectId: "alpha" },
    { owner: { kind: "session", sessionId: "chat" }, panelId: "bottom", projectId: null },
  ] as const)(
    "restores Agents in the $owner.kind $panelId panel",
    ({ owner, panelId, projectId }) => {
      const tab = { ...agentsTab, config: { projectId } };
      const parsed = WindowSessionCatalogSchema.parse(
        catalogWithPanelSurfaces(owner, panelId, [tab]),
      );
      expect(
        parsed.sessions[0]?.layout.scenesByOwnerKey[makeWorkbenchSceneKey(owner)]
          ?.panelSurfacesById[tab.id],
      ).toMatchObject(tab);
    },
  );

  test.each([
    {},
    { projectId: 1 },
    { projectId: "" },
    { projectId: " " },
    {
      projectId: null,
      legacyScope: "all",
    },
  ])("rejects an invalid Agents config %j", (config) => {
    const catalog = catalogWithPanelSurfaces({ kind: "inbox" }, "right", [
      { ...agentsTab, config },
    ]);
    expect(WindowSessionCatalogSchema.safeParse(catalog).success).toBe(false);
  });

  test("rejects a misspelled surface kind, a duplicate, and disallowed Agents placement", () => {
    const project = { kind: "project", projectId: "alpha" } as const;
    for (const catalog of [
      catalogWithPanelSurfaces({ kind: "inbox" }, "right", [{ ...agentsTab, kind: "agent" }]),
      catalogWithPanelSurfaces(project, "right", [agentsTab, { ...agentsTab, id: "duplicate" }]),
      catalogWithPanelSurfaces(project, "bottom", [agentsTab]),
      catalogWithPanelSurfaces({ kind: "library" }, "right", [agentsTab]),
    ]) {
      expect(WindowSessionCatalogSchema.safeParse(catalog).success).toBe(false);
    }
  });

  test.each([
    { kind: "inbox" },
    { kind: "library" },
    { kind: "project", projectId: "alpha" },
    { kind: "session", sessionId: "chat" },
  ] as const)("round-trips a GitHub tab in the $kind Scene", (owner) => {
    const tab = {
      id: "github-tab",
      kind: "github_thread",
      config: {
        thread: { host: "github.com", owner: "Org", repo: "Repo", number: 9 },
        kind: "pull_request",
      },
      state: { view: "files" },
    };
    const parsed = WindowSessionCatalogSchema.parse(
      catalogWithPanelSurfaces(owner, "right", [tab]),
    );
    const restored = WindowSessionCatalogSchema.parse(JSON.parse(JSON.stringify(parsed)));
    expect(
      restored.sessions[0]?.layout.scenesByOwnerKey[makeWorkbenchSceneKey(owner)]
        ?.panelSurfacesById[tab.id],
    ).toMatchObject(tab);
    expect(restored).toEqual(parsed);
  });

  test("rejects invalid GitHub tab config and transient reveals in saved state", () => {
    const tab = {
      id: "github-tab",
      kind: "github_thread",
      titleSnapshot: "A pull request",
      stateKey: 0,
      config: {
        thread: { host: "github.com", owner: "Org", repo: "Repo", number: 9 },
        kind: "pull_request",
      },
      state: { view: "overview" },
    };
    expect(WorkbenchSurfaceDescriptorSchema.parse(tab)).toEqual(tab);
    for (const invalid of [
      { config: { ...tab.config, url: "https://github.com/Org/Repo/pull/9" } },
      { config: { ...tab.config, thread: { ...tab.config.thread, number: 0 } } },
      { state: { view: "checks" } },
      { state: { ...tab.state, reveal: { anchor: "issuecomment-5" } } },
    ])
      expect(WorkbenchSurfaceDescriptorSchema.safeParse({ ...tab, ...invalid }).success).toBe(
        false,
      );
  });

  test("accepts only HTTP and HTTPS URLs for a new Browser window", () => {
    for (const browserUrl of ["https://example.com/path?q=1", "http://localhost:3000/"]) {
      expect(WindowSessionNewWindowRequestSchema.parse({ browserUrl })).toEqual({ browserUrl });
    }
    for (const browserUrl of [
      "javascript:alert(1)",
      "file:///tmp/example.html",
      "data:text/html,example",
      "about:blank",
      "example.com",
      "",
    ]) {
      expect(WindowSessionNewWindowRequestSchema.safeParse({ browserUrl }).success).toBe(false);
    }
  });

  test("accepts an optional Page destination and rejects conflicting or invalid requests", () => {
    const page = { pageId: "page-1", titleSnapshot: "Roadmap" };
    for (const request of [
      { page },
      { page, pageDestination: { kind: "library" } },
      { page, pageDestination: { kind: "project", projectId: "project-1" } },
    ]) {
      expect(WindowSessionNewWindowRequestSchema.parse(request)).toEqual(request);
    }
    for (const request of [
      { page: { ...page, pageId: "" } },
      { page: { ...page, routingContext: { kind: "library" } } },
      { page: { ...page, titleSnapshot: 1 } },
      { page: { ...page, extra: true } },
      { pageDestination: { kind: "library" } },
      { page, pageDestination: { kind: "project" } },
      { page, pageDestination: { kind: "session", sessionId: "session-1" } },
      { page, browserUrl: "https://example.com/" },
      { page, activeProjectSessionId: null },
      { page, activeProjectId: "project-1" },
    ]) {
      expect(WindowSessionNewWindowRequestSchema.safeParse(request).success).toBe(false);
    }
  });

  test("accepts catalog v3 with strict open and closed lifecycles", () => {
    const parsed = WindowSessionCatalogSchema.parse({
      version: 3,
      lastActiveSessionId: "window-1",
      sessions: [
        record(),
        {
          ...record({
            state: "closed",
            closedAt: "2026-07-24T00:00:00.000Z",
          }),
          id: "window-2",
        },
      ],
    });

    expect(parsed.sessions[0]?.layoutRevision).toBe(3);
    expect(parsed.sessions[0]?.layout.version).toBe(12);
    expect(parsed.sessions[1]?.lifecycle).toEqual({
      state: "closed",
      closedAt: "2026-07-24T00:00:00.000Z",
    });
  });

  test("rejects invalid lifecycle and revision combinations", () => {
    const missing = record() as Record<string, unknown>;
    delete missing.layoutRevision;
    const missingLifecycle = record() as Record<string, unknown>;
    delete missingLifecycle.lifecycle;

    expect(() =>
      WindowSessionCatalogSchema.parse({
        version: 3,
        lastActiveSessionId: "window-1",
        sessions: [missing],
      }),
    ).toThrow();
    expect(() =>
      WindowSessionCatalogSchema.parse({
        version: 3,
        lastActiveSessionId: "window-1",
        sessions: [{ ...record(), layoutRevision: -1 }],
      }),
    ).toThrow();
    expect(() =>
      WindowSessionCatalogSchema.parse({
        version: 3,
        lastActiveSessionId: "window-1",
        sessions: [missingLifecycle],
      }),
    ).toThrow();
    expect(() =>
      WindowSessionCatalogSchema.parse({
        version: 3,
        lastActiveSessionId: "window-1",
        sessions: [record({ state: "closed", closedAt: "" })],
      }),
    ).toThrow();
    expect(() =>
      WindowSessionCatalogSchema.parse({
        version: 3,
        lastActiveSessionId: "window-1",
        sessions: [
          {
            ...record(),
            lifecycle: { state: "open", closedAt: "2026-07-24T00:00:00.000Z" },
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      WindowSessionCatalogSchema.parse({
        version: 3,
        lastActiveSessionId: "window-1",
        sessions: [
          {
            ...record(),
            lifecycle: { state: "closed" },
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      WindowSessionCatalogSchema.parse({
        version: 2,
        lastActiveSessionId: "window-1",
        sessions: [record()],
      }),
    ).toThrow();
  });

  test("decodes legacy catalog v2 without accepting lifecycle fields", () => {
    const legacyRecord = record() as Record<string, unknown>;
    delete legacyRecord.lifecycle;
    const parsed = LegacyWindowSessionCatalogV2Schema.parse({
      version: 2,
      lastActiveSessionId: "window-1",
      sessions: [legacyRecord],
    });

    expect(parsed.sessions[0]?.id).toBe("window-1");
    expect(parsed.sessions[0]?.layoutRevision).toBe(3);
    expect(() =>
      LegacyWindowSessionCatalogV2Schema.parse({
        version: 2,
        lastActiveSessionId: "window-1",
        sessions: [record()],
      }),
    ).toThrow();
  });

  test("restores Customize from a saved per-Space layout", () => {
    const session = record();
    const home = { kind: "project", projectId: "alpha" };
    const parsed = WindowSessionCatalogSchema.parse({
      version: 3,
      lastActiveSessionId: session.id,
      sessions: [
        {
          ...session,
          activeSpaceId: "team",
          spaceLayouts: {
            desktop: {
              layout: {
                ...session.layout,
                version: 10,
                location: {
                  kind: "plugins",
                  path: "/instructions/preview?agent=codex",
                  returnTo: home,
                },
                homeLocation: home,
              },
            },
          },
        },
      ],
    });
    expect(parsed.sessions[0]?.spaceLayouts?.desktop?.layout).toMatchObject({
      version: 12,
      location: { kind: "customize", path: "/instructions", projectId: "alpha" },
      homeLocation: home,
    });
  });

  test("decodes legacy catalog layouts into the current Workbench layout", () => {
    const legacyLayout: Record<string, unknown> = {
      ...createDefaultWorkbenchLayoutSnapshotV3(),
      version: 2,
    };
    delete legacyLayout.sessionViewsBySessionId;

    const legacyRecord = record() as Record<string, unknown>;
    delete legacyRecord.lifecycle;
    delete legacyRecord.layoutRevision;
    const parsed = LegacyWindowSessionCatalogV1Schema.parse({
      version: 1,
      lastActiveSessionId: "window-1",
      sessions: [
        {
          ...legacyRecord,
          layout: legacyLayout,
        },
      ],
    });

    expect(parsed.sessions[0]?.layout.version).toBe(12);
    expect(parsed.sessions[0]?.layout.scenesByOwnerKey).toEqual({});
  });
});
