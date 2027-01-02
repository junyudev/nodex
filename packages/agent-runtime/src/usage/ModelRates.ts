import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import type { UsagePricingStatus } from "../../../../src/shared/usage-history.ts";
import { parseRateTable, type RateTable } from "./UsagePricing.ts";

const RATES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
/** The API host stays reachable on networks that block the raw content host. */
const RATES_API_URL =
  "https://api.github.com/repos/BerriAI/litellm/contents/model_prices_and_context_window.json?ref=main";
const RATES_TTL_MS = 24 * 60 * 60 * 1000;
const RATES_RETRY_MS = 10 * 60 * 1000;

export interface ModelRatesOptions {
  readonly stateDir: string;
  /** Tests supply their own prices. */
  readonly rates?: RateTable;
}

/** The public API price list, kept for a day and shared by everything that shows a cost. */
export const make = Effect.fn("ModelRates.make")(function* (options: ModelRatesOptions) {
  const http = yield* HttpClient.HttpClient;
  const ratesPath = NodePath.join(options.stateDir, "usage-model-rates.json");
  const revision = yield* Ref.make(0);
  const bump = Ref.update(revision, (value) => value + 1);
  const rates = yield* Ref.make<{
    readonly table: RateTable;
    readonly status: UsagePricingStatus;
    readonly fetchedAtMs: number;
    readonly attemptedAtMs: number;
  }>({
    table: options.rates ?? new Map(),
    status: options.rates === undefined ? "unavailable" : "fresh",
    fetchedAtMs: options.rates === undefined ? 0 : Number.POSITIVE_INFINITY,
    attemptedAtMs: 0,
  });

  /** The list as last downloaded, so a cost never waits for the network after the first time. */
  const loadSaved = yield* Effect.cached(
    Effect.gen(function* () {
      if ((yield* Ref.get(rates)).table.size > 0) return;
      const saved = yield* Effect.tryPromise(() => NodeFSP.readFile(ratesPath, "utf8")).pipe(
        Effect.map(
          (text) => JSON.parse(text) as { readonly fetchedAtMs: number; readonly rates: unknown },
        ),
        Effect.option,
      );
      if (saved._tag === "None") return;
      const table = parseRateTable(saved.value.rates);
      if (table.size === 0) return;
      yield* Ref.update(rates, (value) => ({
        ...value,
        table,
        status: "cached" as const,
        fetchedAtMs: saved.value.fetchedAtMs,
      }));
      yield* bump;
    }).pipe(Effect.ignoreCause),
  );

  const refresh = Effect.gen(function* () {
    yield* loadSaved;
    const now = yield* Clock.currentTimeMillis;
    const current = yield* Ref.get(rates);
    if (now - current.fetchedAtMs < RATES_TTL_MS) return;
    if (now - current.attemptedAtMs < RATES_RETRY_MS) return;
    yield* Ref.update(rates, (value) => ({ ...value, attemptedAtMs: now }));

    const fetchRates = (url: string, accept: string) =>
      http.get(url, { headers: { accept } }).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.timeout("15 seconds"),
        Effect.option,
      );
    let document = yield* fetchRates(RATES_URL, "application/json");
    if (document._tag === "None") {
      document = yield* fetchRates(RATES_API_URL, "application/vnd.github.raw+json");
    }
    if (document._tag === "None") return;
    const table = parseRateTable(document.value);
    if (table.size === 0) return;
    yield* Ref.update(rates, (value) => ({
      ...value,
      table,
      status: "fresh" as const,
      fetchedAtMs: now,
    }));
    yield* bump;
    yield* Effect.tryPromise(() =>
      NodeFSP.writeFile(ratesPath, JSON.stringify({ fetchedAtMs: now, rates: document.value })),
    ).pipe(Effect.ignore);
  }).pipe(Effect.ignoreCause);

  return {
    current: loadSaved.pipe(Effect.andThen(Ref.get(rates))),
    /** Advances whenever the prices changed. */
    revision: Ref.get(revision),
    /** Loads the list when it is missing or a day old; otherwise does nothing. */
    refresh,
  };
});

export type ModelRates = Effect.Success<ReturnType<typeof make>>;
