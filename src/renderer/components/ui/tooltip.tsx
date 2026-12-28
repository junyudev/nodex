import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import {
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  APP_SHELL_TOOLTIP_LAYER_CLASS,
  APP_SHELL_TOOLTIP_LAYER_INDEX,
} from "@/lib/app-shell-layers";
import { darkAppearanceScope } from "@/lib/appearance-scope";
import { cn } from "@/lib/utils";
import {
  dismissNodexFloatingSurfaces,
  makeNodexFloatingSurfaceBoundaryStyle,
  NODEX_FLOATING_SURFACE_DISMISS_EVENT,
  nodexFloatingSurfaceBoundaryStyle,
  nodexFloatingSurfaceClassName,
  NodexFloatingSurfaceBody,
  useNodexFloatingSurfaceGlobalDismissal,
} from "./floating-surface";
import { NodexFloatingLayerProvider, useNodexFloatingLayerIndex } from "./floating-layer";
import { ShortcutKeycaps } from "./shortcut-keycaps";

export function dismissNodexTooltips() {
  dismissNodexFloatingSurfaces();
}

export type NodexTooltipProviderProps = TooltipPrimitive.Provider.Props;

const NodexTooltipProviderPresence = createContext(false);

export function NodexTooltipProvider({ children, delay = 0, ...props }: NodexTooltipProviderProps) {
  useNodexFloatingSurfaceGlobalDismissal();

  return (
    <NodexTooltipProviderPresence value>
      <TooltipPrimitive.Provider delay={delay} {...props}>
        {children}
      </TooltipPrimitive.Provider>
    </NodexTooltipProviderPresence>
  );
}

export interface NodexTooltipProps
  extends
    Omit<TooltipPrimitive.Popup.Props, "children" | "className" | "style">,
    Pick<
      TooltipPrimitive.Positioner.Props,
      | "align"
      | "alignOffset"
      | "side"
      | "sideOffset"
      | "collisionBoundary"
      | "collisionPadding"
      | "collisionAvoidance"
      | "positionMethod"
      | "sticky"
    > {
  /** The trigger; omitted when `anchor` places the tooltip against an element it does not own. */
  children?: ReactNode;
  /** Shows the tooltip against this element instead of a trigger child; open state is controlled. */
  anchor?: Element | null;
  tooltipContent: ReactNode;
  shortcutLabel?: string;
  disabled?: boolean;
  triggerRef?: RefObject<HTMLElement | null>;
  delay?: number;
  closeDelay?: number;
  delayOpen?: boolean;
  hoverable?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  surface?: "default" | "rich";
  tooltipClassName?: string;
  tooltipBodyClassName?: string;
  style?: CSSProperties;
}

export function NodexTooltip({
  children,
  anchor,
  tooltipContent,
  shortcutLabel,
  disabled = false,
  triggerRef,
  delay,
  closeDelay,
  delayOpen,
  hoverable = false,
  open,
  defaultOpen,
  onOpenChange,
  surface = "default",
  tooltipClassName,
  tooltipBodyClassName,
  align,
  alignOffset,
  side = "bottom",
  sideOffset = 2,
  collisionBoundary,
  collisionPadding = 8,
  collisionAvoidance,
  positionMethod,
  sticky,
  style,
  id: tooltipIdProp,
  ...props
}: NodexTooltipProps) {
  const hasSharedProvider = useContext(NodexTooltipProviderPresence);
  const isControlled = open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen ?? false);
  const layerIndex = useNodexFloatingLayerIndex(style?.zIndex, APP_SHELL_TOOLTIP_LAYER_INDEX);
  const generatedTooltipId = useId();
  const tooltipId = tooltipIdProp ?? generatedTooltipId;

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const handleDismiss = () => {
      const isOpen = isControlled ? open : uncontrolledOpen;

      if (!isControlled) setUncontrolledOpen(false);
      if (isOpen) onOpenChange?.(false);
    };

    window.addEventListener(NODEX_FLOATING_SURFACE_DISMISS_EVENT, handleDismiss);
    return () => window.removeEventListener(NODEX_FLOATING_SURFACE_DISMISS_EVENT, handleDismiss);
  }, [isControlled, onOpenChange, open, uncontrolledOpen]);

  const tooltipDisabled = disabled || tooltipContent == null;
  if (anchor === undefined && !isValidElement(children)) {
    throw new Error("NodexTooltip requires one concrete interactive child");
  }

  const resolvedOpen = isControlled ? open : uncontrolledOpen;
  const resolvedDelay = delayOpen ? 250 : delay;
  const richSurface = surface === "rich";
  const shortcut = shortcutLabel ? (
    <ShortcutKeycaps keys={[shortcutLabel]} density="compact" tone="current" />
  ) : null;
  const boundaryAliases = makeNodexFloatingSurfaceBoundaryStyle(
    "var(--available-width)",
    "var(--available-height)",
    "var(--anchor-width)",
    "var(--anchor-height)",
  );

  const tooltip = (
    <TooltipPrimitive.Root
      open={resolvedOpen}
      disabled={tooltipDisabled}
      onOpenChange={(nextOpen) => {
        if (!isControlled) setUncontrolledOpen(nextOpen);
        onOpenChange?.(nextOpen);
      }}
      disableHoverablePopup={!hoverable}
    >
      {isValidElement(children) && anchor === undefined ? (
        <TooltipPrimitive.Trigger
          ref={triggerRef as ComponentPropsWithRef<typeof TooltipPrimitive.Trigger>["ref"]}
          render={children}
          delay={resolvedDelay}
          closeDelay={closeDelay}
          aria-describedby={!tooltipDisabled && resolvedOpen ? tooltipId : undefined}
        />
      ) : null}
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner
          data-slot="tooltip-positioner"
          anchor={anchor ?? undefined}
          align={align}
          alignOffset={alignOffset}
          side={side}
          sideOffset={sideOffset}
          collisionBoundary={collisionBoundary}
          collisionPadding={collisionPadding}
          collisionAvoidance={collisionAvoidance}
          positionMethod={positionMethod}
          sticky={sticky}
          className={APP_SHELL_TOOLTIP_LAYER_CLASS}
          style={{ ...boundaryAliases, zIndex: layerIndex }}
        >
          <TooltipPrimitive.Popup
            data-slot="tooltip-content"
            className={cn(
              richSurface
                ? nodexFloatingSurfaceClassName
                : "no-drag w-fit select-none rounded-2xl border border-(--color-border-tooltip) bg-(--color-background-tooltip) px-3 py-[5px] font-sans text-sm leading-[18px] text-(--color-text-tooltip) shadow-[0_8px_18px_rgba(15,23,42,0.2)] whitespace-normal break-words",
              !richSurface && APP_SHELL_TOOLTIP_LAYER_CLASS,
              tooltipClassName,
            )}
            style={{
              ...boundaryAliases,
              ...(richSurface
                ? nodexFloatingSurfaceBoundaryStyle
                : {
                    maxWidth:
                      "min(20rem, var(--nodex-floating-surface-available-width), calc(100vw - 16px))",
                    maxHeight:
                      "min(var(--nodex-floating-surface-available-height), calc(100vh - 16px))",
                  }),
              zIndex: layerIndex,
              ...style,
            }}
            id={tooltipId}
            role="tooltip"
            {...props}
          >
            <NodexFloatingLayerProvider holdsHost={false} zIndex={layerIndex}>
              {richSurface ? (
                <NodexFloatingSurfaceBody className={tooltipBodyClassName} shortcut={shortcut}>
                  {tooltipContent}
                </NodexFloatingSurfaceBody>
              ) : (
                // The tooltip fill is dark in both appearances, so its content reads in the dark one.
                <div {...darkAppearanceScope("flex items-center gap-2")}>
                  <div className={cn("min-w-0", tooltipBodyClassName)}>{tooltipContent}</div>
                  {shortcut ? <span>{shortcut}</span> : null}
                </div>
              )}
            </NodexFloatingLayerProvider>
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );

  if (hasSharedProvider) return tooltip;
  return <TooltipPrimitive.Provider delay={0}>{tooltip}</TooltipPrimitive.Provider>;
}

/**
 * A tooltip for a label that may be cut short: it opens only while the trigger's
 * `data-tooltip-overflow-target` descendant, or the trigger itself, is truncated.
 */
export function NodexOverflowTooltip({
  content,
  side,
  children,
}: {
  readonly content: ReactNode;
  readonly side?: NodexTooltipProps["side"];
  readonly children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  return (
    <NodexTooltip
      tooltipContent={content}
      side={side}
      triggerRef={triggerRef}
      open={open}
      delayOpen
      onOpenChange={(next) => {
        const target =
          triggerRef.current?.querySelector<HTMLElement>("[data-tooltip-overflow-target]") ??
          triggerRef.current;
        setOpen(next && target !== null && target.scrollWidth > target.clientWidth);
      }}
    >
      {children}
    </NodexTooltip>
  );
}
