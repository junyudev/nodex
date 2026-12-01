import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import type { ElectronApplication } from "playwright";
import { expect, test } from "vite-plus/test";
import { launchTestElectron } from "../../../scripts/testing/launch-electron";
import type { DiagnosticsSettings } from "../../shared/types";

// The script below is a string, so its settings are typed out here for the compiler to check.
const SETTINGS: DiagnosticsSettings = {
  enabled: true,
  active: true,
  blockedBy: null,
  dsn: "https://public@example.invalid/1",
  environment: "test",
  release: null,
  tracesSampleRate: 1,
  replayEnabled: false,
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 0,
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
};

// Exercise the actual Electron SDK and streamed envelope path without a remote transport.
test("keeps crash diagnostics and streamed spans private in Electron", async () => {
  mkdirSync(".generated", { recursive: true });
  const directory = mkdtempSync(path.resolve(".generated/sentry-integration-"));
  let application: ElectronApplication | null = null;
  try {
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
          import { app } from "electron";
          import * as Sentry from "@sentry/electron/main";
          import { electronMainSentryAdapter } from "./src/main/observability/sentry-electron-main-adapter";
          import { initializeMainSentry, captureMainException, captureAgentRuntimeStartFailure, runMainTraceSpan, shutdownMainSentry } from "./src/main/observability/sentry-main";
          app.setPath("userData", ${JSON.stringify(path.join(directory, "profile"))});
          const envelopes = [];
          process.env.NODEX_SENTRY_FORCE_TEST = "1";
          globalThis.diagnosticsProbe = (async () => {
            await initializeMainSentry({
              appVersion: "0.0.0", arch: process.arch, platform: process.platform, isPackaged: false,
              settings: ${JSON.stringify(SETTINGS)},
              subscribeToLogs: () => () => {},
              adapter: {
                ...electronMainSentryAdapter,
                init: (options) => Sentry.init({
                  ...options, defaultIntegrations: false, ipcMode: 0,
                  transport: () => ({
                    send: (envelope) => { envelopes.push(envelope); return Promise.resolve({}); },
                    flush: () => Promise.resolve(true),
                  }),
                }),
              },
            });
            captureMainException(new Error("Failed at /Users/alice/private"), {
              extra: { prompt: "private prompt", token: "private token" },
            });
            const trace = runMainTraceSpan({
              name: "Read /Users/alice/private", op: "file.read", root: true,
              attributes: { prompt: "private prompt", "url.full": "https://example.com/read?secret=value" },
            }, (trace) => trace);
            Sentry.addBreadcrumb({ category: "backend", message: "private /Volumes/team/agent" });
            Sentry.setContext("account", { value: "private environment value" });
            Sentry.getCurrentScope().addAttachment({
              filename: "private-profile.txt", data: "private attachment",
            });
            captureAgentRuntimeStartFailure({ failure: "exited-before-ready", exitCode: 9 });
            captureAgentRuntimeStartFailure({ failure: "exited-before-ready", exitCode: 9 });
            Sentry.logger.info("private log");
            await shutdownMainSentry();
            return { envelopes, trace };
          })();
        `,
      },
      bundle: true,
      packages: "external",
      platform: "node",
      format: "cjs",
      target: "node24",
      outfile: path.join(directory, "main.cjs"),
    });
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) => key !== "ELECTRON_RUN_AS_NODE" && value !== undefined,
      ),
    ) as Record<string, string>;
    application = await launchTestElectron({
      args: [path.join(directory, "main.cjs")],
      env,
    });
    const result = await application.evaluate(async () => {
      return (
        globalThis as unknown as {
          diagnosticsProbe: Promise<{ envelopes: unknown[]; trace: { traceparent: string } }>;
        }
      ).diagnosticsProbe;
    });
    expect(result.trace.traceparent).toMatch(/^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
    const serialized = JSON.stringify(result.envelopes);
    expect(serialized).toContain("[REDACTED]");
    expect(serialized).toContain("/Users/[user]/private");
    expect(serialized).not.toContain("private prompt");
    expect(serialized).not.toContain("private token");
    expect(serialized).not.toContain("alice");
    expect(serialized).not.toContain("secret=value");
    expect(serialized).not.toContain("private log");
    const itemTypes = (result.envelopes as [unknown, [{ type: string }, unknown][]][]).flatMap(
      ([, items]) => items.map(([header]) => header.type),
    );
    expect(itemTypes).toContain("event");
    expect(itemTypes).toContain("span");
    expect(itemTypes).not.toContain("log");
    const startupEnvelopes = (
      result.envelopes as [
        { trace?: unknown },
        [{ type: string }, { tags?: Record<string, string> }][],
      ][]
    ).filter(([, items]) =>
      items.some(
        ([header, event]) =>
          header.type === "event" && event.tags?.operation === "agent-runtime.start",
      ),
    );
    expect(startupEnvelopes).toHaveLength(2);
    for (const [headers, items] of startupEnvelopes) {
      expect(headers.trace).toBeUndefined();
      expect(items).toHaveLength(1);
      const event = items[0]?.[1];
      expect(event).toMatchObject({
        level: "error",
        message:
          "Agent execution process could not start: Agent execution process exited before readiness",
        tags: {
          operation: "agent-runtime.start",
          failure_class: "exited-before-ready",
          exit_code: "9",
          platform: process.platform,
        },
        fingerprint: ["agent-runtime.start", "exited-before-ready"],
      });
      expect(event).not.toHaveProperty("breadcrumbs");
      expect(event).not.toHaveProperty("contexts");
      expect(event).not.toHaveProperty("exception");
      expect(JSON.stringify(event)).not.toContain("private");
    }
    const spanEnvelope = (
      result.envelopes as [
        unknown,
        [{ type: string }, { items?: { attributes: Record<string, { value: unknown }> }[] }][],
      ][]
    )
      .flatMap(([, items]) => items)
      .find(([header]) => header.type === "span");
    // The SDK labels each span with the process that recorded it; Electron calls Main "browser".
    expect(spanEnvelope?.[1].items?.[0].attributes).toMatchObject({
      "electron.process": { value: "browser" },
      platform: { value: process.platform },
      arch: { value: process.arch },
      packaged: { value: "false" },
    });
  } finally {
    await application?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
