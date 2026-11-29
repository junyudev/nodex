import {
  codexUserInputConversationKey,
  type CodexUserInputAutoResolutionConversation as Conversation,
} from "../../shared/codex-user-input-auto-resolution";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { CodexRendererViewRegistry } from "../codex/codex-renderer-view-registry";

export interface CodexRendererPresentationRegistryService {
  readonly setClientForegrounded: (
    clientId: string,
    foregrounded: boolean,
  ) => readonly Conversation[];
  /** While the screen is locked no window is in the foreground. */
  readonly setScreenLocked: (locked: boolean) => readonly Conversation[];
  readonly setPresented: (
    conversationId: string,
    clientId: string,
    surfaceId: string,
    presented: boolean,
    hostId?: string,
  ) => { readonly accepted: boolean; readonly presentedInForeground: boolean };
  /** The current snapshot retains its identity until the set changes. */
  readonly foregroundConversations: () => readonly Conversation[];
  /** Starts with the current desktop snapshot, then publishes changes to the set. */
  readonly foregroundConversationChanges: Stream.Stream<readonly Conversation[]>;
  readonly isPresentedInForeground: (conversationId: string, hostId?: string) => boolean;
  readonly hasForegroundClient: () => boolean;
  readonly isClientPresenting: (
    conversationId: string,
    clientId: string,
    hostId?: string,
  ) => boolean;
  readonly resolvePresentedSurfaceClient: (
    conversationId: string,
    hostId?: string,
  ) => string | null;
  readonly handleClientConnected: (clientId: string) => void;
  readonly handleClientDisposed: (clientId: string) => readonly Conversation[];
  readonly clearConversation: (conversationId: string, hostId?: string) => void;
}

export class CodexRendererPresentationRegistry extends Context.Service<
  CodexRendererPresentationRegistry,
  CodexRendererPresentationRegistryService
>()("nodex/main/codex-application/CodexRendererPresentationRegistry") {}

export const make: Effect.Effect<CodexRendererPresentationRegistryService, never, Scope.Scope> =
  Effect.gen(function* () {
    const views = new CodexRendererViewRegistry();
    const key = (conversationId: string, hostId = "local") =>
      codexUserInputConversationKey({ hostId, conversationId });
    const targets = (keys: readonly string[]) =>
      keys.map((value): Conversation => {
        // Keys come only from this registry's encoder.
        const [hostId, conversationId] = JSON.parse(value) as [string, string];
        return { hostId, conversationId };
      });
    let foregroundKeys: readonly string[] = [];
    let foreground: readonly Conversation[] = [];
    // Each publication is the whole set, so a subscriber that falls behind skips to the latest.
    const foregroundChanges = yield* PubSub.sliding<readonly Conversation[]>({
      capacity: 1,
      replay: 1,
    });
    yield* PubSub.publish(foregroundChanges, foreground);
    const publishForegroundChanges = () => {
      const keys = views.foregroundConversationIds().sort();
      if (
        keys.length === foregroundKeys.length &&
        keys.every((value, index) => value === foregroundKeys[index])
      )
        return;
      foregroundKeys = keys;
      foreground = targets(keys);
      PubSub.publishUnsafe(foregroundChanges, foreground);
    };
    const disposedClientIds = new Set<string>();
    let closed = false;
    const normalize = (value: string): string => value.trim();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true;
        disposedClientIds.clear();
        views.reset();
        foregroundKeys = [];
        foreground = [];
      }).pipe(Effect.andThen(PubSub.shutdown(foregroundChanges))),
    );

    return CodexRendererPresentationRegistry.of({
      foregroundConversations: () => foreground,
      foregroundConversationChanges: Stream.fromPubSub(foregroundChanges),
      setClientForegrounded: (clientId, foregrounded) => {
        const normalizedClientId = normalize(clientId);
        if (
          closed ||
          !normalizedClientId ||
          (foregrounded && disposedClientIds.has(normalizedClientId))
        )
          return [];
        const affected = views.setClientForegrounded(normalizedClientId, foregrounded);
        publishForegroundChanges();
        return targets(affected);
      },
      setScreenLocked: (locked) => {
        if (closed) return [];
        const affected = views.setScreenLocked(locked);
        publishForegroundChanges();
        return targets(affected);
      },
      setPresented: (conversationId, clientId, surfaceId, presented, hostId = "local") => {
        const normalizedClientId = normalize(clientId);
        if (
          closed ||
          !normalizedClientId ||
          (presented && disposedClientIds.has(normalizedClientId))
        )
          return { accepted: false, presentedInForeground: false };
        const conversationKey = key(conversationId, hostId);
        views.setPresented(conversationKey, normalizedClientId, surfaceId, presented);
        publishForegroundChanges();
        return {
          accepted: true,
          presentedInForeground: presented && views.isPresentedInForeground(conversationKey),
        };
      },
      isPresentedInForeground: (conversationId, hostId) =>
        views.isPresentedInForeground(key(conversationId, hostId)),
      hasForegroundClient: () => views.hasForegroundClient(),
      isClientPresenting: (conversationId, clientId, hostId) =>
        views.isClientPresenting(key(conversationId, hostId), clientId),
      resolvePresentedSurfaceClient: (conversationId, hostId) =>
        views.resolvePresentedSurfaceClient(key(conversationId, hostId)),
      handleClientConnected: (clientId) => {
        if (!closed) disposedClientIds.delete(normalize(clientId));
      },
      handleClientDisposed: (clientId) => {
        const normalizedClientId = normalize(clientId);
        if (closed || !normalizedClientId || disposedClientIds.has(normalizedClientId)) return [];
        disposedClientIds.add(normalizedClientId);
        const affected = views.removeClient(normalizedClientId);
        publishForegroundChanges();
        return targets(affected);
      },
      clearConversation: (conversationId, hostId) => {
        if (closed) return;
        const conversationKey = key(conversationId, hostId);
        views.clearConversation(conversationKey);
        publishForegroundChanges();
      },
    });
  });
