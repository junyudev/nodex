import type { AntigravityAuthMethod } from "@nodex/runtime-contracts";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Path from "effect/Path";

/** This computer's sign-in shares the same Gemini home as a terminal launch. */
export const antigravityUsesComputerSignIn = (authMethod: AntigravityAuthMethod): boolean =>
  authMethod === "computer";

export interface AntigravityInstanceDirectories {
  /** The instance's Gemini folder (`--gemini-dir`); its sessions live in `antigravity-acp` below it. */
  readonly profile: string;
  /** The person's own Gemini folder, shared with agy in a terminal, rather than a private one. */
  readonly shared: boolean;
  /** Keep beside the profile: 120-character archive members under its longer name would exceed Windows' 260-character limit. */
  readonly runtimeTemp: string;
}

/**
 * Where an instance's agy keeps its configuration and sessions. This computer's sign-in runs in the
 * person's own `~/.gemini`; every other method runs in a private folder named by the instance ID,
 * hashed so case-only differences stay separate on case-insensitive filesystems.
 */
export const resolveAntigravityInstanceDirectories = Effect.fn(
  "resolveAntigravityInstanceDirectories",
)(function* (
  stateDir: string,
  instanceId: string,
  location: { readonly authMethod: AntigravityAuthMethod; readonly userHome: string },
) {
  const digest = yield* Crypto.Crypto;
  const path = yield* Path.Path;
  const key = Hex.encode(yield* digest.digest("SHA-256", new TextEncoder().encode(instanceId)));
  const shared = antigravityUsesComputerSignIn(location.authMethod);
  return {
    profile: shared
      ? path.join(location.userHome, ".gemini")
      : path.join(stateDir, "providers", "antigravity", key),
    shared,
    runtimeTemp: path.join(stateDir, "antigravity-tmp", key.slice(0, 12)),
  } satisfies AntigravityInstanceDirectories;
});
