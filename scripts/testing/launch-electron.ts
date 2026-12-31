import path from "node:path";
import { _electron, type ElectronApplication } from "playwright";
import { isolatedElectronArguments } from "../isolated-run/electron-arguments";
import { electronApplicationEnvironment } from "../isolated-run/electron-environment";
import { nativePreload } from "./electron-native-preload";

export type ElectronTestWindowPresentation = "background" | "foreground";
type LaunchOptions = NonNullable<Parameters<typeof _electron.launch>[0]> & {
  readonly windows?: ElectronTestWindowPresentation;
};

/** All disposable Electron tests leave the computer they run on alone. */
export function launchTestElectron({
  windows = "background",
  ...options
}: LaunchOptions = {}): Promise<ElectronApplication> {
  const foreground = process.env.NODEX_E2E_WINDOWS === "foreground" || windows === "foreground";
  return _electron.launch({
    ...options,
    env: electronApplicationEnvironment(options.env ?? process.env),
    args: [
      "-r",
      path.resolve("scripts/testing/electron-inspected-globals.cjs"),
      "-r",
      path.resolve("scripts/testing/electron-self-contained.cjs"),
      ...nativePreload("electron-own-clipboard"),
      ...(foreground
        ? []
        : [
            ...nativePreload("electron-ignored-pointer"),
            "-r",
            path.resolve("scripts/testing/electron-background-windows.cjs"),
          ]),
      ...(options.args ?? []),
      ...isolatedElectronArguments(),
    ],
  });
}
