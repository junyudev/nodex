import { randomUUID } from "node:crypto";
import type { Session } from "electron";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import {
  BROWSER_PAGE_DEVICES,
  BROWSER_SITE_PERMISSION_NAMES,
  SYSTEM_PERMISSIONS,
  type BrowserPermissionDescriptor,
  type BrowserPermissionPrompt,
  type BrowserSitePermissionName,
  type BrowserSitePermissionState,
  type SystemPermission,
} from "../../shared/browser/browser-permissions";
import {
  makeBrowserSidebarTabKey,
  type BrowserSidebarCommand,
  type BrowserSidebarCommandResult,
  type BrowserSidebarTabIdentity,
  type BrowserSidebarHostRouteIdentity,
} from "../../shared/browser-sidebar";
import {
  allowsAccess,
  type ElectronPrivacy,
  type ElectronPrivacyError,
} from "../platform/electron/ElectronPrivacy";
import type { DurableFileError } from "../durable-file";
import { permissionOrigin, type BrowserPermissionStore } from "./browser-permission-store";

type RequestHandler = NonNullable<Parameters<Session["setPermissionRequestHandler"]>[0]>;
type CheckHandler = NonNullable<Parameters<Session["setPermissionCheckHandler"]>[0]>;
type ElectronPermission = Parameters<RequestHandler>[1];
type RequestDetails = Parameters<RequestHandler>[3];
type Policy = "allow" | "prompt" | "deny";

/**
 * Electron 45 permission policy. Chromium still enforces secure contexts, Permissions
 * Policy and API activation requirements before reaching these handlers.
 *
 * No consent UI: fullscreen, pointer/keyboard lock (Chrome's proposed permission
 * launch was withdrawn), EME, wake lock, sensors, background fetch/sync and payment
 * handlers. Sanitized clipboard writes require native input activation; otherwise
 * they use the clipboard permission prompt, never a top-frame exemption.
 *
 * Consent: camera/microphone, location, notifications, clipboard read/write, MIDI
 * (including SysEx), window management, idle detection, storage access, external
 * protocols, fonts, local network, automatic fullscreen,
 * captured-surface control and immersive XR/hand tracking. Chromium raises no request for a
 * tab that a page opens without a press; `requestNewTab` asks for its consent.
 *
 * No device/file/install/print/display chooser exists here: deny HID, serial, USB,
 * smart cards, speaker selection, fileSystem, web-app-installation, web-printing
 * and display capture.
 * NFC is unavailable on desktop. Chromium grants persistent storage and periodic
 * background sync from engagement/installed-app policy, not a consent prompt; Nodex
 * has no such eligibility signal, so those remain ungranted. System wake lock is
 * not available to ordinary web pages. Unknown/future permissions fail closed.
 *
 * Browser Use shares this policy: its native prompt path has no agent-specific
 * denial rule. Agent control never substitutes for a current owner response.
 */
export const BROWSER_PERMISSION_POLICY = {
  ar: "prompt",
  "automatic-fullscreen": "prompt",
  "background-fetch": "allow",
  "background-sync": "allow",
  "captured-surface-control": "prompt",
  "clipboard-read": "prompt",
  "clipboard-sanitized-write": "prompt",
  "deprecated-sync-clipboard-read": "prompt",
  "display-capture": "deny",
  fileSystem: "deny",
  fullscreen: "allow",
  geolocation: "prompt",
  "geolocation-approximate": "prompt",
  "hand-tracking": "prompt",
  hid: "deny",
  "idle-detection": "prompt",
  keyboardLock: "allow",
  "local-fonts": "prompt",
  "local-network": "prompt",
  "local-network-access": "prompt",
  "loopback-network": "prompt",
  media: "prompt",
  mediaKeySystem: "allow",
  midi: "prompt",
  midiSysex: "prompt",
  nfc: "deny",
  notifications: "prompt",
  openExternal: "prompt",
  "payment-handler": "allow",
  "periodic-background-sync": "deny",
  "persistent-storage": "deny",
  pointerLock: "allow",
  "screen-wake-lock": "allow",
  sensors: "allow",
  serial: "deny",
  "smart-card": "deny",
  "speaker-selection": "deny",
  "storage-access": "prompt",
  "system-wake-lock": "deny",
  "top-level-storage-access": "prompt",
  usb: "deny",
  vr: "prompt",
  "web-app-installation": "deny",
  "web-printing": "deny",
  "window-management": "prompt",
  unknown: "deny",
} as const satisfies Record<ElectronPermission, Policy>;

export interface BrowserPermissionPage extends BrowserSidebarHostRouteIdentity {
  readonly ownerWebContentsId: number;
  readonly webContentsId: number;
  readonly url: string;
  readonly navigationVersion: number;
  readonly presented: boolean;
  readonly hasUserGesture: boolean;
}

interface PendingPermission {
  readonly page: BrowserPermissionPage;
  readonly prompt: BrowserPermissionPrompt;
  readonly callback: (allowed: boolean) => void;
  resolving: boolean;
}

type PromptCommand = Extract<
  BrowserSidebarCommand,
  { type: "respond-permission" | "open-permission-system-settings" }
>;

export interface BrowserPermissionHost {
  readonly findPage: (webContentsId: number) => BrowserPermissionPage | null;
  readonly publish: (
    identity: BrowserSidebarTabIdentity,
    prompts: BrowserPermissionPrompt[],
  ) => void;
  /** Follows what a page does with the devices it is about to be handed, unless it is gone. */
  readonly followDevices: (webContentsId: number, origin: string) => Effect.Effect<boolean>;
  readonly fork: (effect: Effect.Effect<void>) => void;
}

/** Electron callback adapter. BrowserState owns its lifetime and identity evidence. */
export class BrowserSessionPermissions {
  private readonly pending = new Map<string, PendingPermission>();
  private readonly temporary = new Map<
    number,
    { pageOrigin: string | null; origins: Map<string, Set<BrowserSitePermissionName>> }
  >();
  /** The pages whose document has asked to open tabs by itself. */
  private readonly askedForTabs = new Set<number>();

  constructor(
    private readonly host: BrowserPermissionHost,
    private readonly privacy: ElectronPrivacy["Service"],
    private readonly store?: BrowserPermissionStore,
  ) {}

  readonly request: RequestHandler = (contents, ...request) => this.decide(contents.id, ...request);

  /**
   * A page handed a link to another app without navigating to it, such as a link that asks
   * for a new window. Chromium raises no permission request then, so the same origin decision
   * is made here.
   */
  requestExternalOpen(
    webContentsId: number,
    requestingUrl: string,
    externalURL: string,
    callback: (allowed: boolean) => void,
  ): void {
    this.decide(webContentsId, "openExternal", callback, {
      externalURL,
      requestingUrl,
      isMainFrame: true,
    });
  }

  /**
   * A page opens a tab that nobody pressed for. One that does so by itself may go on without
   * end, so a document asks once, and without an answer that allows it opens none.
   */
  requestNewTab(
    webContentsId: number,
    requestingUrl: string,
    callback: (allowed: boolean) => void,
  ): void {
    const page = this.host.findPage(webContentsId);
    const origin = permissionOrigin(requestingUrl);
    if (!page || !origin) return callback(false);
    const asks = this.state(webContentsId, origin, "automatic-tabs") === "ask";
    if (asks && this.askedForTabs.has(webContentsId)) return callback(false);
    if (asks) this.askedForTabs.add(webContentsId);
    this.ask(page, origin, [{ name: "automatic-tabs" }], callback);
  }

  private decide(
    webContentsId: number,
    permission: ElectronPermission,
    answer: (allowed: boolean) => void,
    details: RequestDetails,
  ): void {
    const page = this.host.findPage(webContentsId);
    const policy = policyFor(permission);
    if (!page || policy === "deny") return answer(false);
    if (policy === "allow") return answer(true);
    const pressed = permission === "clipboard-sanitized-write" && page.hasUserGesture;
    this.ask(page, requestOrigin(details), descriptors(permission, details), answer, pressed);
  }

  /** Answers for what a site was allowed or refused before, and asks the page's person otherwise. */
  private ask(
    page: BrowserPermissionPage,
    origin: string | null,
    permissions: BrowserPermissionDescriptor[],
    answer: (allowed: boolean) => void,
    /** The person has just asked for it themselves, in the page. */
    pressed = false,
  ): void {
    const { webContentsId } = page;
    if (!origin || permissions.length === 0) return answer(false);
    const callback = (allowed: boolean) => {
      if (allowed) this.admit(webContentsId, origin, permissions, answer);
      else answer(false);
    };
    const states = permissions.map(({ name }) => this.state(webContentsId, origin, name));
    if (states.includes("block")) return callback(false);
    const osBlocked = this.blockedBySystem(permissions) !== undefined;
    if (!osBlocked && (pressed || states.every((state) => state === "allow")))
      return callback(true);
    const prompt: BrowserPermissionPrompt = {
      id: randomUUID(),
      origin,
      embeddingOrigin: permissionOrigin(page.url) ?? undefined,
      permissions,
      actions: osBlocked ? ["dismiss"] : ["allow", "allow-this-time", "deny", "dismiss"],
      variant: osBlocked ? "os-system-settings" : "permission",
      mountGeneration: page.mountGeneration,
    };
    this.pending.set(prompt.id, { page, prompt, callback, resolving: false });
    this.publish(page);
  }

  readonly check: CheckHandler = (contents, permission, origin, details) => {
    const page = contents ? this.host.findPage(contents.id) : null;
    const policy = policyFor(permission);
    if (policy === "deny") return false;
    // Worker checks have no page lifetime; only durable origin decisions apply.
    if (contents && !page) return false;
    if (policy === "allow")
      return page !== null || (contents === null && permissionOrigin(origin) !== null);
    const requestingOrigin = permissionOrigin(details.securityOrigin ?? origin);
    if (!requestingOrigin) return false;
    const permissions = descriptors(permission, {
      ...details,
      requestingUrl: details.requestingUrl ?? requestingOrigin,
      ...("mediaType" in details && details.mediaType !== undefined
        ? { mediaTypes: details.mediaType === "unknown" ? [] : [details.mediaType] }
        : {}),
    });
    if (permissions.length === 0 || this.blockedBySystem(permissions)) return false;
    if (
      permissions.every(
        ({ name }) => this.state(page?.webContentsId, requestingOrigin, name) === "allow",
      )
    )
      return true;
    return (
      permission === "clipboard-sanitized-write" &&
      page?.hasUserGesture === true &&
      this.store?.get(requestingOrigin, "clipboard-write") !== "block"
    );
  };

  respond(
    command: Extract<PromptCommand, { type: "respond-permission" }>,
    ownerWebContentsId: number | undefined,
  ): Effect.Effect<BrowserSidebarCommandResult, DurableFileError> {
    return Effect.gen(
      function* (
        this: BrowserSessionPermissions,
      ): Effect.fn.Return<BrowserSidebarCommandResult, DurableFileError> {
        const pending = this.current(command, ownerWebContentsId);
        if (!pending || pending.resolving) return rejected();
        if (!pending.prompt.actions.includes(command.action)) return rejected();
        // Stock Electron has no accuracy selection API. Do not claim to enforce it.
        if (
          command.geolocationAccuracy !== undefined &&
          !pending.prompt.geolocationAccuracies?.includes(command.geolocationAccuracy)
        )
          return rejected();
        pending.resolving = true;
        const names = pending.prompt.permissions.map(({ name }) => name);
        if (command.action === "allow" || command.action === "deny") {
          if (!this.store) {
            this.finish(pending, false);
            return { ok: false, message: "Browser permission storage is unavailable" };
          }
          yield* this.store
            .set(pending.prompt.origin, names, command.action === "allow" ? "allow" : "block")
            .pipe(Effect.onError(() => Effect.sync(() => this.finish(pending, false))));
        }
        if (!this.current(command, ownerWebContentsId)) return rejected();
        if (command.action === "allow-this-time") {
          const temporary = this.temporary.get(pending.page.webContentsId) ?? {
            pageOrigin: permissionOrigin(pending.page.url),
            origins: new Map<string, Set<BrowserSitePermissionName>>(),
          };
          const permissions =
            temporary.origins.get(pending.prompt.origin) ?? new Set<BrowserSitePermissionName>();
          for (const name of names) permissions.add(name);
          temporary.origins.set(pending.prompt.origin, permissions);
          this.temporary.set(pending.page.webContentsId, temporary);
        }
        const allowed = command.action === "allow" || command.action === "allow-this-time";
        this.finish(pending, allowed && !this.blockedBySystem(pending.prompt.permissions));
        return { ok: true };
      }.bind(this),
    );
  }

  openSystemSettings(
    command: Extract<PromptCommand, { type: "open-permission-system-settings" }>,
    ownerWebContentsId: number | undefined,
  ): Effect.Effect<BrowserSidebarCommandResult, ElectronPrivacyError> {
    return Effect.gen(
      function* (
        this: BrowserSessionPermissions,
      ): Effect.fn.Return<BrowserSidebarCommandResult, ElectronPrivacyError> {
        const pending = this.current(command, ownerWebContentsId);
        if (!pending || pending.prompt.variant !== "os-system-settings") return rejected();
        const blocked = this.blockedBySystem(pending.prompt.permissions);
        if (!blocked) return rejected();
        yield* this.privacy.openSettings(blocked);
        return { ok: true };
      }.bind(this),
    );
  }

  sitePermissions(
    webContentsId: number | undefined,
    origin: string,
  ): Array<{ permission: BrowserSitePermissionName; state: BrowserSitePermissionState }> {
    return BROWSER_SITE_PERMISSION_NAMES.map((permission) => ({
      permission,
      state:
        permission === "display-capture" ||
        permission === "speaker-selection" ||
        this.blockedBySystem([{ name: permission }])
          ? "block"
          : this.state(webContentsId, origin, permission),
    }));
  }

  reset(
    origin: string,
    permission?: BrowserSitePermissionName,
  ): Effect.Effect<void, DurableFileError> {
    return Effect.gen(
      function* (this: BrowserSessionPermissions) {
        if (this.store) yield* this.store.reset(origin, permission);
        this.askedForTabs.clear();
        for (const temporary of this.temporary.values()) {
          if (permission) temporary.origins.get(origin)?.delete(permission);
          else temporary.origins.delete(origin);
        }
        for (const pending of [...this.pending.values()]) {
          if (
            pending.prompt.origin === origin &&
            (!permission || pending.prompt.permissions.some(({ name }) => name === permission))
          )
            this.finish(pending, false);
        }
      }.bind(this),
    );
  }

  /** Another document invalidates prompts; temporary grants end on origin change. */
  navigation(webContentsId: number, url: string): void {
    this.dismiss(webContentsId);
    this.askedForTabs.delete(webContentsId);
    const temporary = this.temporary.get(webContentsId);
    if (temporary && temporary.pageOrigin !== permissionOrigin(url))
      this.temporary.delete(webContentsId);
  }

  release(webContentsId: number): void {
    this.dismiss(webContentsId);
    this.askedForTabs.delete(webContentsId);
    this.temporary.delete(webContentsId);
  }

  dispose(): void {
    for (const pending of [...this.pending.values()]) this.finish(pending, false);
    this.temporary.clear();
  }

  private state(
    webContentsId: number | undefined,
    origin: string,
    permission: BrowserSitePermissionName,
  ): BrowserSitePermissionState {
    const persisted = this.store?.get(origin, permission);
    if (persisted) return persisted;
    const temporary = webContentsId === undefined ? undefined : this.temporary.get(webContentsId);
    return temporary?.origins.get(origin)?.has(permission) ? "allow" : "ask";
  }

  /** One of these that only the person can free, in the system's own settings. */
  private blockedBySystem(
    permissions: readonly BrowserPermissionDescriptor[],
  ): SystemPermission | undefined {
    return among(permissions, SYSTEM_PERMISSIONS).find((permission) => {
      const access = this.privacy.access(permission);
      return access === "denied" || access === "restricted";
    });
  }

  /**
   * Gives a page what its person allowed it, once the system allows it as well. Electron would
   * hand it over without having the system ask, and the page would get nothing or never hear back.
   */
  private admit(
    webContentsId: number,
    origin: string,
    permissions: readonly BrowserPermissionDescriptor[],
    answer: (allowed: boolean) => void,
  ): void {
    const guarded = among(permissions, SYSTEM_PERMISSIONS);
    if (guarded.length === 0) return answer(true);
    this.host.fork(
      Effect.gen(
        function* (this: BrowserSessionPermissions) {
          // The page gets all of them or none, so a refusal spares the person the next question.
          for (const permission of guarded) {
            if (!allowsAccess(yield* this.privacy.requestAccess(permission))) return false;
          }
          if (among(permissions, BROWSER_PAGE_DEVICES).length === 0) return true;
          return yield* this.host.followDevices(webContentsId, origin);
        }.bind(this),
      ).pipe(
        Effect.onExit((exit) => Effect.sync(() => answer(Exit.isSuccess(exit) && exit.value))),
        Effect.asVoid,
      ),
    );
  }

  private current(
    command: PromptCommand,
    ownerWebContentsId: number | undefined,
  ): PendingPermission | null {
    const pending = this.pending.get(command.promptId);
    if (!pending) return null;
    const page = this.host.findPage(pending.page.webContentsId);
    if (
      !page ||
      !page.presented ||
      page.ownerWebContentsId !== ownerWebContentsId ||
      makeBrowserSidebarTabKey(command) !== makeBrowserSidebarTabKey(page) ||
      makeBrowserSidebarTabKey(page) !== makeBrowserSidebarTabKey(pending.page) ||
      command.mountGeneration !== pending.prompt.mountGeneration ||
      page.mountGeneration !== pending.page.mountGeneration ||
      page.hostGeneration !== pending.page.hostGeneration ||
      page.rendererInstanceId !== pending.page.rendererInstanceId ||
      page.ownerWebContentsId !== pending.page.ownerWebContentsId ||
      page.navigationVersion !== pending.page.navigationVersion
    )
      return null;
    return pending;
  }

  private dismiss(webContentsId: number): void {
    for (const pending of [...this.pending.values()]) {
      if (pending.page.webContentsId === webContentsId) this.finish(pending, false);
    }
  }

  private finish(pending: PendingPermission, allowed: boolean): void {
    if (!this.pending.delete(pending.prompt.id)) return;
    this.publish(pending.page);
    pending.callback(allowed);
  }

  private publish(page: BrowserPermissionPage): void {
    const key = makeBrowserSidebarTabKey(page);
    this.host.publish(
      page,
      [...this.pending.values()]
        .filter((value) => makeBrowserSidebarTabKey(value.page) === key)
        .map(({ prompt }) => prompt),
    );
  }
}

const rejected = (): BrowserSidebarCommandResult => ({
  ok: false,
  message: "Browser permission prompt is no longer current or the response is unavailable",
});
const policyFor = (permission: string): Policy =>
  Object.hasOwn(BROWSER_PERMISSION_POLICY, permission)
    ? BROWSER_PERMISSION_POLICY[permission as ElectronPermission]
    : "deny";
const among = <Name extends BrowserSitePermissionName>(
  permissions: readonly BrowserPermissionDescriptor[],
  names: readonly Name[],
) => names.filter((name) => permissions.some((permission) => permission.name === name));
const requestOrigin = (details: RequestDetails): string | null =>
  permissionOrigin(
    "securityOrigin" in details && details.securityOrigin
      ? details.securityOrigin
      : details.requestingUrl,
  );

function descriptors(
  permission: ElectronPermission,
  details: RequestDetails,
): BrowserPermissionDescriptor[] {
  if (permission === "media") {
    const types = "mediaTypes" in details ? details.mediaTypes : undefined;
    return [...new Set(types ?? [])].flatMap<BrowserPermissionDescriptor>((type) =>
      type === "video" ? [{ name: "camera" }] : type === "audio" ? [{ name: "microphone" }] : [],
    );
  }
  if (permission === "openExternal")
    return [
      {
        name: "open-external",
        externalUrl: "externalURL" in details ? details.externalURL : undefined,
      },
    ];
  if (permission === "clipboard-sanitized-write") return [{ name: "clipboard-write" }];
  if (permission === "deprecated-sync-clipboard-read") return [{ name: "clipboard-read" }];
  if (permission === "midiSysex") return [{ name: "midi-sysex" }];
  if (permission === "geolocation-approximate") return [{ name: "geolocation" }];
  if (permission === "local-network-access" || permission === "loopback-network")
    return [{ name: "local-network" }];
  return BROWSER_SITE_PERMISSION_NAMES.flatMap((name) => (name === permission ? [{ name }] : []));
}
