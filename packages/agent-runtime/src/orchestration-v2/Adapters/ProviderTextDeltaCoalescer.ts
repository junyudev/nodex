import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

export interface ProviderTextDeltaUpdate {
  readonly turnId: string;
  readonly itemId: string;
  readonly text: string;
  readonly completed: boolean;
  readonly textAppend?: { readonly offset: number; readonly text: string };
}

export interface ProviderTextDeltaCoalescer {
  readonly append: (input: {
    readonly turnId: string;
    readonly itemId: string;
    readonly delta: string;
  }) => Effect.Effect<void>;
  readonly complete: (input: {
    readonly turnId: string;
    readonly itemId: string;
    readonly finalText?: string;
    readonly emitEmpty?: boolean;
  }) => Effect.Effect<string>;
  readonly discard: (input: {
    readonly turnId: string;
    readonly itemId: string;
  }) => Effect.Effect<void>;
  readonly flushTurn: (turnId: string) => Effect.Effect<void>;
}

interface BufferedProviderText {
  readonly turnId: string;
  readonly itemId: string;
  readonly text: string;
  readonly pending: string;
}

function providerTextBufferKey(turnId: string, itemId: string): string {
  return `${turnId}\u0000${itemId}`;
}

export const makeProviderTextDeltaCoalescer = Effect.fn("makeProviderTextDeltaCoalescer")(
  function* (input: {
    readonly flushIntervalMs: number;
    readonly emit: (update: ProviderTextDeltaUpdate) => Effect.Effect<void>;
  }): Effect.fn.Return<ProviderTextDeltaCoalescer, never, Scope.Scope> {
    // The permit spans emission too. A later delta cannot overtake a completion, and a
    // failed emission leaves its exact suffix available for the next flush.
    const flushLock = yield* Semaphore.make(1);
    const coalescerScope = yield* Effect.scope;
    const buffered = new Map<string, BufferedProviderText>();
    let flushScheduled = false;

    const flushDirty = flushLock.withPermit(
      Effect.gen(function* () {
        flushScheduled = false;
        for (const [key, message] of buffered) {
          const { turnId, itemId, text, pending } = message;
          if (!pending) continue;
          yield* input.emit({
            turnId,
            itemId,
            text,
            completed: false,
            textAppend: { offset: text.length - pending.length, text: pending },
          });
          buffered.set(key, { ...message, pending: "" });
        }
      }),
    );
    const scheduledFlush = Effect.sleep(Duration.millis(Math.max(1, input.flushIntervalMs))).pipe(
      Effect.andThen(flushDirty),
      Effect.interruptible,
      Effect.forkIn(coalescerScope),
      Effect.asVoid,
    );
    const complete = Effect.fnUntraced(function* ({
      turnId,
      itemId,
      finalText,
      emitEmpty = true,
    }: Parameters<ProviderTextDeltaCoalescer["complete"]>[0]) {
      const key = providerTextBufferKey(turnId, itemId);
      const text = finalText ?? buffered.get(key)?.text ?? "";
      if (emitEmpty || text.length > 0)
        yield* input.emit({ turnId, itemId, text, completed: true });
      buffered.delete(key);
      return text;
    });

    return {
      append: ({ turnId, itemId, delta }) =>
        delta.length === 0
          ? Effect.void
          : Effect.uninterruptible(
              flushLock.withPermit(
                Effect.suspend(() => {
                  const key = providerTextBufferKey(turnId, itemId);
                  const existing = buffered.get(key);
                  buffered.set(key, {
                    turnId,
                    itemId,
                    text: (existing?.text ?? "") + delta,
                    pending: (existing?.pending ?? "") + delta,
                  });
                  if (flushScheduled) return Effect.void;
                  flushScheduled = true;
                  return scheduledFlush;
                }),
              ),
            ),
      discard: ({ turnId, itemId }) =>
        flushLock.withPermit(
          Effect.sync(() => {
            buffered.delete(providerTextBufferKey(turnId, itemId));
          }),
        ),
      complete: (item) => flushLock.withPermit(complete(item)),
      flushTurn: (turnId) =>
        flushLock.withPermit(
          Effect.gen(function* () {
            for (const item of buffered.values()) {
              if (item.turnId === turnId) yield* complete(item);
            }
          }),
        ),
    };
  },
);
