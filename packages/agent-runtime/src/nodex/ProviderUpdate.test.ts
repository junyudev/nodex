import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUpdateState,
} from "@nodex/runtime-contracts";
import { makeProviderMaintenanceCapabilities } from "@nodex/provider-core/server/maintenanceResolver";
import { writeFakeCli } from "@nodex/provider-testing/fakeCli";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as ProviderUpdate from "./ProviderUpdate.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const work = ProviderInstanceId.make("work");
const personal = ProviderInstanceId.make("personal");
const managed = ProviderInstanceId.make("managed");

/** Agents that report whatever version the installation's own file holds. */
const makeHarness = Effect.fn("ProviderUpdate.test.harness")(function* (updater: string) {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-provider-update-" });
  const versionFile = `${directory}/version`;
  const runsFile = `${directory}/runs`;
  yield* fs.writeFileString(versionFile, "2.1.353");
  yield* fs.writeFileString(runsFile, "");
  const executable = writeFakeCli({
    directory,
    name: "claude",
    source: `
      import * as fs from "node:fs";
      const versionFile = ${JSON.stringify(versionFile)};
      fs.appendFileSync(${JSON.stringify(runsFile)}, process.argv.slice(2).join(" ") + "\\n");
      ${updater}
    `,
  });
  const states = new Map<string, ServerProviderUpdateState | null>();
  const marks: string[] = [];
  let known = "2.1.353";
  const providers = () =>
    [work, personal, managed].map(
      (instanceId) =>
        ({
          instanceId,
          driver,
          installed: true,
          version: instanceId === managed ? "2.1.341" : known,
          versionAdvisory: { latestVersion: "2.1.354" },
        }) as unknown as ServerProvider,
    );
  const refreshed: string[] = [];
  const operations = yield* ProviderUpdate.make().pipe(
    Effect.provide(
      Layer.mock(ProviderRegistry)({
        getProviders: Effect.sync(providers),
        getProviderMaintenanceCapabilitiesForInstance: (instanceId, provider) =>
          Effect.succeed(
            makeProviderMaintenanceCapabilities({
              provider,
              packageName: null,
              updateExecutable: instanceId === managed ? null : executable,
              updateArgs: ["update"],
              updateLockKey: "claudeAgent-native",
            }),
          ),
        setProviderMaintenanceActionState: ({ instanceId, state }) =>
          Effect.sync(() => {
            states.set(instanceId, state);
            marks.push(`${instanceId}:${state?.status ?? "none"}`);
            return providers();
          }),
        refreshInstance: (instanceId) =>
          fs.readFileString(versionFile).pipe(
            Effect.orDie,
            Effect.map((version) => {
              refreshed.push(instanceId);
              known = version;
              return providers();
            }),
          ),
      }),
    ),
  );
  return {
    marks,
    refreshed,
    states,
    runs: fs.readFileString(runsFile).pipe(Effect.map((runs) => runs.split("\n").filter(Boolean))),
    update: (instanceId: ProviderInstanceId) =>
      operations.execute({
        id: `update-${instanceId}`,
        method: "providers.update",
        input: { instanceId },
      }),
  };
});

it.live("updates a shared installation once and checks every Agent on it", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness(`fs.writeFileSync(versionFile, "2.1.354");`);
    const outcomes = yield* Effect.all([harness.update(work), harness.update(personal)], {
      concurrency: "unbounded",
    });
    expect(outcomes).toEqual([{ version: "2.1.354" }, { version: "2.1.354" }]);
    expect(yield* harness.runs).toEqual(["update"]);
    expect(harness.refreshed.toSorted()).toEqual([personal, work]);
    expect(harness.marks).toEqual([
      "work:running",
      "personal:running",
      "work:none",
      "personal:none",
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("reports why nothing changed, whatever the updater's exit code says", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness(
      `console.error("npm error code EACCES");
       console.error("\\u001b[31mnpm error Error: EACCES: permission denied, mkdir '/usr/lib'\\u001b[0m");
       console.error("npm error A complete log of this run can be found in: /tmp/npm.log");`,
    );
    const failure = yield* harness.update(work).pipe(Effect.flip);
    expect(failure.message).toBe("Error: EACCES: permission denied, mkdir '/usr/lib'");
    expect(harness.states.get(work)).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("never runs an updater for an installation Nodex cannot prove", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness(`fs.writeFileSync(versionFile, "2.1.354");`);
    yield* harness.update(managed).pipe(Effect.flip);
    expect(yield* harness.runs).toEqual([]);
    expect(harness.marks).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
