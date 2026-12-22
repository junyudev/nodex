import { mobileEvents, type UsageAccount } from "@nodex/mobile-protocol";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Connection } from "./connection";
import { Platform } from "./platform";
import { createProjection, type Projection } from "./projection";
import { readStored } from "./storage";

const usageKey = (hostId: string) => `nodex.mobile.usage.v1:${hostId}`;
const NO_ACCOUNTS: readonly UsageAccount[] = [];

/**
 * What each Space's computer last read of its owner's accounts, kept so the rings are there before
 * the phone has connected. The computer sends its readings on its own; a phone never asks for one,
 * so opening the app costs the services behind them nothing.
 */
export const makeUsage = Effect.gen(function* () {
  const platform = yield* Platform;
  const connection = yield* Connection;
  const spaces = new Map<string | null, Projection<readonly UsageAccount[]>>();
  const stored = (hostId: string) => {
    const kept = mobileEvents.usage.safeParse(readStored(platform.storage, usageKey(hostId), null));
    return kept.success ? kept.data.accounts : NO_ACCOUNTS;
  };
  const accounts = (hostId: string | null) => {
    const existing = spaces.get(hostId);
    if (existing) return existing;
    const store = createProjection(hostId ? stored(hostId) : NO_ACCOUNTS);
    spaces.set(hostId, store);
    return store;
  };
  yield* connection.rpc.events("usage").pipe(
    Stream.runForEach((reading) =>
      Effect.sync(() => {
        const hostId = connection.activeLink()?.hello.host.id;
        if (!hostId) return;
        platform.storage.set(usageKey(hostId), JSON.stringify(reading));
        accounts(hostId).setState(reading.accounts, true);
      }),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  return {
    accounts,
    forgetHost: (hostId: string) =>
      Effect.sync(() => {
        spaces.delete(hostId);
        platform.storage.remove(usageKey(hostId));
      }),
  };
});
