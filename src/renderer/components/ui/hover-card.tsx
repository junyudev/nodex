import {
  autoUpdate,
  flip,
  FloatingDelayGroup,
  FloatingFocusManager,
  FloatingPortal,
  offset,
  safePolygon,
  shift,
  size,
  useDelayGroup,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useMergeRefs,
  useRole,
  type Delay,
  type OpenChangeReason,
  type Placement,
} from "@floating-ui/react";
import {
  useLayoutEffect,
  cloneElement,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type HTMLProps,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { useResolvedReducedMotion } from "@/lib/use-reduced-motion";
import { NodexFloatingLayerHost } from "./floating-layer";
import {
  NODEX_FLOATING_SURFACE_AVAILABLE_HEIGHT,
  NODEX_FLOATING_SURFACE_AVAILABLE_WIDTH,
  NODEX_FLOATING_SURFACE_DISMISS_EVENT,
  NodexFloatingSurface,
  NodexFloatingSurfaceBody,
  useNodexFloatingSurfaceGlobalDismissal,
} from "./floating-surface";

export const NODEX_HOVER_CARD_DELAY: Delay = {
  open: 700,
  close: 100,
};
export const NODEX_HOVER_CARD_HANDOFF_TIMEOUT_MS = 300;
export const NODEX_HOVER_CARD_SAFE_POLYGON_BUFFER = 8;

const HOVER_CARD_GLIDE_MS = 200;
/** The card settles in its place; a click this soon was meant for the one that stood here before. */
const HOVER_CARD_ARRIVAL_MS = 250;
/** How much farther a pointer may stray from a card it has not reached yet. */
const HOVER_CARD_TAKEOVER_STRAY_PX = 24;

/**
 * One card taking another's place, so a person can go on in the next card from the click that
 * finished with the last: where that card stood, and the pointer that clicked in it.
 */
export interface NodexHoverCardTakeover {
  readonly left: number;
  readonly top: number;
  readonly pointer: PointerPlace;
}

interface PointerPlace {
  readonly x: number;
  readonly y: number;
}

/** A pointer the open card waits for, and where the card glides in from when it takes over. */
type AwaitedPointer = Pick<NodexHoverCardTakeover, "pointer"> & Partial<NodexHoverCardTakeover>;

/**
 * The takeover a click inside a card starts, or null for a key press: the pointer may be anywhere
 * then, and nothing would close the next card.
 */
export function hoverCardTakeoverFrom(event: ReactMouseEvent): NodexHoverCardTakeover | null {
  const card = event.currentTarget.closest('[data-slot="hover-card-content"]');
  if (card === null || event.detail === 0) return null;
  const { left, top } = card.getBoundingClientRect();
  return { left, top, pointer: { x: event.clientX, y: event.clientY } };
}

function distanceToRect(point: PointerPlace, rect: DOMRect): number {
  return Math.hypot(
    Math.max(rect.left - point.x, 0, point.x - rect.right),
    Math.max(rect.top - point.y, 0, point.y - rect.bottom),
  );
}

export interface NodexHoverCardProviderProps {
  children: ReactNode;
  delay?: Delay;
  timeoutMs?: number;
}

export function NodexHoverCardProvider({
  children,
  delay = NODEX_HOVER_CARD_DELAY,
  timeoutMs = NODEX_HOVER_CARD_HANDOFF_TIMEOUT_MS,
}: NodexHoverCardProviderProps) {
  useNodexFloatingSurfaceGlobalDismissal();

  return (
    <FloatingDelayGroup delay={delay} timeoutMs={timeoutMs}>
      {children}
    </FloatingDelayGroup>
  );
}

type HoverCardReferenceProps = HTMLProps<HTMLElement> & {
  ref?: Ref<HTMLElement>;
};

type HoverCardReferenceCloneProps = HoverCardReferenceProps & {
  "data-hover-card-state": "open" | "closed";
};

export interface NodexHoverCardProps {
  children: ReactElement;
  hoverCardContent: ReactNode;
  ariaLabel: string;
  disabled?: boolean;
  dismissOnReferencePress?: boolean;
  open?: boolean;
  /**
   * Set while the card is open in another card's place: it glides here from there and stays for
   * the pointer to reach it, wherever that pointer was left.
   */
  takeover?: NodexHoverCardTakeover | null;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  delay?: Delay;
  placement?: Placement;
  sideOffset?: number;
  collisionPadding?: number;
  contentClassName?: string;
  contentBodyClassName?: string;
  contentStyle?: CSSProperties;
}

/**
 * Shows more about its reference while the pointer rests on either of them. Anything opened from
 * the card holds it open: the pointer may leave, and Escape belongs to what is on top. A press
 * outside still closes them together.
 */
export function NodexHoverCard({
  children,
  hoverCardContent,
  ariaLabel,
  disabled = false,
  dismissOnReferencePress = false,
  open,
  takeover = null,
  defaultOpen = false,
  onOpenChange,
  delay: localDelay,
  placement = "right-start",
  sideOffset = 2,
  collisionPadding = 8,
  contentClassName,
  contentBodyClassName,
  contentStyle,
}: NodexHoverCardProps) {
  const controlled = open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const referenceElementRef = useRef<HTMLElement>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  useLayoutEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);
  if (disabled && uncontrolledOpen) setUncontrolledOpen(false);
  const requestedOpen = controlled ? open : uncontrolledOpen;
  const requestedOpenRef = useRef(requestedOpen);
  useLayoutEffect(() => {
    if (disabled && requestedOpenRef.current) onOpenChangeRef.current?.(false);
    requestedOpenRef.current = !disabled && requestedOpen;
  }, [disabled, requestedOpen]);
  const resolvedOpen = !disabled && requestedOpen;
  const [held, setHeld] = useState(false);
  const heldRef = useRef(false);
  const handleHeldChange = (nextHeld: boolean) => {
    heldRef.current = nextHeld;
    setHeld(nextHeld);
  };
  const cardRef = useRef<HTMLDivElement>(null);

  const handleOpenChange = useCallback(
    (nextOpen: boolean, event?: Event, reason?: OpenChangeReason): void => {
      if (disabled && nextOpen) return;
      if (requestedOpenRef.current === nextOpen) return;
      if (!nextOpen && heldRef.current) {
        if (reason === "focus-out") return;
        const insideCard = event?.target instanceof Node && cardRef.current?.contains(event.target);
        if (reason === "escape-key" && !insideCard) return;
      }
      requestedOpenRef.current = nextOpen;

      if (!controlled) {
        setUncontrolledOpen(nextOpen);
      }
      onOpenChangeRef.current?.(nextOpen);

      if (nextOpen || reason !== "escape-key") return;

      queueMicrotask(() => {
        const reference = referenceElementRef.current;
        if (!reference) return;
        if (!reference.isConnected) return;

        const activeElement = reference.ownerDocument.activeElement;
        if (
          activeElement !== reference.ownerDocument.body &&
          activeElement?.isConnected !== false
        ) {
          return;
        }

        reference.focus({ preventScroll: true });
      });
    },
    [controlled, disabled],
  );

  useEffect(
    () => () => {
      if (!requestedOpenRef.current) return;
      requestedOpenRef.current = false;
      onOpenChangeRef.current?.(false);
    },
    [],
  );

  const {
    context,
    floatingStyles,
    isPositioned,
    placement: resolvedPlacement,
    refs: { setReference, setFloating },
  } = useFloating<HTMLElement>({
    open: resolvedOpen,
    onOpenChange: handleOpenChange,
    placement,
    middleware: [
      offset(sideOffset),
      flip({ padding: collisionPadding }),
      shift({ padding: collisionPadding }),
      size({
        padding: collisionPadding,
        apply({ availableHeight, availableWidth, elements }) {
          elements.floating.style.setProperty(
            NODEX_FLOATING_SURFACE_AVAILABLE_WIDTH,
            `${Math.max(0, availableWidth)}px`,
          );
          elements.floating.style.setProperty(
            NODEX_FLOATING_SURFACE_AVAILABLE_HEIGHT,
            `${Math.max(0, availableHeight)}px`,
          );
        },
      }),
    ],
    whileElementsMounted: autoUpdate,
  });
  const { delay: groupDelay } = useDelayGroup(context);
  const interactionsEnabled = !disabled && !held;
  // What held the card can close with the pointer elsewhere; the card then waits for it as well.
  const [released, setReleased] = useState<AwaitedPointer | null>(null);
  const [reached, setReached] = useState<AwaitedPointer | null>(null);
  if (!resolvedOpen && released) setReleased(null);
  const newest: AwaitedPointer | null = released ?? takeover;
  const awaited = resolvedOpen && !held && newest !== reached ? newest : null;
  const hover = useHover(context, {
    delay: localDelay ?? groupDelay,
    // The card moves away from a pointer that stands still; that is not the pointer leaving it.
    enabled: interactionsEnabled && awaited === null,
    // Activation cancels pending hover; require a fresh entry before showing it again.
    move: !dismissOnReferencePress,
    handleClose: safePolygon({
      buffer: NODEX_HOVER_CARD_SAFE_POLYGON_BUFFER,
    }),
  });
  const focus = useFocus(context, { enabled: interactionsEnabled });
  const dismiss = useDismiss(context, {
    enabled: !disabled,
    referencePress: dismissOnReferencePress,
  });
  const role = useRole(context, {
    enabled: !disabled,
    role: "dialog",
  });
  const contextMenuDismiss = interactionsEnabled
    ? {
        reference: {
          onContextMenu(event: ReactMouseEvent<HTMLElement>) {
            handleOpenChange(false, event.nativeEvent);
          },
        },
      }
    : undefined;
  const { getFloatingProps, getReferenceProps } = useInteractions([
    hover,
    focus,
    dismiss,
    role,
    contextMenuDismiss,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const handleGlobalDismiss = () => {
      if (!resolvedOpen) return;
      handleOpenChange(false);
    };

    window.addEventListener(NODEX_FLOATING_SURFACE_DISMISS_EVENT, handleGlobalDismiss);
    return () => {
      window.removeEventListener(NODEX_FLOATING_SURFACE_DISMISS_EVENT, handleGlobalDismiss);
    };
  }, [handleOpenChange, resolvedOpen]);

  const reducedMotion = useResolvedReducedMotion();
  const glideFrom = useEffectEvent((card: HTMLElement, { left, top }: AwaitedPointer) => {
    if (left === undefined || top === undefined) return;
    referenceElementRef.current?.scrollIntoView?.({ block: "nearest" });
    if (reducedMotion) return;
    const place = card.getBoundingClientRect();
    // `translate` stands apart from the transform that places the card, so both may change.
    card.animate?.(
      [{ translate: `${left - place.left}px ${top - place.top}px` }, { translate: "0px 0px" }],
      { duration: HOVER_CARD_GLIDE_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  });
  useEffect(() => {
    if (!held) return undefined;
    let pointer: PointerPlace | null = null;
    const trackPointer = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
    };
    document.addEventListener("pointermove", trackPointer);
    return () => {
      document.removeEventListener("pointermove", trackPointer);
      if (pointer && requestedOpenRef.current) setReleased({ pointer });
    };
  }, [held]);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (awaited === null || !isPositioned || card === null) return undefined;
    glideFrom(card, awaited);
    // Only a card that moved here can take a click meant for what stood here before.
    let arriving = awaited.left !== undefined;
    let { pointer } = awaited;
    let nearest = Number.POSITIVE_INFINITY;
    const distanceFrom = (point: PointerPlace) =>
      Math.min(
        ...[card, referenceElementRef.current].flatMap((element) =>
          element ? [distanceToRect(point, element.getBoundingClientRect())] : [],
        ),
      );
    // Until the pointer reaches the card or its reference, only straying farther closes the card.
    const followPointer = () => {
      const distance = distanceFrom(pointer);
      if (distance === 0) setReached(awaited);
      else if (distance > nearest + HOVER_CARD_TAKEOVER_STRAY_PX) handleOpenChange(false);
      else nearest = Math.min(nearest, distance);
    };
    const arrival = window.setTimeout(
      () => {
        arriving = false;
        nearest = distanceFrom(awaited.pointer);
        followPointer();
      },
      arriving ? HOVER_CARD_ARRIVAL_MS : 0,
    );
    const onPointerMove = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
      if (!arriving) followPointer();
    };
    const onClick = (event: MouseEvent) => {
      if (!arriving) return;
      event.preventDefault();
      event.stopPropagation();
    };
    card.addEventListener("click", onClick, true);
    document.addEventListener("pointermove", onPointerMove);
    return () => {
      window.clearTimeout(arrival);
      card.removeEventListener("click", onClick, true);
      document.removeEventListener("pointermove", onPointerMove);
    };
  }, [awaited, handleOpenChange, isPositioned]);

  const referenceChild = children as ReactElement<HoverCardReferenceProps>;
  const { ref: childRef, ...childProps } = referenceChild.props;
  const mergedCardRef = useMergeRefs([setFloating, cardRef]);
  const mergedReferenceRef = useMergeRefs([setReference, referenceElementRef, childRef]);
  const referenceProps = getReferenceProps(childProps) as HoverCardReferenceProps;
  const referenceCloneProps = {
    ...referenceProps,
    "data-hover-card-state": resolvedOpen ? "open" : "closed",
    ref: mergedReferenceRef,
  } as HoverCardReferenceCloneProps;
  const reference = cloneElement(referenceChild, referenceCloneProps);

  return (
    <>
      {reference}
      {resolvedOpen ? (
        <FloatingPortal preserveTabOrder>
          <FloatingFocusManager
            context={context}
            initialFocus={-1}
            modal={false}
            returnFocus={false}
          >
            <NodexFloatingSurface
              ref={mergedCardRef}
              data-side={resolvedPlacement.split("-")[0]}
              data-slot="hover-card-content"
              data-state="open"
              {...getFloatingProps({
                "aria-label": ariaLabel,
                className: contentClassName,
                style: {
                  ...floatingStyles,
                  ...contentStyle,
                },
              })}
            >
              <NodexFloatingSurfaceBody className={contentBodyClassName}>
                <NodexFloatingLayerHost onHeldChange={handleHeldChange}>
                  {hoverCardContent}
                </NodexFloatingLayerHost>
              </NodexFloatingSurfaceBody>
            </NodexFloatingSurface>
          </FloatingFocusManager>
        </FloatingPortal>
      ) : null}
    </>
  );
}
