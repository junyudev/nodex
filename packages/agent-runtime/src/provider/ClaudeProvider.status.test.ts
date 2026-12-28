import * as NodeServices from "@effect/platform-node/NodeServices";
import { vi } from "vite-plus/test";
import { assert, it } from "@effect/vitest";
import { ClaudeSettings } from "@nodex/runtime-contracts";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as NodePath from "node:path";

import { resolveUsageLimitsAfterProbe } from "@nodex/provider-core/server/usageLimits";

import { applyClaudeModelLineup, BUNDLED_CLAUDE_MODEL_CATALOG } from "./ClaudeModelCatalog.ts";
import { checkClaudeProviderStatus, probeClaudeCapabilities } from "./ClaudeProvider.ts";

// The `#!/bin/sh` stub below cannot be resolved as an executable on Windows.
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

const subscriptionProbe = {
  email: "ada@example.com",
  subscriptionType: "max",
  tokenSource: "claude.ai",
  apiKeySource: undefined,
  apiProvider: "firstParty",
  slashCommands: [],
  usage: {
    rate_limits_available: true,
    rate_limits: { five_hour: { utilization: 40, resets_at: "2026-10-26T12:00:00Z" } },
  },
} as const;

const withFakeClaude = <A, E>(
  check: (input: {
    readonly settings: ClaudeSettings;
    readonly cwd: string;
  }) => Effect.Effect<A, E, NodeServices.NodeServices>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs
      .makeTempDirectoryScoped({ prefix: "nodex-claude-status-" })
      .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
    const binaryPath = NodePath.join(cwd, "claude");
    yield* fs.writeFileString(binaryPath, "#!/bin/sh\necho '2.1.341 (Claude Code)'\n");
    yield* fs.chmod(binaryPath, 0o755);
    const settings = Schema.decodeSync(ClaudeSettings)({
      binaryPath,
      homePath: NodePath.join(cwd, "config"),
    });
    return yield* check({ settings, cwd });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect.skipIf(windowsHost)(
  "a check that reuses a recent probe dates usage by when Claude reported it, not by the check",
  () =>
    withFakeClaude(({ settings, cwd }) =>
      Effect.gen(function* () {
        const usageReadAt = "2026-10-26T08:00:00.000Z";
        const provider = yield* checkClaudeProviderStatus(
          settings,
          () => Effect.succeed({ ...subscriptionProbe, usageReadAt }),
          { PATH: process.env.PATH },
          cwd,
        );
        assert.strictEqual(provider.auth.status, "authenticated");
        assert.deepStrictEqual(
          provider.usageLimits?.windows.map(({ id, usedPercent }) => [id, usedPercent]),
          [["five_hour", 40]],
        );
        assert.strictEqual(provider.usageLimits?.checkedAt, usageReadAt);
        assert.notStrictEqual(provider.checkedAt, usageReadAt);
      }),
    ),
);

it.effect.skipIf(windowsHost)(
  "a failed usage read keeps the last reading, dated by its own read and marked as not refreshed",
  () =>
    withFakeClaude(({ settings, cwd }) =>
      Effect.gen(function* () {
        const usageReadAt = "2026-10-26T08:00:00.000Z";
        const read = yield* checkClaudeProviderStatus(
          settings,
          () => Effect.succeed({ ...subscriptionProbe, usageReadAt }),
          { PATH: process.env.PATH },
          cwd,
        );
        const { usage: _usage, ...withoutUsage } = subscriptionProbe;
        const failed = yield* checkClaudeProviderStatus(
          settings,
          () => Effect.succeed(withoutUsage),
          { PATH: process.env.PATH },
          cwd,
        );
        assert.strictEqual(failed.usageLimits?.unavailable?.reason, "probeFailed");
        assert.deepStrictEqual(failed.usageLimits?.windows, []);

        const kept = resolveUsageLimitsAfterProbe({
          published: read.usageLimits,
          probed: failed.usageLimits,
        });
        assert.deepStrictEqual(kept?.windows, read.usageLimits?.windows);
        assert.strictEqual(kept?.checkedAt, usageReadAt);
        assert.strictEqual(kept?.unavailable?.reason, "probeFailed");
      }),
    ),
);

it.effect.skipIf(windowsHost)(
  "keeps Ultracode listed but explains it when the account has dynamic workflows off",
  () =>
    withFakeClaude(({ settings, cwd }) =>
      Effect.gen(function* () {
        const ultracodeOf = (provider: { readonly models: ReadonlyArray<unknown> }) =>
          (
            provider.models as ReadonlyArray<{
              readonly slug: string;
              readonly capabilities?: {
                readonly optionDescriptors?: ReadonlyArray<{
                  readonly id: string;
                  readonly unavailableReason?: string;
                }>;
              };
            }>
          )
            .find(({ slug }) => slug === "claude-opus-5-5")
            ?.capabilities?.optionDescriptors?.find(({ id }) => id === "ultracode");
        const off = yield* checkClaudeProviderStatus(
          settings,
          () => Effect.succeed({ ...subscriptionProbe, workflowsAvailable: false }),
          { PATH: process.env.PATH },
          cwd,
        );
        assert.match(ultracodeOf(off)?.unavailableReason ?? "", /dynamic workflows are off/iu);

        const on = yield* checkClaudeProviderStatus(
          settings,
          () => Effect.succeed({ ...subscriptionProbe, workflowsAvailable: true }),
          { PATH: process.env.PATH },
          cwd,
        );
        assert.isDefined(ultracodeOf(on));
        assert.isUndefined(ultracodeOf(on)?.unavailableReason);
      }),
    ),
);

it.live.skipIf(windowsHost)(
  "a missing configured command stays visible without a warning or private diagnostics",
  () => {
    const logs: Array<{ level: string; message: unknown }> = [];
    const logger = Logger.make<unknown, void>(({ logLevel, message }) => {
      logs.push({ level: logLevel, message });
    });
    return withFakeClaude(({ cwd }) =>
      Effect.gen(function* () {
        const settings = Schema.decodeSync(ClaudeSettings)({
          binaryPath: "claude",
          homePath: NodePath.join(cwd, "private-home"),
        });
        const status = yield* checkClaudeProviderStatus(
          settings,
          undefined,
          { PATH: "/usr/bin:/bin", PRIVATE_VALUE: "environment-secret" },
          cwd,
        );
        assert.strictEqual(status.installed, false);
        assert.strictEqual(status.status, "error");
        assert.match(status.message ?? "", /not found on PATH/);
        assert.isFalse(logs.some(({ level }) => level === "Warn" || level === "Error"));
        assert.isFalse(JSON.stringify(logs).includes("environment-secret"));
        assert.isFalse(JSON.stringify(logs).includes("--version"));
        assert.isFalse(JSON.stringify(logs).includes("private-home"));
      }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false }))),
    );
  },
);

vi.mock("./ClaudeAgentSdk.ts", () => ({
  loadClaudeAgentSdk: async () => ({
    query: () => ({
      initializationResult: async () => ({
        account: { email: "ada@example.com", tokenSource: "claude.ai" },
        commands: [{ name: "stale", description: "Initial command", argumentHint: "" }],
        models: [
          {
            value: "fable",
            resolvedModel: "claude-fable-5-3[1m]",
            supportedEffortLevels: ["medium", "high"],
          },
        ],
      }),
      supportedCommands: async () => [
        {
          name: "code-review",
          description: " Review the changes ",
          argumentHint: " [pull request] ",
          aliases: [" /review ", "Review", "code-review", " ", "/"],
          builtin: true,
        },
        { name: "plugin:DeSiGn", description: "", argumentHint: "", builtin: true },
        { name: "plugin:DeSiGn", description: "Project design", argumentHint: "", builtin: false },
        { name: "terminal-setup", description: "", argumentHint: "", builtin: true },
        { name: "terminal-setup", description: "Workspace setup", argumentHint: "" },
        { name: "claude:STATUSLINE", description: "", argumentHint: "", builtin: true },
        { name: "__internal", description: "", argumentHint: "", builtin: true },
        { name: "claude:__internal", description: "", argumentHint: "", builtin: true },
        { name: "compact", description: "Shorten the chat", argumentHint: "", builtin: true },
      ],
    }),
  }),
}));

it.effect.skipIf(windowsHost)(
  "keeps the current Claude command list and filters unavailable built-ins before deduplication",
  () =>
    withFakeClaude(({ settings, cwd }) =>
      Effect.gen(function* () {
        const environment = { PATH: process.env.PATH };
        const capabilities = yield* probeClaudeCapabilities(settings, environment, cwd, false);
        const provider = yield* checkClaudeProviderStatus(
          settings,
          () => Effect.succeed(capabilities),
          environment,
          cwd,
        );
        assert.deepStrictEqual(provider.slashCommands, [
          {
            name: "code-review",
            description: "Review the changes",
            input: { hint: "[pull request]" },
            aliases: ["review"],
            builtin: true,
          },
          { name: "plugin:DeSiGn", description: "Project design", builtin: false },
          { name: "terminal-setup", description: "Workspace setup" },
          { name: "compact", description: "Shorten the chat", builtin: true },
        ]);
      }),
    ),
);

it.effect.skipIf(windowsHost)(
  "lists initialization's future default-family model with inherited Ultracode and reported effort",
  () =>
    withFakeClaude(({ settings, cwd }) =>
      Effect.gen(function* () {
        const capabilities = yield* probeClaudeCapabilities(
          settings,
          { PATH: process.env.PATH },
          cwd,
          false,
        );
        let loaded = false;
        const catalog = Effect.sync(() =>
          applyClaudeModelLineup(
            BUNDLED_CLAUDE_MODEL_CATALOG,
            loaded ? capabilities?.modelLineup : undefined,
          ),
        );
        const provider = yield* checkClaudeProviderStatus(
          settings,
          () =>
            Effect.sync(() => {
              loaded = true;
              return capabilities;
            }),
          { PATH: process.env.PATH },
          cwd,
          catalog,
        );
        const model = provider.models.find(({ slug }) => slug === "claude-fable-5-3")!;
        assert.isDefined(model);
        assert.isTrue(model.isDefault);
        assert.isFalse(model.isLegacy);
        assert.isTrue(model.capabilities?.optionDescriptors?.some(({ id }) => id === "ultracode"));
        const effort = model.capabilities?.optionDescriptors?.find(({ id }) => id === "effort");
        assert.deepEqual(effort?.type === "select" ? effort.options.map(({ id }) => id) : [], [
          "medium",
          "high",
        ]);
      }),
    ),
);

it.effect("an isolated instance keeps its endpoint's names for models the catalog also lists", () =>
  Effect.gen(function* () {
    const known = BUNDLED_CLAUDE_MODEL_CATALOG.models[0]!.model;
    const settings = Schema.decodeSync(ClaudeSettings)({
      isolated: true,
      customModels: [{ slug: known.slug, name: "Endpoint name" }],
    });
    const { models } = yield* checkClaudeProviderStatus(settings);
    const model = models.find(({ slug }) => slug === known.slug);
    assert.strictEqual(model?.name, "Endpoint name");
    assert.deepStrictEqual(model?.capabilities, known.capabilities);
  }).pipe(Effect.provide(NodeServices.layer)),
);
