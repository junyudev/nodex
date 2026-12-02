import { spawn } from "node:child_process";
import { watch, type FSWatcher } from "node:fs";
import fs from "node:fs/promises";
import net, { type Socket } from "node:net";
import path from "node:path";
import { Duplex, type Readable } from "node:stream";
import { resolveBrowserUseNativePipeDirectory } from "../browser-use-native-pipe-server";
import {
  ChromeExtensionPipeError,
  type ChromeBrowserPeerIdentity,
  type ChromeExtensionPipeTransport,
  type ChromeNativeHostPeerIdentity,
} from "./ChromeExtensionPipeTransport";

const BRIDGE_ENV = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } as const;
const HANDSHAKE_TIMEOUT_MS = 5_000;
const ATTESTATION_TIMEOUT_MS = 1_000;
const MAX_HANDSHAKE_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 4 * 1024;
const WATCH_DEBOUNCE_MS = 25;

export interface MacChromePipeTransportOptions {
  /** The verified OpenAI-signed Codex Desktop Tools Node image the extension host trusts. */
  readonly nodePath: string;
  readonly addonPath: string;
  readonly bridgeScriptPath: string;
  readonly expectedPeerIdentity: ChromeNativeHostPeerIdentity;
  readonly directory?: string;
  /** Reads the connected peer in-process so mismatched sockets never spawn the signed bridge. */
  readonly readHostPeer?: (socket: Socket) => ChromeNativeHostPeerIdentity | null;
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

async function validateSocketPath(directory: string, socketPath: string): Promise<void> {
  const resolvedDirectory = path.resolve(directory);
  const resolvedSocket = path.resolve(socketPath);
  if (path.dirname(resolvedSocket) !== resolvedDirectory) {
    throw new ChromeExtensionPipeError(
      "unsafe-socket",
      "Chrome extension socket escaped the controlled directory",
    );
  }

  const [directoryStats, socketStats] = await Promise.all([
    fs.lstat(resolvedDirectory),
    fs.lstat(resolvedSocket),
  ]);
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
    throw new ChromeExtensionPipeError(
      "unsafe-socket",
      "Chrome extension socket directory is invalid",
    );
  }
  if (!socketStats.isSocket() || socketStats.isSymbolicLink()) {
    throw new ChromeExtensionPipeError(
      "unsafe-socket",
      "Chrome extension endpoint is not a Unix socket",
    );
  }
  const currentUserId = process.getuid?.();
  if (!isSafeChromeExtensionSocketDirectoryMetadata(directoryStats, currentUserId)) {
    throw new ChromeExtensionPipeError(
      "unsafe-socket",
      "Chrome extension socket directory has unsafe ownership or permissions",
    );
  }
  if (currentUserId !== undefined && socketStats.uid !== currentUserId) {
    throw new ChromeExtensionPipeError(
      "unsafe-socket",
      "Chrome extension endpoint is owned by another user",
    );
  }
  if ((socketStats.mode & 0o022) !== 0) {
    throw new ChromeExtensionPipeError(
      "unsafe-socket",
      "Chrome extension endpoint has unsafe write permissions",
    );
  }
}

function authorizeHost(
  host: ChromeNativeHostPeerIdentity | null,
  expected: ChromeNativeHostPeerIdentity,
): ChromeNativeHostPeerIdentity {
  if (host?.teamId !== expected.teamId) {
    throw new ChromeExtensionPipeError(
      "peer-rejected",
      "Chrome extension pipe peer signing team does not match the native host",
    );
  }
  if (host.signingIdentifier !== expected.signingIdentifier) {
    throw new ChromeExtensionPipeError(
      "peer-rejected",
      "Chrome extension pipe peer signing identifier does not match the native host",
    );
  }
  return host;
}

function sameHost(
  host: ChromeNativeHostPeerIdentity,
  expected: ChromeNativeHostPeerIdentity,
): boolean {
  return host.teamId === expected.teamId && host.signingIdentifier === expected.signingIdentifier;
}

/**
 * Attests the socket's peer before paying for a signed Node process. The host
 * only requires that identity be read from the connected socket, which the
 * in-process addon does without sending a frame the host would reject.
 */
async function attestCandidate(input: {
  readonly endpoint: string;
  readonly expected: ChromeNativeHostPeerIdentity;
  readonly readHostPeer: (socket: Socket) => ChromeNativeHostPeerIdentity | null;
  readonly signal: AbortSignal;
}): Promise<void> {
  const socket = net.createConnection(input.endpoint);
  socket.on("error", () => undefined);
  try {
    await new Promise<void>((resolve, reject) => {
      let timeout: NodeJS.Timeout | null = null;
      const finish = (error?: unknown): void => {
        if (timeout !== null) clearTimeout(timeout);
        input.signal.removeEventListener("abort", onAbort);
        socket.off("connect", onConnect);
        socket.off("error", onError);
        if (error !== undefined) reject(error);
        else resolve();
      };
      const onConnect = () => finish();
      const onAbort = () =>
        finish(
          new ChromeExtensionPipeError(
            "probe-timeout",
            "Chrome extension peer attestation timed out",
          ),
        );
      const onError = (error: NodeJS.ErrnoException) =>
        finish(
          new ChromeExtensionPipeError(
            error.code === "ENOENT" || error.code === "ECONNREFUSED"
              ? "stale-socket"
              : "probe-failed",
            "Chrome extension peer could not be attested",
          ),
        );
      timeout = setTimeout(
        () =>
          finish(
            new ChromeExtensionPipeError(
              "probe-timeout",
              "Chrome extension peer attestation timed out",
            ),
          ),
        ATTESTATION_TIMEOUT_MS,
      );
      timeout.unref();
      if (input.signal.aborted) {
        onAbort();
        return;
      }
      input.signal.addEventListener("abort", onAbort, { once: true });
      socket.once("connect", onConnect);
      socket.once("error", onError);
    });

    let host: ChromeNativeHostPeerIdentity | null = null;
    try {
      host = input.readHostPeer(socket);
    } catch {
      host = null;
    }
    if (host && !sameHost(host, input.expected)) {
      throw new ChromeExtensionPipeError(
        "not-native-host",
        "Chrome extension socket belongs to a different host",
      );
    }
  } finally {
    socket.destroy();
  }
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
  readonly directory: string;
  readonly endpoint: string;
  readonly expectedPeerIdentity: ChromeNativeHostPeerIdentity;
  readonly nodePath: string;
  readonly readHostPeer?: (socket: Socket) => ChromeNativeHostPeerIdentity | null;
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
  await validateSocketPath(input.directory, input.endpoint);

  if (input.readHostPeer) {
    await attestCandidate({
      endpoint: input.endpoint,
      expected: input.expectedPeerIdentity,
      readHostPeer: input.readHostPeer,
      signal: input.signal,
    });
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
    authorizeHost(parseHostIdentity(handshake.host), input.expectedPeerIdentity);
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
  // A socket's peer is fixed for its lifetime, so one successful attestation
  // keeps later health checks to the single connection the bridge needs. Key by
  // device and inode so a recreated socket at the same path is attested again.
  const attestedEndpoints = new Map<string, string>();
  return {
    enumerate: async (limit) => {
      const directoryStats = await fs.lstat(directory);
      const currentUserId = process.getuid?.();
      if (
        !directoryStats.isDirectory() ||
        directoryStats.isSymbolicLink() ||
        !isSafeChromeExtensionSocketDirectoryMetadata(directoryStats, currentUserId)
      ) {
        throw new ChromeExtensionPipeError(
          "unsafe-socket",
          "Chrome extension socket directory failed ownership checks",
        );
      }
      const endpoints = (await fs.readdir(directory))
        .sort()
        .slice(0, limit)
        .map((name) => path.join(directory, name));
      const present = new Set(endpoints);
      for (const endpoint of attestedEndpoints.keys()) {
        if (!present.has(endpoint)) attestedEndpoints.delete(endpoint);
      }
      return endpoints;
    },
    subscribe: (listener) => watchPipeDirectory(directory, listener),
    withPeer: async (endpoint, signal, use) => {
      // Include the inode change time: the filesystem can reuse an inode for a
      // socket recreated at the same path, but the recreated file has a new
      // ctime. Without it a fast recreate would reuse a stale attestation.
      const socketIdentity = await fs.lstat(endpoint, { bigint: true }).then(
        (stats) => `${stats.dev}:${stats.ino}:${stats.ctimeNs}`,
        () => null,
      );
      const shouldAttest =
        options.readHostPeer !== undefined &&
        (socketIdentity === null || attestedEndpoints.get(endpoint) !== socketIdentity);
      try {
        const result = await openVerifiedPeer({
          addonPath: options.addonPath,
          bridgeScriptPath: options.bridgeScriptPath,
          directory,
          endpoint,
          expectedPeerIdentity: options.expectedPeerIdentity,
          nodePath: options.nodePath,
          ...(shouldAttest && options.readHostPeer ? { readHostPeer: options.readHostPeer } : {}),
          signal,
          use,
        });
        if (shouldAttest && socketIdentity !== null) {
          attestedEndpoints.set(endpoint, socketIdentity);
        }
        return result;
      } catch (error) {
        attestedEndpoints.delete(endpoint);
        throw error;
      }
    },
  };
}
