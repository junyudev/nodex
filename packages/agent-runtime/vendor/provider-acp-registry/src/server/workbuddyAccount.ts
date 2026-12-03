import { createHash } from "node:crypto";
import type { ServerProviderUsageLimits } from "@nodex/runtime-contracts";
import type { AcpSessionRuntime } from "@nodex/provider-acp/server/AcpSessionRuntime";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { WorkBuddySite } from "../workBuddySites.ts";
const UserInfo = Schema.Struct({
  userInfo: Schema.Struct({
    userId: Schema.NonEmptyString,
    userNickname: Schema.optional(Schema.String),
    accessToken: Schema.NonEmptyString,
  }),
});
const capacity = Schema.Union([Schema.String, Schema.Finite]);
const summary = Schema.Struct({
  code: Schema.Literal(0),
  data: Schema.Struct({
    Packages: Schema.Array(
      Schema.Struct({
        CapacityUnit: Schema.String,
        CycleRemainCapacity: Schema.optional(capacity),
        CycleTotalCapacity: Schema.optional(capacity),
      }),
    ),
    SubscriptionPackageName: Schema.optional(Schema.String),
  }),
});

const creditAmount = (value: number | string | undefined) => {
  if (typeof value === "string" && !/^\d+(?:\.\d+)?$/u.test(value))
    return undefined;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
};

export function workBuddyBalance(payload: unknown) {
  const data = Schema.decodeUnknownSync(summary)(payload).data;
  const packages = data.Packages.filter(
    ({ CapacityUnit }) =>
      CapacityUnit === "credit" || CapacityUnit === "credits",
  );
  if (!packages.length) throw new Error("No credit balance reported");
  let remaining = 0;
  let total: number | undefined = 0;
  for (const item of packages) {
    const amount = creditAmount(item.CycleRemainCapacity);
    if (amount === undefined) throw new Error("Incomplete credit balance");
    remaining += amount;
    const limit = creditAmount(item.CycleTotalCapacity);
    total =
      limit === undefined || total === undefined ? undefined : total + limit;
  }
  return {
    remaining,
    ...(total === undefined ? {} : { total }),
    ...(data.SubscriptionPackageName
      ? { plan: data.SubscriptionPackageName }
      : {}),
  };
}

/** Only the disposable, unlogged discovery session sees the CLI credential. */
export const readWorkBuddyAccount = Effect.fn("WorkBuddy.readAccount")(
  function* (runtime: Pick<AcpSessionRuntime["Service"], "request">, site: WorkBuddySite) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const base = {
      checkedAt,
      windows: [],
      externalUsage: {label: site.displayName, url: site.usageUrl},
    } satisfies ServerProviderUsageLimits;
    const unavailable = {
      ...base,
      unavailable: { reason: "probeFailed" as const },
    };
    const info = yield* runtime.request("_codebuddy.ai/getUserInfo", {}).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(UserInfo)),
      Effect.map((result) => result.userInfo),
      Effect.timeout("2 seconds"),
      Effect.orElseSucceed(() => undefined),
    );
    if (!info) return { limits: unavailable };
    const credentialFingerprint = createHash("sha256")
      .update(JSON.stringify([site.id,info.userId]))
      .digest("hex");
    const balance = yield* Effect.tryPromise(async (signal) => {
      const response = await fetch(
        site.origin + "/billing/meter/get-user-resource-summary",
        {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            Authorization: "Bearer " + info.accessToken,
            "Content-Type": "application/json",
          },
          body: "{}",
        },
      );
      if (!response.ok) throw new Error("Account balance unavailable");
      return workBuddyBalance(await response.json());
    }).pipe(
      Effect.timeout("4 seconds"),
      Effect.orElseSucceed(() => undefined),
    );
    return {
      name: info.userNickname?.trim() || undefined,
      limits: balance
        ? { ...base, credentialFingerprint, creditBalance: balance }
        : { ...unavailable, credentialFingerprint },
    };
  },
);
