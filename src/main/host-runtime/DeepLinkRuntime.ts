import type { MiniOpenTarget } from "../../shared/mini";
import {
  EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL,
  type WorkbenchCommandInvocation,
} from "../../shared/workbench-commands";
import { CoreRequestClass } from "../core-runtime/CoreRequestClass";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import {
  buildPageDeepLink,
  buildSessionDeepLink,
  parsePageDeepLink,
  parseSessionDeepLink,
  parseViewDeepLink,
  type NodexDeepLinkTarget,
  type QualifiedSpaceDeepLink,
  type UnavailableDeepLink,
} from "../../shared/nodex-deeplink";
import type { IpcEvents } from "../../shared/ipc-api";
import { rendererSpaceParameter } from "../../shared/space-ipc-policy";
import { safeSendToWindow } from "../ipc-safe-send";
import type { WindowRuntimeService } from "../window-runtime/WindowRuntime";

export class DeepLinkRuntimeError extends Schema.TaggedError<DeepLinkRuntimeError>()(
  "DeepLinkRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export interface DeepLinkRuntimeOptions {
  readonly focusWindow: () => void;
  readonly focusPersonalWindow?: () => void;
  readonly windows: WindowRuntimeService;
}
interface SpaceLinkResolver {
  readonly personalSpaceId: string;
  readonly resolve: (
    target: NodexDeepLinkTarget & { readonly spaceId: string },
  ) => Effect.Effect<QualifiedSpaceDeepLink | "missing" | "unknown-space", DeepLinkRuntimeError>;
}

/** What a window is told about a followed link: where it leads, or why it leads nowhere. */
interface LinkDelivery {
  readonly kind: NodexDeepLinkTarget["kind"];
  readonly spaceId: string | null;
  readonly channel: `deeplink:open-${NodexDeepLinkTarget["kind"]}` | "deeplink:unavailable";
  readonly payload: Omit<QualifiedSpaceDeepLink, "kind"> | UnavailableDeepLink;
}

export class DeepLinkRuntime extends Context.Service<
  DeepLinkRuntime,
  {
    readonly configureSpaces: (
      resolver: SpaceLinkResolver,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly extractFromArgv: (argv: readonly string[]) => Effect.Effect<string | null>;
    readonly flush: Effect.Effect<void>;
    /** Follows a link, or lets a window say why it can't. False when the value is no such link. */
    readonly handle: (value: string) => Effect.Effect<boolean>;
    readonly openMiniTarget: (target: MiniOpenTarget) => Effect.Effect<void, DeepLinkRuntimeError>;
    readonly markReady: Effect.Effect<void>;
  }
>()("nodex/main/host-runtime/DeepLinkRuntime") {}

/** Resolve against the addressed Space before delivering any navigation to a renderer. */
export const live = (options: DeepLinkRuntimeOptions) =>
  Layer.effect(
    DeepLinkRuntime,
    Effect.gen(function* () {
      const state = yield* Ref.make({
        ready: false,
        pending: [] as NodexDeepLinkTarget[],
        deliveries: [] as LinkDelivery[],
      });
      // A Workbench command Mini asked for, waiting for the personal window to be ready.
      let pendingCommand: WorkbenchCommandInvocation | null = null;
      let spaces: SpaceLinkResolver | null = null;
      const fail = (cause: unknown) =>
        new DeepLinkRuntimeError({ operation: "resolve-link", cause });
      const resolve = (
        target: NodexDeepLinkTarget,
      ): Effect.Effect<
        QualifiedSpaceDeepLink | UnavailableDeepLink["reason"],
        DeepLinkRuntimeError
      > => {
        if (!target.spaceId) return Effect.succeed("unqualified");
        if (!spaces) return Effect.fail(fail(new Error("Space routing is not ready")));
        return spaces.resolve({ ...target, spaceId: target.spaceId });
      };
      const follow = (target: NodexDeepLinkTarget): Effect.Effect<LinkDelivery> =>
        resolve(target).pipe(
          Effect.provideService(CoreRequestClass, "interactive"),
          Effect.catch((error) =>
            Effect.logWarning("Could not follow a link", error).pipe(
              Effect.as("unreachable" as const),
            ),
          ),
          Effect.map((outcome): LinkDelivery => {
            const spaceId = target.spaceId ?? null;
            if (typeof outcome === "string")
              return {
                kind: target.kind,
                spaceId,
                channel: "deeplink:unavailable",
                payload: { kind: target.kind, reason: outcome },
              };
            const { kind, ...payload } = outcome;
            return { kind, spaceId, channel: `deeplink:open-${kind}`, payload };
          }),
        );
      const flush = Effect.gen(function* () {
        const snapshot = yield* Ref.get(state);
        const readyWindow = (spaceId: string | null, allowOtherSpace: boolean) => {
          const focused = options.windows.getLastFocused();
          const matches = (window: NonNullable<typeof focused>) =>
            (rendererSpaceParameter(window.webContents.getURL?.() ?? "") ??
              spaces?.personalSpaceId) === spaceId;
          const window =
            focused && matches(focused)
              ? focused
              : (options.windows.all().find(matches) ?? (allowOtherSpace ? focused : null));
          if (
            !window ||
            window.isDestroyed() ||
            window.webContents.isDestroyed() ||
            window.webContents.isLoadingMainFrame() ||
            !options.windows.isRendererInitialized(window.webContents.id)
          )
            return null;
          return window;
        };
        if (pendingCommand && spaces) {
          const window = readyWindow(spaces.personalSpaceId, false);
          if (safeSendToWindow(window, EXECUTE_WORKBENCH_COMMAND_HOST_CHANNEL, [pendingCommand]))
            pendingCommand = null;
        }
        for (const delivery of snapshot.deliveries) {
          const window = readyWindow(delivery.spaceId, true);
          if (!window) continue;
          const channel = delivery.channel satisfies keyof IpcEvents;
          if (!safeSendToWindow(window, channel, [delivery.payload])) continue;
          yield* Ref.update(state, (current) => ({
            ...current,
            deliveries: current.deliveries.filter((entry) => entry !== delivery),
          }));
        }
      });
      const resolvePending = Effect.gen(function* () {
        const snapshot = yield* Ref.get(state);
        if (!snapshot.ready) return;
        for (const target of snapshot.pending) {
          yield* Ref.update(state, (current) => ({
            ...current,
            pending: current.pending.filter((entry) => entry !== target),
          }));
          const delivery = yield* follow(target);
          yield* Ref.update(state, (current) => ({
            ...current,
            deliveries: [
              ...current.deliveries.filter((entry) => entry.kind !== target.kind),
              delivery,
            ],
          }));
        }
        yield* flush;
      });
      const handle = (value: string, focusWindow = options.focusWindow) => {
        const page = parsePageDeepLink(value);
        const session = parseSessionDeepLink(value);
        const view = parseViewDeepLink(value);
        const target: NodexDeepLinkTarget | null = page
          ? { ...page, kind: "page" }
          : session
            ? { ...session, kind: "session" }
            : view
              ? { ...view, kind: "view" }
              : null;
        if (!target) return Effect.succeed(false);
        return Ref.update(state, (current) => ({
          ...current,
          pending: [...current.pending.filter((entry) => entry.kind !== target.kind), target],
        })).pipe(
          Effect.andThen(Effect.sync(focusWindow)),
          Effect.andThen(resolvePending),
          Effect.as(true),
        );
      };
      return DeepLinkRuntime.of({
        configureSpaces: (resolver) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              spaces = resolver;
            }),
            () =>
              Effect.sync(() => {
                spaces = null;
              }),
          ),
        extractFromArgv: (argv) =>
          Effect.gen(function* () {
            for (const value of argv) if (yield* handle(value)) return value;
            return null;
          }),
        flush,
        handle,
        openMiniTarget: (target) =>
          Effect.gen(function* () {
            if (!spaces) return yield* fail(new Error("Space routing is not ready"));
            const spaceId = spaces.personalSpaceId;
            const focus = options.focusPersonalWindow ?? options.focusWindow;
            if (target.kind === "inbox" || target.kind === "settings") {
              pendingCommand =
                target.kind === "inbox"
                  ? { commandId: "openInbox", source: "toolbar", inboxScope: target.scope }
                  : { commandId: "settings", source: "toolbar" };
              yield* Effect.sync(focus);
              return yield* flush;
            }
            const link = yield* Effect.try({
              try: () =>
                target.kind === "page"
                  ? buildPageDeepLink({ pageId: target.pageId, spaceId })
                  : buildSessionDeepLink({ sessionId: target.sessionId, spaceId }),
              catch: fail,
            });
            yield* handle(link, focus);
          }),
        markReady: Ref.update(state, (current) => ({ ...current, ready: true })).pipe(
          Effect.andThen(resolvePending),
        ),
      });
    }),
  );
