import { spawn } from "node:child_process";
import { once } from "node:events";
import { watch, type FSWatcher } from "node:fs";
import fs from "node:fs/promises";
import net, { type Socket } from "node:net";
import path from "node:path";
import { Duplex, type Readable } from "node:stream";
import { resolveBrowserUseNativePipeDirectory } from "../browser-use-native-pipe-server";
import {
  ChromeExtensionPipeError,
  mapConcurrent,
  type ChromeBrowserPeerIdentity,
  type ChromeExtensionPipeTransport,
  type ChromeNativeHostPeerIdentity,
} from "./ChromeExtensionPipeTransport";

const BRIDGE_ENV = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } as const;
const HANDSHAKE_TIMEOUT_MS = 5_000;
const ATTESTATION_TIMEOUT_MS = 1_000;
const MAX_DISCOVERY_SOCKETS = 1_024;
const DISCOVERY_CONCURRENCY = 8;
const INITIAL_RETRY_MS = 10_000;
const MAX_RETRY_MS = 60_000;
const MAX_HANDSHAKE_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 4 * 1024;
const WATCH_DEBOUNCE_MS = 25;

export interface ChromeHostProcess {
  readonly isRunning: () => boolean;
}

export interface MacChromePipeTransportOptions {
  /** The verified OpenAI-signed Codex Desktop Tools Node image the extension host trusts. */
  readonly nodePath: string;
  readonly addonPath: string;
  readonly bridgeScriptPath: string;
  readonly expectedPeerIdentity: ChromeNativeHostPeerIdentity;
  readonly directory?: string;
  /** The host's process only after full validation, false for foreign peers, null when unreadable. */
  readonly verifyHostPeer: (
    socket: Socket,
    expected: ChromeNativeHostPeerIdentity,
  ) => ChromeHostProcess | false | null;
}

export function isSafeChromeExtensionSocketDirectoryMetadata(
  metadata: { readonly mode: number; readonly uid: number },
  currentUserId: number | undefined,
): boolean {
  if (currentUserId !== undefined && metadata.uid !== currentUserId) return false;
  const sharedWritable = (metadata.mode & 0o022) !== 0;
  return !sharedWritable || (metadata.mode & 0o1000) !== 0;
}

function boundedIdentifier(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 1_024) return null;
  return value.includes("\0") ? null : value;
}

function parseHostIdentity(value: unknown): ChromeNativeHostPeerIdentity | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const signingIdentifier = boundedIdentifier(Reflect.get(value, "signingIdentifier"));
  const teamId = boundedIdentifier(Reflect.get(value, "teamId"));
  return signingIdentifier && teamId ? { signingIdentifier, teamId } : null;
}

function parseBrowserIdentity(value: unknown): ChromeBrowserPeerIdentity | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const bundleId = boundedIdentifier(Reflect.get(value, "bundleId"));
  const teamId = boundedIdentifier(Reflect.get(value, "teamId"));
  const iconPath = boundedIdentifier(Reflect.get(value, "iconPath"));
  return bundleId && teamId && iconPath ? { bundleId, iconPath, teamId } : null;
}

async function validateDirectory(directory: string): Promise<void> {
  const stats = await fs.lstat(directory);
  if (
    !stats.isDirectory() ||
    !isSafeChromeExtensionSocketDirectoryMetadata(stats, process.getuid?.())
  ) {
    throw new ChromeExtensionPipeError(
      "not-extension-host",
      "Chrome extension socket directory is unsafe",
    );
  }
}

async function inspectSocket(endpoint: string) {
  const stats = await fs.lstat(endpoint, { bigint: true }).catch(() => null);
  if (!stats?.isSocket() || (stats.mode & 0o022n) !== 0n) return null;
  const uid = process.getuid?.();
  if (uid !== undefined && stats.uid !== BigInt(uid)) return null;
  // ctime distinguishes a fast recreate that reuses the same inode.
  return { endpoint, identity: `${stats.dev}:${stats.ino}:${stats.ctimeNs}`, ctime: stats.ctimeNs };
}

function isGone(code: unknown): boolean {
  return code === "ENOENT" || code === "ECONNREFUSED";
}

async function validateSocketPath(
  directory: string,
  endpoint: string,
  identity: string,
): Promise<void> {
  if (path.dirname(endpoint) !== directory) {
    throw new ChromeExtensionPipeError(
      "not-extension-host",
      "Chrome extension socket is outside the controlled directory",
    );
  }
  await validateDirectory(directory).catch((error: NodeJS.ErrnoException) => {
    if (!isGone(error.code)) throw error;
    throw new ChromeExtensionPipeError(
      "not-extension-host",
      "Chrome extension socket directory disappeared",
    );
  });
  if ((await inspectSocket(endpoint))?.identity !== identity) {
    throw new ChromeExtensionPipeError(
      "not-extension-host",
      "Chrome extension socket changed or disappeared",
    );
  }
}

type Verdict =
  | ChromeHostProcess
  | "foreign"
  | "stale"
  | { readonly retryAt: number; readonly delay: number };

const isHost = (verdict: Verdict | Promise<Verdict> | undefined): verdict is ChromeHostProcess =>
  typeof verdict === "object" && "isRunning" in verdict;

async function classifySocket(
  endpoint: string,
  options: MacChromePipeTransportOptions,
  signal: AbortSignal,
  delay: number,
): Promise<Verdict> {
  signal.throwIfAborted();
  const socket = net.createConnection(endpoint);
  socket.on("error", () => undefined);
  try {
    await once(socket, "connect", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(ATTESTATION_TIMEOUT_MS)]),
    });
    const host = options.verifyHostPeer(socket, options.expectedPeerIdentity);
    if (host !== null) return host || "foreign";
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && "code" in error && isGone(error.code)) return "stale";
  } finally {
    socket.destroy();
  }
  return { retryAt: Date.now() + delay, delay };
}

function readHandshake(stream: Readable, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const finish = (outcome: { readonly error?: unknown; readonly value?: unknown }): void => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      if (outcome.error !== undefined) reject(outcome.error);
      else resolve(outcome.value);
    };
    const onAbort = () =>
      finish({
        error: new ChromeExtensionPipeError(
          "probe-timeout",
          "Chrome extension peer connection timed out",
        ),
      });
    const onEnd = () =>
      finish({
        error: new ChromeExtensionPipeError(
          "peer-closed",
          "Chrome extension host closed before attesting the connection",
        ),
      });
    const onError = (error: unknown) => finish({ error });
    const timeout = setTimeout(
      () =>
        finish({
          error: new ChromeExtensionPipeError(
            "probe-timeout",
            "Chrome extension peer bridge did not connect in time",
          ),
        }),
      HANDSHAKE_TIMEOUT_MS,
    );
    timeout.unref();
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const newline = buffer.indexOf("\n");
      if (newline < 0) {
        if (buffer.byteLength > MAX_HANDSHAKE_BYTES) {
          finish({
            error: new ChromeExtensionPipeError(
              "probe-failed",
              "Chrome extension peer bridge handshake is too large",
            ),
          });
        }
        return;
      }
      stream.pause();
      const line = buffer.subarray(0, newline).toString("utf8");
      const rest = buffer.subarray(newline + 1);
      if (rest.byteLength > 0) stream.unshift(rest);
      try {
        finish({ value: JSON.parse(line) as unknown });
      } catch {
        finish({
          error: new ChromeExtensionPipeError(
            "probe-failed",
            "Chrome extension peer bridge handshake is invalid",
          ),
        });
      }
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", onError);
    stream.resume();
  });
}

async function openVerifiedPeer<T>(input: {
  readonly addonPath: string;
  readonly endpoint: string;
  readonly expectedPeerIdentity: ChromeNativeHostPeerIdentity;
  readonly nodePath: string;
  readonly bridgeScriptPath: string;
  readonly signal: AbortSignal;
  readonly use: (stream: Duplex, browser: ChromeBrowserPeerIdentity | null) => Promise<T>;
}): Promise<T> {
  if (input.signal.aborted) {
    throw new ChromeExtensionPipeError(
      "probe-timeout",
      "Chrome extension peer connection timed out",
    );
  }
  try {
    await fs.access(input.bridgeScriptPath);
  } catch {
    throw new ChromeExtensionPipeError(
      "probe-failed",
      "Chrome extension peer bridge is unavailable",
    );
  }

  const child = spawn(input.nodePath, [input.bridgeScriptPath, input.addonPath, input.endpoint], {
    env: BRIDGE_ENV,
    signal: input.signal,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    if (stderr.length >= MAX_STDERR_BYTES) return;
    stderr += chunk.slice(0, MAX_STDERR_BYTES - stderr.length);
  });
  let spawnError: Error | null = null;
  child.stdin.on("error", () => undefined);
  child.stdout.on("error", () => undefined);
  child.on("error", (error) => {
    spawnError = error;
  });

  let stream: Duplex | null = null;
  try {
    let raw: unknown;
    try {
      raw = await readHandshake(child.stdout, input.signal);
    } catch (error) {
      if (error instanceof ChromeExtensionPipeError) throw error;
      if (input.signal.aborted) {
        throw new ChromeExtensionPipeError(
          "probe-timeout",
          "Chrome extension peer connection timed out",
        );
      }
      if (spawnError !== null || stderr.length > 0) {
        const detail = stderr.trim().split("\n")[0]?.slice(0, 120);
        throw new ChromeExtensionPipeError(
          "probe-failed",
          detail
            ? `Chrome extension peer bridge failed (${detail})`
            : "Chrome extension peer bridge did not start",
        );
      }
      throw new ChromeExtensionPipeError(
        "peer-closed",
        "Chrome extension host closed the peer bridge before attesting it",
      );
    }
    const handshake =
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : null;
    if (!handshake || handshake.version !== 1) {
      throw new ChromeExtensionPipeError(
        "probe-failed",
        "Chrome extension peer bridge handshake is invalid",
      );
    }
    if ("connectError" in handshake) {
      throw new ChromeExtensionPipeError(
        isGone(handshake.connectError) ? "not-extension-host" : "probe-failed",
        "Chrome extension peer bridge could not connect",
      );
    }
    const host = parseHostIdentity(handshake.host);
    if (!host) {
      throw new ChromeExtensionPipeError(
        "probe-failed",
        "Chrome extension host identity is unavailable",
      );
    }
    if (
      host.teamId !== input.expectedPeerIdentity.teamId ||
      host.signingIdentifier !== input.expectedPeerIdentity.signingIdentifier
    ) {
      throw new ChromeExtensionPipeError(
        "peer-rejected",
        "Chrome extension host signature changed",
      );
    }
    stream = Duplex.from({ readable: child.stdout, writable: child.stdin }) as Duplex;
    stream.on("error", () => undefined);
    return await input.use(stream, parseBrowserIdentity(handshake.browser));
  } finally {
    stream?.destroy();
    child.stdin.destroy();
    child.kill("SIGTERM");
  }
}

function watchPipeDirectory(directory: string, listener: () => void): () => void {
  let disposed = false;
  let timer: NodeJS.Timeout | null = null;
  let directoryWatcher: FSWatcher | null = null;
  let parentWatcher: FSWatcher | null = null;

  const schedule = (): void => {
    if (disposed || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      if (disposed) return;
      arm();
      listener();
    }, WATCH_DEBOUNCE_MS);
    timer.unref();
  };
  const arm = (): void => {
    if (disposed) return;
    directoryWatcher?.close();
    parentWatcher?.close();
    try {
      directoryWatcher = watch(directory, { persistent: false }, schedule);
      directoryWatcher.once("error", () => {
        directoryWatcher?.close();
        directoryWatcher = null;
      });
    } catch {
      directoryWatcher = null;
    }
    try {
      const expectedName = path.basename(directory);
      parentWatcher = watch(path.dirname(directory), { persistent: false }, (_event, fileName) => {
        if (fileName !== null && fileName.toString() !== expectedName) return;
        schedule();
      });
      parentWatcher.once("error", () => {
        parentWatcher?.close();
        parentWatcher = null;
      });
    } catch {
      parentWatcher = null;
    }
  };
  arm();
  return () => {
    disposed = true;
    if (timer !== null) clearTimeout(timer);
    directoryWatcher?.close();
    parentWatcher?.close();
  };
}

export function createMacChromePipeTransport(
  options: MacChromePipeTransportOptions,
): ChromeExtensionPipeTransport {
  const directory = path.resolve(
    options.directory ?? resolveBrowserUseNativePipeDirectory("darwin"),
  );
  const cache = new Map<string, { identity: string; verdict: Verdict | Promise<Verdict> }>();

  // Registries may share a transport. Publish the pending lookup before yielding so
  // even overlapping discoveries make just one in-process connection to the host.
  async function classify(
    endpoint: string,
    identity: string,
    signal: AbortSignal,
  ): Promise<Verdict> {
    signal.throwIfAborted();
    const cached = cache.get(endpoint);
    const previous = cached?.identity === identity ? cached.verdict : undefined;
    if (typeof previous === "string" || previous instanceof Promise) return previous;
    if (isHost(previous)) {
      if (previous.isRunning()) return previous;
      // A host that ends often leaves its socket behind.
      cache.set(endpoint, { identity, verdict: "stale" });
      return "stale";
    }
    if (previous && previous.retryAt > Date.now()) return previous;
    const delay = previous ? Math.min(MAX_RETRY_MS, previous.delay * 2) : INITIAL_RETRY_MS;
    const pending = classifySocket(endpoint, options, signal, delay);
    cache.set(endpoint, { identity, verdict: pending });
    try {
      const verdict = await pending;
      if (cache.get(endpoint)?.verdict === pending) cache.set(endpoint, { identity, verdict });
      return verdict;
    } catch (error) {
      if (cache.get(endpoint)?.verdict === pending) cache.delete(endpoint);
      throw error;
    }
  }

  return {
    discover: async (signal, names) => {
      signal.throwIfAborted();
      await validateDirectory(directory);
      const present = new Set(await fs.readdir(directory));
      for (const endpoint of cache.keys()) {
        if (!present.has(path.basename(endpoint))) cache.delete(endpoint);
      }

      const entries = await mapConcurrent(
        [...present].filter((name) => !names || names.has(name)),
        DISCOVERY_CONCURRENCY,
        async (name) => {
          signal.throwIfAborted();
          return inspectSocket(path.join(directory, name));
        },
      );
      const sockets = entries.filter((entry) => entry !== null);
      if (sockets.length > MAX_DISCOVERY_SOCKETS) {
        sockets.sort((a, b) => Number(b.ctime - a.ctime));
        sockets.length = MAX_DISCOVERY_SOCKETS;
      }

      const verdicts = await mapConcurrent(
        sockets,
        DISCOVERY_CONCURRENCY,
        ({ endpoint, identity }) => classify(endpoint, identity, signal),
      );
      signal.throwIfAborted();
      return {
        endpoints: sockets
          .filter((_, index) => isHost(verdicts[index]))
          .map(({ endpoint, identity }) => ({ path: endpoint, identity })),
        retryPending: verdicts.some((verdict) => typeof verdict !== "string" && !isHost(verdict)),
      };
    },
    subscribe: (listener) => watchPipeDirectory(directory, listener),
    withPeer: async (endpoint, signal, use) => {
      signal.throwIfAborted();
      const host = cache.get(endpoint);
      if (!isHost(host?.verdict)) {
        throw new ChromeExtensionPipeError(
          "not-extension-host",
          "Chrome extension host is no longer available",
        );
      }
      try {
        await validateSocketPath(directory, endpoint, host.identity);
        return await openVerifiedPeer({ ...options, endpoint, signal, use });
      } catch (error) {
        if (
          error instanceof ChromeExtensionPipeError &&
          error.code === "not-extension-host" &&
          cache.get(endpoint) === host
        ) {
          cache.set(endpoint, { identity: host.identity, verdict: "stale" });
        }
        throw error;
      }
    },
  };
}
