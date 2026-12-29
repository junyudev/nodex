import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { WebContents, WebContentsDidStartNavigationEventParams } from "electron";
import type { ReaderGrant } from "@nodex/agent-runtime/reader-protocol";
import type { AgentRuntimeProcessConnection } from "../platform/node/AgentRuntimeProcess";
import { WebContentsDestructionSubscriptions } from "../platform/electron/WebContentsDestructionSubscriptions";
import { ScopedCallbackRuntime } from "../app/ScopedCallbackRuntime";
import { AgentRuntimeSupervisor } from "./AgentRuntimeSupervisor";

export class AgentRuntimeReaderGrantError extends Schema.TaggedError<AgentRuntimeReaderGrantError>()(
  "AgentRuntimeReaderGrantError",
  { message: Schema.String },
) {}

interface WindowReader {
  readonly id: number;
  /** Serializes this window's grants with their revocation. */
  readonly permit: Semaphore.Semaphore;
  current: {
    readonly connection: AgentRuntimeProcessConnection;
    readonly grantId: string;
    readonly origin: string;
    readonly grant: ReaderGrant;
  } | null;
  readonly detach: () => void;
}

/**
 * Each window of the personal Space reads chats from the Agent Runtime directly, with a grant
 * Main makes for its current document and the Runtime generation it reaches. Closing the
 * window or replacing its document, as switching Space or reloading does, revokes the grant.
 * A new generation never knew the old grant, so the window asks again. Main keeps only the
 * token it hands to the window; the Runtime keeps only its hash.
 *
 * Main never sees those reads or their answers, so the window names the ones it is still waiting
 * for, and the Runtime is judged by them for as long as the grant lasts.
 */
export const make = Effect.gen(function* () {
  const ownerScope = yield* Effect.scope;
  const supervisor = yield* AgentRuntimeSupervisor;
  const destruction = yield* WebContentsDestructionSubscriptions;
  const callbacks = yield* ScopedCallbackRuntime;
  const windows = new Map<number, WindowReader>();

  const revoke = (reader: WindowReader) =>
    Effect.suspend(() => {
      const current = reader.current;
      reader.current = null;
      // An ended generation took its grants with it; only a live one needs telling.
      return current === null
        ? Effect.void
        : current.connection
            .watchReads(reader.id, [])
            .pipe(
              Effect.andThen(
                current.connection.request("readers.revoke", { grantId: current.grantId }),
              ),
              Effect.ignore,
            );
    });

  const end = (id: number) => {
    const reader = windows.get(id);
    if (reader === undefined) return;
    windows.delete(id);
    reader.detach();
    callbacks.fork(reader.permit.withPermit(revoke(reader)));
  };

  const readerOf = (sender: WebContents, permit: Semaphore.Semaphore): WindowReader => {
    const id = sender.id;
    const existing = windows.get(id);
    if (existing !== undefined) return existing;
    const navigated = (details: WebContentsDidStartNavigationEventParams) => {
      if (details.isMainFrame && !details.isSameDocument) end(id);
    };
    const gone = () => end(id);
    sender.on("did-start-navigation", navigated);
    sender.on("render-process-gone", gone);
    const releaseDestruction = destruction.subscribe(sender, gone);
    const reader: WindowReader = {
      id,
      permit,
      current: null,
      detach: () => {
        releaseDestruction();
        sender.removeListener("did-start-navigation", navigated);
        sender.removeListener("render-process-gone", gone);
      },
    };
    windows.set(id, reader);
    return reader;
  };

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const reader of windows.values()) reader.detach();
      windows.clear();
    }),
  );

  /** The window's grant for the current generation, starting the Runtime when it is stopped. */
  const grant = (sender: WebContents, origin: string) =>
    Effect.gen(function* () {
      const id = sender.id;
      const reader = windows.get(id) ?? readerOf(sender, yield* Semaphore.make(1));
      const replaced = new AgentRuntimeReaderGrantError({
        message: "This window changed before its reader was ready.",
      });
      return yield* reader.permit
        .withPermit(
          Effect.gen(function* () {
            const connection = yield* supervisor.get();
            if (windows.get(id) !== reader) return yield* replaced;
            const current = reader.current;
            if (current?.connection.identity === connection.identity && current.origin === origin)
              return current.grant;
            yield* revoke(reader);
            const token = randomBytes(32).toString("base64url");
            const grantId = randomUUID();
            const { url } = yield* connection.request("readers.grant", {
              grantId,
              tokenHash: createHash("sha256").update(token).digest("hex"),
              origin,
            });
            const granted: ReaderGrant = {
              url,
              token,
              runtimeId: connection.identity.runtimeId,
              runtimeGeneration: connection.identity.runtimeGeneration,
            };
            reader.current = { connection, grantId, origin, grant: granted };
            // The document that asked was replaced while its grant was being made.
            if (windows.get(id) !== reader) {
              yield* revoke(reader);
              return yield* replaced;
            }
            return granted;
          }),
        )
        .pipe(
          // Closing the window interrupts its IPC query. Main must still collect the grant
          // acknowledgement so the queued revocation knows exactly which grant to retire.
          Effect.forkIn(ownerScope, { startImmediately: true }),
          Effect.flatMap(Fiber.join),
        );
    });

  /** Takes the window's word for which of its reads it waits for, longest waiting first. */
  const waiting = (sender: WebContents, reads: readonly string[]) =>
    Effect.suspend(
      () => windows.get(sender.id)?.current?.connection.watchReads(sender.id, reads) ?? Effect.void,
    );

  return { grant, waiting };
});
