import { watch, type FSWatcher } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import type {
  BrowserUsePeerAuthorizationResult,
  BrowserUseSocketPeerAuthorizer,
} from "../browser-use-peer-authorizer";
import {
  BrowserUseNativePipeFrameDecoder,
  encodeBrowserUseNativePipeFrame,
} from "../native-pipe-framing";
import { resolveBrowserUseNativePipeDirectory } from "../browser-use-native-pipe-server";
import {
  getChromeBrowserFamily,
  getChromeBrowserFamilyByBundleId,
  type ChromeBrowserAuthority,
  type ChromeBrowserFamily,
} from "./ChromeBrowserFamilyRegistry";

const DEFAULT_REQUEST_TIMEOUT_MS = 1_000;
const DEFAULT_HEALTH_CHECK_INTERVAL_MS = 5_000;
const WATCH_DEBOUNCE_MS = 25;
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

type ProbeFailureCode = (typeof PROBE_FAILURE_REASONS)[number][0];

class ChromeExtensionProbeError extends Error {
  constructor(
    readonly code: ProbeFailureCode,
    message: string,
  ) {
    super(message);
  }
}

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

export interface ChromeBrowserPeerIdentity {
  readonly bundleId: string;
  readonly teamId: string;
  readonly iconPath: string;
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

export const WINDOWS_CHROME_PIPE_PREFIX = "codex-browser-use";

export interface WindowsChromePipeTransport {
  readonly enumerate: (prefix: string, limit: number) => Promise<readonly string[]>;
  readonly withPeer: <T>(
    endpoint: string,
    signal: AbortSignal,
    use: (stream: Duplex) => Promise<T>,
  ) => Promise<T>;
}

export interface ChromeExtensionPipeRegistryOptions {
  readonly authority: ChromeBrowserAuthority;
  /** Restricts discovery to exact socket basenames, primarily for isolated runtime probes. */
  readonly candidateSocketNames?: readonly string[];
  readonly directory?: string;
  readonly expectedPeerIdentity?: ChromeNativeHostPeerIdentity;
  readonly healthCheckIntervalMs?: number;
  readonly onDiagnostic?: (diagnostic: { readonly code: string; readonly detail?: string }) => void;
  readonly onSnapshot?: (snapshot: ChromeExtensionPipeRegistrySnapshot) => void;
  readonly requestTimeoutMs?: number;
  readonly readBrowserPeer?: (socket: net.Socket) => ChromeBrowserPeerIdentity | null;
  readonly socketPeerAuthorizer?: BrowserUseSocketPeerAuthorizer;
  readonly windows?: WindowsChromePipeTransport;
}

export interface ChromeNativeHostPeerIdentity {
  readonly signingIdentifier: string;
  readonly teamId: string;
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

function authorizeExpectedPeer(
  socket: net.Socket,
  authorizer: BrowserUseSocketPeerAuthorizer,
  expected: ChromeNativeHostPeerIdentity,
): BrowserUsePeerAuthorizationResult {
  const result = authorizer(socket);
  if (result.teamId !== expected.teamId) {
    throw new ChromeExtensionProbeError(
      "peer-rejected",
      "Chrome extension pipe peer signing team does not match the native host",
    );
  }
  if (result.signingIdentifier !== expected.signingIdentifier) {
    throw new ChromeExtensionProbeError(
      "peer-rejected",
      "Chrome extension pipe peer signing identifier does not match the native host",
    );
  }
  // The bundled addon's generic allowlist names Codex app processes. For this reverse connection,
  // its Security.framework-derived identity is instead bound to the exact attested native host.
  return { ...result, authorized: true };
}

function safeErrorCode(error: unknown): string {
  if (!isObject(error)) return "unknown";
  if (typeof error.code === "string" && error.code.length <= 64) return error.code;
  if (typeof error.name === "string" && error.name.length <= 64) return error.name;
  return "error";
}

function probeFailureCode(error: unknown): ProbeFailureCode {
  if (error instanceof ChromeExtensionProbeError) return error.code;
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

export function isSafeChromeExtensionSocketDirectoryMetadata(
  metadata: { readonly mode: number; readonly uid: number },
  currentUserId: number | undefined,
): boolean {
  if (currentUserId !== undefined && metadata.uid !== currentUserId) return false;
  const sharedWritable = (metadata.mode & 0o022) !== 0;
  return !sharedWritable || (metadata.mode & 0o1000) !== 0;
}

async function validateSocketPath(directory: string, socketPath: string): Promise<void> {
  const resolvedDirectory = path.resolve(directory);
  const resolvedSocket = path.resolve(socketPath);
  if (path.dirname(resolvedSocket) !== resolvedDirectory) {
    throw new ChromeExtensionProbeError(
      "unsafe-socket",
      "Chrome extension socket escaped the controlled directory",
    );
  }

  const [directoryStats, socketStats] = await Promise.all([
    fs.lstat(resolvedDirectory),
    fs.lstat(resolvedSocket),
  ]);
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
    throw new ChromeExtensionProbeError(
      "unsafe-socket",
      "Chrome extension socket directory is invalid",
    );
  }
  if (!socketStats.isSocket() || socketStats.isSymbolicLink()) {
    throw new ChromeExtensionProbeError(
      "unsafe-socket",
      "Chrome extension endpoint is not a Unix socket",
    );
  }
  const currentUserId = process.getuid?.();
  if (!isSafeChromeExtensionSocketDirectoryMetadata(directoryStats, currentUserId)) {
    throw new ChromeExtensionProbeError(
      "unsafe-socket",
      "Chrome extension socket directory has unsafe ownership or permissions",
    );
  }
  if (currentUserId !== undefined && socketStats.uid !== currentUserId) {
    throw new ChromeExtensionProbeError(
      "unsafe-socket",
      "Chrome extension endpoint is owned by another user",
    );
  }
  if ((socketStats.mode & 0o022) !== 0) {
    throw new ChromeExtensionProbeError(
      "unsafe-socket",
      "Chrome extension endpoint has unsafe write permissions",
    );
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
  timeoutMs: number,
  connect?: (send: () => void) => void,
): Promise<unknown> {
  const requestId = nextRequestId;
  nextRequestId = nextRequestId >= Number.MAX_SAFE_INTEGER ? 1 : nextRequestId + 1;
  const decoder = new BrowserUseNativePipeFrameDecoder();
  return await new Promise<unknown>((resolve, reject) => {
    const finish = (outcome: { readonly error?: unknown; readonly result?: unknown }): void => {
      clearTimeout(timeout);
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
        error: new ChromeExtensionProbeError(
          "peer-closed",
          "Chrome extension pipe closed before responding",
        ),
      });
    const timeout = setTimeout(
      () =>
        finish({
          error: new ChromeExtensionProbeError(
            "probe-timeout",
            "Chrome extension pipe request timed out",
          ),
        }),
      timeoutMs,
    );
    timeout.unref();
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
    stream.on("error", (error) => finish({ error }));
    stream.once("close", onClose);
    if (stream.errored) return finish({ error: stream.errored });
    if (stream.destroyed) return onClose();
    stream.on("data", onData);
    stream.resume();
    if (connect) connect(send);
    else send();
  });
}

async function requestSocket(
  socketPath: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
  socketPeerAuthorizer: BrowserUseSocketPeerAuthorizer,
  expectedPeerIdentity: ChromeNativeHostPeerIdentity,
  options?: {
    readonly onVerifiedSocket?: (socket: net.Socket) => void;
    readonly afterResponse?: (socket: net.Socket, response: unknown) => Promise<void>;
  },
): Promise<unknown> {
  const socket = net.createConnection(socketPath);
  try {
    const response = await requestStream(socket, method, params, timeoutMs, (send) =>
      socket.once("connect", () => {
        try {
          authorizeExpectedPeer(socket, socketPeerAuthorizer, expectedPeerIdentity);
          options?.onVerifiedSocket?.(socket);
          send();
        } catch (error) {
          socket.destroy(error instanceof Error ? error : new Error(String(error)));
        }
      }),
    );
    await options?.afterResponse?.(socket, response);
    return response;
  } finally {
    socket.destroy();
  }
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
  private readonly directory: string;
  private readonly expectedPeerIdentity: ChromeNativeHostPeerIdentity | undefined;
  private readonly healthCheckIntervalMs: number;
  private readonly onDiagnostic: NonNullable<ChromeExtensionPipeRegistryOptions["onDiagnostic"]>;
  private readonly onSnapshot: NonNullable<ChromeExtensionPipeRegistryOptions["onSnapshot"]>;
  private readonly requestTimeoutMs: number;
  private readonly readBrowserPeer: ChromeExtensionPipeRegistryOptions["readBrowserPeer"];
  private readonly socketPeerAuthorizer: BrowserUseSocketPeerAuthorizer | undefined;
  private readonly windows: WindowsChromePipeTransport | undefined;
  private windowsStopped = false;
  private directoryWatcher: FSWatcher | null = null;
  private healthCheckTimer: NodeJS.Timeout | null = null;
  private instances: readonly RegisteredChromeExtension[] = [];
  private readonly listeners = new Set<(snapshot: ChromeExtensionPipeRegistrySnapshot) => void>();
  private parentWatcher: FSWatcher | null = null;
  private probeFailure: string | undefined;
  private probeFailureCodes = new Set<ProbeFailureCode>();
  private refreshPromise: Promise<ChromeExtensionPipeRegistrySnapshot> | null = null;
  private revision = 0;
  private started = false;
  private watchDebounceTimer: NodeJS.Timeout | null = null;

  constructor(options: ChromeExtensionPipeRegistryOptions) {
    this.authority = options.authority;
    this.windows = options.windows;
    if (!options.windows && (!options.expectedPeerIdentity || !options.socketPeerAuthorizer)) {
      throw new Error("Chrome extension peer authorization is unavailable");
    }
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
    this.directory = path.resolve(
      options.directory ?? resolveBrowserUseNativePipeDirectory(process.platform),
    );
    this.expectedPeerIdentity = options.expectedPeerIdentity;
    this.healthCheckIntervalMs = options.healthCheckIntervalMs ?? DEFAULT_HEALTH_CHECK_INTERVAL_MS;
    this.onDiagnostic = options.onDiagnostic ?? (() => undefined);
    this.onSnapshot = options.onSnapshot ?? (() => undefined);
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.socketPeerAuthorizer = options.socketPeerAuthorizer;
    this.readBrowserPeer = options.readBrowserPeer;
  }

  snapshot(): ChromeExtensionPipeRegistrySnapshot {
    return publicSnapshot(this.instances, this.revision, this.probeFailure);
  }

  async start(): Promise<ChromeExtensionPipeRegistrySnapshot> {
    if (this.started) return this.snapshot();
    this.started = true;
    this.windowsStopped = false;
    this.armParentWatcher();
    this.armDirectoryWatcher();
    const snapshot = await this.refresh();
    this.armDirectoryWatcher();
    this.updateHealthCheck(snapshot.providerReady || snapshot.probeFailure !== undefined);
    return snapshot;
  }

  stop(): void {
    this.started = false;
    this.windowsStopped = true;
    this.parentWatcher?.close();
    this.parentWatcher = null;
    this.directoryWatcher?.close();
    this.directoryWatcher = null;
    if (this.healthCheckTimer !== null) clearInterval(this.healthCheckTimer);
    this.healthCheckTimer = null;
    if (this.watchDebounceTimer !== null) clearTimeout(this.watchDebounceTimer);
    this.watchDebounceTimer = null;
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

    const deadline = Date.now() + this.requestTimeoutMs;
    const remainingTimeout = (): number => {
      const remaining = deadline - Date.now();
      if (remaining > 0) return remaining;
      throw new Error("Chrome extension focus deadline expired");
    };
    if (this.windows) {
      const exactInstance = instance;
      await this.windows.withPeer(
        exactInstance.socketPath,
        AbortSignal.timeout(remainingTimeout()),
        async (stream) => {
          const current = parseBackendInfo(
            await requestStream(
              stream,
              "getInfo",
              { session_id: sessionId, turn_id: "pip-focus" },
              remainingTimeout(),
            ),
            this.authority,
          );
          if (
            !current ||
            current.extensionInstanceId !== exactInstance.extensionInstanceId ||
            current.extensionId !== exactInstance.extensionId ||
            current.family !== exactInstance.family ||
            this.windowsStopped
          ) {
            throw new Error("Chrome extension instance changed before focus");
          }
          await requestStream(
            stream,
            "focusTab",
            { session_id: sessionId, tabId: numericTabId },
            remainingTimeout(),
          );
        },
      );
      return;
    }
    await validateSocketPath(this.directory, instance.socketPath);
    await requestSocket(
      instance.socketPath,
      "getInfo",
      { session_id: sessionId, turn_id: "pip-focus" },
      remainingTimeout(),
      this.socketPeerAuthorizer!,
      this.expectedPeerIdentity!,
      {
        afterResponse: async (socket, response) => {
          const current = parseBackendInfo(response, this.authority);
          if (
            !current ||
            current.extensionInstanceId !== instance.extensionInstanceId ||
            current.extensionId !== instance.extensionId ||
            current.family !== instance.family
          ) {
            throw new Error("Chrome extension instance changed before focus");
          }
          if (instance.application) {
            const peer = this.readBrowserPeer?.(socket) ?? null;
            const application = resolveBrowserApplication(this.authority, current, peer);
            if (application?.family !== instance.application.family) {
              throw new Error("Browser application changed before focus");
            }
          }
          await requestStream(
            socket,
            "focusTab",
            { session_id: sessionId, tabId: numericTabId },
            remainingTimeout(),
          );
        },
      },
    );
  }

  private armDirectoryWatcher(): void {
    if (this.windows || !this.started || this.directoryWatcher !== null) return;
    try {
      this.directoryWatcher = watch(this.directory, { persistent: false }, () => {
        this.scheduleWatchedRefresh();
      });
      this.directoryWatcher.once("error", (error) => {
        this.onDiagnostic({ code: "directory-watch-failed", detail: safeErrorCode(error) });
        this.directoryWatcher?.close();
        this.directoryWatcher = null;
      });
    } catch (error) {
      if (!isObject(error) || error.code !== "ENOENT") {
        this.onDiagnostic({ code: "directory-watch-failed", detail: safeErrorCode(error) });
      }
    }
  }

  private armParentWatcher(): void {
    if (this.windows || !this.started || this.parentWatcher !== null) return;
    try {
      const expectedName = path.basename(this.directory);
      this.parentWatcher = watch(
        path.dirname(this.directory),
        { persistent: false },
        (_event, fileName) => {
          if (fileName !== null && fileName.toString() !== expectedName) return;
          this.directoryWatcher?.close();
          this.directoryWatcher = null;
          this.scheduleWatchedRefresh();
        },
      );
      this.parentWatcher.once("error", (error) => {
        this.onDiagnostic({ code: "parent-watch-failed", detail: safeErrorCode(error) });
        this.parentWatcher?.close();
        this.parentWatcher = null;
      });
    } catch (error) {
      this.onDiagnostic({ code: "parent-watch-failed", detail: safeErrorCode(error) });
    }
  }

  private scheduleWatchedRefresh(): void {
    if (!this.started || this.watchDebounceTimer !== null) return;
    this.watchDebounceTimer = setTimeout(() => {
      this.watchDebounceTimer = null;
      this.armDirectoryWatcher();
      void this.refresh().catch((error) => {
        this.onDiagnostic({ code: "watch-refresh-failed", detail: safeErrorCode(error) });
      });
    }, WATCH_DEBOUNCE_MS);
    this.watchDebounceTimer.unref();
  }

  private updateHealthCheck(active: boolean): void {
    if (!this.started || (!this.windows && !active)) {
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

  private async candidates(): Promise<readonly string[]> {
    if (this.windows) {
      const prefix = "\\\\.\\pipe\\" + WINDOWS_CHROME_PIPE_PREFIX;
      return [
        ...new Set(await this.windows.enumerate(WINDOWS_CHROME_PIPE_PREFIX, MAX_CANDIDATE_SOCKETS)),
      ]
        .filter(
          (endpoint) =>
            endpoint.toLowerCase().startsWith(prefix) &&
            /^[a-z0-9_.-]*$/iu.test(endpoint.slice(prefix.length)),
        )
        .slice(0, MAX_CANDIDATE_SOCKETS);
    }
    const directoryStats = await fs.lstat(this.directory);
    const currentUserId = process.getuid?.();
    if (
      !directoryStats.isDirectory() ||
      directoryStats.isSymbolicLink() ||
      !isSafeChromeExtensionSocketDirectoryMetadata(directoryStats, currentUserId)
    ) {
      throw new Error("Chrome extension socket directory failed ownership checks");
    }
    return (await fs.readdir(this.directory))
      .filter((name) => this.candidateSocketNames?.has(name) ?? true)
      .sort()
      .slice(0, MAX_CANDIDATE_SOCKETS)
      .map((name) => path.join(this.directory, name));
  }

  private async refreshUnlocked(): Promise<ChromeExtensionPipeRegistrySnapshot> {
    let candidates: readonly string[];
    try {
      candidates = await this.candidates();
    } catch (error) {
      if (!isObject(error) || error.code !== "ENOENT") {
        this.onDiagnostic({
          code: this.windows ? "pipe-enumeration-failed" : "directory-invalid",
          detail: safeErrorCode(error),
        });
      }
      this.probeFailureCodes.clear();
      return this.replaceInstances([]);
    }

    const failures = new Set<ProbeFailureCode>();
    const inspected = await mapConcurrent(candidates, MAX_CONCURRENT_PROBES, async (socketPath) => {
      const params = { session_id: PROBE_SESSION_ID, turn_id: PROBE_SESSION_ID };
      try {
        const windows = this.windows;
        if (!windows) await validateSocketPath(this.directory, socketPath);
        let peer: ChromeBrowserPeerIdentity | null = null;
        const response = windows
          ? await windows.withPeer(
              socketPath,
              AbortSignal.timeout(this.requestTimeoutMs),
              (stream) => requestStream(stream, "getInfo", params, this.requestTimeoutMs),
            )
          : await requestSocket(
              socketPath,
              "getInfo",
              params,
              this.requestTimeoutMs,
              this.socketPeerAuthorizer!,
              this.expectedPeerIdentity!,
              {
                onVerifiedSocket: (socket) => {
                  try {
                    peer = this.readBrowserPeer?.(socket) ?? null;
                  } catch {
                    this.onDiagnostic({ code: "browser-peer-attribution-failed" });
                  }
                },
              },
            );
        const info = parseBackendInfo(response, this.authority);
        if (windows && info && !getChromeBrowserFamily(this.authority, info.family)?.windows)
          return null;
        if (!info) return null;
        const application = resolveBrowserApplication(this.authority, info, peer);
        return {
          ...info,
          socketPath,
          ...(application ? { application } : {}),
        } satisfies RegisteredChromeExtension;
      } catch (error) {
        if (!this.windows) failures.add(probeFailureCode(error));
        return null;
      }
    });
    if (this.windows && this.windowsStopped) return this.snapshot();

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
      if (!this.probeFailureCodes.has(code)) this.onDiagnostic({ code });
      probeFailure ??= reason;
    }
    this.probeFailureCodes = failures;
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
