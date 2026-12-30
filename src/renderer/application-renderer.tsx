import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { WindowSessionBootstrap } from "./lib/types";
import type { AutomaticRestartNotice } from "../shared/app-startup";
import type { AppRuntimeCapabilities } from "../shared/runtime-capabilities";
import App from "./app";
import { AppProviders } from "./app-providers";
import { initializeApplicationAppearance } from "./bootstrap/application-appearance";
import {
  ApplicationReadinessRoot,
  createApplicationReadiness,
} from "./bootstrap/application-surface";
import { enableAssistantStreamingDebug } from "./lib/assistant-streaming-debug";
import { enableRendererFrameHealth } from "./lib/frame-health";
import { installEmbeddedPageInput } from "./lib/embedded-page-input";
import { installEmbeddedPageKeyboard } from "./lib/embedded-page-keyboard";
import { settleEmbeddedPageKeyboard } from "./lib/embedded-page-keyboard-adapter";
import { installGuestPointerBoundary } from "./lib/guest-pointer-boundary";
import { renderFailureRootOptions } from "./lib/render-failure-reporting";
import { enableRendererRuntimeWork } from "./lib/runtime-work";
import "./globals.css";

export async function mountApplicationRenderer({
  automaticRestart,
  runtimeCapabilities,
  windowSessionBootstrap,
}: {
  readonly automaticRestart: AutomaticRestartNotice | null;
  readonly runtimeCapabilities: AppRuntimeCapabilities;
  readonly windowSessionBootstrap: WindowSessionBootstrap;
}): Promise<void> {
  const rootElement = document.getElementById("root");
  if (!rootElement) throw new Error("Nodex renderer root is missing");

  initializeApplicationAppearance();
  installGuestPointerBoundary(window);
  installEmbeddedPageInput(window);
  installEmbeddedPageKeyboard(window, settleEmbeddedPageKeyboard);
  if (runtimeCapabilities.assistantStreamingDebug) enableAssistantStreamingDebug();
  if (runtimeCapabilities.enabledDevelopmentFeatures.includes("runtime-metrics")) {
    enableRendererRuntimeWork();
    enableRendererFrameHealth();
  }

  const Agentation =
    import.meta.env.DEV && runtimeCapabilities.enabledDevelopmentFeatures.includes("agentation")
      ? (await import("agentation")).Agentation
      : null;
  const root = createRoot(rootElement, renderFailureRootOptions);
  const readiness = createApplicationReadiness();
  // The renderer-ready report is a multi-window scheduling boundary, so the
  // first full application commit must precede this function's resolution.
  flushSync(() => {
    root.render(
      <StrictMode>
        <ApplicationReadinessRoot readiness={readiness}>
          <AppProviders runtimeCapabilities={runtimeCapabilities}>
            <App
              automaticRestart={automaticRestart}
              windowSessionBootstrap={windowSessionBootstrap}
            />
            {Agentation ? <Agentation /> : null}
          </AppProviders>
        </ApplicationReadinessRoot>
      </StrictMode>,
    );
  });
  await readiness.ready;
}
