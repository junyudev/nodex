import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initializeRendererMarkdown } from "./bootstrap/renderer-markdown";
import { renderFailureRootOptions } from "./lib/render-failure-reporting";
import { bindRendererSpace } from "./lib/renderer-space";
import "./globals.css";

/**
 * Mounts the page Main draws a Mod's preview with. It has no preload and reads nothing of the
 * person's, so its Space is a stand-in. Its modules load after that, as they do in every window.
 */
export async function mountModPreviewRenderer(): Promise<void> {
  const rootElement = document.getElementById("root");
  if (!rootElement) throw new Error("Mod preview renderer root is missing");
  bindRendererSpace({
    spaceId: "mod-preview",
    kind: "personal",
    memberId: null,
    deviceId: null,
    name: "",
    availability: "ready",
  });
  const [{ ModPreviewPage }] = await Promise.all([
    import("./features/mods/ui/mod-preview-page"),
    // A view loads this when it first needs it. A picture would be taken before it arrived.
    import("./features/mods/ui/mod-ui-markdown"),
    initializeRendererMarkdown(),
  ]);
  createRoot(rootElement, renderFailureRootOptions).render(
    <StrictMode>
      <ModPreviewPage />
    </StrictMode>,
  );
}
