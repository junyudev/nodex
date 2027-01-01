import type { IntlShape } from "@/lib/i18n";
import type { CustomizeHomePage } from "../../shared/customize-routes";
import type { CustomizeContext, CustomizeItem } from "@/features/plugins/customize-navigation";
import {
  findNearestWorkbenchPanelLeafToRight,
  findWorkbenchPanelLeaf,
  findWorkbenchPanelLeafForTab,
  getWorkbenchPanelActiveLeaf,
} from "../../shared/workbench-panel-layout";
import {
  getWorkbenchSurfaceReuseKey,
  isWorkbenchCustomizeItemKind,
  isWorkbenchScenePanelSurfaceAllowed,
  makeWorkbenchSceneKey,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../shared/workbench-scene";
import { areStructurallyEqual } from "../../shared/structural-equality";
import type {
  WorkbenchCustomizeSurface,
  WorkbenchCustomizeSurfaceRequest,
} from "./workbench-scene-navigator";
import {
  listWorkbenchScenePreviewEntries,
  makeWorkbenchScenePreviewSlotKey,
} from "./workbench-scene-preview";
import type { WorkbenchWindowOwner } from "./workbench-window-owner";
export type { WorkbenchCustomizeSurface } from "./workbench-scene-navigator";

export function isCustomizeItemSurface(
  surface: WorkbenchSurfaceDescriptor | undefined,
): surface is WorkbenchCustomizeSurface {
  return isWorkbenchCustomizeItemKind(surface?.kind);
}

export function customizeItemFromSurface(surface: WorkbenchCustomizeSurface): CustomizeItem {
  const { kind, config } = surface;
  switch (kind) {
    case "instruction":
      return { kind, instructionId: config.instructionId };
    case "system_prompt":
      return { kind, systemPromptId: config.systemPromptId };
    case "instruction_file":
      return { kind, fileId: config.fileId, path: config.path };
    case "agent_instructions":
      return { kind, agentId: config.agentId, systemPromptId: config.systemPromptId };
    case "plugin":
      return { kind, target: config.target };
    case "skill":
      return { kind, skillId: config.skillId, manifestPath: config.manifestPath };
  }
}

export function customizeSurfaceRequest(
  item: CustomizeItem,
  context: CustomizeContext,
  title?: string,
): WorkbenchCustomizeSurfaceRequest {
  const { kind } = item;
  switch (kind) {
    case "instruction":
      return { kind, config: { instructionId: item.instructionId }, titleSnapshot: title };
    case "system_prompt":
      return { kind, config: { systemPromptId: item.systemPromptId }, titleSnapshot: title };
    case "instruction_file":
      return {
        kind,
        config: { ...context, fileId: item.fileId, path: item.path },
        titleSnapshot: title ?? item.path?.split(/[/\\]/).at(-1),
      };
    case "agent_instructions":
      return {
        kind,
        config: {
          ...context,
          agentId: item.agentId,
          ...(item.systemPromptId ? { systemPromptId: item.systemPromptId } : {}),
        },
        titleSnapshot: title,
      };
    case "plugin":
      return {
        kind,
        config: { ...context, target: item.target },
        titleSnapshot: title ?? item.target.pluginName,
      };
    case "skill":
      return {
        kind,
        config: { ...context, skillId: item.skillId, manifestPath: item.manifestPath },
        titleSnapshot: title,
      };
  }
}

export function activeCustomizeItem(scene: WorkbenchSceneSnapshot | null): CustomizeItem | null {
  if (scene?.primary?.kind !== "customize") return null;
  const layout = scene.panels.right.layout;
  const home = findWorkbenchPanelLeafForTab(layout, scene.primary.id);
  if (!home) return null;
  const active = getWorkbenchPanelActiveLeaf(layout);
  const beside =
    active.id === home.id
      ? findWorkbenchPanelLeaf(layout, findNearestWorkbenchPanelLeafToRight(layout, home.id))
      : active;
  const surface = beside?.activeTabId ? scene.panelSurfacesById[beside.activeTabId] : undefined;
  return isCustomizeItemSurface(surface) ? customizeItemFromSurface(surface) : null;
}

type TabUpdate = WorkbenchCustomizeSurfaceRequest | { readonly titleSnapshot: string };

/**
 * `shown-elsewhere`: another tab already shows the item this one would retarget to, so nothing
 * changed and the caller can show that tab instead of opening a second one.
 */
export type CustomizeSurfaceUpdateResult = "applied" | "ignored" | "shown-elsewhere";

/** Follow the mounted descriptor across pinning, but fence writes after it retargets or closes. */
export function updateCustomizeSurface(
  owner: WorkbenchWindowOwner,
  sceneOwner: WorkbenchSceneOwner,
  source: WorkbenchCustomizeSurface,
  update: TabUpdate,
): CustomizeSurfaceUpdateResult {
  const state = owner.read();
  const scene = state.windowState.scenesByOwnerKey[makeWorkbenchSceneKey(sceneOwner)];
  if (!scene) return "ignored";
  const previews = listWorkbenchScenePreviewEntries(
    scene,
    state.ephemeralPanels.previewSurfacesByPanel,
  );
  const shownElsewhere = (reuseKey: string | null) =>
    reuseKey !== null &&
    [...Object.values(scene.panelSurfacesById), ...previews.map(({ surface }) => surface)].some(
      (surface) => surface.id !== source.id && getWorkbenchSurfaceReuseKey(surface) === reuseKey,
    );
  let result: CustomizeSurfaceUpdateResult = "ignored";
  const updateCurrent = (current: WorkbenchSurfaceDescriptor): WorkbenchSurfaceDescriptor => {
    if (
      current.id !== source.id ||
      current.config !== source.config ||
      current.stateKey !== source.stateKey
    )
      return current;
    const titleSnapshot = update.titleSnapshot ?? current.titleSnapshot;
    if (
      !("kind" in update) ||
      (update.kind === current.kind && areStructurallyEqual(update.config, current.config))
    ) {
      return titleSnapshot === current.titleSnapshot ? current : { ...current, titleSnapshot };
    }
    const next = {
      ...update,
      id: current.id,
      titleSnapshot,
      stateKey: current.stateKey,
      state: current.state,
    };
    if (!isWorkbenchScenePanelSurfaceAllowed(sceneOwner, next)) return current;
    const reuseKey = getWorkbenchSurfaceReuseKey(next);
    if (reuseKey === getWorkbenchSurfaceReuseKey(current)) return next;
    if (shownElsewhere(reuseKey)) {
      result = "shown-elsewhere";
      return current;
    }
    return { ...next, stateKey: current.stateKey + 1, state: null };
  };
  const applied = (next: WorkbenchSurfaceDescriptor, current: WorkbenchSurfaceDescriptor) => {
    if (next !== current) result = "applied";
    return next;
  };
  const current = scene.panelSurfacesById[source.id];
  if (current) {
    const next = applied(updateCurrent(current), current);
    if (next === current) return result;
    owner.setScene(
      sceneOwner,
      {
        ...scene,
        panelSurfacesById: { ...scene.panelSurfacesById, [source.id]: next },
      },
      { recordHistory: false, expectedPresentationRevision: state.presentationRevision },
    );
    return result;
  }
  const entry = previews.find(({ surface }) => surface.id === source.id);
  if (!entry) return "ignored";
  const slot = makeWorkbenchScenePreviewSlotKey(sceneOwner, entry.panelId, entry.leafId);
  owner.dispatchEphemeral({
    type: "update",
    field: "previewSurfacesByPanel",
    update: (slots) => {
      const current = slots[slot];
      if (!current) return slots;
      const next = applied(updateCurrent(current), current);
      return next === current ? slots : { ...slots, [slot]: next };
    },
  });
  return result;
}

export function customizeHomeTabTitle(page: CustomizeHomePage["page"], intl: IntlShape): string {
  switch (page) {
    case "instructions":
      return intl.formatMessage({
        id: "workbench.customize.home.instructions",
        defaultMessage: "Instructions",
      });
    case "skills":
      return intl.formatMessage({
        id: "workbench.customize.home.skills",
        defaultMessage: "Skills",
      });
    case "directory":
      return intl.formatMessage({
        id: "workbench.customize.home.directory",
        defaultMessage: "Plugins",
      });
  }
}
