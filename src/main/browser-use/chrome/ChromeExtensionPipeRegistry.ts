import path from "node:path";
import type { Duplex } from "node:stream";
import {
  BrowserUseNativePipeFrameDecoder,
  encodeBrowserUseNativePipeFrame,
} from "../native-pipe-framing";
import {
  getChromeBrowserFamily,
  getChromeBrowserFamilyByBundleId,
  type ChromeBrowserAuthority,
  type ChromeBrowserFamily,
} from "./ChromeBrowserFamilyRegistry";
import {
  ChromeExtensionPipeError,
  type ChromeBrowserPeerIdentity,
  type ChromeExtensionPipeFailureCode,
  type ChromeExtensionPipeTransport,
} from "./ChromeExtensionPipeTransport";

const DEFAULT_REQUEST_TIMEOUT_MS = 1_000;
const DEFAULT_HEALTH_CHECK_INTERVAL_MS = 5_000;
const MAX_CANDIDATE_SOCKETS = 64;
const MAX_CONCURRENT_PROBES = 8;
const PROBE_SESSION_ID = "nodex-chrome-provider-probe";

const PROBE_FAILURE_REASONS = [
  ["peer-closed", "The ChatGPT extension’s host closed Nodex’s connection without responding."],
  ["peer-rejected", "The ChatGPT extension’s host doesn’t have the expected signature."],
  ["probe-timeout", "The ChatGPT extension’s host didn’t respond in time."],
  ["probe-failed", "Nodex couldn’t talk to the ChatGPT extension’s host."],
  ["stale-socket", undefined],
  ["unsafe-socket", undefined],
] as const;

interface JsonRpcResponse {
  readonly error?: { readonly code?: unknown; readonly message?: unknown };
  readonly id: number;
  readonly jsonrpc: "2.0";
  readonly result?: unknown;
}

interface ChromeExtensionBackendInfo {
  readonly family: ChromeBrowserFamily;
  readonly extensionId: string;
  readonly extensionInstanceId: string;
}

export interface ChromeExtensionInstanceSnapshot extends ChromeExtensionBackendInfo {
  readonly application?: { readonly family: ChromeBrowserFamily; readonly iconPath: string };
}

interface RegisteredChromeExtension extends ChromeExtensionInstanceSnapshot {
  readonly socketPath: string;
}

export interface ChromeExtensionPipeRegistrySnapshot {
  readonly instances: readonly ChromeExtensionInstanceSnapshot[];
  readonly probeFailure?: string;
  readonly providerReady: boolean;
  readonly revision: number;
}

export interface ChromeExtensionFocusInput {
  readonly extensionInstanceId: string;
  readonly sessionId: string;
  readonly tabId: string;
}

export interface ChromeExtensionPipeRegistryOptions {
  readonly authority: ChromeBrowserAuthority;
  /** Restricts discovery to exact socket basenames, primarily for isolated runtime probes. */
  readonly candidateSocketNames?: readonly string[];
  readonly healthCheckIntervalMs?: number;
  readonly onDiagnostic?: (diagnostic: { readonly code: string; readonly detail?: string }) => void;
  readonly onSnapshot?: (snapshot: ChromeExtensionPipeRegistrySnapshot) => void;
  readonly requestTimeoutMs?: number;
  readonly transport: ChromeExtensionPipeTransport;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBoundedIdentifier(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 1_024) return null;
  return value.includes("\0") ? null : value;
}

function parseBackendInfo(
  value: unknown,
  authority: ChromeBrowserAuthority,
): ChromeExtensionBackendInfo | null {
  if (!isObject(value) || value.type !== "extension" || !isObject(value.metadata)) return null;
  const familyName = parseBoundedIdentifier(value.family);
  if (!familyName) return null;
  const family = getChromeBrowserFamily(authority, familyName);
  if (!family) return null;
  const extensionInstanceId = parseBoundedIdentifier(value.metadata.extensionInstanceId);
  const extensionId = parseBoundedIdentifier(value.metadata.extensionId);
  if (!extensionInstanceId || !extensionId) return null;
  if (!family.extensionIds.includes(extensionId)) return null;
  return {
    extensionId,
    extensionInstanceId,
    family: family.family,
  };
}

function resolveBrowserApplication(
  authority: ChromeBrowserAuthority,
  info: ChromeExtensionBackendInfo,
  peer: ChromeBrowserPeerIdentity | null,
): ChromeExtensionInstanceSnapshot["application"] {
  if (!peer) return undefined;
  const browser = getChromeBrowserFamilyByBundleId(authority, peer.bundleId);
  if (!browser || !browser.extensionIds.includes(info.extensionId)) return undefined;
  if (browser.signingTeamId && browser.signingTeamId !== peer.teamId) return undefined;
  // Only the OS can distinguish a Chrome-compatible report from a real Chrome process.
  if (browser.family !== info.family && info.family !== "chrome") return undefined;
  return { family: browser.family, iconPath: peer.iconPath };
}

function safeErrorCode(error: unknown): string {
  if (!isObject(error)) return "unknown";
  if (typeof error.code === "string" && error.code.length <= 64) return error.code;
  if (typeof error.name === "string" && error.name.length <= 64) return error.name;
  return "error";
}

function safeErrorDetail(error: unknown): string {
  const code = safeErrorCode(error);
  const message =
    error instanceof ChromeExtensionPipeError
      ? error.message
      : isObject(error) && typeof error.message === "string"
        ? error.message
        : null;
  return message ? `${code}: ${message}`.slice(0, 200) : code;
}

function probeFailureCode(error: unknown): ChromeExtensionPipeFailureCode {
  if (error instanceof ChromeExtensionPipeError) return error.code;
  switch (safeErrorCode(error)) {
    // A socket file without a listener is left behind by a host that exited.
    case "ENOENT":
    case "ECONNREFUSED":
      return "stale-socket";
    case "ECONNRESET":
    case "EPIPE":
      return "peer-closed";
    default:
      return "probe-failed";
  }
}

function isJsonRpcResponse(value: unknown, id: number): value is JsonRpcResponse {
  return isObject(value) && value.jsonrpc === "2.0" && value.id === id;
}

let nextRequestId = 1;

async function requestStream(
  stream: Duplex,
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  const requestId = nextRequestId;
  nextRequestId = nextRequestId >= Number.MAX_SAFE_INTEGER ? 1 : nextRequestId + 1;
  const decoder = new BrowserUseNativePipeFrameDecoder();
  return await new Promise<unknown>((resolve, reject) => {
    const finish = (outcome: { readonly error?: unknown; readonly result?: unknown }): void => {
      signal.removeEventListener("abort", onAbort);
      stream.pause();
      stream.off("data", onData);
      stream.off("close", onClose);
      // Keep the error handler through stream teardown. A destroyed native
      // stream may still complete a pending read or write with an error.
      if (outcome.error !== undefined) reject(outcome.error);
      else resolve(outcome.result);
    };
    const onClose = () =>
      finish({
        error: new ChromeExtensionPipeError(
          "peer-closed",
          "Chrome extension pipe closed before responding",
        ),
      });
    const onAbort = () => finish({ error: signal.reason });
    const onData = (chunk: Buffer) => {
      try {
        const responses = decoder
          .push(chunk)
          .map((message) => JSON.parse(message) as unknown)
          .filter((message) => isJsonRpcResponse(message, requestId));
        if (responses.length === 0) return;
        if (responses.length !== 1) {
          throw new Error("Chrome extension pipe returned a duplicate response id");
        }
        const response = responses[0]!;
        if (response.error !== undefined) {
          const message =
            isObject(response.error) && typeof response.error.message === "string"
              ? response.error.message.slice(0, 512)
              : "Chrome extension pipe request failed";
          throw new Error(message);
        }
        finish({ result: response.result });
      } catch (error) {
        finish({ error });
      }
    };
    const send = () =>
      stream.write(
        encodeBrowserUseNativePipeFrame(
          JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
        ),
      );
    signal.addEventListener("abort", onAbort, { once: true });
    stream.on("error", (error) => finish({ error }));
    stream.once("close", onClose);
    if (stream.errored) return finish({ error: stream.errored });
    if (stream.destroyed) return onClose();
    stream.on("data", onData);
    stream.resume();
    send();
  });
}

async function mapConcurrent<A, B>(
  values: readonly A[],
  concurrency: number,
  transform: (value: A) => Promise<B>,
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
        results[index] = await transform(value);
      }
    }),
  );
  return results;
}

function publicSnapshot(
  instances: readonly RegisteredChromeExtension[],
  revision: number,
  probeFailure: string | undefined,
): ChromeExtensionPipeRegistrySnapshot {
  return {
    instances: instances.map(({ socketPath: _socketPath, ...instance }) => instance),
    ...(probeFailure !== undefined ? { probeFailure } : {}),
    providerReady: instances.length > 0,
    revision,
  };
}

function sameInstances(
  left: readonly RegisteredChromeExtension[],
  right: readonly RegisteredChromeExtension[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((entry, index) => {
    const candidate = right[index];
    return (
      candidate !== undefined &&
      entry.extensionId === candidate.extensionId &&
      entry.extensionInstanceId === candidate.extensionInstanceId &&
      entry.family === candidate.family &&
      entry.application?.family === candidate.application?.family &&
      entry.application?.iconPath === candidate.application?.iconPath &&
      entry.socketPath === candidate.socketPath
    );
  });
}

/** Bounded registry for verified Chrome extension native-pipe backends. */
export class ChromeExtensionPipeRegistry {
  private readonly authority: ChromeBrowserAuthority;
  private readonly candidateSocketNames: ReadonlySet<string> | null;
  private readonly healthCheckIntervalMs: number;
  private readonly onDiagnostic: NonNullable<ChromeExtensionPipeRegistryOptions["onDiagnostic"]>;
  private readonly onSnapshot: NonNullable<ChromeExtensionPipeRegistryOptions["onSnapshot"]>;
  private readonly requestTimeoutMs: number;
  private readonly transport: ChromeExtensionPipeTransport;
  private healthCheckTimer: NodeJS.Timeout | null = null;
  private instances: readonly RegisteredChromeExtension[] = [];
  private readonly listeners = new Set<(snapshot: ChromeExtensionPipeRegistrySnapshot) => void>();
  private probeFailure: string | undefined;
  private probeFailureCodes = new Set<ChromeExtensionPipeFailureCode>();
  private refreshPromise: Promise<ChromeExtensionPipeRegistrySnapshot> | null = null;
  private revision = 0;
  private started = false;
  private unsubscribeTransport: (() => void) | null = null;
  private stopped = false;

  constructor(options: ChromeExtensionPipeRegistryOptions) {
    this.authority = options.authority;
    if (
      (options.candidateSocketNames?.length ?? 0) > MAX_CANDIDATE_SOCKETS ||
      options.candidateSocketNames?.some(
        (name) => !name || name.length > 255 || name.includes("\0") || path.basename(name) !== name,
      )
    ) {
      throw new Error("Chrome extension candidate socket name is invalid");
    }
    this.candidateSocketNames = options.candidateSocketNames
      ? new Set(options.candidateSocketNames.slice(0, MAX_CANDIDATE_SOCKETS))
      : null;
    this.healthCheckIntervalMs = options.healthCheckIntervalMs ?? DEFAULT_HEALTH_CHECK_INTERVAL_MS;
    this.onDiagnostic = options.onDiagnostic ?? (() => undefined);
    this.onSnapshot = options.onSnapshot ?? (() => undefined);
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.transport = options.transport;
  }

  snapshot(): ChromeExtensionPipeRegistrySnapshot {
    return publicSnapshot(this.instances, this.revision, this.probeFailure);
  }

  async start(): Promise<ChromeExtensionPipeRegistrySnapshot> {
    if (this.started) return this.snapshot();
    this.started = true;
    this.stopped = false;
    this.unsubscribeTransport =
      this.transport.subscribe?.(() => this.scheduleWatchedRefresh()) ?? null;
    const snapshot = await this.refresh();
    this.updateHealthCheck(snapshot.providerReady || snapshot.probeFailure !== undefined);
    return snapshot;
  }

  stop(): void {
    this.started = false;
    this.stopped = true;
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = null;
    if (this.healthCheckTimer !== null) clearInterval(this.healthCheckTimer);
    this.healthCheckTimer = null;
    this.instances = [];
    this.probeFailure = undefined;
    this.probeFailureCodes.clear();
  }

  subscribe(listener: (snapshot: ChromeExtensionPipeRegistrySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  refresh(): Promise<ChromeExtensionPipeRegistrySnapshot> {
    this.refreshPromise ??= this.refreshUnlocked().finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  async focusPresentation(input: ChromeExtensionFocusInput): Promise<void> {
    const extensionInstanceId = parseBoundedIdentifier(input.extensionInstanceId);
    const sessionId = parseBoundedIdentifier(input.sessionId);
    const numericTabId = Number(input.tabId);
    if (!extensionInstanceId || !sessionId) {
      throw new Error("Chrome presentation identity is invalid");
    }
    if (!Number.isSafeInteger(numericTabId) || numericTabId < 0) {
      throw new Error("Chrome presentation tab id is invalid");
    }

    let instance = this.instances.find(
      (candidate) => candidate.extensionInstanceId === extensionInstanceId,
    );
    if (!instance) {
      await this.refresh();
      instance = this.instances.find(
        (candidate) => candidate.extensionInstanceId === extensionInstanceId,
      );
    }
    if (!instance) throw new Error("Chrome extension instance is unavailable");

    const exactInstance = instance;
    await this.withPeer(exactInstance.socketPath, async (request, browser) => {
      const current = parseBackendInfo(
        await request("getInfo", { session_id: sessionId, turn_id: "pip-focus" }),
        this.authority,
      );
      if (
        !current ||
        current.extensionInstanceId !== exactInstance.extensionInstanceId ||
        current.extensionId !== exactInstance.extensionId ||
        current.family !== exactInstance.family ||
        this.stopped
      ) {
        throw new Error("Chrome extension instance changed before focus");
      }
      if (exactInstance.application) {
        const application = resolveBrowserApplication(this.authority, current, browser);
        if (application?.family !== exactInstance.application.family) {
          throw new Error("Browser application changed before focus");
        }
      }
      await request("focusTab", { session_id: sessionId, tabId: numericTabId });
    });
  }

  private async withPeer<T>(
    socketPath: string,
    use: (
      request: (method: string, params: Record<string, unknown>) => Promise<unknown>,
      browser: ChromeBrowserPeerIdentity | null,
    ) => Promise<T>,
  ): Promise<T> {
    // Transport teardown can report a closed pipe before the pending request sees the abort.
    // One deadline owns both the connection and every request on it.
    const expiresAt = performance.now() + this.requestTimeoutMs;
    const signal = AbortSignal.timeout(this.requestTimeoutMs);
    const timeoutError = () =>
      new ChromeExtensionPipeError("probe-timeout", "Chrome extension pipe request timed out");
    try {
      return await this.transport.withPeer(socketPath, signal, (stream, browser) =>
        use((method, params) => {
          // A busy event loop can deliver a reply before running the overdue abort callback.
          if (performance.now() >= expiresAt) throw timeoutError();
          return requestStream(stream, method, params, signal);
        }, browser),
      );
    } catch (error) {
      if (!signal.aborted) throw error;
      throw timeoutError();
    }
  }

  private scheduleWatchedRefresh(): void {
    if (!this.started || this.stopped) return;
    void this.refresh().catch((error) => {
      this.onDiagnostic({ code: "watch-refresh-failed", detail: safeErrorCode(error) });
    });
  }

  private updateHealthCheck(active: boolean): void {
    if (!this.started || !active) {
      if (this.healthCheckTimer !== null) clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
      return;
    }
    if (this.healthCheckTimer !== null) return;
    this.healthCheckTimer = setInterval(() => {
      void this.refresh().catch((error) => {
        this.onDiagnostic({ code: "health-check-failed", detail: safeErrorCode(error) });
      });
    }, this.healthCheckIntervalMs);
    this.healthCheckTimer.unref();
  }

  private async refreshUnlocked(): Promise<ChromeExtensionPipeRegistrySnapshot> {
    let endpoints: readonly string[];
    try {
      endpoints = await this.transport.enumerate(MAX_CANDIDATE_SOCKETS);
    } catch (error) {
      if (!isObject(error) || error.code !== "ENOENT") {
        this.onDiagnostic({ code: "pipe-enumeration-failed", detail: safeErrorCode(error) });
      }
      this.probeFailureCodes.clear();
      return this.replaceInstances([]);
    }

    const candidates = endpoints
      .filter((endpoint) => this.candidateSocketNames?.has(path.basename(endpoint)) ?? true)
      .slice(0, MAX_CANDIDATE_SOCKETS);
    const failures = new Map<ChromeExtensionPipeFailureCode, string>();
    const inspected = await mapConcurrent(candidates, MAX_CONCURRENT_PROBES, async (socketPath) => {
      const params = { session_id: PROBE_SESSION_ID, turn_id: PROBE_SESSION_ID };
      try {
        let browser: ChromeBrowserPeerIdentity | null = null;
        const response = await this.withPeer(socketPath, async (request, peer) => {
          browser = peer;
          return await request("getInfo", params);
        });
        const info = parseBackendInfo(response, this.authority);
        if (!info) return null;
        const application = resolveBrowserApplication(this.authority, info, browser);
        return {
          ...info,
          socketPath,
          ...(application ? { application } : {}),
        } satisfies RegisteredChromeExtension;
      } catch (error) {
        const code = probeFailureCode(error);
        if (!failures.has(code)) failures.set(code, safeErrorDetail(error));
        return null;
      }
    });
    if (this.stopped) return this.snapshot();

    const instanceCounts = new Map<string, number>();
    for (const instance of inspected) {
      if (!instance) continue;
      instanceCounts.set(
        instance.extensionInstanceId,
        (instanceCounts.get(instance.extensionInstanceId) ?? 0) + 1,
      );
    }
    const instances = inspected
      .filter((instance): instance is RegisteredChromeExtension => {
        if (!instance) return false;
        if (instanceCounts.get(instance.extensionInstanceId) === 1) return true;
        this.onDiagnostic({ code: "duplicate-extension-instance" });
        return false;
      })
      .sort((left, right) => left.extensionInstanceId.localeCompare(right.extensionInstanceId));

    let probeFailure: string | undefined;
    for (const [code, reason] of PROBE_FAILURE_REASONS) {
      if (!failures.has(code)) continue;
      if (!this.probeFailureCodes.has(code)) {
        this.onDiagnostic({ code, detail: failures.get(code) });
      }
      probeFailure ??= reason;
    }
    this.probeFailureCodes = new Set(failures.keys());
    return this.replaceInstances(instances, instances.length === 0 ? probeFailure : undefined);
  }

  private replaceInstances(
    instances: readonly RegisteredChromeExtension[],
    probeFailure?: string,
  ): ChromeExtensionPipeRegistrySnapshot {
    if (sameInstances(this.instances, instances) && this.probeFailure === probeFailure) {
      return this.snapshot();
    }
    this.instances = instances;
    this.probeFailure = probeFailure;
    this.revision += 1;
    const snapshot = this.snapshot();
    this.updateHealthCheck(snapshot.providerReady || snapshot.probeFailure !== undefined);
    this.onSnapshot(snapshot);
    for (const listener of this.listeners) listener(snapshot);
    return snapshot;
  }
}
