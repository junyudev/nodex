/**
 * ProviderHost — what a provider package may ask of the server it runs in.
 *
 * Drivers and adapters run inside the Agent Runtime but must not import it. The
 * server provides this one service; everything a provider needs from its
 * environment (directories, server settings, whether anyone is there,
 * attachment files) goes through it, so a provider package depends only on
 * `@nodex/provider-core` and its own protocol code.
 *
 * @module provider-core/server/host
 */
import type {
  ChatAttachment,
  OrchestrationV2TurnItem,
  ServerSettings,
  ServerSettingsError,
} from "@nodex/runtime-contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

import type { ProviderCredentialError } from "./errors.ts";

export interface ProviderHostPaths {
  /** Directory the server was started in; the fallback cwd for sessions without a project. */
  readonly cwd: string;
  /** Nodex home. */
  readonly baseDir: string;
  /** Server-owned state directory under the Nodex home. */
  readonly stateDir: string;
  /** Scratch space for provider probes and generated helper files. */
  readonly providerStatusCacheDir: string;
  /** Where chat attachments are stored; agents that sandbox file reads must be granted it. */
  readonly attachmentsDir: string;
}

/** One opaque credential blob in the server's secret store. Only the provider decodes it. */
export interface ProviderCredentials {
  /** Instances whose bindings are equal share these credentials. */
  readonly binding: { readonly owner: "nodex"; readonly key: string };
  readonly get: Effect.Effect<Option.Option<Uint8Array>, ProviderCredentialError>;
  readonly set: (credentials: Uint8Array) => Effect.Effect<void, ProviderCredentialError>;
  readonly remove: Effect.Effect<void, ProviderCredentialError>;
}

export class ProviderHost extends Context.Service<
  ProviderHost,
  {
    readonly paths: ProviderHostPaths;
    readonly settings: {
      readonly get: Effect.Effect<ServerSettings, ServerSettingsError>;
      /** Runs `use` on a settings snapshot that no settings write can change until it finishes. */
      readonly withSnapshot: <A, E, R>(
        use: (settings: ServerSettings) => Effect.Effect<A, E, R>,
      ) => Effect.Effect<A, E | ServerSettingsError, R>;
      /** Every settings change after subscription, starting with the next one. */
      readonly changes: Stream.Stream<ServerSettings>;
      /** Changes buffered from the moment the scoped subscription is acquired. */
      readonly subscribe: Effect.Effect<Stream.Stream<ServerSettings>, never, Scope.Scope>;
    };
    /**
     * Completes once someone is at a Nodex window, at once when someone already is. Work done only
     * to keep what they see current waits for it.
     */
    readonly awaitSomeoneAtWindow: Effect.Effect<void>;
    /**
     * Absolute path of a stored chat attachment, or `null` when its id does not
     * resolve inside the attachments directory.
     */
    readonly resolveAttachmentPath: (attachment: ChatAttachment) => string | null;
    /** A separate original that still resolves to a readable file of the recorded size. */
    readonly resolveSeparateOriginalPath: (attachment: ChatAttachment) => string | null;
    /** Records an image inspection in the step's own chat attachment storage. */
    readonly keepViewedImage?: (
      item: OrchestrationV2TurnItem,
      cwd: string | null,
    ) => Effect.Effect<OrchestrationV2TurnItem>;
    /** The credentials stored for `bindingId`, usually an instance id, under a provider-chosen namespace. */
    readonly credentials: (
      namespace: string,
      bindingId: string,
    ) => Effect.Effect<ProviderCredentials>;
  }
>()("@nodex/provider-core/server/ProviderHost") {}
