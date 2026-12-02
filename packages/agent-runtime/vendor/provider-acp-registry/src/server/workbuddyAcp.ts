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
    code: Schema.Literals(["workbuddy_model_not_free", "workbuddy_rate_unavailable"]),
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
    effectiveModel,
    readEffectiveModel,
  }) {
    if (effectiveModel !== selectedModel) {
      return yield* promptFailure(
        "workbuddy_model_not_free",
        "WorkBuddy did not select the requested model. Choose a free WorkBuddy model.",
      );
    }
    // A live chat can outlast the Agent process's cached account catalogue.
    // A disposable discovery session checks the same account without sending a prompt.
    const { probe } = yield* probeAcpRegistryConfiguration({ ...source, cwd }).pipe(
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
    if (probe.models.find((model) => model.id === selectedModel)?.creditMultiplier !== 0) {
      return yield* promptFailure(
        "workbuddy_model_not_free",
        "WorkBuddy no longer offers this model at a zero credit rate. Choose a free WorkBuddy model.",
      );
    }
    if ((yield* readEffectiveModel) !== selectedModel) {
      return yield* promptFailure(
        "workbuddy_model_not_free",
        "WorkBuddy changed the selected model. Choose a free WorkBuddy model and try again.",
      );
    }
  });
  return assertPromptAdmission;
});
