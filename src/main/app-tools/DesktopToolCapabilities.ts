import * as Effect from "effect/Effect";
import { projectDesktopToolCapabilities } from "../../shared/nodex-app-tools/desktop-tool-capabilities";
import { BrowserUseRuntime } from "../host-runtime/BrowserUseRuntime";
import { ComputerUseRuntime } from "../host-runtime/ComputerUseRuntime";
import type { AppToolCaller } from "./AppToolCaller";

export const makeDesktopToolCapabilities = Effect.gen(function* () {
  const browser = yield* BrowserUseRuntime;
  const computerUse = yield* ComputerUseRuntime;
  return Effect.fn("DesktopToolCapabilities.read")(function* (
    evidence: NonNullable<AppToolCaller["desktopTools"]>,
  ) {
    if (evidence.kind !== "local") return projectDesktopToolCapabilities(evidence);
    const browserBackends = browser.availableBackends();
    const connectedBrowsers =
      evidence.attachment?.browserBackends.includes("chrome") && browserBackends.includes("chrome")
        ? yield* browser.readConnectedBrowsers
        : [];
    return projectDesktopToolCapabilities({
      ...evidence,
      browserBackends,
      connectedBrowsers,
      computerUseReady: computerUse.current()?.status === "available",
    });
  });
});
