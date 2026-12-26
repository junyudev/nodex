import type { captureReactException } from "@sentry/react";
import type { RootOptions } from "react-dom/client";
import {
  describeRenderFailure,
  type RendererRenderFailure,
} from "../../shared/diagnostics/render-failure";
import { LruCache } from "./lru-cache";
import { invokeRendererControl } from "./renderer-command";

type RenderFailureCapture = typeof captureReactException;

/** A view that keeps failing while its content changes is one failure, not one per change. */
const REPEAT_WINDOW_MS = 60_000;
const lastReportedAtMs = new LruCache<string, number>(64);

let capture: RenderFailureCapture | null = null;

/** Crash reporting loads its SDK only when it is on, and then installs its capture here. */
export function installRenderFailureCapture(next: RenderFailureCapture | null): void {
  capture = next;
}

function isRepeat({ name, message, components }: RendererRenderFailure): boolean {
  const key = JSON.stringify([name, message, components[0]]);
  const now = performance.now();
  const previous = lastReportedAtMs.get(key);
  if (previous !== undefined && now - previous < REPEAT_WINDOW_MS) return true;
  lastReportedAtMs.set(key, now);
  return false;
}

/** React calls this while it commits the failure, so recording one must never throw. */
function report(
  error: unknown,
  info: { readonly componentStack?: string | null },
  contained: boolean,
): void {
  const failure = describeRenderFailure(error, info.componentStack, contained);
  if (isRepeat(failure)) return;
  void Promise.resolve()
    .then(() => invokeRendererControl("diagnostics:render-failure", failure))
    .catch(() => undefined);
  try {
    capture?.(
      error,
      { componentStack: info.componentStack ?? undefined },
      { mechanism: { handled: contained, type: "auto.function.react.error_handler" } },
    );
  } catch {
    // The SDK attaches the component stack to the error, which a frozen one refuses.
  }
}

/**
 * Every window's React root records the failures it renders past, so no boundary can swallow one.
 * React calls these instead of its own logging, which they therefore repeat.
 */
export const renderFailureRootOptions = {
  onCaughtError: (error, info) => {
    console.error(error, info.componentStack);
    report(error, info, true);
  },
  onUncaughtError: (error, info) => {
    report(error, info, false);
    reportError(error);
  },
} satisfies RootOptions;
