import type { AcpAdapterV2Flavor } from "@nodex/provider-acp/server/adapter";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { AcpTransportError } from "effect-acp/errors";

import { AcpRegistryCatalog } from "./AcpRegistrySupport.ts";
import type { AcpRegistryRuntimeCoordinator } from "./AcpRegistryRuntimeCoordinator.ts";
import { probeAcpRegistryConfiguration } from "./probe.ts";

class WorkbuddyPromptAdmissionError extends Schema.TaggedError<WorkbuddyPromptAdmissionError>()(
  "WorkbuddyPromptAdmissionError",
  {
    code: Schema.Literals(["workbuddy_selection_changed", "workbuddy_rate_unavailable"]),
    message: Schema.String,
  },
) {}

const promptFailure = (code: WorkbuddyPromptAdmissionError["code"], message: string): AcpTransportError =>
  new AcpTransportError({ cause: new WorkbuddyPromptAdmissionError({ code, message }) });

export const readWorkbuddyPromptFailure = (cause: unknown) =>
  cause instanceof AcpTransportError && cause.cause instanceof WorkbuddyPromptAdmissionError
    ? cause.cause
    : undefined;

type PromptAdmission = NonNullable<AcpAdapterV2Flavor["assertPromptAdmission"]>;

export const makeWorkbuddyPromptAdmission = Effect.fn("makeWorkbuddyPromptAdmission")(function* (
  source: Omit<Parameters<typeof probeAcpRegistryConfiguration>[0], "cwd">,
  coordinator: AcpRegistryRuntimeCoordinator["Service"] | undefined,
) {
  const catalog = yield* AcpRegistryCatalog;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const crypto = yield* Crypto.Crypto;
  const assertPromptAdmission: PromptAdmission = Effect.fnUntraced(function* ({
    cwd,
    selectedModel,
    maxCreditMultiplier = 0,
    effectiveModel,
    readEffectiveModel,
  }) {
    if (effectiveModel !== selectedModel) {
      return yield* promptFailure(
        "workbuddy_selection_changed",
        "WorkBuddy did not select the requested model. Choose the model again.",
      );
    }
    // A live chat can outlast the Agent process's cached account catalogue.
    // A disposable discovery session checks the same account without sending a prompt.
    const { probe } = yield* probeAcpRegistryConfiguration({ ...source, cwd, ratesOnly: true }).pipe(
      Effect.provideService(AcpRegistryCatalog, catalog),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.mapError(() =>
        promptFailure(
          "workbuddy_rate_unavailable",
          "Could not verify the current WorkBuddy credit rate. Check the connection in Settings → Agents and try again.",
        ),
      ),
    );
    yield* coordinator?.publishLiveConfiguration(source.instanceId, probe) ?? Effect.void;
    const rate = probe.models.find((model) => model.id === selectedModel)?.creditMultiplier;
    if (rate === undefined || rate > maxCreditMultiplier) {
      return yield* promptFailure(
        "workbuddy_selection_changed",
        "WorkBuddy could not confirm this model at the selected rate. Review its current rate and select it again.",
      );
    }
    if ((yield* readEffectiveModel) !== selectedModel) {
      return yield* promptFailure(
        "workbuddy_selection_changed",
        "WorkBuddy changed the selected model. Choose the model again and try again.",
      );
    }
  });
  return assertPromptAdmission;
});
