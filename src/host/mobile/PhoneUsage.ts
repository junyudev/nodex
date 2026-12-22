import type { UsageAccount } from "@nodex/mobile-protocol";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/**
 * The usage a phone's rings show: what the Host's own computer last read of its accounts. Nothing
 * here asks a provider for anything, so a phone costs those services no request.
 */
export class PhoneUsage extends Context.Service<
  PhoneUsage,
  {
    /**
     * Every account now, then all of them again whenever one is read anew. Empty for a Member
     * whose accounts these are not: a Space may have other people's phones on it, and what this
     * computer is signed in to concerns its owner alone.
     */
    readonly accounts: (memberId: string) => Stream.Stream<readonly UsageAccount[]>;
  }
>()("nodex/host/mobile/PhoneUsage") {}

/** A server belongs to no one Member, so it reports nobody's accounts. */
export const headless = Layer.succeed(PhoneUsage, { accounts: () => Stream.empty });
