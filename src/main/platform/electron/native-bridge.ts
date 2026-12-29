import { createRequire } from "node:module";
import path from "node:path";
import {
  packagedNativeBridgePath,
  type NativeBridgeName,
} from "../../../shared/native-bridges.mjs";
import type { MainConfigValue } from "../../app/MainConfig";

export type NativeBridgeHost = Pick<
  MainConfigValue,
  "arch" | "isPackaged" | "projectRootPath" | "resourcesPath"
>;

const require = createRequire(import.meta.url);

/** One of the running app's own macOS modules: from its package, or built in this checkout. */
export const nativeBridgePath = (name: NativeBridgeName, host: NativeBridgeHost): string =>
  host.isPackaged
    ? path.join(host.resourcesPath, packagedNativeBridgePath(name))
    : path.join(
        host.projectRootPath,
        ".generated",
        `${name}-runtime`,
        host.arch,
        `nodex-${name}.node`,
      );

/** The caller names the module's own interface; nothing checks it until it is used. */
export const loadNativeBridge = <Bridge>(name: NativeBridgeName, host: NativeBridgeHost): Bridge =>
  require(nativeBridgePath(name, host)) as Bridge;
