import * as Context from "effect/Context";
import type { CoreRequestClass as RequestClass } from "../core-client/types";

/**
 * The class of the work running: `background` unless a person-facing entry point grants
 * `interactive`. Core requests and Agent execution requests both carry it.
 */
export const CoreRequestClass = Context.Reference<RequestClass>(
  "nodex/main/core-runtime/CoreRequestClass",
  { defaultValue: () => "background" },
);
