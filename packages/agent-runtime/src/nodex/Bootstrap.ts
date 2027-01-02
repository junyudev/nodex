import * as NodePath from "node:path";

import { ModelPolicySchema, type ModelPolicy } from "../../../../src/shared/model-policy.ts";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { ProviderDeclarationsInput } from "./ProviderDeclarations.ts";
import type { AgentRuntimeConfiguration } from "./Interface.ts";

/**
 * First stdin frame of an execution process. Provider instances may carry credentials, so they
 * travel over the private host pipe and never enter the process environment or arguments.
 */
export interface AgentRuntimeBootstrap {
  readonly type: "bootstrap";
  readonly composerPredictions?: boolean;
  readonly automaticWorkAtOnce?: number;
  readonly hostFilesDir?: string;
  readonly pausedThreadIds?: ReadonlyArray<string>;
  readonly modelPolicy?: ModelPolicy;
  readonly subagentsMayDelegate?: boolean;
  readonly continueAfterUsageLimits?: boolean;
  readonly providers: AgentRuntimeConfiguration["providers"];
  readonly hostSessionPlugins?: true;
  readonly hostTools?: NonNullable<AgentRuntimeConfiguration["host"]>["tools"];
}

const isProviderDeclarationsInput = Schema.is(ProviderDeclarationsInput);

/** Reads exactly one bootstrap line; later lines remain on the iterator for requests. */
export async function readAgentRuntimeBootstrap(
  lines: AsyncIterator<string>,
): Promise<
  Pick<
    AgentRuntimeConfiguration,
    | "providers"
    | "host"
    | "composerPredictions"
    | "automaticWorkAtOnce"
    | "hostFilesDir"
    | "pausedThreadIds"
    | "modelPolicy"
    | "subagentsMayDelegate"
    | "continueAfterUsageLimits"
  >
> {
  const first = await lines.next();
  if (first.done) throw new Error("Agent Runtime stdin closed before its bootstrap frame.");
  const frame: unknown = JSON.parse(first.value);
  if (
    !Predicate.isObject(frame) ||
    frame.type !== "bootstrap" ||
    !isProviderDeclarationsInput(frame.providers)
  )
    throw new Error("Agent Runtime expected a bootstrap frame first.");
  if (frame.hostTools !== undefined && !Array.isArray(frame.hostTools))
    throw new Error("Agent Runtime bootstrap host tools must be a list.");
  if (
    frame.hostFilesDir !== undefined &&
    (typeof frame.hostFilesDir !== "string" || !NodePath.isAbsolute(frame.hostFilesDir))
  )
    throw new Error("Agent Runtime bootstrap host files directory must be an absolute path.");
  if (frame.subagentsMayDelegate !== undefined && typeof frame.subagentsMayDelegate !== "boolean")
    throw new Error("Agent Runtime bootstrap delegation setting must be a boolean.");
  if (
    frame.continueAfterUsageLimits !== undefined &&
    typeof frame.continueAfterUsageLimits !== "boolean"
  )
    throw new Error("Agent Runtime bootstrap usage-limit setting must be a boolean.");
  if (
    frame.hostSessionPlugins !== undefined &&
    (frame.hostSessionPlugins !== true || frame.hostTools === undefined)
  )
    throw new Error("Agent Runtime Session plugin delivery requires a Host.");
  const bootstrap = frame as unknown as AgentRuntimeBootstrap;
  return {
    providers: bootstrap.providers,
    composerPredictions: bootstrap.composerPredictions === true,
    ...(bootstrap.pausedThreadIds ? { pausedThreadIds: bootstrap.pausedThreadIds } : {}),
    ...(bootstrap.automaticWorkAtOnce === undefined
      ? {}
      : { automaticWorkAtOnce: bootstrap.automaticWorkAtOnce }),
    ...(bootstrap.hostFilesDir === undefined ? {} : { hostFilesDir: bootstrap.hostFilesDir }),
    ...(bootstrap.modelPolicy === undefined
      ? {}
      : { modelPolicy: ModelPolicySchema.parse(bootstrap.modelPolicy) }),
    ...(bootstrap.subagentsMayDelegate === undefined
      ? {}
      : { subagentsMayDelegate: bootstrap.subagentsMayDelegate }),
    ...(bootstrap.continueAfterUsageLimits === undefined
      ? {}
      : { continueAfterUsageLimits: bootstrap.continueAfterUsageLimits }),
    ...(bootstrap.hostTools === undefined
      ? {}
      : {
          host: {
            tools: bootstrap.hostTools,
            ...(bootstrap.hostSessionPlugins ? { sessionPlugins: true } : {}),
          },
        }),
  };
}
