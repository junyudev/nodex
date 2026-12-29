import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  BROWSER_DEVICE_LABEL_MESSAGES,
  BROWSER_DEVICE_PRESETS,
  BROWSER_PAGE_MAX_DIMENSION,
  BROWSER_PAGE_MIN_HEIGHT,
  BROWSER_PAGE_MIN_WIDTH,
  clampBrowserPageSize,
  RESPONSIVE_PRESET_ID,
  type BrowserDeviceToolbar,
  type BrowserPageSize,
} from "../../../shared/browser/browser-page-viewport";
import { CheckmarkIcon, CloseIcon } from "@/components/shared/icons";
import { Maximize2, RotateCcw } from "@/components/shared/icons/generic-icons";
import {
  NodexDropdownButtonTrigger,
  NodexDropdownItem,
  NodexDropdownMenu,
} from "@/components/ui/dropdown";
import { NodexTooltip } from "@/components/ui/tooltip";
import type { BrowserSidebarTabIdentity } from "../../../shared/browser-sidebar";
import { browserPagePlaceMarks } from "@/lib/browser-page-place";
import { useIntl } from "@/lib/i18n";
import { usePointerDrag } from "@/lib/pointer-drag";
import { cn } from "@/lib/utils";
import { readWindowZoomFactor } from "@/lib/window-zoom-factor";

/** The room for a page in its panel, counted in the page's own pixels. */
interface PageRoom extends BrowserPageSize {
  /** How many of them one CSS pixel of the panel is. */
  readonly zoom: number;
}

function readPageRoom(element: HTMLElement): PageRoom {
  const windowZoom = readWindowZoomFactor();
  const { width, height } = element.getBoundingClientRect();
  return {
    width: width * windowZoom,
    height: height * windowZoom,
    zoom: windowZoom * (element.currentCSSZoom || 1),
  };
}

type ResizePage = (change: Partial<BrowserPageSize>) => void;

/**
 * The place a tab's page shows in. A page fills it, or keeps the size it is held at: then all of
 * it shows in a frame in the middle, scaled down when there is less room than that.
 */
export function BrowserPageStage({
  identity,
  deviceToolbar,
  sizedByAgent,
  webviewHostRef,
  onDeviceToolbarChange,
  children,
}: {
  identity: BrowserSidebarTabIdentity;
  deviceToolbar: BrowserDeviceToolbar;
  sizedByAgent: boolean;
  webviewHostRef: RefObject<HTMLDivElement | null>;
  onDeviceToolbarChange: (deviceToolbar: BrowserDeviceToolbar) => void;
  children: ReactNode;
}) {
  const roomRef = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<PageRoom>({ width: 0, height: 0, zoom: 1 });
  useLayoutEffect(() => {
    const element = roomRef.current;
    if (!element) return undefined;
    const update = () => setRoom(readPageRoom(element));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const heldSize = deviceToolbar.visible ? deviceToolbar.size : null;
  const pageSize = heldSize ?? { width: Math.round(room.width), height: Math.round(room.height) };
  const resizePage: ResizePage = (change) =>
    onDeviceToolbarChange({
      visible: true,
      presetId: RESPONSIVE_PRESET_ID,
      size: clampBrowserPageSize({ ...pageSize, ...change }),
    });
  const shownScale = heldSize
    ? Math.min(1, room.width / heldSize.width, room.height / heldSize.height)
    : 1;
  const frameScale = shownScale / room.zoom;

  return (
    <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden bg-token-main-surface-primary">
      {deviceToolbar.visible ? (
        <BrowserDeviceToolbarControls
          deviceToolbar={deviceToolbar}
          pageSize={pageSize}
          sizedByAgent={sizedByAgent}
          shownScale={shownScale}
          onChange={onDeviceToolbarChange}
          onResize={resizePage}
        />
      ) : null}
      <div className={cn("min-h-0 flex-1", heldSize && "bg-token-bg-secondary/40 p-6")}>
        <div ref={roomRef} className="flex size-full items-center justify-center">
          <div
            className={cn(
              "relative",
              heldSize
                ? "shrink-0 bg-token-main-surface-primary shadow-sm ring-[0.5px] ring-token-border"
                : "size-full",
            )}
            style={
              heldSize
                ? { width: heldSize.width * frameScale, height: heldSize.height * frameScale }
                : undefined
            }
          >
            <div
              ref={webviewHostRef}
              className="absolute inset-0 overflow-hidden"
              {...browserPagePlaceMarks(identity)}
            />
            {children}
            {heldSize && deviceToolbar.presetId === RESPONSIVE_PRESET_ID ? (
              <BrowserPageResizeHandles size={heldSize} onResize={resizePage} />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** What a page's size is, and the ways to change it. Any change makes the size its person's own. */
function BrowserDeviceToolbarControls({
  deviceToolbar,
  pageSize,
  sizedByAgent,
  shownScale,
  onChange,
  onResize,
}: {
  deviceToolbar: BrowserDeviceToolbar;
  pageSize: BrowserPageSize;
  sizedByAgent: boolean;
  shownScale: number;
  onChange: (deviceToolbar: BrowserDeviceToolbar) => void;
  onResize: ResizePage;
}) {
  const intl = useIntl();
  const { presetId, size } = deviceToolbar;
  const presetLabel = (id: string, label = id) => {
    const message = BROWSER_DEVICE_LABEL_MESSAGES[id];
    return message ? intl.formatMessage(message) : label;
  };
  const selected = BROWSER_DEVICE_PRESETS.find((preset) => preset.id === presetId);
  const selectedMark = <CheckmarkIcon className="icon-xs" />;

  return (
    <div className="flex h-[34px] shrink-0 items-center gap-1.5 border-b border-token-border bg-token-bg-secondary px-2.5 text-sm text-token-foreground">
      <NodexDropdownMenu
        align="start"
        contentWidth="menuWide"
        triggerButton={
          <NodexDropdownButtonTrigger
            size="xs"
            chrome="transparent"
            className="w-[138px] rounded-lg"
          >
            <span className="truncate">
              {sizedByAgent
                ? intl.formatMessage({
                    id: "browser.browserPageStage.sizedByAgent",
                    defaultMessage: "Set by Agent",
                    description: "The page has a size that an Agent asked for, not a device's",
                  })
                : presetLabel(selected?.id ?? RESPONSIVE_PRESET_ID, selected?.label)}
            </span>
          </NodexDropdownButtonTrigger>
        }
      >
        <NodexDropdownItem
          rightSlot={selected || sizedByAgent ? null : selectedMark}
          onSelect={() => onChange({ visible: true, presetId: RESPONSIVE_PRESET_ID, size })}
        >
          {presetLabel(RESPONSIVE_PRESET_ID)}
        </NodexDropdownItem>
        {BROWSER_DEVICE_PRESETS.map((preset) => (
          <NodexDropdownItem
            key={preset.id}
            rightSlot={preset === selected ? selectedMark : null}
            onSelect={() =>
              onChange({
                visible: true,
                presetId: preset.id,
                size: { width: preset.width, height: preset.height },
              })
            }
          >
            {presetLabel(preset.id, preset.label)}
          </NodexDropdownItem>
        ))}
      </NodexDropdownMenu>
      <PageDimensionField
        label={intl.formatMessage({
          id: "browser.browserPageStage.width",
          defaultMessage: "Page width",
        })}
        value={pageSize.width}
        automatic={size === null}
        onCommit={(width) => onResize({ width })}
      />
      <span className="text-token-description-foreground">×</span>
      <PageDimensionField
        label={intl.formatMessage({
          id: "browser.browserPageStage.height",
          defaultMessage: "Page height",
        })}
        value={pageSize.height}
        automatic={size === null}
        onCommit={(height) => onResize({ height })}
      />
      <DeviceToolbarButton
        label={intl.formatMessage({
          id: "browser.browserPageStage.rotate",
          defaultMessage: "Rotate",
        })}
        onClick={() =>
          onChange({
            visible: true,
            presetId,
            size: clampBrowserPageSize({ width: pageSize.height, height: pageSize.width }),
          })
        }
      >
        <RotateCcw className="icon-xs" />
      </DeviceToolbarButton>
      <DeviceToolbarButton
        label={intl.formatMessage({
          id: "browser.browserPageStage.fillPanel",
          defaultMessage: "Fill the panel",
          description: "Gives a page the size of the panel it shows in",
        })}
        pressed={size === null}
        onClick={() => onChange({ visible: true, presetId: RESPONSIVE_PRESET_ID, size: null })}
      >
        <Maximize2 className="icon-xs" />
      </DeviceToolbarButton>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {Math.round(shownScale * 100) < 100 ? (
          <NodexTooltip
            tooltipContent={intl.formatMessage({
              id: "browser.browserPageStage.shownSmaller",
              defaultMessage: "Shown smaller to fit the panel",
              description: "Explains a percentage: how large a page is drawn, not its own zoom",
            })}
          >
            <span className="text-xs text-token-description-foreground tabular-nums">
              {intl.formatNumber(shownScale, { style: "percent" })}
            </span>
          </NodexTooltip>
        ) : null}
        <DeviceToolbarButton
          label={intl.formatMessage({
            id: "browser.browserPageStage.closeToolbar",
            defaultMessage: "Close device toolbar",
          })}
          onClick={() => onChange({ ...deviceToolbar, visible: false })}
        >
          <CloseIcon className="icon-xs" />
        </DeviceToolbarButton>
      </div>
    </div>
  );
}

function DeviceToolbarButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <NodexTooltip tooltipContent={label}>
      <button
        type="button"
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg hover:bg-token-list-hover-background aria-pressed:bg-token-list-hover-background"
        aria-label={label}
        aria-pressed={pressed}
        onClick={onClick}
      >
        {children}
      </button>
    </NodexTooltip>
  );
}

/** A width or height that takes effect once it is typed out, so no half of a number resizes the page. */
function PageDimensionField({
  label,
  value,
  automatic,
  onCommit,
}: {
  label: string;
  value: number;
  /** The page has this value because of the room there is, not because someone set it. */
  automatic: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const typed = Number.parseInt(draft ?? "", 10);
    setDraft(null);
    if (Number.isFinite(typed) && (automatic || typed !== value)) onCommit(typed);
  };
  return (
    <input
      aria-label={label}
      inputMode="numeric"
      className="h-6 w-[72px] min-w-11 rounded-lg border border-transparent bg-token-foreground/5 px-1 text-center text-xs font-semibold text-token-foreground tabular-nums outline-none hover:bg-token-list-hover-background focus:border-token-focus-border focus:bg-token-bg-primary"
      value={draft ?? (automatic ? "" : value)}
      placeholder={String(value)}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") setDraft(null);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}

const PAGE_EDGES = [
  { edge: "left", dimension: "width", outward: -1 },
  { edge: "right", dimension: "width", outward: 1 },
  { edge: "bottom", dimension: "height", outward: 1 },
] as const;
type PageEdge = (typeof PAGE_EDGES)[number];

const PAGE_EDGE_CLASSES: Record<PageEdge["edge"], string> = {
  left: "inset-y-0 -left-3 w-3 cursor-ew-resize",
  right: "inset-y-0 -right-3 w-3 cursor-ew-resize",
  bottom: "inset-x-0 -bottom-3 h-3 cursor-ns-resize",
};
const PAGE_RESIZE_KEYS: Partial<Record<string, number>> = {
  ArrowRight: 10,
  ArrowDown: 10,
  ArrowLeft: -10,
  ArrowUp: -10,
};

/** Grips beside the page's edges. They stay off the page, whose own controls reach its edges. */
function BrowserPageResizeHandles({
  size,
  onResize,
}: {
  size: BrowserPageSize;
  onResize: ResizePage;
}) {
  const intl = useIntl();
  const startPointerDrag = usePointerDrag();
  const labels: Record<PageEdge["dimension"], string> = {
    width: intl.formatMessage({
      id: "browser.browserPageStage.resizeWidth",
      defaultMessage: "Resize page width",
    }),
    height: intl.formatMessage({
      id: "browser.browserPageStage.resizeHeight",
      defaultMessage: "Resize page height",
    }),
  };

  const startResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    { dimension, outward }: PageEdge,
  ) => {
    const frame = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!frame || frame.width <= 0) return;
    const read = (pointer: { clientX: number; clientY: number }) =>
      dimension === "width" ? pointer.clientX : pointer.clientY;
    // The page stays in the middle, so it grows on both sides to keep its edge at the pointer.
    const pagePixels = (2 * outward * size.width) / frame.width;
    const start = read(event);
    let current = start;
    let frameRequest: number | null = null;
    const commit = () => {
      frameRequest = null;
      onResize({ [dimension]: size[dimension] + (current - start) * pagePixels });
    };
    startPointerDrag(event, {
      onMove: (move) => {
        current = read(move);
        if (frameRequest === null) frameRequest = window.requestAnimationFrame(commit);
      },
      onEnd: (end) => {
        if (frameRequest === null) return;
        window.cancelAnimationFrame(frameRequest);
        if (end !== "dispose") commit();
      },
    });
  };

  return PAGE_EDGES.map((pageEdge) => {
    const { edge, dimension } = pageEdge;
    // The page's width has two edges to drag, which is one control for the keyboard.
    const separator =
      edge === "left"
        ? { "aria-hidden": true }
        : {
            role: "separator",
            tabIndex: 0,
            "aria-orientation":
              dimension === "width" ? ("vertical" as const) : ("horizontal" as const),
            "aria-label": labels[dimension],
            "aria-valuemin":
              dimension === "width" ? BROWSER_PAGE_MIN_WIDTH : BROWSER_PAGE_MIN_HEIGHT,
            "aria-valuemax": BROWSER_PAGE_MAX_DIMENSION,
            "aria-valuenow": size[dimension],
          };
    return (
      <div
        key={edge}
        {...separator}
        className={cn(
          "group/edge absolute flex touch-none items-center justify-center outline-none select-none",
          PAGE_EDGE_CLASSES[edge],
        )}
        onPointerDown={(event) => startResize(event, pageEdge)}
        onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
          const step = PAGE_RESIZE_KEYS[event.key];
          if (step === undefined) return;
          event.preventDefault();
          onResize({ [dimension]: size[dimension] + step });
        }}
      >
        <div
          className={cn(
            "rounded-full bg-token-foreground/15 transition-colors group-hover/edge:bg-token-foreground/40 group-focus-visible/edge:bg-token-foreground/60 group-active/edge:bg-token-foreground/40",
            dimension === "width" ? "h-8 w-1" : "h-1 w-8",
          )}
        />
      </div>
    );
  });
}
