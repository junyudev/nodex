import { WebContentsDestructionSubscriptions } from "../platform/electron/WebContentsDestructionSubscriptions";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type {
  IpcMainEvent,
  NativeImage,
  Net,
  Session,
  WebContents,
  WebPreferences,
} from "electron";
import type { CommandKeymapState } from "../../shared/command-keybindings";
import { installMcpAppGuestShortcuts, makeMcpAppGuestShortcuts } from "./mcp-app-guest-shortcuts";
import type { BackendLogger } from "../logging/logger";
import {
  MCP_APP_LOCAL_DOCUMENT_CHANNEL,
  MCP_APP_LOCAL_SANDBOX_SCHEME,
  MCP_APP_SANDBOX_HOST_MESSAGE_CHANNEL,
  MCP_APP_SANDBOX_PARTITION_PREFIX,
  MCP_APP_SANDBOX_REMOTE_HOST,
  MCP_APP_SANDBOX_SCHEME,
  buildLocalMcpAppContentOrigin,
  buildLocalMcpAppContentUrl,
  buildMcpAppModPartition,
  parseMcpAppModPartition,
  parseMcpAppSandboxGuestInitMessage,
  parseMcpAppSandboxSourceUrl,
  type McpAppSandboxHostInitMessage,
  type ParsedMcpAppSandboxSource,
} from "../../shared/mcp-app/mcp-app-sandbox-contract";
import {
  localMcpAppHtmlResponse,
  localMcpAppShellResponse,
  readLocalMcpAppDocument,
} from "./mcp-app-local-document";
import {
  type McpAppSandboxCacheState,
  type McpAppSandboxProtocolCache,
} from "./mcp-app-sandbox-protocol";
import {
  decideMcpAppWebviewAttachment,
  isMcpAppSandboxPartition,
} from "./mcp-app-webview-attachment-policy";

import {
  denyGuestPermissionsAndDownloads,
  forceIsolatedGuestPreferences,
  isSameGuestDocument,
  lockGuestNavigation,
  trackGuestUserGesture,
} from "../guests/isolated-guest-policy";

import {
  clearGuestSessionData,
  makeGuestSessionPool,
  retireGuestSession,
  type GuestSessionLease,
  type GuestSessionPool,
} from "../guests/guest-session-pool";

const PENDING_ATTACHMENT_TTL_MS = 30_000;

export class McpAppSandboxCaptureError extends Schema.TaggedError<McpAppSandboxCaptureError>()(
  "McpAppSandboxCaptureError",
  {
    reason: Schema.Literals(["unavailable", "failed", "retired"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}
export class McpAppSandboxDataError extends Schema.TaggedError<McpAppSandboxDataError>()(
  "McpAppSandboxDataError",
  {
    reason: Schema.Literals(["unavailable", "failed"]),
  },
) {}

type McpAppPartition = {
  readonly logicalPartition: string;
  guests: number;
} & (
  | { readonly kind: "pooled"; readonly lease: GuestSessionLease }
  | { readonly kind: "mod"; readonly lease: Pick<GuestSessionLease, "partition" | "session"> }
);

interface OwnedMcpAppAttachment {
  readonly ownerWebContents: WebContents;
  readonly partition: McpAppPartition;
  readonly instanceId: number | string | undefined;
  readonly initId: string;
  readonly origin: string;
  readonly sandboxId: string;
  readonly skybridgeCacheState: McpAppSandboxCacheState | undefined;
  readonly source: ParsedMcpAppSandboxSource;
  readonly sourceUrl: string;
}

interface AttachedMcpAppGuest extends OwnedMcpAppAttachment {
  guest: WebContents;
  gesture?: ReturnType<typeof trackGuestUserGesture>;
  active: boolean;
  shortcuts?: ReturnType<typeof installMcpAppGuestShortcuts>;
  presentationRevision: number;
  releaseDestruction: () => void;
}

interface PendingMcpAppAttachment {
  cancelExpiration: () => void;
  releaseDestruction: () => void;
  guest?: WebContents;
  state: OwnedMcpAppAttachment;
}

export interface McpAppSandboxScheduler {
  readonly schedule: (delayMs: number, task: () => void) => () => void;
}

export interface McpAppSandboxHostOptions {
  allowLocalDevelopment: boolean;
  applicationName: string;
  fetch?: Net["fetch"];
  guestPreloadPath: string;
  locale: string;
  logger: BackendLogger;
  platform: NodeJS.Platform;
  preferredSystemLanguages: readonly string[];
}

export interface McpAppSandboxPlatform {
  readonly defaultSession: Session;
  readonly fromPartition: (partition: string) => Session;
  readonly allContents: () => readonly WebContents[];
  readonly onGuestCreated: (listener: (guest: WebContents) => void) => () => void;
  readonly listStoredModPartitions: Effect.Effect<string[], McpAppSandboxDataError>;
  readonly onGuestMessage: (
    listener: (event: IpcMainEvent, rawMessage: unknown) => void,
  ) => () => void;
  readonly showGuestContextMenu: (owner: WebContents, guest: WebContents) => void;
}

export interface McpAppSandboxHost {
  readonly handleDidAttach: (guest: WebContents) => boolean;
  readonly handleWillAttach: (
    event: Electron.Event,
    webPreferences: WebPreferences,
    rawParams: McpWebviewParams,
  ) => void;
  readonly handlesPartition: (partition: string | null | undefined) => boolean;
}

export interface McpAppSandboxController {
  readonly configureGuestShortcuts: (keymap: CommandKeymapState) => void;
  readonly appDataAvailable: () => boolean;
  readonly clearAppData: Effect.Effect<void, McpAppSandboxDataError>;
  /** Run after retiring the Mod's views so a closing view cannot repopulate storage. */
  readonly clearModViewStorage: (modId: string) => Effect.Effect<void, McpAppSandboxDataError>;
  readonly createHost: (owner: WebContents) => McpAppSandboxHost;
  readonly consumeUserGesture: (owner: WebContents, sandboxId: string, initId?: string) => boolean;
  readonly releaseGuest: (owner: WebContents, sandboxId: string, initId: string) => boolean;
  readonly setGuestPresentation: (
    owner: WebContents,
    sandboxId: string,
    initId: string,
    active: boolean,
    revision: number,
  ) => boolean;
  readonly captureImage: (
    owner: WebContents,
    sandboxId: string,
    initId: string,
  ) => Effect.Effect<NativeImage, McpAppSandboxCaptureError>;
}

export interface McpWebviewParams {
  nodeintegration?: string;
  partition?: string;
  instanceId?: number | string;
  preload?: string;
  src?: string;
  webpreferences?: string;
}

function isSandboxHostUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const hostname = new URL(value).hostname;
    return (
      hostname === MCP_APP_SANDBOX_REMOTE_HOST ||
      hostname.endsWith(`.${MCP_APP_SANDBOX_REMOTE_HOST}`)
    );
  } catch {
    return false;
  }
}

function isLoopbackHttpUrl(url: URL): boolean {
  if (url.protocol !== "http:" && url.protocol !== "ws:") return false;
  return url.hostname === "localhost";
}

export function isAllowedMcpAppSandboxRequestUrl(
  value: string,
  options: { allowLocalDevelopment: boolean },
): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === `${MCP_APP_SANDBOX_SCHEME}:`) {
      return (
        url.hostname === MCP_APP_SANDBOX_REMOTE_HOST ||
        url.hostname.endsWith(`.${MCP_APP_SANDBOX_REMOTE_HOST}`)
      );
    }
    if (["about:", "blob:", "data:", "devtools:", "https:", "wss:"].includes(url.protocol)) {
      return true;
    }
    return options.allowLocalDevelopment && isLoopbackHttpUrl(url);
  } catch {
    return false;
  }
}

function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function stripElectronProductTokens(userAgent: string, applicationName: string): string {
  return ["Electron", applicationName]
    .filter(Boolean)
    .reduce(
      (value, product) =>
        value.replace(new RegExp(`\\s${escapeRegularExpression(product)}/[^\\s]+`, "gu"), ""),
      userAgent,
    )
    .replace(/\s{2,}/gu, " ")
    .trim();
}

function preferredAcceptLanguage(
  preferredSystemLanguages: readonly string[],
  locale: string,
): string {
  return (preferredSystemLanguages.length > 0 ? preferredSystemLanguages : [locale])
    .map((language, index) =>
      index === 0 ? language : `${language};q=${Math.max(1 - index * 0.1, 0.1).toFixed(1)}`,
    )
    .join(",");
}

function setRequestHeader(headers: Record<string, string>, name: string, value: string): void {
  const existingName = Object.keys(headers).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  if (existingName && existingName !== name) delete headers[existingName];
  headers[name] = value;
}

function rewriteSandboxRequestHeaders(
  headers: Record<string, string>,
  userAgent: string,
  identity: Pick<
    McpAppSandboxHostOptions,
    "applicationName" | "locale" | "platform" | "preferredSystemLanguages"
  >,
): Record<string, string> {
  const rewritten = { ...headers };
  const sanitizedUserAgent = stripElectronProductTokens(userAgent, identity.applicationName);
  setRequestHeader(rewritten, "User-Agent", sanitizedUserAgent);
  setRequestHeader(
    rewritten,
    "Accept-Language",
    preferredAcceptLanguage(identity.preferredSystemLanguages, identity.locale),
  );
  const chromiumMajor = /\b(?:Chrome|Chromium)\/(\d+)\./u.exec(sanitizedUserAgent)?.[1];
  if (chromiumMajor) {
    setRequestHeader(
      rewritten,
      "sec-ch-ua",
      `"Chromium";v="${chromiumMajor}", "Google Chrome";v="${chromiumMajor}", "Not=A?Brand";v="24"`,
    );
  }
  setRequestHeader(rewritten, "sec-ch-ua-mobile", "?0");
  const platform =
    identity.platform === "darwin"
      ? '"macOS"'
      : identity.platform === "win32"
        ? '"Windows"'
        : '"Linux"';
  setRequestHeader(rewritten, "sec-ch-ua-platform", platform);
  return rewritten;
}

function isBlockedSandboxSubframeUrl(value: string): boolean {
  try {
    return !["about:", "blob:", "data:", "http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return true;
  }
}

/** Internal synchronous state machine; only the scoped factory may construct it. */
class McpAppSandboxControllerState {
  readonly #pool: GuestSessionPool;
  readonly #partitions = new Map<string, McpAppPartition>();
  readonly #retiring = new Set<Promise<boolean>>();
  readonly #quarantined = new Set<Session>();
  readonly #manualClears = new Map<Session, Promise<void>>();
  readonly #localDocuments = new Map<
    string,
    { session: Session; document: ReturnType<typeof readLocalMcpAppDocument> }
  >();
  readonly #hosts = new Set<McpAppSandboxHostState>();
  readonly #hostsByGuestId = new Map<number, McpAppSandboxHostState>();
  readonly #options: McpAppSandboxHostOptions;
  readonly #pendingBySession = new Map<Session, Set<PendingMcpAppAttachment>>();
  readonly #protocolCache: McpAppSandboxProtocolCache;
  readonly #platform: McpAppSandboxPlatform;
  #shortcutKeymap: CommandKeymapState | undefined;
  #guestShortcuts: ReturnType<typeof makeMcpAppGuestShortcuts> | undefined;
  #installed = false;
  #releaseGuestCreated: (() => void) | null = null;
  #releaseGuestMessage: (() => void) | null = null;

  readonly #onGuestCreated = (guest: WebContents): void => {
    const entries = this.#pendingBySession.get(guest.session);
    if (!entries) return;
    // Electron creates the native guest synchronously after will-attach-webview.
    // viewInstanceId is only assigned later, so bind the latest unbound admission for its owner.
    const pending = [...entries]
      .reverse()
      .find(
        ({ state, guest: existing }) =>
          !existing && state.ownerWebContents === guest.hostWebContents,
      );
    if (!pending) return;
    pending.guest = guest;
    pending.releaseDestruction = this.rendererDestruction.subscribe(guest, () =>
      this.#retirePending(pending),
    );
  };

  readonly #onGuestMessage = (event: IpcMainEvent, rawMessage: unknown): void => {
    this.#hostsByGuestId.get(event.sender.id)?.handleGuestMessage(event, rawMessage);
  };

  constructor(
    options: McpAppSandboxHostOptions,
    protocolCache: McpAppSandboxProtocolCache,
    private readonly scheduler: McpAppSandboxScheduler,
    readonly rendererDestruction: WebContentsDestructionSubscriptions["Service"],
    platform: McpAppSandboxPlatform,
  ) {
    this.#options = options;
    this.#protocolCache = protocolCache;
    this.#platform = platform;
    this.#pool = makeGuestSessionPool(MCP_APP_SANDBOX_PARTITION_PREFIX, platform.fromPartition);
  }

  install(): void {
    if (this.#installed) return;
    this.#installed = true;
    this.#releaseGuestCreated = this.#platform.onGuestCreated(this.#onGuestCreated);
    this.#releaseGuestMessage = this.#platform.onGuestMessage(this.#onGuestMessage);
    const defaultSession = this.#platform.defaultSession;
    defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const frame = details.frame;
      const requestHeaders = details.requestHeaders;
      const originHeader = Object.entries(requestHeaders).find(
        ([name]) => name.toLowerCase() === "origin",
      )?.[1];
      const refererHeader = Object.entries(requestHeaders).find(
        ([name]) => name.toLowerCase() === "referer",
      )?.[1];
      const belongsToSandbox =
        isSandboxHostUrl(frame?.origin) ||
        isSandboxHostUrl(frame?.url) ||
        isSandboxHostUrl(details.url) ||
        isSandboxHostUrl(originHeader) ||
        isSandboxHostUrl(refererHeader);
      callback({
        requestHeaders: belongsToSandbox
          ? rewriteSandboxRequestHeaders(
              requestHeaders,
              defaultSession.getUserAgent(),
              this.#options,
            )
          : requestHeaders,
      });
    });
  }

  createHost(owner: WebContents): McpAppSandboxHost {
    if (!this.#installed) throw new Error("MCP App sandbox coordinator is not installed");
    if (owner.isDestroyed()) throw new Error("MCP App sandbox owner is unavailable");
    const host = new McpAppSandboxHostState(
      this,
      owner,
      this.#options,
      this.#platform.showGuestContextMenu,
    );
    this.#hosts.add(host);
    return host;
  }
  appDataAvailable(): boolean {
    return this.#installed;
  }

  /** Idle Sessions have already been cleared. A lease cannot be reused during a manual clear. */
  clearAppData(): Effect.Effect<void, McpAppSandboxDataError> {
    return Effect.suspend(() => {
      if (!this.#installed)
        return Effect.fail(new McpAppSandboxDataError({ reason: "unavailable" }));
      const retirements = [...this.#retiring];
      const partitions = new Set(this.#partitions.keys());
      const sessions = [...this.#partitions.values()].map(({ lease }) => lease.session);
      const clears = Promise.allSettled(
        [...sessions, ...this.#quarantined].map(this.#clearSession),
      );
      const storedClears = this.#platform.listStoredModPartitions.pipe(
        Effect.flatMap((stored) =>
          Effect.promise(() =>
            Promise.allSettled(
              stored
                .filter((partition) => !partitions.has(partition))
                .map(async (partition) =>
                  this.#clearSession(this.#platform.fromPartition(partition)),
                ),
            ),
          ),
        ),
        Effect.result,
      );
      return Effect.all(
        [
          Effect.promise(() => clears),
          Effect.promise(() => Promise.all(retirements)),
          storedClears,
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.flatMap(([cleared, retired, stored]) =>
          retired.includes(false) ||
          Result.isFailure(stored) ||
          [...cleared, ...stored.success].some((result) => result.status === "rejected")
            ? Effect.fail(new McpAppSandboxDataError({ reason: "failed" }))
            : Effect.void,
        ),
      );
    }).pipe(Effect.uninterruptible);
  }

  clearModViewStorage(modId: string): Effect.Effect<void, McpAppSandboxDataError> {
    return Effect.suspend(() => {
      if (!this.#installed)
        return Effect.fail(new McpAppSandboxDataError({ reason: "unavailable" }));
      return Effect.tryPromise({
        try: async () =>
          this.#clearSession(this.#platform.fromPartition(buildMcpAppModPartition(modId))),
        catch: () => new McpAppSandboxDataError({ reason: "failed" }),
      }).pipe(Effect.uninterruptible);
    });
  }

  readonly #clearSession = async (session: Session): Promise<void> => {
    // The storage API also clears the local shell's custom-scheme origins.
    const clear = session.isPersistent()
      ? clearGuestSessionData(session, [
          () => session.clearStorageData(),
          () => session.clearCache(),
        ])
      : clearGuestSessionData(session);
    this.#manualClears.set(session, clear);
    try {
      await clear;
    } finally {
      this.#manualClears.delete(session);
    }
  };

  consumeUserGesture(owner: WebContents, sandboxId: string, initId?: string): boolean {
    if (!this.#installed || owner.isDestroyed()) return false;
    for (const host of this.#hosts) {
      if (host.consumeUserGesture(owner, sandboxId, initId)) return true;
    }
    return false;
  }

  captureImage(
    owner: WebContents,
    sandboxId: string,
    initId: string,
  ): Effect.Effect<NativeImage, McpAppSandboxCaptureError> {
    if (!this.#installed || owner.isDestroyed())
      return Effect.fail(new McpAppSandboxCaptureError({ reason: "unavailable" }));
    for (const host of this.#hosts) {
      const capture = host.captureImage(owner, sandboxId, initId);
      if (capture) return capture;
    }
    return Effect.fail(new McpAppSandboxCaptureError({ reason: "unavailable" }));
  }

  releaseGuest(owner: WebContents, sandboxId: string, initId: string): boolean {
    if (!this.#installed || owner.isDestroyed()) return false;
    for (const host of this.#hosts) {
      if (host.releaseGuest(owner, sandboxId, initId)) return true;
    }
    return false;
  }

  setGuestPresentation(
    owner: WebContents,
    sandboxId: string,
    initId: string,
    active: boolean,
    revision: number,
  ): boolean {
    if (!this.#installed || owner.isDestroyed()) return false;
    for (const host of this.#hosts) {
      if (host.setGuestPresentation(owner, sandboxId, initId, active, revision)) return true;
    }
    return false;
  }

  get guestShortcuts() {
    return this.#guestShortcuts;
  }

  configureGuestShortcuts(keymap: CommandKeymapState): void {
    if (keymap === this.#shortcutKeymap) return;
    this.#shortcutKeymap = keymap;
    this.#guestShortcuts = makeMcpAppGuestShortcuts(
      keymap,
      (this.#guestShortcuts?.revision ?? 0) + 1,
    );
    for (const host of this.#hosts) host.updateGuestShortcuts();
  }

  release(): void {
    if (!this.#installed) return;
    this.#installed = false;
    const releaseBestEffort = (release: () => unknown): void => {
      try {
        release();
      } catch {
        // A broken Electron lease must not prevent the remaining sandbox graph from releasing.
      }
    };
    releaseBestEffort(() => this.#releaseGuestCreated?.());
    this.#releaseGuestCreated = null;
    releaseBestEffort(() => this.#releaseGuestMessage?.());
    this.#releaseGuestMessage = null;
    releaseBestEffort(() => this.#platform.defaultSession.webRequest.onBeforeSendHeaders(null));
    for (const host of [...this.#hosts]) releaseBestEffort(() => host.release());
    this.#releasePending();
    this.#hostsByGuestId.clear();
    for (const [name, partition] of this.#partitions) {
      if (partition.kind !== "mod") continue;
      this.#partitions.delete(name);
      releaseBestEffort(() => this.#releaseModSession(partition.lease.session));
    }
    this.#localDocuments.clear();
  }

  #openPartition(logicalPartition: string): McpAppPartition {
    const modToken = parseMcpAppModPartition(logicalPartition);
    const partition: McpAppPartition = modToken
      ? {
          logicalPartition,
          kind: "mod",
          lease: {
            partition: logicalPartition,
            session: this.#platform.fromPartition(logicalPartition),
          },
          guests: 0,
        }
      : { logicalPartition, kind: "pooled", lease: this.#pool.acquire(), guests: 0 };
    const { session: sandboxSession } = partition.lease;
    try {
      denyGuestPermissionsAndDownloads(sandboxSession);
      sandboxSession.webRequest.onBeforeSendHeaders((details, callback) => {
        callback({
          requestHeaders: rewriteSandboxRequestHeaders(
            details.requestHeaders,
            sandboxSession.getUserAgent(),
            this.#options,
          ),
        });
      });
      sandboxSession.protocol.handle(MCP_APP_SANDBOX_SCHEME, this.#protocolCache.createHandler());
      if (modToken) {
        sandboxSession.protocol.handle(MCP_APP_LOCAL_SANDBOX_SCHEME, (request) => {
          if (request.method !== "GET") return new Response(null, { status: 405 });
          const local = parseMcpAppSandboxSourceUrl(request.url)?.local;
          if (local?.modToken === modToken) {
            return localMcpAppShellResponse(buildLocalMcpAppContentOrigin(local));
          }
          const entry = this.#localDocuments.get(request.url);
          return entry?.session === sandboxSession
            ? localMcpAppHtmlResponse(entry.document.html, entry.document.policy)
            : new Response(null, { status: 404 });
        });
      }
      sandboxSession.webRequest.onBeforeRequest((details, callback) => {
        const guestId = details.webContentsId;
        const host =
          modToken && guestId !== undefined ? this.#hostsByGuestId.get(guestId) : undefined;
        if (modToken && details.url.startsWith(`${MCP_APP_LOCAL_SANDBOX_SCHEME}:`)) {
          const allowed =
            guestId !== undefined && host?.allowsLocalDocumentRequest(guestId, details);
          callback({ cancel: !allowed });
          return;
        }
        callback({
          cancel:
            (guestId !== undefined &&
              host?.isLocalGuest(guestId) === true &&
              details.url.startsWith(`${MCP_APP_SANDBOX_SCHEME}:`)) ||
            !isAllowedMcpAppSandboxRequestUrl(details.url, {
              allowLocalDevelopment: this.#options.allowLocalDevelopment,
            }),
        });
      });
    } catch (error) {
      if (partition.kind === "pooled") this.#retireLease(partition.lease);
      else this.#releaseModSession(sandboxSession);
      throw error;
    }
    this.#partitions.set(logicalPartition, partition);
    return partition;
  }

  #releaseModSession(session: Session): void {
    session.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: true }));
    session.webRequest.onBeforeSendHeaders(null);
    for (const scheme of [MCP_APP_LOCAL_SANDBOX_SCHEME, MCP_APP_SANDBOX_SCHEME]) {
      if (session.protocol.isProtocolHandled(scheme)) session.protocol.unhandle(scheme);
    }
  }

  ownsSession(session: Session): boolean {
    return (
      this.#pool.owns(session) ||
      [...this.#partitions.values()].some(
        (partition) => partition.kind === "mod" && partition.lease.session === session,
      )
    );
  }

  #retireLease(lease: GuestSessionLease): void {
    const { session } = lease;
    const retirement = retireGuestSession(
      lease,
      MCP_APP_SANDBOX_SCHEME,
      this.#platform.allContents,
      this.rendererDestruction.subscribe,
      this.#manualClears.get(session),
    );
    this.#retiring.add(retirement);
    void retirement.then((clean) => {
      this.#retiring.delete(retirement);
      if (clean) return;
      this.#quarantined.add(session);
      this.#options.logger.warn("MCP App guest Session could not be retired");
    });
  }

  #removePending(pending: PendingMcpAppAttachment): boolean {
    const { session } = pending.state.partition.lease;
    const entries = this.#pendingBySession.get(session);
    if (!entries?.delete(pending)) return false;
    if (entries.size === 0) this.#pendingBySession.delete(session);
    pending.cancelExpiration();
    pending.releaseDestruction();
    return true;
  }

  #retirePending(pending: PendingMcpAppAttachment): void {
    if (!this.#removePending(pending)) return;
    this.releaseView(pending.state.partition, pending.guest);
  }

  releaseView(partition: McpAppPartition, guest?: WebContents): void {
    const { logicalPartition } = partition;
    if (this.#partitions.get(logicalPartition) !== partition) return;
    if (--partition.guests === 0 && partition.kind === "pooled") {
      this.#partitions.delete(logicalPartition);
      this.#retireLease(partition.lease);
      return;
    }
    // Mod partitions stay configured across view closes and keep their on-disk data.
    if (guest && !guest.isDestroyed()) guest.close({ waitForBeforeUnload: false });
  }

  allowLocalDocument(url: string, input: unknown, attached: OwnedMcpAppAttachment): void {
    if (this.#localDocuments.has(url)) throw new Error("MCP App document already registered");
    this.#localDocuments.set(url, {
      session: attached.partition.lease.session,
      document: readLocalMcpAppDocument(input, attached.origin),
    });
  }

  releaseLocalDocument(url: string): void {
    this.#localDocuments.delete(url);
  }

  getProtocolCacheState(sourceUrl: string): McpAppSandboxCacheState {
    return this.#protocolCache.getState(sourceUrl);
  }

  prewarmProtocol(locale: string): Promise<void> {
    return this.#protocolCache.prewarm(locale);
  }

  registerPendingAttachment(
    logicalPartition: string,
    attachment: Omit<OwnedMcpAppAttachment, "partition">,
  ): McpAppPartition["lease"] {
    const partition =
      this.#partitions.get(logicalPartition) ?? this.#openPartition(logicalPartition);
    partition.guests++;
    const { lease } = partition;
    const pending: PendingMcpAppAttachment = {
      cancelExpiration: () => undefined,
      releaseDestruction: () => undefined,
      state: { ...attachment, partition },
    };
    const entries = this.#pendingBySession.get(lease.session) ?? new Set<PendingMcpAppAttachment>();
    entries.add(pending);
    this.#pendingBySession.set(lease.session, entries);
    pending.cancelExpiration = this.scheduler.schedule(PENDING_ATTACHMENT_TTL_MS, () =>
      this.#retirePending(pending),
    );
    // A webview can disappear before Electron reports did-attach-webview.
    queueMicrotask(() => {
      if (!pending.guest) this.#retirePending(pending);
    });
    return lease;
  }

  consumePendingAttachment(input: {
    initId: string | null;
    instanceId: number | string | undefined;
    ownerWebContents: WebContents;
    guest: WebContents;
  }): OwnedMcpAppAttachment | null {
    const entries = this.#pendingBySession.get(input.guest.session);
    const pending =
      entries &&
      [...entries].find(
        ({ state, guest }) =>
          state.ownerWebContents === input.ownerWebContents &&
          state.instanceId === input.instanceId &&
          (input.initId === null || state.initId === input.initId) &&
          (!guest || guest === input.guest),
      );
    if (!pending || !this.#removePending(pending)) return null;
    return pending.state;
  }

  releaseHost(host: McpAppSandboxHostState, owner: WebContents): void {
    this.#hosts.delete(host);
    this.#releasePending(owner);
  }

  #releasePending(owner?: WebContents): void {
    for (const entries of this.#pendingBySession.values()) {
      for (const pending of entries) {
        if (!owner || pending.state.ownerWebContents === owner) this.#retirePending(pending);
      }
    }
  }

  registerGuest(guestId: number, host: McpAppSandboxHostState): void {
    this.#hostsByGuestId.set(guestId, host);
  }

  unregisterGuest(guestId: number): void {
    this.#hostsByGuestId.delete(guestId);
  }
}

class McpAppSandboxHostState implements McpAppSandboxHost {
  readonly #attachedGuests = new Map<number, AttachedMcpAppGuest>();
  readonly #coordinator: McpAppSandboxControllerState;
  readonly #options: McpAppSandboxHostOptions;
  readonly #owner: WebContents;
  readonly #showContextMenu: (owner: WebContents, guest: WebContents) => void;
  #disposed = false;
  readonly #releaseDestruction: () => void;

  constructor(
    coordinator: McpAppSandboxControllerState,
    owner: WebContents,
    options: McpAppSandboxHostOptions,
    showContextMenu: (owner: WebContents, guest: WebContents) => void,
  ) {
    this.#coordinator = coordinator;
    this.#owner = owner;
    this.#options = options;
    this.#releaseDestruction = coordinator.rendererDestruction.subscribe(owner, () =>
      this.release(),
    );
    this.#showContextMenu = showContextMenu;
  }

  handlesPartition(partition: string | null | undefined): boolean {
    return isMcpAppSandboxPartition(partition);
  }

  handleWillAttach(
    event: Electron.Event,
    webPreferences: WebPreferences,
    rawParams: McpWebviewParams,
  ): void {
    if (this.#disposed) {
      event.preventDefault();
      return;
    }

    const logicalPartition = rawParams.partition ?? "";
    const decision = decideMcpAppWebviewAttachment({
      partition: logicalPartition,
      src: rawParams.src,
    });
    if (!decision.ok) {
      this.#options.logger.warn("Rejected MCP App webview attachment", {
        ownerWebContentsId: this.#owner.id,
        reason: decision.reason,
      });
      event.preventDefault();
      return;
    }

    const sourceUrl = decision.source.sourceUrl;
    let lease: McpAppPartition["lease"];
    try {
      lease = this.#coordinator.registerPendingAttachment(logicalPartition, {
        initId: decision.initId,
        instanceId: rawParams.instanceId,
        origin: decision.source.origin,
        ownerWebContents: this.#owner,
        sandboxId: decision.sandboxId,
        skybridgeCacheState: decision.source.local
          ? undefined
          : this.#coordinator.getProtocolCacheState(sourceUrl),
        source: decision.source,
        sourceUrl,
      });
    } catch (error) {
      event.preventDefault();
      this.#options.logger.warn("MCP App guest Session could not be configured", { error });
      return;
    }
    if (!decision.source.local) {
      void this.#coordinator.prewarmProtocol(decision.source.locale).catch((error: unknown) => {
        this.#options.logger.warn("MCP App sandbox prewarm failed", {
          error,
          sandboxId: decision.sandboxId,
        });
      });
    }

    forceIsolatedGuestPreferences(
      webPreferences,
      rawParams,
      lease.session,
      this.#options.guestPreloadPath,
    );
    // Electron gates subframe preloads on this flag, even in sandboxed renderers.
    // Subframes run our isolated key listener with no bridge exposed to the page.
    webPreferences.nodeIntegrationInSubFrames = true;
    if (/^codex-inline-visualization-[0-9a-f]{16}$/u.test(decision.source.subdomain)) {
      webPreferences.focusOnNavigation = false;
    }
    webPreferences.partition = lease.partition;
    rawParams.partition = lease.partition;
  }

  handleDidAttach(guest: WebContents): boolean {
    const source = parseMcpAppSandboxSourceUrl(guest.getURL());
    const pending = this.#coordinator.consumePendingAttachment({
      initId: source?.initId ?? null,
      instanceId: (guest as WebContents & { viewInstanceId?: number | string }).viewInstanceId,
      ownerWebContents: this.#owner,
      guest,
    });
    if (!pending) {
      if (!this.#coordinator.ownsSession(guest.session)) return false;
      this.#options.logger.warn("Rejected unmatched MCP App guest", {
        guestWebContentsId: guest.id,
        ownerWebContentsId: this.#owner.id,
      });
      guest.close();
      return true;
    }

    if (this.#disposed || this.#owner.isDestroyed()) {
      this.#coordinator.releaseView(pending.partition, guest);
      return true;
    }

    const attached: AttachedMcpAppGuest = {
      ...pending,
      guest,
      active: true,
      presentationRevision: 0,
      releaseDestruction: () => {},
    };
    this.#attachedGuests.set(guest.id, attached);
    this.#coordinator.registerGuest(guest.id, this);
    this.#installGuestPolicy(attached);
    return true;
  }

  release(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#releaseDestruction();
    for (const attached of this.#attachedGuests.values()) this.#retireGuest(attached);
    this.#coordinator.releaseHost(this, this.#owner);
  }

  consumeUserGesture(owner: WebContents, sandboxId: string, initId?: string): boolean {
    if (this.#disposed || this.#owner.id !== owner.id) return false;
    const attached = [...this.#attachedGuests.values()].find(
      (value) => value.sandboxId === sandboxId && (initId === undefined || value.initId === initId),
    );
    if (!attached || !attached.active || attached.guest.isDestroyed()) return false;
    return attached.gesture?.consume() ?? false;
  }

  captureImage(
    owner: WebContents,
    sandboxId: string,
    initId: string,
  ): Effect.Effect<NativeImage, McpAppSandboxCaptureError> | null {
    if (this.#disposed || this.#owner.id !== owner.id) return null;
    const attached = [...this.#attachedGuests.values()].find(
      (value) => value.sandboxId === sandboxId && value.initId === initId,
    );
    if (!attached) return null;
    const presentationRevision = attached.presentationRevision;
    const isCurrent = () =>
      !this.#disposed &&
      !owner.isDestroyed() &&
      this.#attachedGuests.get(attached.guest.id) === attached &&
      attached.active &&
      attached.presentationRevision === presentationRevision &&
      !attached.guest.isDestroyed();
    return Effect.suspend(() => {
      if (!isCurrent())
        return Effect.fail(new McpAppSandboxCaptureError({ reason: "unavailable" }));
      return Effect.tryPromise({
        try: () => attached.guest.capturePage(),
        catch: (cause) => new McpAppSandboxCaptureError({ reason: "failed", cause }),
      }).pipe(
        Effect.flatMap((image) =>
          isCurrent()
            ? Effect.succeed(image)
            : Effect.fail(new McpAppSandboxCaptureError({ reason: "retired" })),
        ),
      );
    });
  }

  releaseGuest(owner: WebContents, sandboxId: string, initId: string): boolean {
    if (this.#disposed || this.#owner.id !== owner.id) return false;
    const attached = [...this.#attachedGuests.values()].find(
      (value) => value.sandboxId === sandboxId && value.initId === initId,
    );
    if (!attached) return false;
    this.#retireGuest(attached);
    return true;
  }

  #retireGuest(attached: AttachedMcpAppGuest): void {
    if (!this.#attachedGuests.delete(attached.guest.id)) return;
    attached.active = false;
    this.#coordinator.unregisterGuest(attached.guest.id);
    try {
      attached.gesture?.release();
      attached.releaseDestruction();
    } finally {
      this.#coordinator.releaseView(attached.partition, attached.guest);
    }
  }

  setGuestPresentation(
    owner: WebContents,
    sandboxId: string,
    initId: string,
    active: boolean,
    revision: number,
  ): boolean {
    if (this.#disposed || this.#owner.id !== owner.id) return false;
    if (!Number.isSafeInteger(revision) || revision < 1) return false;
    const attached = [...this.#attachedGuests.values()].find(
      (value) => value.sandboxId === sandboxId && value.initId === initId,
    );
    if (!attached || attached.guest.isDestroyed()) return false;
    if (revision < attached.presentationRevision) return false;
    if (revision === attached.presentationRevision) return attached.active === active;
    attached.presentationRevision = revision;
    attached.active = active;
    attached.gesture?.clear();
    attached.shortcuts?.send();
    return true;
  }

  isLocalGuest(guestId: number): boolean {
    return Boolean(this.#attachedGuests.get(guestId)?.source.local);
  }

  allowsLocalDocumentRequest(
    guestId: number,
    details: Electron.OnBeforeRequestListenerDetails,
  ): boolean {
    const attached = this.#attachedGuests.get(guestId);
    if (!attached?.source.local || details.method !== "GET") return false;
    if (details.resourceType === "mainFrame") {
      return isSameGuestDocument(attached.sourceUrl, details.url);
    }
    return (
      details.resourceType === "subFrame" &&
      details.initiatorOrigin === attached.origin &&
      details.url === buildLocalMcpAppContentUrl(attached.source.local, attached.initId)
    );
  }

  updateGuestShortcuts(): void {
    for (const attached of this.#attachedGuests.values()) attached.shortcuts?.send();
  }

  #installGuestPolicy(attached: AttachedMcpAppGuest): void {
    const { guest, sourceUrl } = attached;
    attached.gesture = trackGuestUserGesture(guest, () => attached.active);
    attached.shortcuts = installMcpAppGuestShortcuts(guest, this.#owner, () =>
      attached.active &&
      !this.#owner.isDestroyed() &&
      this.#attachedGuests.get(guest.id) === attached
        ? this.#coordinator.guestShortcuts
        : undefined,
    );
    const local = attached.source.local;
    const contentUrl = local ? buildLocalMcpAppContentUrl(local, attached.initId) : null;
    if (contentUrl) {
      guest.ipc.handle(MCP_APP_LOCAL_DOCUMENT_CHANNEL, (event, document: unknown) => {
        if (
          event.senderFrame !== guest.mainFrame ||
          !isSameGuestDocument(sourceUrl, event.senderFrame.url) ||
          this.#attachedGuests.get(guest.id) !== attached
        ) {
          throw new Error("MCP App shell is unavailable");
        }
        this.#coordinator.allowLocalDocument(contentUrl, document, attached);
        return contentUrl;
      });
    }
    lockGuestNavigation({
      guest,
      documentUrl: sourceUrl,
      allowSubframe: (url, frame) => {
        if (contentUrl && isSameGuestDocument(contentUrl, url)) return true;
        if (contentUrl && (!frame?.parent || frame.parent === guest.mainFrame)) return false;
        return !isBlockedSandboxSubframeUrl(url);
      },
    });
    guest.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (code === -3) return;
      this.#options.logger.warn("MCP App guest failed to load", {
        code,
        description,
        guestWebContentsId: guest.id,
        isMainFrame,
        url,
      });
    });
    guest.on("preload-error", (_event, preloadPath, error) => {
      this.#options.logger.error("MCP App guest preload failed", {
        error,
        guestWebContentsId: guest.id,
        preloadPath,
      });
    });
    guest.on("render-process-gone", (_event, details) => {
      if (details.reason === "clean-exit") return;
      this.#options.logger.warn("MCP App guest renderer exited", {
        details,
        guestWebContentsId: guest.id,
      });
    });
    guest.on("context-menu", () => {
      this.#showContextMenu(attached.ownerWebContents, guest);
    });
    const unsubscribe = this.#coordinator.rendererDestruction.subscribe(guest, () =>
      this.#retireGuest(attached),
    );
    attached.releaseDestruction = () => {
      unsubscribe();
      attached.shortcuts?.release();
      if (!contentUrl) return;
      if (!guest.isDestroyed()) guest.ipc.removeHandler(MCP_APP_LOCAL_DOCUMENT_CHANNEL);
      this.#coordinator.releaseLocalDocument(contentUrl);
    };
  }

  handleGuestMessage(event: IpcMainEvent, rawMessage: unknown): void {
    const attached = this.#attachedGuests.get(event.sender.id);
    if (!attached || event.senderFrame !== attached.guest.mainFrame || this.#owner.isDestroyed())
      return;

    const message = parseMcpAppSandboxGuestInitMessage(rawMessage);
    if (
      !message ||
      message.initId !== attached.initId ||
      message.origin !== attached.origin ||
      message.portNames.length + 1 !== event.ports.length
    ) {
      this.#options.logger.warn("Rejected MCP App guest port handoff", {
        guestWebContentsId: event.sender.id,
        ownerWebContentsId: this.#owner.id,
      });
      return;
    }

    const hostMessage: McpAppSandboxHostInitMessage = {
      ...message,
      sandboxId: attached.sandboxId,
      ...(attached.skybridgeCacheState
        ? { skybridgeCacheState: attached.skybridgeCacheState }
        : {}),
    };
    this.#owner.postMessage(MCP_APP_SANDBOX_HOST_MESSAGE_CHANNEL, hostMessage, event.ports);
  }
}

/** Acquires the entire process/partition/owner sandbox graph under one Main Scope. */
export const makeMcpAppSandboxController = (
  options: McpAppSandboxHostOptions,
  protocolCache: McpAppSandboxProtocolCache,
  scheduler: McpAppSandboxScheduler,
  platform: McpAppSandboxPlatform,
): Effect.Effect<
  McpAppSandboxController,
  never,
  Scope.Scope | WebContentsDestructionSubscriptions
> =>
  Effect.gen(function* () {
    const rendererDestruction = yield* WebContentsDestructionSubscriptions;
    const state = new McpAppSandboxControllerState(
      options,
      protocolCache,
      scheduler,
      rendererDestruction,
      platform,
    );
    const clearLane = yield* Semaphore.make(1);
    yield* Effect.addFinalizer(() => Effect.sync(() => state.release()));
    yield* Effect.sync(() => state.install());
    return {
      configureGuestShortcuts: (keymap) => state.configureGuestShortcuts(keymap),
      appDataAvailable: () => state.appDataAvailable(),
      clearAppData: clearLane.withPermits(1)(state.clearAppData()),
      clearModViewStorage: (modId) => clearLane.withPermits(1)(state.clearModViewStorage(modId)),
      createHost: (owner) => state.createHost(owner),
      consumeUserGesture: (owner, sandboxId, initId) =>
        state.consumeUserGesture(owner, sandboxId, initId),
      captureImage: (owner, sandboxId, initId) => state.captureImage(owner, sandboxId, initId),
      releaseGuest: (owner, sandboxId, initId) => state.releaseGuest(owner, sandboxId, initId),
      setGuestPresentation: (owner, sandboxId, initId, active, revision) =>
        state.setGuestPresentation(owner, sandboxId, initId, active, revision),
    };
  });
