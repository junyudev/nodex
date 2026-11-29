import {
  relocateWorkspacePath,
  type WorkspaceRelocation,
} from "../../shared/execution-workspace-path";
import { flattenWorkbenchPanelTabIds } from "../../shared/workbench-panel-layout";
import { workbenchFilesResourceKey } from "../../shared/workbench-resource-identity";
import {
  cloneWorkbenchScenePanels,
  patchWorkbenchScenePanel,
  removeWorkbenchSceneSurface,
  type WorkbenchSceneIdentityFactory,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../shared/workbench-scene";
import type { WorkbenchPanelId } from "../../shared/workbench-session-view";
import { createSecureRuntimeId } from "../../shared/secure-runtime-id";
import { normalizeWorkspaceFilesTabState } from "../features/workspace-files/workspace-file-types";

export interface WorkbenchSceneForkInput {
  readonly targetSessionId: string;
  /** Where the fork's working copy moved, when it took a worktree of its own. */
  readonly relocation: WorkspaceRelocation | null;
  readonly identityFactory?: WorkbenchSceneIdentityFactory;
}

interface ForkContext {
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly relocate: (path: string) => string;
  readonly createId: WorkbenchSceneIdentityFactory["createId"];
}

const PANEL_IDS = ["right", "bottom"] as const satisfies readonly WorkbenchPanelId[];

function stateRecord(state: unknown): Record<string, unknown> | null {
  return state && typeof state === "object" && !Array.isArray(state)
    ? (state as Record<string, unknown>)
    : null;
}

/**
 * What a file tab keeps in a fork: how it is viewed. Unsaved edits stay with the chat that made
 * them, and a reveal the source had yet to show is not the fork's to show.
 */
function forkFilesState(state: unknown, relocate: (path: string) => string): unknown {
  if (!stateRecord(state)) return state;
  const {
    draft: _draft,
    pendingReveal: _pendingReveal,
    comparison,
    ...view
  } = normalizeWorkspaceFilesTabState(state);
  return {
    ...view,
    ...(comparison ? { comparison: { ...comparison, path: relocate(comparison.path) } } : {}),
  };
}

/**
 * Each tab's place in the fork: the same resource where the fork can share it, its own runtime
 * where the source's belongs to the source, or nothing where the tab only means something to the
 * source chat. Every kind decides explicitly, so a new kind cannot follow a fork by accident.
 */
function forkSurface(
  surface: WorkbenchSurfaceDescriptor,
  context: ForkContext,
): WorkbenchSurfaceDescriptor | null {
  switch (surface.kind) {
    case "db_view":
    case "page_stage":
    case "page_file":
    case "canvas_stage":
    case "github_thread":
    case "agents":
    case "instruction":
    case "system_prompt":
    case "instruction_file":
    case "agent_instructions":
    case "skill":
      return surface;
    case "files": {
      const { path, workspaceRoot, cwd } = surface.config;
      return {
        ...surface,
        config: {
          ...surface.config,
          workspaceRoot: workspaceRoot ? context.relocate(workspaceRoot) : workspaceRoot,
          cwd: cwd ? context.relocate(cwd) : cwd,
          ...(path ? { path: context.relocate(path) } : {}),
        },
        state: forkFilesState(surface.state, context.relocate),
      };
    }
    case "browser": {
      // A page the source's Agent drives stays its page; the fork opens the same address as its own.
      const { browserUseSource: _browserUseSource, ...config } = surface.config;
      return { ...surface, config };
    }
    case "terminal": {
      // A shell and what ran in it belong to the source; the fork opens its own in its own folder.
      const scope = surface.config.context;
      return {
        ...surface,
        titleSnapshot: "Terminal",
        config: {
          terminalSessionId: context.createId("terminal"),
          ...(scope
            ? {
                context:
                  scope.kind === "session"
                    ? { kind: "session" as const, sessionId: context.targetSessionId }
                    : scope,
              }
            : {}),
        },
        stateKey: 0,
        state: null,
      };
    }
    case "review":
      // Review always shows its own chat's changes; a request to open the source's is not the fork's.
      return { ...surface, stateKey: 0, state: null };
    case "plugin_app": {
      const config = surface.config;
      if (config.kind === "thread")
        return config.sessionId === context.sourceSessionId
          ? { ...surface, config: { ...config, sessionId: context.targetSessionId } }
          : null;
      // A Mod's view beside a Page follows the Page, which the fork shares with its source.
      if (config.kind !== "file") return surface;
      return {
        ...surface,
        config: { ...config, file: { ...config.file, path: context.relocate(config.file.path) } },
      };
    }
    case "side_chat":
    case "image_editor":
    case "conversation":
    case "inbox":
    case "customize":
    case "plugin":
      return null;
  }
}

function hasPanelSurfaces(scene: WorkbenchSceneSnapshot): boolean {
  return PANEL_IDS.some(
    (panelId) => flattenWorkbenchPanelTabIds(scene.panels[panelId].layout).length > 0,
  );
}

/**
 * The side panel a fork starts with: its source chat's, arranged the same way, keeping what the fork
 * can use. A tab that cannot follow leaves its group as if it were closed, and a panel left with no
 * tab closes.
 */
export function forkWorkbenchSessionScene(
  source: WorkbenchSceneSnapshot,
  input: WorkbenchSceneForkInput,
): WorkbenchSceneSnapshot {
  if (source.owner.kind !== "session") throw new Error("Only a chat's Scene can be forked");
  const identityFactory = input.identityFactory ?? {
    createId: (kind: string) => createSecureRuntimeId(kind),
  };
  const { relocation } = input;
  const context: ForkContext = {
    sourceSessionId: source.owner.sessionId,
    targetSessionId: input.targetSessionId,
    relocate: relocation ? (path) => relocateWorkspacePath(path, relocation) : (path) => path,
    createId: (kind) => identityFactory.createId(kind),
  };

  const forkedById = new Map<string, WorkbenchSurfaceDescriptor>();
  const fileKeys = new Set<string>();
  for (const panelId of PANEL_IDS) {
    for (const surfaceId of flattenWorkbenchPanelTabIds(source.panels[panelId].layout)) {
      const surface = source.panelSurfacesById[surfaceId];
      const forked = surface ? forkSurface(surface, context) : null;
      if (!forked) continue;
      // Two paths can land on one file in the worktree; the fork shows it once.
      if (forked.kind === "files") {
        const key = workbenchFilesResourceKey(forked.config);
        if (fileKeys.has(key)) continue;
        fileKeys.add(key);
      }
      forkedById.set(surfaceId, forked);
    }
  }

  let scene = source;
  for (const surfaceId of Object.keys(source.panelSurfacesById))
    if (!forkedById.has(surfaceId)) scene = removeWorkbenchSceneSurface(scene, surfaceId);
  scene = cloneWorkbenchScenePanels(
    { ...scene, panelSurfacesById: Object.fromEntries(forkedById) },
    { kind: "session", sessionId: input.targetSessionId },
    identityFactory,
  );

  for (const panelId of PANEL_IDS) {
    if (flattenWorkbenchPanelTabIds(scene.panels[panelId].layout).length > 0) continue;
    scene = patchWorkbenchScenePanel(scene, panelId, {
      collapsed: true,
      ...(panelId === "right" ? { size: { fullWidth: false } } : {}),
    });
  }
  const focused = scene.lastFocusedPanelId;
  return focused && scene.panels[focused].collapsed
    ? { ...scene, lastFocusedPanelId: null }
    : scene;
}

/**
 * The Scene a fork should take on in this window, or null when it keeps its own. Only a fork with
 * nothing in its panels yet inherits, so a repeated or late request never replaces tabs that were
 * opened in the fork meanwhile.
 */
export function inheritForkedWorkbenchScene(
  source: WorkbenchSceneSnapshot | undefined,
  existing: WorkbenchSceneSnapshot | undefined,
  input: WorkbenchSceneForkInput,
): WorkbenchSceneSnapshot | null {
  if (!source || source.owner.kind !== "session") return null;
  if (source.owner.sessionId === input.targetSessionId) return null;
  if (existing && hasPanelSurfaces(existing)) return null;
  if (!hasPanelSurfaces(source)) return null;
  return forkWorkbenchSessionScene(source, input);
}
