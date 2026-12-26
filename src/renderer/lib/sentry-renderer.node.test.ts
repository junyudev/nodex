import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { DiagnosticsSettings } from "./types";
import { renderFailureRootOptions } from "./render-failure-reporting";
import { initializeRendererSentry, resetRendererSentryForTests } from "./sentry-renderer";
import { startInactiveSpan, withActiveSpan, type RendererTracing } from "./renderer-tracing";

function buildSettings(
  enabled: boolean,
  overrides: Partial<DiagnosticsSettings> = {},
): DiagnosticsSettings {
  return {
    enabled,
    active: enabled,
    blockedBy: null,
    dsn: enabled ? "https://example.com/1" : "",
    environment: "test",
    release: null,
    tracesSampleRate: 0,
    replayEnabled: false,
    replaysSessionSampleRate: 0.1,
    replaysOnErrorSampleRate: 1,
    envOverrides: {
      enabled: false,
      dsn: false,
      environment: false,
      release: false,
      tracesSampleRate: false,
      replayEnabled: false,
      replaysSessionSampleRate: false,
      replaysOnErrorSampleRate: false,
    },
    ...overrides,
  };
}

describe("renderer Sentry diagnostics", () => {
  afterEach(() => {
    delete process.env.NODEX_SENTRY_FORCE_TEST;
    resetRendererSentryForTests();
  });

  test("does not initialize diagnostics in tests without explicit initialization", async () => {
    let initCount = 0;
    const initialized = await initializeRendererSentry({
      settings: buildSettings(true),
      adapter: {
        init: () => {
          initCount += 1;
        },
        replayIntegration: () => ({}),
      },
    });

    expect(initialized).toBe(false);
    expect(initCount).toBe(0);
  });

  test("traces with the SDK only once diagnostics initialize it", async () => {
    process.env.NODEX_SENTRY_FORCE_TEST = "1";
    const recorded = { isRecording: () => true } as ReturnType<
      RendererTracing["startInactiveSpan"]
    >;
    const tracing = {
      startInactiveSpan: () => recorded,
      withActiveSpan: (_span: unknown, callback: () => unknown) => callback(),
      continueTrace: (_options: unknown, callback: () => unknown) => callback(),
    } as unknown as RendererTracing;
    const idle = startInactiveSpan({ name: "before diagnostics" });
    expect(idle.isRecording()).toBe(false);
    expect(withActiveSpan(idle, () => "ran")).toBe("ran");

    await initializeRendererSentry({
      settings: buildSettings(true),
      adapter: { init: () => {}, replayIntegration: () => ({}), tracing },
    });

    expect(startInactiveSpan({ name: "after diagnostics" })).toBe(recorded);
  });

  test("reports a view that cannot render only once diagnostics initialize it", async () => {
    process.env.NODEX_SENTRY_FORCE_TEST = "1";
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reported: unknown[] = [];
    const fail = (message: string) => {
      const error = new Error(message);
      renderFailureRootOptions.onCaughtError(error, { componentStack: "\n    at Message" });
      return error;
    };
    fail("before diagnostics");

    await initializeRendererSentry({
      settings: buildSettings(true),
      adapter: {
        init: () => {},
        replayIntegration: () => ({}),
        captureRenderFailure: (error) => {
          reported.push(error);
          return "";
        },
      },
    });

    expect(reported).toEqual([]);
    const error = fail("after diagnostics");
    expect(reported).toEqual([error]);
    consoleError.mockRestore();
  });

  test("does not initialize when diagnostics are disabled", async () => {
    process.env.NODEX_SENTRY_FORCE_TEST = "1";
    let initCount = 0;
    const initialized = await initializeRendererSentry({
      settings: buildSettings(false),
      adapter: {
        init: () => {
          initCount += 1;
        },
        replayIntegration: () => ({}),
      },
    });

    expect(initialized).toBe(false);
    expect(initCount).toBe(0);
  });

  test("does not initialize diagnostics or replay without a DSN", async () => {
    process.env.NODEX_SENTRY_FORCE_TEST = "1";
    const initialized = await initializeRendererSentry({
      settings: buildSettings(true, { dsn: "  ", replayEnabled: true }),
    });
    expect(initialized).toBe(false);
  });

  test("does not require the renderer to expose a Node process global", async () => {
    const mutableGlobal = globalThis as unknown as {
      process: typeof process | undefined;
    };
    const originalProcess = mutableGlobal.process;

    try {
      mutableGlobal.process = undefined;

      const initialized = await initializeRendererSentry({
        settings: buildSettings(false),
        adapter: {
          init: () => {},
          replayIntegration: () => ({}),
        },
      });

      expect(initialized).toBe(false);
    } finally {
      mutableGlobal.process = originalProcess;
    }
  });

  test("tolerates partial renderer process shims", async () => {
    const mutableGlobal = globalThis as unknown as {
      process: unknown;
    };
    const originalProcess = mutableGlobal.process;
    let initCount = 0;

    try {
      mutableGlobal.process = {
        env: { NODEX_SENTRY_FORCE_TEST: "1" },
        argv: "test",
      };

      const initialized = await initializeRendererSentry({
        settings: buildSettings(true),
        adapter: {
          init: () => {
            initCount += 1;
          },
          replayIntegration: () => ({}),
        },
      });

      expect(initialized).toBe(true);
      expect(initCount).toBe(1);
    } finally {
      mutableGlobal.process = originalProcess;
    }
  });

  test("initializes with privacy defaults when diagnostics are enabled", async () => {
    process.env.NODEX_SENTRY_FORCE_TEST = "1";
    const initOptions: Record<string, unknown>[] = [];
    const initialized = await initializeRendererSentry({
      settings: buildSettings(true),
      adapter: {
        init: (options) => {
          initOptions.push(options);
        },
        replayIntegration: () => ({}),
      },
    });

    expect(initialized).toBe(true);
    expect(initOptions[0]?.dataCollection).toMatchObject({ userInfo: false, httpBodies: [] });
    expect(initOptions[0]?.attachScreenshot).toBe(false);
    expect(initOptions[0]?.integrations).toMatchObject([{ name: "NodexEnvelopePrivacy" }]);
  });

  test("adds strict Session Replay integration when replay is enabled", async () => {
    process.env.NODEX_SENTRY_FORCE_TEST = "1";
    const replayToken = { name: "Replay" };
    const initOptions: Record<string, unknown>[] = [];
    const replayOptions: Record<string, unknown>[] = [];
    const initialized = await initializeRendererSentry({
      settings: buildSettings(true, {
        replayEnabled: true,
        replaysSessionSampleRate: 0.1,
        replaysOnErrorSampleRate: 1,
      }),
      adapter: {
        init: (options) => {
          initOptions.push(options);
        },
        replayIntegration: (options) => {
          replayOptions.push(options);
          return replayToken;
        },
      },
    });

    const integrations = initOptions[0]?.integrations as unknown[] | undefined;
    expect(initialized).toBe(true);
    expect(replayOptions[0]?.maskAllText).toBe(true);
    expect(replayOptions[0]?.maskAllInputs).toBe(true);
    expect(replayOptions[0]?.blockAllMedia).toBe(true);
    expect(integrations?.length).toBe(2);
    expect(integrations?.[0]).toMatchObject({ name: "NodexEnvelopePrivacy" });
    expect(integrations?.[1]).toBe(replayToken);
    expect(initOptions[0]?.replaysSessionSampleRate).toBe(0.1);
    expect(initOptions[0]?.replaysOnErrorSampleRate).toBe(1);
  });
});
