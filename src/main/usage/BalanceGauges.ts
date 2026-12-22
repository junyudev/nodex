import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { z } from "zod";
import { nextBalanceGauge, type BalanceGauge } from "../../shared/balance-gauge";
import type { PersistedAtomStore } from "../local-store/persisted-atoms";
import { ProfilePersistedAtoms } from "../local-store/ProfilePersistedAtoms";

const ATOM_KEY = "usage-balance-gauges";
const GaugesSchema = z.record(z.string(), z.object({ baseline: z.number(), balance: z.number() }));

/**
 * What each prepaid account held at the last top-up this Profile saw. Main reads every balance, so
 * it also keeps what they are measured against: each window and phone then draws the same ring. It
 * is presentation, not a ledger.
 */
export class BalanceGauges extends Context.Service<
  BalanceGauges,
  {
    /** Measures a balance just read, which refills the gauge when it is a top-up. */
    readonly measure: (account: string, balance: number) => Effect.Effect<BalanceGauge>;
    /** The account as last measured; null for one never read. */
    readonly read: (account: string) => Effect.Effect<BalanceGauge | null>;
  }
>()("nodex/main/usage/BalanceGauges") {}

export const make = (store: Pick<PersistedAtomStore, "readState" | "update">) => {
  const stored = () => GaugesSchema.safeParse(store.readState()[ATOM_KEY]).data ?? {};
  return BalanceGauges.of({
    measure: (account, balance) =>
      Effect.sync(() => {
        const gauges = stored();
        const previous = gauges[account] ?? null;
        const gauge = nextBalanceGauge(previous, balance);
        if (previous?.baseline !== gauge.baseline || previous.balance !== gauge.balance)
          store.update({ key: ATOM_KEY, value: { ...gauges, [account]: gauge } });
        return gauge;
      }),
    read: (account) => Effect.sync(() => stored()[account] ?? null),
  });
};

export const live = Layer.effect(BalanceGauges, Effect.map(ProfilePersistedAtoms, make));
