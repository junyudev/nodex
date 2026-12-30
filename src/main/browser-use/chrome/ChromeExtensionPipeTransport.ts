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
  | "probe-failed";

export class ChromeExtensionPipeError extends Error {
  constructor(
    readonly code: ChromeExtensionPipeFailureCode | "not-extension-host",
    message: string,
  ) {
    super(message);
    this.name = "ChromeExtensionPipeError";
  }
}

export interface ChromeHostEndpoint {
  readonly path: string;
  /** Differs once another host has taken the same path. */
  readonly identity: string;
}

export interface ChromeHostDiscovery {
  /** The hosts that run now. */
  readonly endpoints: readonly ChromeHostEndpoint[];
  /** Keep checking unreadable peers even when there is no connected host yet. */
  readonly retryPending?: boolean;
}

/**
 * Connects Nodex to a Chrome-compatible extension host only after attesting the
 * host on the same connection, then reports the browser application that owns it.
 */
export interface ChromeExtensionPipeTransport {
  /** Restrict by basename before making any connection, including for discovery. */
  readonly discover: (
    signal: AbortSignal,
    names: ReadonlySet<string> | null,
  ) => Promise<ChromeHostDiscovery>;
  /** Hears when a host may have started. Absent where the platform does not tell. */
  readonly subscribe?: (listener: () => void) => () => void;
  readonly withPeer: <T>(
    endpoint: string,
    signal: AbortSignal,
    use: (stream: Duplex, browser: ChromeBrowserPeerIdentity | null) => Promise<T>,
  ) => Promise<T>;
}

export async function mapConcurrent<A, B>(
  values: readonly A[],
  concurrency: number,
  transform: (value: A, index: number) => Promise<B>,
): Promise<B[]> {
  const results = new Array<B>(values.length);
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, async () => {
      for (;;) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= values.length) return;
        const value = values[index];
        if (value === undefined) return;
        results[index] = await transform(value, index);
      }
    }),
  );
  return results;
}
