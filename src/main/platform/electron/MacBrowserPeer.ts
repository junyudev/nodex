import path from "node:path";
import { readSocketFileDescriptor } from "../../browser-use/browser-use-peer-authorizer";
import type { MacChromePipeTransportOptions } from "../../browser-use/chrome/MacChromePipeTransport";
import type { ChromeNativeHostPeerIdentity } from "../../browser-use/chrome/ChromeExtensionPipeTransport";
import { loadNativeBridge, nativeBridgePath, type NativeBridgeHost } from "./native-bridge";

export interface MacBrowserPeerPlatform {
  readonly addonPath: string;
  readonly bridgeScriptPath: string;
  readonly isBrowserRunning: (bundleId: string) => boolean | null;
  readonly verifyHostPeer: MacChromePipeTransportOptions["verifyHostPeer"];
}

interface NativeMacBrowserPeerAddon {
  isBrowserRunning(bundleId: string): boolean | null;
  isProcessRunning(pid: number, startedAt: number): boolean;
  readPeerIdentity(fd: number): ChromeNativeHostPeerIdentity | null;
  verifyPeerProcess(
    fd: number,
    identifier: string,
    teamId: string,
  ): { readonly pid: number; readonly startedAt: number } | false | null;
}

export function loadMacBrowserPeer(host: NativeBridgeHost): MacBrowserPeerPlatform | undefined {
  if (process.platform !== "darwin") return undefined;
  const bridgeScriptPath = host.isPackaged
    ? path.join(host.resourcesPath, "browser-peer-bridge.cjs")
    : path.join(host.projectRootPath, "resources", "browser-peer-bridge.cjs");
  try {
    const addon = loadNativeBridge<NativeMacBrowserPeerAddon>("browser-peer", host);
    if (
      typeof addon.isBrowserRunning !== "function" ||
      typeof addon.isProcessRunning !== "function" ||
      typeof addon.readPeerIdentity !== "function" ||
      typeof addon.verifyPeerProcess !== "function"
    ) {
      return undefined;
    }
    return {
      addonPath: nativeBridgePath("browser-peer", host),
      bridgeScriptPath,
      isBrowserRunning: (bundleId) => addon.isBrowserRunning(bundleId),
      verifyHostPeer: (socket, expected) => {
        const fd = readSocketFileDescriptor(socket);
        if (fd === null) return null;
        try {
          const host = addon.verifyPeerProcess(fd, expected.signingIdentifier, expected.teamId);
          return host && { isRunning: () => addon.isProcessRunning(host.pid, host.startedAt) };
        } catch {
          return null;
        }
      },
    };
  } catch {
    return undefined;
  }
}
