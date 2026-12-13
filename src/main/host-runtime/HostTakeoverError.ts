import * as Schema from "effect/Schema";
import {
  APP_STARTUP_FAILURE_REASONS,
  type AppStartupFailureReason,
} from "../../shared/app-startup";
import { MainApplicationError } from "../app/MainExit";

/** Nodex could not take its Profile's execution over; the reason is what the person sees. */
export class HostTakeoverError extends Schema.TaggedError<HostTakeoverError>()(
  "HostTakeoverError",
  { reason: Schema.Literals(APP_STARTUP_FAILURE_REASONS) },
) {}

/** A startup that failed because the Profile could not be taken over says why. */
export const takeoverFailureReason = (error: unknown): AppStartupFailureReason | undefined => {
  const cause = Schema.is(MainApplicationError)(error) ? error.cause : error;
  return Schema.is(HostTakeoverError)(cause) ? cause.reason : undefined;
};
