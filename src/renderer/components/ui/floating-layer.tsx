import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { APP_SHELL_FLOATING_UI_LAYER_INDEX } from "@/lib/app-shell-layers";

const NodexFloatingLayerContext = createContext<number | null>(null);
const NodexFloatingLayerHostContext = createContext<(() => () => void) | null>(null);

function parseLayerIndex(value: CSSProperties["zIndex"]): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) return null;

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Records the current floating owner's layer in the React tree. React context
 * crosses portals, allowing a body-portalled descendant to stack above its
 * logical owner without changing the portal container or leaking layer values
 * into every feature call site.
 *
 * It renders inside each open popup, so it also holds the surface that popup grew from. A layer
 * that only describes its trigger, or one that stays mounted while closed, passes `holdsHost={false}`.
 */
export function NodexFloatingLayerProvider({
  children,
  holdsHost = true,
  zIndex,
}: {
  children: ReactNode;
  holdsHost?: boolean;
  zIndex: number;
}) {
  useNodexFloatingLayerHold(holdsHost);
  return <NodexFloatingLayerContext value={zIndex}>{children}</NodexFloatingLayerContext>;
}

/**
 * A surface that would leave once the pointer does, and must stay while something opened from it is
 * open. Every shared popup rendered beneath it holds it, however deep and wherever it is portalled,
 * so features never report their own menus.
 */
export function NodexFloatingLayerHost({
  children,
  onHeldChange,
}: {
  children: ReactNode;
  onHeldChange: (held: boolean) => void;
}) {
  const onHeldChangeRef = useRef(onHeldChange);
  useLayoutEffect(() => {
    onHeldChangeRef.current = onHeldChange;
  }, [onHeldChange]);
  const holdsRef = useRef(0);
  const hold = useCallback(() => {
    holdsRef.current += 1;
    if (holdsRef.current === 1) onHeldChangeRef.current(true);
    return () => {
      holdsRef.current -= 1;
      if (holdsRef.current === 0) onHeldChangeRef.current(false);
    };
  }, []);
  return <NodexFloatingLayerHostContext value={hold}>{children}</NodexFloatingLayerHostContext>;
}

/** Holds the surrounding host for what no shared popup shows, such as a native menu. */
export function useNodexFloatingLayerHold(held: boolean): void {
  const hold = useContext(NodexFloatingLayerHostContext);
  useEffect(() => (held ? hold?.() : undefined), [held, hold]);
}

/** Resolves the layer for a shared floating surface and its descendants. */
export function useNodexFloatingLayerIndex(
  explicitZIndex?: CSSProperties["zIndex"],
  minimumLayerIndex = APP_SHELL_FLOATING_UI_LAYER_INDEX,
): number {
  const ownerZIndex = useContext(NodexFloatingLayerContext);
  const explicitLayerIndex = parseLayerIndex(explicitZIndex);
  if (explicitLayerIndex !== null) return explicitLayerIndex;

  if (ownerZIndex === null) return minimumLayerIndex;
  return Math.max(minimumLayerIndex, ownerZIndex + 1);
}
