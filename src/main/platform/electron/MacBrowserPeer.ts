import { createRequire } from "node:module";
import type { Socket } from "node:net";
import path from "node:path";
import { readSocketFileDescriptor } from "../../browser-use/browser-use-peer-authorizer";
import type {
  ChromeBrowserPeerIdentity,
  ChromeNativeHostPeerIdentity,
} from "../../browser-use/chrome/ChromeExtensionPipeRegistry";

interface MacBrowserPeerPlatform {
  readonly isBrowserRunning: (bundleId: string) => boolean | null;
  readonly readBrowserPeer: (socket: Socket) => ChromeBrowserPeerIdentity | null;
  readonly readHostPeer: (socket: Socket) => ChromeNativeHostPeerIdentity | null;
}

interface NativeMacBrowserPeerAddon {
  isBrowserRunning(bundleId: string): boolean | null;
  readBrowserIdentity(fd: number): ChromeBrowserPeerIdentity | null;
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
  try {
    const addon = createRequire(import.meta.url)(addonPath) as NativeMacBrowserPeerAddon;
    if (
      typeof addon.readBrowserIdentity !== "function" ||
      typeof addon.readPeerIdentity !== "function" ||
      typeof addon.isBrowserRunning !== "function"
    ) {
      return undefined;
    }
    return {
      isBrowserRunning: (bundleId) => addon.isBrowserRunning(bundleId),
      readBrowserPeer: (socket) => {
        const fd = readSocketFileDescriptor(socket);
        return fd === null ? null : addon.readBrowserIdentity(fd);
      },
      readHostPeer: (socket) => {
        const fd = readSocketFileDescriptor(socket);
        return fd === null ? null : addon.readPeerIdentity(fd);
      },
    };
  } catch {
    return undefined;
  }
}
