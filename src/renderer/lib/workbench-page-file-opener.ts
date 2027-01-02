import {
  findWorkbenchPanelLeaf,
  listWorkbenchPanelLeaves,
} from "../../shared/workbench-panel-layout";
import type { WorkbenchTabCreateInput, WorkbenchTabProjection } from "./types";
import type { WorkbenchSessionRenderProjection } from "./workbench-session-presentation";
import type { WorkbenchPanelController } from "./use-workbench-panel-controller";
import {
  resolveSessionPanelActiveLeafId,
  resolveSessionPanelSurfaceTarget,
  type WorkbenchSurfaceRelativePlacement,
} from "./workbench-panel-placement";
import { getRenderablePanelPreviewTab } from "./workbench-panel-projection";
import { makeWorkbenchSessionPanelSlotKey } from "./workbench-panel-slot-key";
import {
  makePreviewWorkbenchTabProjection,
  sameWorkbenchPreviewInstance,
  workbenchSurfaceFromPreviewTab,
  type ProjectSessionPreviewTab,
} from "./workbench-panel-preview";
import type { useWorkbenchPanelLifecycle } from "./use-workbench-panel-lifecycle";
import type { prepareWorkbenchSceneSurfaceClose } from "./workbench-scene-command-lifecycle";

export interface OpenPageFileTabInput {
  readonly pageId: string;
  readonly fileId: string;
  readonly logicalPath: string | null;
  readonly title: string;
  readonly placement?: WorkbenchSurfaceRelativePlacement;
  readonly openMode?: "preview" | "durable";
}
export type OpenPageFileTabHandler = (input: OpenPageFileTabInput) => Promise<boolean>;

type Lifecycle = Pick<
  ReturnType<typeof useWorkbenchPanelLifecycle>,
  "selectPanelTab" | "pinPreviewTab"
>;

export function findPageFileTab(
  session: Pick<WorkbenchSessionRenderProjection, "tabs">,
  input: Pick<OpenPageFileTabInput, "pageId" | "fileId">,
): WorkbenchTabProjection | null {
  return (
    session.tabs.find(
      (tab) =>
        tab.kind === "page_file" &&
        tab.config.pageId === input.pageId &&
        tab.config.fileId === input.fileId,
    ) ?? null
  );
}

/** Uses the same preview slot, save boundary, and durable commands as the other Session tabs. */
export async function openSessionPageFileTab(
  input: OpenPageFileTabInput,
  ports: {
    readonly readSession: () => WorkbenchSessionRenderProjection;
    readonly readPreviews: () => WorkbenchPanelController["previewTabsByPanel"];
    readonly controller: Pick<
      WorkbenchPanelController,
      "updatePreviewTabsByPanel" | "updateTabOrderByPanelGroup"
    > & { readonly durable: Pick<WorkbenchPanelController["durable"], "ensureLeafToRight"> };
    readonly lifecycle: Lifecycle;
    readonly panelFullWidth: boolean;
    readonly createTab: (input: WorkbenchTabCreateInput) => Promise<WorkbenchTabProjection | null>;
    readonly prepareClose: typeof prepareWorkbenchSceneSurfaceClose;
  },
): Promise<boolean> {
  const session = ports.readSession();
  const existing = findPageFileTab(session, input);
  if (existing) {
    await ports.lifecycle.selectPanelTab(existing.id);
    return true;
  }
  const previews = ports.readPreviews();
  const entries = listWorkbenchPanelLeaves(session.panel.layout).flatMap((leaf) => {
    const tab = getRenderablePanelPreviewTab(session, leaf.id, previews);
    return tab ? [{ leafId: leaf.id, tab }] : [];
  });
  const matching = entries.find(
    ({ tab }) =>
      tab.kind === "page_file" &&
      tab.config.pageId === input.pageId &&
      tab.config.fileId === input.fileId,
  );
  if (matching) {
    if (input.openMode !== "preview") {
      await ports.lifecycle.pinPreviewTab(matching.tab.id, matching.leafId);
      return findPageFileTab(ports.readSession(), input) !== null;
    }
    await ports.lifecycle.selectPanelTab(matching.tab.id);
    return true;
  }
  const source = entries.find(({ tab }) => tab.id === input.placement?.sourceSurfaceId);
  const target = resolveSessionPanelSurfaceTarget(session, input.placement, {
    panelFullWidth: ports.panelFullWidth,
    sourceSlot: source,
  });
  const leafId =
    target.kind === "existing"
      ? target.leafId
      : target.kind === "ensure-right"
        ? ports.controller.durable.ensureLeafToRight(session, {
            leafId: target.sourceLeafId,
          })
        : resolveSessionPanelActiveLeafId(session);
  const leaf = findWorkbenchPanelLeaf(session.panel.layout, leafId);
  const sourceIndex =
    input.placement?.kind === "same-group"
      ? leaf?.tabIds.indexOf(input.placement.sourceSurfaceId)
      : undefined;
  const targetIndex =
    sourceIndex !== undefined && sourceIndex >= 0
      ? sourceIndex + 1
      : source && input.placement?.kind === "same-group"
        ? (source.tab.previewTargetIndex ?? leaf?.tabIds.length ?? 0) + 1
        : undefined;
  // Replacing the source's preview slot must not remove the Page the File came from.
  if (source?.tab.kind === "page_stage" && source.leafId === leafId) {
    await ports.lifecycle.pinPreviewTab(source.tab.id, leafId);
    if (!ports.readSession().tabs.some((tab) => tab.id === source.tab.id)) return false;
  }
  const before = getRenderablePanelPreviewTab(ports.readSession(), leafId, ports.readPreviews());
  if (before) {
    const canClose = await ports.prepareClose(
      { kind: "session", sessionId: session.id },
      workbenchSurfaceFromPreviewTab(before),
    );
    if (!canClose) return false;
    const current = getRenderablePanelPreviewTab(ports.readSession(), leafId, ports.readPreviews());
    if (!sameWorkbenchPreviewInstance(before, current)) return false;
  }
  const config = {
    pageId: input.pageId,
    fileId: input.fileId,
    logicalPath: input.logicalPath,
    titleSnapshot: input.title,
  };
  const slotKey = makeWorkbenchSessionPanelSlotKey(session.id, leafId);
  if (input.openMode === "preview") {
    const tab: ProjectSessionPreviewTab = {
      ...makePreviewWorkbenchTabProjection(session, {
        kind: "page_file",
        title: input.title,
        config,
      }),
      previewTargetIndex: targetIndex,
    };
    ports.controller.updatePreviewTabsByPanel((current) => ({ ...current, [slotKey]: tab }));
    if (input.placement?.kind === "same-group") {
      const sourceId = input.placement.sourceSurfaceId;
      ports.controller.updateTabOrderByPanelGroup((current) => {
        const ids = [...(current[slotKey] ?? leaf?.tabIds ?? [])].filter(
          (id) => id !== before?.id && id !== tab.id,
        );
        if (!ids.includes(sourceId) && source) ids.push(sourceId);
        const index = ids.indexOf(sourceId);
        if (index < 0) return current;
        ids.splice(index + 1, 0, tab.id);
        return { ...current, [slotKey]: ids };
      });
    }
    await ports.lifecycle.selectPanelTab(tab.id);
    return true;
  }
  const created = await ports.createTab({
    sessionId: session.id,
    targetLeafId: leafId,
    targetIndex,
    openerTabId: input.placement?.sourceSurfaceId,
    kind: "page_file",
    title: input.title,
    config,
  });
  if (!created) return false;
  ports.controller.updatePreviewTabsByPanel((current) => {
    if (!sameWorkbenchPreviewInstance(current[slotKey], before)) return current;
    const next = { ...current };
    delete next[slotKey];
    return next;
  });
  await ports.lifecycle.selectPanelTab(created.id);
  return true;
}
