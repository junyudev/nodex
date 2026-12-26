import {
  Suspense,
  createContext,
  lazy,
  useContext,
  useLayoutEffect,
  type ComponentType,
  type ReactNode,
} from "react";
import { NodexButton } from "../components/ui/button";
import {
  RenderBoundary,
  RenderRetryLabel,
  type RenderFailure,
} from "../components/ui/render-boundary";
import { FormattedMessage } from "../lib/i18n";
import { startupShellMessages } from "./startup-messages";
import { NODEX_LOGO_GEOMETRY, NODEX_LOGO_VIEW_BOX } from "../../shared/nodex-logo";

interface ApplicationReadiness {
  readonly ready: Promise<void>;
  readonly mount: () => () => void;
  readonly content: () => () => void;
  readonly pending: () => () => void;
  readonly fail: (error: unknown) => void;
}

/** One mount's committed Workbench and visible Suspense fallbacks determine readiness. */
export function createApplicationReadiness(): ApplicationReadiness {
  const counts = { mount: 0, content: 0, pending: 0 };
  let settled = false;
  let scheduled = false;
  let resolveReady = (): void => undefined;
  let rejectReady = (_error: unknown): void => undefined;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // A render can fail before the caller gets past flushSync to await this promise.
  void ready.catch(() => undefined);

  const fail = (error: unknown): void => {
    if (settled) return;
    settled = true;
    rejectReady(error);
  };
  const scheduleCheck = (): void => {
    if (settled || scheduled) return;
    scheduled = true;
    // Read the final commit, after nested fallbacks and StrictMode effect replay.
    queueMicrotask(() => {
      scheduled = false;
      if (settled) return;
      if (counts.mount === 0) {
        fail(new Error("Nodex renderer unmounted before opening"));
        return;
      }
      if (counts.content === 0 || counts.pending > 0) return;
      settled = true;
      resolveReady();
    });
  };
  const retain = (kind: keyof typeof counts): (() => void) => {
    if (settled) return () => undefined;
    counts[kind] += 1;
    scheduleCheck();
    return () => {
      counts[kind] -= 1;
      scheduleCheck();
    };
  };
  return {
    ready,
    mount: () => retain("mount"),
    content: () => retain("content"),
    pending: () => retain("pending"),
    fail,
  };
}

const ApplicationReadinessContext = createContext<ApplicationReadiness | null>(null);

/**
 * What a surface shows when it cannot render. Trying again comes first; restarting Nodex is the
 * way out when that fails too, or when nothing smaller can be tried again.
 */
export function SurfaceFailure({ failure }: { readonly failure?: RenderFailure }) {
  return (
    <div
      role="alert"
      className="flex h-full min-h-40 flex-col items-center justify-center gap-3 text-sm text-(--foreground-secondary)"
    >
      <svg
        aria-hidden="true"
        className="size-12 text-(--foreground)"
        viewBox={NODEX_LOGO_VIEW_BOX}
        fill="none"
        dangerouslySetInnerHTML={{ __html: NODEX_LOGO_GEOMETRY }}
      />
      <p>
        <FormattedMessage
          id="startup.surface.openFailed"
          defaultMessage="Nodex could not open this view."
        />
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {failure ? (
          <NodexButton variant="secondary" size="sm" onClick={failure.retry}>
            <RenderRetryLabel />
          </NodexButton>
        ) : null}
        {!failure || failure.repeated ? (
          <NodexButton
            variant={failure ? "ghostSecondary" : "secondary"}
            size="sm"
            onClick={() => {
              void window.api?.restartApplication?.().catch(() => undefined);
            }}
          >
            <FormattedMessage {...startupShellMessages.restart} />
          </NodexButton>
        ) : null}
      </div>
    </div>
  );
}

export function ApplicationReadinessRoot({
  readiness,
  children,
}: {
  readonly readiness: ApplicationReadiness;
  readonly children: ReactNode;
}) {
  useLayoutEffect(() => readiness.mount(), [readiness]);
  return (
    <ApplicationReadinessContext value={readiness}>
      {/* The whole window opens from the state it started with, so only a restart reopens it. */}
      <RenderBoundary
        resetKey={null}
        onError={readiness.fail}
        renderFailure={() => <SurfaceFailure />}
      >
        {children}
      </RenderBoundary>
    </ApplicationReadinessContext>
  );
}

/** Mark a committed route once its initial scene selection has settled. */
export function useApplicationReady(ready: boolean): void {
  const readiness = useContext(ApplicationReadinessContext);
  useLayoutEffect(() => {
    if (!ready) return;
    return readiness?.content();
  }, [readiness, ready]);
}

/** Ordinary data loading joins the same gate as a committed Suspense fallback. */
export function useApplicationPending(pending: boolean): void {
  const readiness = useContext(ApplicationReadinessContext);
  useLayoutEffect(() => {
    if (!pending) return;
    return readiness?.pending();
  }, [pending, readiness]);
}

export function ApplicationPending({
  children,
  active = true,
}: {
  readonly children: ReactNode;
  readonly active?: boolean;
}) {
  useApplicationPending(active);
  return children;
}

/**
 * Identifies what a surface shows, such as its chat or Page, or null when it is mounted anew for
 * whatever it shows. A surface that failed on one thing opens normally for the next.
 */
type SurfaceResetKey = string | number | null;

/** Observe initial visible content without changing the lifetime of retained lazy surfaces. */
export function ApplicationSurface({
  children,
  fallback = null,
  active = true,
  resetKey,
}: {
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
  /** Controls startup participation; the child tree remains mounted while inactive. */
  readonly active?: boolean;
  readonly resetKey: SurfaceResetKey;
}) {
  const readiness = useContext(ApplicationReadinessContext);
  return (
    <RenderBoundary
      resetKey={resetKey}
      onError={active ? readiness?.fail : undefined}
      renderFailure={(failure) => <SurfaceFailure failure={failure} />}
    >
      <Suspense fallback={<ApplicationPending active={active}>{fallback}</ApplicationPending>}>
        {children}
      </Suspense>
    </RenderBoundary>
  );
}

/**
 * A surface the ordinary Workbench loads only when it shows one, so its module stays out of the
 * Workbench's startup closure. While it loads, its fallback holds the place, and the startup
 * gate waits for it like any other pending surface.
 */
export function lazySurface<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  {
    resetKey,
    fallback,
  }: {
    readonly resetKey: (props: Props) => SurfaceResetKey;
    readonly fallback?: (props: Props) => ReactNode;
  },
): ComponentType<Props> {
  const View = lazy(async () => ({ default: await load() }));
  function LazySurface(props: Props) {
    return (
      <ApplicationSurface resetKey={resetKey(props)} fallback={fallback?.(props)}>
        <View {...props} />
      </ApplicationSurface>
    );
  }
  return LazySurface;
}
