import { randomUUID } from "node:crypto";
import { app, screen } from "electron";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { MainConfig } from "../../app/MainConfig";
import {
  buildCodexAttestationSignals,
  CodexAttestation,
  makeCodexAttestation,
  type CodexDeviceCheckResult,
} from "../../codex-application/CodexAttestation";
import { loadNativeBridge } from "./native-bridge";

interface NativeDeviceCheckBridge {
  readonly generateToken: () => Promise<CodexDeviceCheckResult>;
}

const NODEX_BUNDLE_IDENTIFIER = "app.jyu.nodex";
const appSessionId = randomUUID();
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export const live: Layer.Layer<CodexAttestation, never, MainConfig> = Layer.effect(
  CodexAttestation,
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const generateDeviceCheckToken = config.capabilities.deviceCheck
      ? () => loadNativeBridge<NativeDeviceCheckBridge>("devicecheck", config).generateToken()
      : undefined;
    return makeCodexAttestation({
      platform: config.platform as NodeJS.Platform,
      architecture: config.arch,
      bundleIdentifier: NODEX_BUNDLE_IDENTIFIER,
      getSignals: () => {
        const display = screen.getPrimaryDisplay();
        return buildCodexAttestationSignals({
          appSessionId,
          displayHeight: display.size.height,
          displayWidth: display.size.width,
          locale: app.getLocale(),
          preferredLanguages: app.getPreferredSystemLanguages(),
          screenScale: display.scaleFactor,
          timezone,
        });
      },
      ...(generateDeviceCheckToken ? { generateDeviceCheckToken } : {}),
    });
  }),
);
