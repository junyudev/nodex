import type { Rectangle } from "electron";
import {
  DEFAULT_MINI_ANCHOR,
  MINI_DOCK_HEIGHT,
  miniDockSize,
  type MiniAnchor,
  type MiniContentLayout,
  type MiniPoint,
} from "../../shared/mini";
import type { MiniBaseSize } from "../../shared/mini-pet";
import type { SavedMiniPoint } from "../settings/application-settings-persistence";
import {
  REMOTE_HOSTED_PIP_MINI_HOST_ID,
  type RemoteHostedPipAnchor,
  type RemoteHostedPipAnchorAlignment,
  type RemoteHostedPipHostLayout,
} from "../../shared/remote-hosted-pip";

export const MINI_WINDOW_WIDTH = 600;
const baseMargin = 12;

function baseLimits(workArea: Rectangle, baseSize: MiniBaseSize) {
  const insetX = Math.min(baseMargin + baseSize.width / 2, workArea.width / 2);
  const insetY = Math.min(baseMargin + baseSize.height / 2, workArea.height / 2);
  return {
    left: workArea.x + insetX,
    right: workArea.x + workArea.width - insetX,
    top: workArea.y + insetY,
    bottom: workArea.y + workArea.height - insetY,
  };
}

export function clampMiniDock(
  workArea: Rectangle,
  dock: MiniPoint,
  baseSize: MiniBaseSize,
): MiniPoint {
  const { left, right, top, bottom } = baseLimits(workArea, baseSize);
  return {
    x: Math.min(right, Math.max(left, dock.x)),
    y: Math.min(bottom, Math.max(top, dock.y)),
  };
}

/** The base's work-area half controls stack growth, and its third controls preview docking. */
export function miniAnchorForDock(workArea: Rectangle, dock: MiniPoint): MiniAnchor {
  const fractionX = (dock.x - workArea.x) / workArea.width;
  return {
    horizontal: fractionX < 1 / 3 ? "left" : fractionX < 2 / 3 ? "center" : "right",
    vertical: dock.y < workArea.y + workArea.height / 2 ? "top" : "bottom",
  };
}

export function miniDockAtAnchor(
  workArea: Rectangle,
  baseSize: MiniBaseSize,
  anchor = DEFAULT_MINI_ANCHOR,
): MiniPoint {
  const edges = baseLimits(workArea, baseSize);
  return {
    x: anchor.horizontal === "center" ? workArea.x + workArea.width / 2 : edges[anchor.horizontal],
    y: edges[anchor.vertical],
  };
}

/** Option-drop uses the six regions of the work area to select a corner or edge. */
export function snapMiniDock(
  workArea: Rectangle,
  dock: MiniPoint,
  baseSize: MiniBaseSize,
): MiniPoint {
  return miniDockAtAnchor(workArea, baseSize, miniAnchorForDock(workArea, dock));
}

/** Restore the base at its saved edge distance, including after a change in size or display. */
export function restoreMiniDock(
  workArea: Rectangle,
  saved: SavedMiniPoint | undefined,
  baseSize: MiniBaseSize,
): MiniPoint {
  if (!saved) return miniDockAtAnchor(workArea, baseSize);
  const previousArea = saved.basis?.workArea ?? workArea;
  const previousBase =
    saved.basis?.base ?? (baseSize.height === MINI_DOCK_HEIGHT ? baseSize : miniDockSize(false));
  const anchor = miniAnchorForDock({ ...previousArea, x: 0, y: 0 }, saved);
  const dx = (baseSize.width - previousBase.width) / 2;
  const dy = (baseSize.height - previousBase.height) / 2;
  const areaDx = workArea.width - previousArea.width;
  const areaDy = workArea.height - previousArea.height;
  const xByAnchor = { left: dx, center: areaDx / 2, right: areaDx - dx };
  const y =
    anchor.vertical === "top"
      ? Math.min(saved.y + dy, workArea.height / 2)
      : Math.max(saved.y + areaDy - dy, workArea.height / 2);
  return clampMiniDock(
    workArea,
    { x: workArea.x + saved.x + xByAnchor[anchor.horizontal], y: workArea.y + y },
    baseSize,
  );
}

export function miniWindowBounds(
  display: { readonly bounds: Rectangle; readonly workArea: Rectangle },
  dock: MiniPoint,
): Rectangle {
  const { bounds, workArea } = display;
  const width = Math.min(MINI_WINDOW_WIDTH, bounds.width);
  return {
    x: Math.min(
      bounds.x + bounds.width - width,
      Math.max(bounds.x, Math.round(dock.x - width / 2)),
    ),
    y: workArea.y,
    width,
    height: workArea.height,
  };
}

/** Use the origin of the viewport or work area to translate a screen point into its coordinates. */
export function miniRelativeDock(dock: MiniPoint, origin: MiniPoint): MiniPoint {
  return { x: dock.x - origin.x, y: dock.y - origin.y };
}

const previewGap = 8;
const previewSpring = { damping: 18.85, initialVelocity: 0, mass: 1, stiffness: 180 };

/** Place the native stack beside the drawn content, level with the base or composer. */
export function miniPreviewHostLayout(
  { content, base }: MiniContentLayout,
  anchor: MiniAnchor,
  previousAlignment: RemoteHostedPipAnchorAlignment | undefined,
  reducedMotion: boolean,
): RemoteHostedPipHostLayout & { anchors: [RemoteHostedPipAnchor] } {
  const stackOnLeft = anchor.horizontal === "right";
  const alignment = `${anchor.vertical}-${stackOnLeft ? "right" : "left"}` as const;
  return {
    anchorRect: content,
    anchors: [
      {
        alignment,
        point: {
          x: stackOnLeft ? content.x - previewGap : content.x + content.width + previewGap,
          y: anchor.vertical === "bottom" ? base.y + base.height : base.y,
        },
      },
    ],
    animated: previousAlignment !== undefined && previousAlignment !== alignment && !reducedMotion,
    animationSpring: previewSpring,
    hostId: REMOTE_HOSTED_PIP_MINI_HOST_ID,
    interactionPassthroughRect: content,
    isCodexHomeAvailable: false,
    presentationScope: "all",
  };
}
