import type { Duplex } from "node:stream";

export interface ChromeBrowserPeerIdentity {
  readonly bundleId: string;
  readonly teamId: string;
  readonly iconPath: string;
}

export interface ChromeNativeHostPeerIdentity {
  readonly signingIdentifier: string;
  readonly teamId: string;
}

export type ChromeExtensionPipeFailureCode =
  | "peer-closed"
  | "peer-rejected"
  | "probe-timeout"
  | "probe-failed"
  | "not-native-host"
  | "stale-socket"
  | "unsafe-socket";

export class ChromeExtensionPipeError extends Error {
  constructor(
    readonly code: ChromeExtensionPipeFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "ChromeExtensionPipeError";
  }
}

/**
 * Connects Nodex to a Chrome-compatible extension host only after attesting the
 * host on the same connection, then reports the browser application that owns it.
 */
export interface ChromeExtensionPipeTransport {
  readonly enumerate: (limit: number) => Promise<readonly string[]>;
  readonly subscribe?: (listener: () => void) => () => void;
  readonly withPeer: <T>(
    endpoint: string,
    signal: AbortSignal,
    use: (stream: Duplex, browser: ChromeBrowserPeerIdentity | null) => Promise<T>,
  ) => Promise<T>;
}
