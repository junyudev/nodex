import type { PersistedAtomState } from "../../shared/ipc-api";
import { make } from "./BalanceGauges";

/** Gauges that last as long as `state`, which a restart can carry over. */
export const memoryBalanceGauges = (state: PersistedAtomState = {}) =>
  make({
    readState: () => ({ ...state }),
    update: ({ key, value }) => {
      state[key] = value;
      return { ...state };
    },
  });
