import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  BrowserSidebarTabIdentity,
  BrowserUseCursorState,
} from "../../../shared/browser-sidebar";
import type { BrowserPageSize } from "../../../shared/browser/browser-page-viewport";
import { readWindowZoomFactor } from "@/lib/window-zoom-factor";
import {
  createBrowserAgentCursorController,
  type BrowserAgentCursorController,
} from "./browser-agent-cursor";
import { useBrowserPageOverlayHost } from "./browser-page-overlay";

interface BrowserUseCursorOverlayProps {
  cursor: BrowserUseCursorState | null;
  isVisible?: boolean;
  onArrived?: (moveSequence: number) => void;
  turnKey: string;
  viewportSize: BrowserPageSize;
}

/** Shows where in a page its Agent points. */
export function BrowserUseCursorPortal({
  cursor,
  identity,
  isVisible,
  onArrived,
  pageSize,
  zoomPercent,
}: {
  /** Its place is in the page's CSS pixels. */
  cursor: BrowserUseCursorState | null;
  identity: BrowserSidebarTabIdentity;
  isVisible: boolean;
  onArrived?: (moveSequence: number) => void;
  /** The size the page is held at and scaled down from, or null while it fills its place. */
  pageSize: BrowserPageSize | null;
  zoomPercent: number;
}) {
  const overlayHost = useBrowserPageOverlayHost(identity);
  const place = usePagePlace(overlayHost);
  if (!overlayHost || !place) return null;

  const { windowZoom, ...viewportSize } = place;
  const pageWidth = pageSize?.width ?? place.width * windowZoom;
  const scale = ((place.width / pageWidth) * zoomPercent) / 100;
  return createPortal(
    <BrowserUseCursorOverlay
      cursor={cursor && { ...cursor, x: cursor.x * scale, y: cursor.y * scale }}
      isVisible={isVisible}
      onArrived={onArrived}
      turnKey={`${identity.browserConversationId}:${isVisible ? "active" : "inactive"}`}
      viewportSize={viewportSize}
    />,
    overlayHost,
  );
}

/** Where a page shows, in CSS pixels of the app. */
interface PagePlace extends BrowserPageSize {
  readonly windowZoom: number;
}

function usePagePlace(overlayHost: HTMLElement | null): PagePlace | null {
  const [observed, setObserved] = useState<{
    host: HTMLElement;
    place: PagePlace | null;
  } | null>(null);
  const place = observed?.host === overlayHost ? observed.place : readPagePlace(overlayHost);

  useLayoutEffect(() => {
    if (!overlayHost) return undefined;
    const update = () => {
      const next = readPagePlace(overlayHost);
      setObserved((current) => {
        if (
          current?.host === overlayHost &&
          current.place?.height === next?.height &&
          current.place?.width === next?.width &&
          current.place?.windowZoom === next?.windowZoom
        ) {
          return current;
        }
        return { host: overlayHost, place: next };
      });
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(overlayHost);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [overlayHost]);

  return place;
}

function readPagePlace(overlayHost: HTMLElement | null): PagePlace | null {
  if (!overlayHost) return null;
  const rect = overlayHost.getBoundingClientRect();
  const parent = overlayHost.parentElement;
  const parentRect = parent?.getBoundingClientRect();
  const width = firstPositiveFinite(
    rect.width,
    parentRect?.width,
    readPixelSize(parent?.style.width),
  );
  const height = firstPositiveFinite(
    rect.height,
    parentRect?.height,
    readPixelSize(parent?.style.height),
  );
  if (width === null || height === null) return null;
  return { width, height, windowZoom: readWindowZoomFactor() };
}

function firstPositiveFinite(...values: Array<number | undefined>): number | null {
  return (
    values.find((value) => typeof value === "number" && Number.isFinite(value) && value > 1) ?? null
  );
}

function readPixelSize(value: string | undefined): number | undefined {
  if (!value?.endsWith("px")) return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function BrowserUseCursorOverlay({
  cursor,
  isVisible = true,
  onArrived,
  turnKey,
  viewportSize,
}: BrowserUseCursorOverlayProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<BrowserAgentCursorController | null>(null);
  const notifyArrived = useEffectEvent((moveSequence: number) => onArrived?.(moveSequence));

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const controller = createBrowserAgentCursorController(host, {
      onArrived: (moveSequence) => notifyArrived(moveSequence),
    });
    controllerRef.current = controller;
    return () => {
      controllerRef.current = null;
      controller.destroy();
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.setState({
      cursor,
      isVisible,
      turnKey,
      viewportSize,
    });
  }, [cursor, isVisible, turnKey, viewportSize]);

  return (
    <div
      ref={hostRef}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
      data-testid="browser-agent-cursor-overlay"
    />
  );
}
