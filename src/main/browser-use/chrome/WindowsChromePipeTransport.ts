import { lstat } from "node:fs/promises";
import path from "node:path";
import * as Effect from "effect/Effect";
import type { ScopedCallbackRuntime } from "../../app/ScopedCallbackRuntime";
import type { WindowsDesktopToolsService } from "../../platform/node/WindowsDesktopTools";
import { WindowsChromeHostRejected } from "./WindowsChromeNativeHost";
import {
  ChromeExtensionPipeError,
  type ChromeExtensionPipeTransport,
} from "./ChromeExtensionPipeTransport";

const WINDOWS_CHROME_PIPE_PREFIX = "codex-browser-use";
const maxVerifiedImages = 64;
const normalizeImagePath = (image: string) => path.win32.normalize(image).toLowerCase();

async function imageVersion(image: string) {
  const stats = await lstat(image, { bigint: true });
  if (!stats.isFile()) throw new Error("Browser extension pipe image is not a regular file");
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
}

export function createWindowsChromePipeTransport(options: {
  readonly callbacks: ScopedCallbackRuntime["Service"];
  readonly native: WindowsDesktopToolsService;
  readonly nativeHostPath: string;
  readonly verifyHost: () => Promise<void>;
  readonly verifyForeignHost: (image: string, signal: AbortSignal) => Promise<void>;
}): ChromeExtensionPipeTransport {
  const { callbacks, native, nativeHostPath, verifyHost, verifyForeignHost } = options;
  const ownImage = normalizeImagePath(nativeHostPath);
  const foreignPipes = new Set<string>();
  const verifiedImages = new Map<string, string>();
  const authorize = async (endpoint: string, image: string, signal: AbortSignal) => {
    if (!path.win32.isAbsolute(image))
      throw new Error("Browser extension pipe image path is not absolute");
    const key = normalizeImagePath(image);
    const version = await imageVersion(image);
    if (verifiedImages.get(key) === version) return;
    verifiedImages.delete(key);

    const ownCopy =
      key === ownImage &&
      (image === nativeHostPath ||
        (await imageVersion(nativeHostPath).catch(() => null)) === version);
    if (ownCopy) await verifyHost();
    else
      await verifyForeignHost(image, signal).catch((error: unknown) => {
        if (!(error instanceof WindowsChromeHostRejected)) throw error;
        foreignPipes.add(endpoint);
        throw new ChromeExtensionPipeError("not-extension-host", error.message);
      });
    if ((await imageVersion(image)) !== version)
      throw new Error("Browser extension pipe image changed during verification");

    verifiedImages.set(key, version);
    const oldest = verifiedImages.keys().next().value;
    if (verifiedImages.size > maxVerifiedImages && oldest !== undefined)
      verifiedImages.delete(oldest);
  };

  return {
    discover: async (signal, names) => {
      const prefix = `\\\\.\\pipe\\${WINDOWS_CHROME_PIPE_PREFIX}`;
      const present = new Set(
        await callbacks.runPromise(native.enumeratePipes(WINDOWS_CHROME_PIPE_PREFIX), { signal }),
      );
      for (const endpoint of foreignPipes) {
        if (!present.has(endpoint)) foreignPipes.delete(endpoint);
      }
      return {
        // Windows removes a pipe with its process, and each host names its own.
        endpoints: [...present]
          .filter(
            (endpoint) =>
              endpoint.toLowerCase().startsWith(prefix) &&
              /^[a-z0-9_.-]*$/iu.test(endpoint.slice(prefix.length)) &&
              (!names || names.has(path.win32.basename(endpoint))) &&
              !foreignPipes.has(endpoint),
          )
          .map((endpoint) => ({ path: endpoint, identity: endpoint })),
      };
    },
    withPeer: (endpoint, signal, use) =>
      callbacks.runPromise(
        Effect.gen(function* () {
          const { peer, stream } = yield* native.connectPipe(endpoint);
          // The native service holds the process handle for the connection lifetime.
          // Keep a listener attached even if authorization rejects before any request.
          stream.on("error", () => undefined);
          return yield* Effect.tryPromise({
            try: async () => {
              await authorize(endpoint, peer.imagePath, signal);
              signal.throwIfAborted();
              return use(stream, null);
            },
            catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
          });
        }).pipe(Effect.scoped),
        { signal },
      ),
  };
}
