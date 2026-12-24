import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import type { ClientRequestResponsesByMethod } from "@nodex/effect-codex-app-server/rpc";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { CodexComponentUnavailableReason } from "../../shared/app-components";
import type {
  CodexAccountSnapshot,
  CodexRateLimitResetInput,
  CodexRateLimitResetResult,
} from "../../shared/types";
import { CodexExecutionHostAuthState } from "../codex-runtime/CodexExecutionHostAuthState";
import { CodexGateway } from "../codex-runtime/CodexGateway";
import type { CodexRuntimeError } from "../codex-runtime/CodexRuntimeError";
import {
  emptyAccountRateLimitState,
  loadingAccountSnapshot,
  mergeRateLimitsUpdate,
  signedOutAccountSnapshot,
  parseAccountIdentity,
  parseRateLimitResetCreditsSummary,
  parseRateLimitsSnapshot,
  withLastNamedPlan,
  withReportedPlan,
  type AccountRateLimitState,
} from "./CodexAccountState";

export interface CodexAccountOptions {
  readonly componentRequirement?: {
    readonly read: Effect.Effect<CodexComponentUnavailableReason | undefined>;
    readonly changes: Stream.Stream<unknown>;
  };
  readonly prepareSignIn?: Effect.Effect<void, CodexRuntimeError>;
  readonly pollInterval: Duration.Input;
  readonly refreshOnStart?: boolean;
  readonly meterEnabled?: boolean;
  readonly meterEnabledChanges?: Stream.Stream<boolean>;
  /**
   * Whether someone is at a Nodex window. Plans and credits are bought in a browser, so coming back
   * from one reads the account's usage again instead of waiting for the next poll.
   */
  readonly atWindow?: Stream.Stream<boolean>;
}

/** Coming back to Nodex this soon after a reading shows that reading. */
const RETURN_READ_FLOOR_MILLIS = 10_000;

export class CodexAccountInputError extends Schema.TaggedError<CodexAccountInputError>()(
  "CodexAccountInputError",
  { message: Schema.String },
) {}

export type CodexAccountError = CodexRuntimeError | CodexAccountInputError;
type AccountRefreshEffect = Effect.Effect<CodexAccountSnapshot, CodexRuntimeError>;
export type CodexUsageLimits = Pick<
  ClientRequestResponsesByMethod["account/rateLimits/read"],
  "ordinaryUsageAllowed" | "rateLimits" | "rateLimitsByLimitId"
> & {
  readonly rateLimitResetCredits: CodexAccountSnapshot["rateLimitResetCredits"];
};

interface AccountRefreshSelection {
  readonly effect: AccountRefreshEffect;
  readonly owner: boolean;
}

export type CodexAccountLoginInput =
  | { readonly type: "chatgpt" }
  | { readonly type: "apiKey"; readonly apiKey: string };

export type CodexAccountLoginResult =
  | { readonly type: "apiKey" }
  | { readonly type: "chatgpt"; readonly loginId: string; readonly authUrl: string };

export class CodexAccount extends Context.Service<
  CodexAccount,
  {
    readonly snapshot: SubscriptionRef.SubscriptionRef<CodexAccountSnapshot>;
    readonly refresh: Effect.Effect<CodexAccountSnapshot, CodexRuntimeError>;
    readonly readUsageLimits: Effect.Effect<CodexUsageLimits, CodexRuntimeError>;
    readonly consumeRateLimitResetCredit: (
      input: CodexRateLimitResetInput,
    ) => Effect.Effect<CodexRateLimitResetResult, CodexAccountError>;
    /** Each time the account's usage windows were just reset, as by redeeming a reset credit. */
    readonly resets: Stream.Stream<void>;
    readonly startLogin: (
      input: CodexAccountLoginInput,
    ) => Effect.Effect<CodexAccountLoginResult, CodexRuntimeError>;
    readonly cancelLogin: (
      loginId: string,
    ) => Effect.Effect<{ readonly status: "canceled" | "notFound" }, CodexRuntimeError>;
    readonly logout: Effect.Effect<boolean, CodexRuntimeError>;
  }
>()("nodex/main/codex-application/CodexAccount") {}

export const live = (
  options: CodexAccountOptions,
): Layer.Layer<CodexAccount, never, CodexGateway | CodexExecutionHostAuthState> =>
  Layer.effect(
    CodexAccount,
    Effect.gen(function* () {
      const gateway = yield* CodexGateway;
      const scope = yield* Effect.scope;
      const authState = yield* CodexExecutionHostAuthState;
      const component = options.componentRequirement;
      const snapshot = yield* SubscriptionRef.make(loadingAccountSnapshot());
      const resets = yield* PubSub.sliding<void>(1);
      const componentChecked = yield* Ref.make(component === undefined);
      const meterEnabled = yield* Ref.make(options.meterEnabled ?? true);
      const refreshLock = yield* Semaphore.make(1);
      const refreshInFlight = yield* Ref.make<AccountRefreshEffect | null>(null);
      const authGeneration = yield* Ref.make(0);
      const awaitReady = gateway.awaitReady(gateway.localHostId);
      const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
        typeof value === "object" && value !== null && !Array.isArray(value)
          ? (value as Readonly<Record<string, unknown>>)
          : undefined;

      /**
       * Reads the account's usage windows. A failed read keeps the reading `kept` holds, marked
       * as failed, so the meter shows its age instead of pretending the limits vanished.
       */
      const readRateLimits = Effect.fn("CodexAccount.readRateLimits")(function* (
        kept: AccountRateLimitState,
      ) {
        const response = yield* gateway
          .requestLocal("account/rateLimits/read", {})
          .pipe(Effect.orElseSucceed(() => null));
        if (response === null) return { ...kept, rateLimitsReadFailed: true };
        return {
          rateLimits: withLastNamedPlan(
            parseRateLimitsSnapshot(response.rateLimits ?? null),
            kept.rateLimits,
          ),
          rateLimitResetCredits: parseRateLimitResetCreditsSummary(
            response.rateLimitResetCredits ?? null,
          ),
          rateLimitsUpdatedAt: yield* Clock.currentTimeMillis,
          rateLimitsReadFailed: false,
        } satisfies AccountRateLimitState;
      });
      const keptRateLimitState = (current: CodexAccountSnapshot): AccountRateLimitState => ({
        rateLimits: current.rateLimits ?? null,
        rateLimitResetCredits: current.rateLimitResetCredits ?? null,
        rateLimitsUpdatedAt: current.rateLimitsUpdatedAt ?? null,
        rateLimitsReadFailed: current.rateLimitsReadFailed ?? false,
      });

      const load = Effect.gen(function* () {
        const generation = yield* Ref.get(authGeneration);
        yield* awaitReady;
        const response = yield* gateway.requestLocal("account/read", { refreshToken: false });
        if ((yield* Ref.get(authGeneration)) !== generation)
          return yield* SubscriptionRef.get(snapshot);
        const account = parseAccountIdentity(response.account ?? null);
        const before = yield* SubscriptionRef.get(snapshot);
        // Only the same account's earlier reading may stand in for a failed read.
        const sameAccount =
          account?.type === "chatgpt" &&
          before.account?.type === "chatgpt" &&
          before.account.email === account.email;
        const rateLimitState =
          account?.type === "chatgpt" && (yield* Ref.get(meterEnabled))
            ? yield* readRateLimits(
                sameAccount ? keptRateLimitState(before) : emptyAccountRateLimitState(),
              )
            : sameAccount
              ? keptRateLimitState(before)
              : emptyAccountRateLimitState();
        const currentGeneration = yield* Ref.get(authGeneration);
        if (currentGeneration !== generation) return yield* SubscriptionRef.get(snapshot);
        const next = yield* SubscriptionRef.updateAndGet(
          snapshot,
          (current): CodexAccountSnapshot =>
            withReportedPlan({
              ...current,
              status: "ready",
              account,
              requiresOpenAiAuth: Boolean(response.requiresOpenaiAuth),
              pendingLogin: current.pendingLogin ?? null,
              ...rateLimitState,
            }),
        );
        yield* Effect.logInfo("Read Codex account snapshot").pipe(
          Effect.annotateLogs({
            accountType: next.account?.type ?? null,
            requiresOpenAiAuth: next.requiresOpenAiAuth,
            hasRateLimits: Boolean(next.rateLimits),
          }),
        );
        return next;
      }).pipe(
        refreshLock.withPermits(1),
        // Preserve the Component's explanation if it already accounts for a failed read.
        Effect.tapError(() =>
          SubscriptionRef.updateSome(snapshot, (current) =>
            current.componentUnavailableReason || current.status === "unavailable"
              ? Option.none()
              : Option.some({ ...current, status: "unavailable" }),
          ),
        ),
      );

      const refresh: CodexAccount["Service"]["refresh"] = Effect.gen(function* () {
        const candidate = yield* Effect.cached(load);
        const selection = yield* Ref.modify<AccountRefreshEffect | null, AccountRefreshSelection>(
          refreshInFlight,
          (current) =>
            current === null
              ? [{ effect: candidate, owner: true }, candidate]
              : [{ effect: current, owner: false }, current],
        );
        if (!selection.owner) return yield* selection.effect;
        return yield* selection.effect.pipe(
          Effect.ensuring(
            Ref.update(refreshInFlight, (current) =>
              current === selection.effect ? null : current,
            ),
          ),
        );
      });

      const refreshRateLimits = Effect.gen(function* () {
        if (!(yield* Ref.get(meterEnabled))) return yield* SubscriptionRef.get(snapshot);
        const rateLimitState = yield* readRateLimits(
          keptRateLimitState(yield* SubscriptionRef.get(snapshot)),
        );
        return yield* SubscriptionRef.modify(snapshot, (current) => {
          const next = withReportedPlan({ ...current, ...rateLimitState });
          return [next, next];
        });
      }).pipe(refreshLock.withPermits(1));

      // Polling keeps a known ChatGPT account's limits current and retries a read that failed
      // until the account is known; a signed-out answer waits for the user to sign in.
      const pollOnce = Effect.gen(function* () {
        // An explicit read can fail before the initial Component check has finished.
        if (!(yield* Ref.get(componentChecked))) return;
        const current = yield* SubscriptionRef.get(snapshot);
        if (current.componentUnavailableReason) return;
        if (current.status === "unavailable") return yield* refresh;
        if (!(yield* Ref.get(meterEnabled))) return;
        if (current.account?.type === "chatgpt") return yield* refreshRateLimits;
      }).pipe(Effect.ignore);
      yield* Effect.repeat(pollOnce, Schedule.spaced(options.pollInterval)).pipe(Effect.forkScoped);

      if (options.atWindow)
        yield* options.atWindow.pipe(
          Stream.changes,
          // Being there already is not coming back; the poll above reads the first time.
          Stream.drop(1),
          Stream.filter((atWindow) => atWindow),
          Stream.runForEach(() =>
            Effect.gen(function* () {
              const { rateLimitsUpdatedAt } = yield* SubscriptionRef.get(snapshot);
              const age = (yield* Clock.currentTimeMillis) - (rateLimitsUpdatedAt ?? 0);
              if (age >= RETURN_READ_FLOOR_MILLIS) yield* pollOnce;
            }),
          ),
          Effect.forkScoped({ startImmediately: true }),
        );

      yield* gateway.events.pipe(
        Stream.filter(
          (event) => event.kind === "notification" && event.hostId === gateway.localHostId,
        ),
        Stream.runForEach((event) => {
          if (event.kind !== "notification") return Effect.void;
          if (event.value.method === "account/rateLimits/updated") {
            const params = asRecord(event.value.params);
            const update = parseRateLimitsSnapshot(params?.rateLimits ?? null);
            if (!update) return Effect.void;
            return Clock.currentTimeMillis.pipe(
              Effect.flatMap((now) =>
                SubscriptionRef.update(snapshot, (current) =>
                  withReportedPlan({
                    ...current,
                    rateLimits: mergeRateLimitsUpdate(current.rateLimits, update),
                    rateLimitsUpdatedAt: now,
                    rateLimitsReadFailed: false,
                  }),
                ),
              ),
            );
          }
          if (event.value.method === "account/login/completed") {
            return SubscriptionRef.update(snapshot, (current) => ({
              ...current,
              pendingLogin: null,
            })).pipe(Effect.andThen(refresh.pipe(Effect.ignore)));
          }
          if (event.value.method === "account/updated") return refresh.pipe(Effect.ignore);
          return Effect.void;
        }),
        Effect.forkScoped,
      );

      if (options.meterEnabledChanges)
        yield* options.meterEnabledChanges.pipe(
          Stream.runForEach((enabled) =>
            Effect.gen(function* () {
              const previous = yield* Ref.getAndSet(meterEnabled, enabled);
              if (!enabled || previous === enabled) return;
              const current = yield* SubscriptionRef.get(snapshot);
              yield* (
                current.status === "ready" && current.account?.type === "chatgpt"
                  ? refreshRateLimits
                  : refresh
              ).pipe(Effect.ignore, Effect.forkIn(scope));
            }),
          ),
          Effect.forkScoped({ startImmediately: true }),
        );

      // A real catalog/account/remote consumer has already acquired the endpoint. Observing
      // its cold state never starts a process, while ready generations publish account facts.
      yield* gateway.connectionChanges(gateway.localHostId).pipe(
        Stream.filter((connection) => connection.kind === "ready"),
        Stream.runForEach(() => refresh.pipe(Effect.ignore)),
        Effect.forkScoped,
      );

      if (component)
        yield* component.changes.pipe(
          Stream.prepend([undefined]),
          Stream.runForEach(() =>
            Effect.gen(function* () {
              const reason = yield* component.read;
              const cleared = yield* SubscriptionRef.modifySome(snapshot, (current) => {
                if (reason === current.componentUnavailableReason) return [false, Option.none()];
                if (reason)
                  return [false, Option.some({ ...current, componentUnavailableReason: reason })];
                const { componentUnavailableReason: _, ...available } = current;
                return [true, Option.some(available)];
              });
              yield* Ref.set(componentChecked, true);
              // The ready event from endpoint acquisition can join this same refresh.
              if (cleared)
                yield* refresh.pipe(
                  Effect.ignore,
                  Effect.forkIn(scope, { startImmediately: true }),
                );
            }),
          ),
          Effect.forkScoped,
        );

      if (options.refreshOnStart === true) yield* refresh.pipe(Effect.ignore);

      const consumeRateLimitResetCredit = Effect.fn("CodexAccount.consumeResetCredit")(function* (
        input: CodexRateLimitResetInput,
      ) {
        const idempotencyKey = input.idempotencyKey.trim();
        if (!idempotencyKey) {
          return yield* new CodexAccountInputError({
            message: "Rate-limit reset idempotency key is required",
          });
        }
        const creditId = input.creditId?.trim();
        if (input.creditId !== undefined && input.creditId !== null && !creditId) {
          return yield* new CodexAccountInputError({
            message: "Rate-limit reset credit ID must not be empty",
          });
        }
        yield* awaitReady;
        const response = yield* gateway.requestLocal("account/rateLimitResetCredit/consume", {
          idempotencyKey,
          ...(creditId ? { creditId } : {}),
        });
        const account =
          response.outcome === "reset" ||
          response.outcome === "alreadyRedeemed" ||
          response.outcome === "noCredit"
            ? yield* refreshRateLimits
            : yield* SubscriptionRef.get(snapshot);
        if (response.outcome === "reset") yield* PubSub.publish(resets, undefined);
        return { outcome: response.outcome, account };
      });

      const startLogin = Effect.fn("CodexAccount.startLogin")(function* (
        input: CodexAccountLoginInput,
      ) {
        if (options.prepareSignIn) yield* options.prepareSignIn;
        yield* awaitReady;
        if (input.type === "apiKey") {
          yield* gateway.requestLocal("account/login/start", input);
          yield* refresh;
          return { type: "apiKey" as const };
        }
        const response = yield* gateway.requestLocal("account/login/start", input);
        const result = {
          type: "chatgpt" as const,
          loginId: response.type === "chatgpt" ? response.loginId : "",
          authUrl: response.type === "chatgpt" ? response.authUrl : "",
        };
        yield* SubscriptionRef.update(snapshot, (current) => ({
          ...current,
          pendingLogin: { loginId: result.loginId, authUrl: result.authUrl },
        }));
        return result;
      });

      const cancelLogin = Effect.fn("CodexAccount.cancelLogin")(function* (loginId: string) {
        yield* awaitReady;
        const response = yield* gateway.requestLocal("account/login/cancel", { loginId });
        yield* SubscriptionRef.update(snapshot, (current) =>
          current.pendingLogin?.loginId === loginId ? { ...current, pendingLogin: null } : current,
        );
        return {
          status: response.status === "canceled" ? ("canceled" as const) : ("notFound" as const),
        };
      });

      const publishSignedOut = SubscriptionRef.update(snapshot, (current) =>
        signedOutAccountSnapshot(current.componentUnavailableReason),
      );
      const invalidateWithoutServer = Effect.gen(function* () {
        yield* Ref.update(authGeneration, (generation) => generation + 1);
        yield* Ref.set(refreshInFlight, null);
        yield* publishSignedOut;
      }).pipe(Effect.withSpan("CodexAccount.invalidateWithoutServer"));

      yield* authState.changes.pipe(
        Stream.runForEach((loginRequiredHosts) =>
          loginRequiredHosts.has(gateway.localHostId) ? invalidateWithoutServer : Effect.void,
        ),
        Effect.forkScoped({ startImmediately: true }),
      );

      const logout = Effect.gen(function* () {
        yield* awaitReady;
        yield* gateway.requestLocal("account/logout", undefined);
        yield* publishSignedOut;
        return true;
      });

      return CodexAccount.of({
        snapshot,
        refresh,
        readUsageLimits: Effect.gen(function* () {
          yield* awaitReady;
          const response = yield* gateway.requestLocal("account/rateLimits/read", {});
          return {
            ordinaryUsageAllowed: response.ordinaryUsageAllowed ?? null,
            rateLimits: response.rateLimits,
            rateLimitsByLimitId: response.rateLimitsByLimitId ?? null,
            rateLimitResetCredits: parseRateLimitResetCreditsSummary(
              response.rateLimitResetCredits ?? null,
            ),
          };
        }),
        consumeRateLimitResetCredit,
        resets: Stream.fromPubSub(resets),
        startLogin,
        cancelLogin,
        logout,
      });
    }),
  );
