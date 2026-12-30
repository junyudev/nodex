import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { BrowserPageFrame } from "../platform/electron/BrowserElectronPlatform";

/**
 * Runs a script in one frame of a page. A frame that is gone, or in which it fails, answers with
 * nothing; one that is busy or loading does not answer.
 */
export const askFrame = (
  frame: Pick<BrowserPageFrame, "executeJavaScript">,
  script: string,
  within: Duration.Input,
): Effect.Effect<Option.Option<unknown>> =>
  Effect.tryPromise(() => frame.executeJavaScript(script)).pipe(
    Effect.orElseSucceed(() => undefined),
    Effect.timeoutOption(within),
  );
