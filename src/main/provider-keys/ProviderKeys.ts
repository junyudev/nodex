import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { pickConnectionMark } from "../../shared/connection-marks";
import {
  PROVIDER_KEY_LIMIT,
  providerKeyBaseUrl,
  providerKeyDefaultName,
  providerKeyHint,
  providerKeyTarget,
  type ProviderKeyConnectInput,
  type ProviderKeyConnection,
  type ProviderKeyModel,
  type ProviderKeyTarget,
  type ProviderKeyResult,
  type ProviderKeyUpdateInput,
} from "../../shared/provider-keys";
import type {
  ApplicationSettings,
  ProviderKeySettingsMutation,
} from "../settings/ApplicationSettings";
import { getMainIntl } from "../i18n/main-intl";

const storageFailure = () =>
  ({
    ok: false,
    reason: "storage",
    message: getMainIntl().formatMessage({
      id: "main.providerKeys.storageUnavailable",
      defaultMessage: "Couldn’t access secure storage. Unlock your system keychain and try again.",
    }),
  }) as const;

function uniqueName(connections: readonly ProviderKeyConnection[], base: string): string {
  const names = new Set(connections.map(({ displayName }) => displayName));
  if (!names.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const suffix = ` ${index}`;
    const name = base.slice(0, 128 - suffix.length).trimEnd() + suffix;
    if (!names.has(name)) return name;
  }
}

export type ProviderKeyDiscovery = (
  target: ProviderKeyTarget,
  key: Redacted.Redacted,
  manualModels?: readonly ProviderKeyModel[],
) => Effect.Effect<
  | {
      readonly ok: true;
      /** The models the connection offers. */
      readonly models: readonly ProviderKeyModel[];
      /** Every model the provider listed, including those the connection leaves out. */
      readonly described: readonly ProviderKeyModel[];
    }
  | Extract<ProviderKeyResult, { ok: false }>
>;

export function makeProviderKeys(
  settings: ApplicationSettings["Service"],
  discover: ProviderKeyDiscovery,
) {
  const read = settings.snapshot().pipe(Effect.map((snapshot) => snapshot.providerKeys));
  const commit = (input: ProviderKeySettingsMutation) =>
    settings
      .update({ type: "update-provider-keys", input })
      .pipe(Effect.map((snapshot) => snapshot.providerKeys));
  const save = (connection: ProviderKeyConnection, key?: Redacted.Redacted) =>
    commit({ connection, key }).pipe(
      Effect.map((settings): ProviderKeyResult => ({
        ok: true,
        settings,
        connectionId: connection.id,
      })),
      Effect.catch(() => Effect.sync(storageFailure)),
    );
  const find = (id: string) =>
    read.pipe(
      Effect.flatMap(({ connections }) => {
        const connection = connections.find((item) => item.id === id);
        return connection
          ? Effect.succeed(connection)
          : Effect.fail(
              new Error(
                getMainIntl().formatMessage({
                  id: "main.providerKeys.connectionGone",
                  defaultMessage: "This API key connection no longer exists.",
                }),
              ),
            );
      }),
    );

  /**
   * The models a person typed, which carry only their IDs, with what is known of each. A model new
   * to the connection is looked up in the provider's list; without an answer its ID still works.
   */
  const describeTyped = Effect.fn("ProviderKeys.describeTyped")(function* (
    connection: ProviderKeyConnection,
    typed: readonly ProviderKeyModel[],
  ) {
    const known = new Map(connection.models.map((model) => [model.id, model]));
    if (typed.some(({ id }) => !known.has(id))) {
      const key = yield* Effect.result(settings.providerKeySecret(connection.id));
      const found = Result.isSuccess(key)
        ? yield* discover(providerKeyTarget(connection), key.success)
        : undefined;
      for (const model of found?.ok ? found.described : [])
        if (!known.has(model.id)) known.set(model.id, model);
    }
    return typed.map((model) => ({ ...known.get(model.id), ...model }));
  });

  return {
    read,
    connect: Effect.fn("ProviderKeys.connect")(function* (input: ProviderKeyConnectInput) {
      const { connections } = yield* read;
      if (connections.length >= PROVIDER_KEY_LIMIT)
        return yield* Effect.fail(
          new Error(
            getMainIntl().formatMessage(
              {
                id: "main.providerKeys.limitReached",
                defaultMessage: "You can save up to {limit} API key connections.",
              },
              { limit: PROVIDER_KEY_LIMIT },
            ),
          ),
        );
      const { target, apiKey, displayName } = input;
      const key = Redacted.make(apiKey);
      const found = yield* discover(target, key, input.models);
      if (!found.ok) return found;
      const id = randomUUID();
      return yield* save(
        {
          id,
          preset: target.preset,
          agent: target.agent,
          endpoint: target.preset === "custom" ? null : target.endpoint,
          baseUrl: target.preset === "custom" ? providerKeyBaseUrl(target) : null,
          displayName: uniqueName(
            connections,
            (displayName ?? providerKeyDefaultName(target)).slice(0, 128),
          ),
          mark:
            target.preset === "custom"
              ? pickConnectionMark(
                  id,
                  connections.flatMap(({ mark }) => mark ?? []),
                )
              : null,
          enabled: true,
          models: found.models,
          keyHint: providerKeyHint(apiKey),
        },
        key,
      );
    }),
    update: Effect.fn("ProviderKeys.update")(function* (input: ProviderKeyUpdateInput) {
      const current = yield* find(input.id);
      const updated = {
        ...current,
        displayName: input.displayName ?? current.displayName,
        mark: current.mark && (input.mark ?? current.mark),
        enabled: input.enabled ?? current.enabled,
        models: input.models ? yield* describeTyped(current, input.models) : current.models,
      };
      if (!input.apiKey) return yield* save(updated);
      const key = Redacted.make(input.apiKey);
      // A replacement credential can route the same public model name to different deployments.
      const manualModels = updated.models.map(
        ({
          requestEfforts: _cached,
          requestEffortsUnverified: _unverified,
          webSearch: _searched,
          ...model
        }) => model,
      );
      const found = yield* discover(providerKeyTarget(current), key, manualModels);
      if (!found.ok) return found;
      return yield* save(
        {
          ...updated,
          models: input.models ? manualModels : found.models,
          keyHint: providerKeyHint(input.apiKey),
        },
        key,
      );
    }),
    refreshModels: Effect.fn("ProviderKeys.refreshModels")(function* (id: string) {
      const current = yield* find(id);
      const key = yield* Effect.result(settings.providerKeySecret(id));
      if (Result.isFailure(key)) return storageFailure();
      const found = yield* discover(providerKeyTarget(current), key.success);
      if (!found.ok) return found;
      // The same key's answer about web search stands until the model is asked again.
      const searched = new Map(current.models.map((model) => [model.id, model.webSearch]));
      const models = found.models.map((model) => {
        const webSearch = searched.get(model.id);
        return webSearch === undefined ? model : { ...model, webSearch };
      });
      return yield* save({ ...current, models });
    }),
    remove: (id: string) => commit({ removeId: id }),
  };
}
