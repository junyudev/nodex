import { startInactiveSpan, withActiveSpan, type RendererSpan } from "./renderer-tracing";
import type { CodexRequestTraceContext } from "../../shared/codex-request-lifecycle";

export function codexPerformanceNow(): number {
  if (typeof performance !== "undefined") return performance.timeOrigin + performance.now();
  return Date.now();
}

let deferredInputStartMs: number | null = null;

/**
 * Where a measurement begins: at the person's click or key press when it starts while that
 * input is being handled, or while work that input deferred runs, so the wait before the page
 * could respond counts; otherwise now.
 */
export function codexInputStartMs(): number {
  if (deferredInputStartMs !== null) return deferredInputStartMs;
  const input = typeof window === "undefined" ? undefined : window.event;
  if (input?.isTrusted && typeof performance !== "undefined")
    return performance.timeOrigin + input.timeStamp;
  return codexPerformanceNow();
}

/** Runs work a person's input deferred, so measurements it starts begin at that input. */
export function runFromInput<T>(inputStartMs: number, work: () => T): T {
  const previous = deferredInputStartMs;
  deferredInputStartMs = inputStartMs;
  try {
    return work();
  } finally {
    deferredInputStartMs = previous;
  }
}

export interface CodexPerformanceSpan {
  readonly trace: CodexRequestTraceContext | null;
  abort(reason: string): void;
  end(): void;
  fail(reason: string): void;
  isRecording(): boolean;
  mark(
    name: string,
    options?: {
      readonly atMs?: number;
      readonly traceAttributes?: Readonly<Record<string, string>>;
    },
  ): void;
  measure(
    name: string,
    options?: {
      readonly startedAtMs?: number;
      readonly attributes?: Readonly<Record<string, string>>;
    },
  ): { end(): void };
  recordAnalyticsSuccess(): boolean;
}

export type CodexPerformanceAnalytics = (result: {
  readonly outcome: "success" | "failure" | "aborted";
  readonly reason: string | null;
  readonly durationMs: number;
}) => void;

export interface CodexPerformanceSpanStartOptions {
  readonly onTerminal: () => void;
  readonly startedAtMs: number;
  readonly traceAttributes: Readonly<Record<string, string>>;
}

function spanTraceContext(span: RendererSpan): CodexRequestTraceContext | null {
  if (!span.isRecording()) return null;
  const context = span.spanContext();
  const traceFlags = (context.traceFlags & 1).toString(16).padStart(2, "0");
  const tracestate = context.traceState?.serialize();
  return {
    traceparent: `00-${context.traceId}-${context.spanId}-${traceFlags}`,
    ...(tracestate ? { tracestate } : {}),
  };
}

/**
 * Performance marks are zero-duration child spans. The Sentry Adapter preserves their W3C
 * parent/child relationship while keeping request trace context transport-neutral.
 */
export function startCodexPerformanceSpan(
  name: string,
  reportAnalytics: CodexPerformanceAnalytics,
  options: CodexPerformanceSpanStartOptions,
): CodexPerformanceSpan {
  const root = startInactiveSpan({
    name,
    startTime: new Date(options.startedAtMs),
    attributes: options.traceAttributes,
  });
  let terminal = false;
  let analyticsRecorded = false;
  const marks: Record<string, number> = {};

  const mark = (
    name: string,
    input?: {
      readonly atMs?: number;
      readonly traceAttributes?: Readonly<Record<string, string>>;
    },
  ) => {
    if (terminal || marks[name] !== undefined) return;
    const atMs = input?.atMs ?? codexPerformanceNow();
    marks[name] = Math.round(Math.max(0, atMs - options.startedAtMs) * 10) / 10;
    withActiveSpan(root, () => {
      const child = startInactiveSpan({
        name,
        startTime: new Date(atMs),
        attributes: input?.traceAttributes,
      });
      child.end(new Date(atMs));
    });
  };

  const emitAnalytics = (outcome: "success" | "failure" | "aborted", reason: string | null) => {
    if (analyticsRecorded) return;
    analyticsRecorded = true;
    reportAnalytics({
      outcome,
      reason,
      durationMs: Math.round(codexPerformanceNow() - options.startedAtMs),
    });
  };

  const finish = (outcome: "success" | "failure" | "aborted", reason: string | null) => {
    if (terminal) return;
    terminal = true;
    root.setAttribute("codex.outcome", outcome);
    if (reason !== null) root.setAttribute("codex.reason", reason);
    if (outcome === "failure") {
      root.setAttribute("error.category", reason === "timeout" ? "timeout" : "operation");
      root.setAttribute("error.type", "operation_failed");
      root.setStatus({ code: 2 });
    }
    emitAnalytics(outcome, reason);
    root.end();
    options.onTerminal();
  };

  return {
    get trace() {
      return spanTraceContext(root);
    },
    abort: (reason) => finish("aborted", reason),
    end: () => finish("success", null),
    fail: (reason) => finish("failure", reason),
    isRecording: () => !terminal && root.isRecording(),
    mark,
    measure: (name, input) => {
      if (terminal) return { end: () => {} };
      const child = withActiveSpan(root, () =>
        startInactiveSpan({
          name,
          startTime: input?.startedAtMs === undefined ? undefined : new Date(input.startedAtMs),
          attributes: input?.attributes,
        }),
      );
      let ended = false;
      return {
        end: () => {
          if (ended) return;
          ended = true;
          child.end();
        },
      };
    },
    recordAnalyticsSuccess: () => {
      if (terminal) return false;
      emitAnalytics("success", null);
      return root.isRecording();
    },
  };
}
