import { createRequire } from "node:module";
import type { Socket } from "node:net";
import path from "node:path";
import { readSocketFileDescriptor } from "../../browser-use/browser-use-peer-authorizer";
import type { ChromeNativeHostPeerIdentity } from "../../browser-use/chrome/ChromeExtensionPipeTransport";

export interface MacBrowserPeerPlatform {
  readonly addonPath: string;
  readonly bridgeScriptPath: string;
  readonly isBrowserRunning: (bundleId: string) => boolean | null;
  readonly readHostPeer: (socket: Socket) => ChromeNativeHostPeerIdentity | null;
}

interface NativeMacBrowserPeerAddon {
  isBrowserRunning(bundleId: string): boolean | null;
  readPeerIdentity(fd: number): ChromeNativeHostPeerIdentity | null;
}

export function loadMacBrowserPeer(options: {
  readonly isPackaged: boolean;
  readonly projectRootPath: string;
  readonly resourcesPath: string;
}): MacBrowserPeerPlatform | undefined {
  if (process.platform !== "darwin") return undefined;
  const addonPath = options.isPackaged
    ? path.join(options.resourcesPath, "native", "nodex-browser-peer.node")
    : path.join(
        options.projectRootPath,
        ".generated",
        "browser-peer-runtime",
        process.arch,
        "nodex-browser-peer.node",
      );
  const bridgeScriptPath = options.isPackaged
    ? path.join(options.resourcesPath, "browser-peer-bridge.cjs")
    : path.join(options.projectRootPath, "resources", "browser-peer-bridge.cjs");
  try {
    const addon = createRequire(import.meta.url)(addonPath) as NativeMacBrowserPeerAddon;
    if (
      typeof addon.isBrowserRunning !== "function" ||
      typeof addon.readPeerIdentity !== "function"
    ) {
      return undefined;
    }
    return {
      addonPath,
      bridgeScriptPath,
      isBrowserRunning: (bundleId) => addon.isBrowserRunning(bundleId),
      readHostPeer: (socket) => {
        const fd = readSocketFileDescriptor(socket);
        if (fd === null) return null;
        try {
          return addon.readPeerIdentity(fd);
        } catch {
          return null;
        }
      },
    };
  } catch {
    return undefined;
  }
}
