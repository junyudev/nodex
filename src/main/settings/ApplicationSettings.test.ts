import { agentProfileInput } from "../../shared/agents/profiles";
import { antigravityAgent } from "../../shared/agents/antigravity";
import {
  antigravityProfile,
  claudeProfile,
  openCodeProfile,
} from "../../shared/agents/profile.test-fixtures";
import { randomUUID } from "node:crypto";
import { toElectronIpcRendererError } from "../platform/electron/electron-ipc-error";
import { subscribeToBackendLogs, type BackendLogEntry } from "../logging/logger";
import {
  encodeState,
  initialState,
  PRODUCT_ANALYTICS_STATE_FILE,
} from "../product-analytics/product-analytics-state";
import {
  getAppUpdateSettings,
  preserveLegacyNightlyChannel,
} from "./application-settings-persistence";
import { assert, it } from "@effect/vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as Fiber from "effect/Fiber";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { afterEach, describe } from "vite-plus/test";
import {
  ApplicationSettingsConflictError,
  make as makeApplicationSettings,
} from "./ApplicationSettings";
import { SETTINGS_DOCUMENT_MAX_BYTES } from "./settings-document";
import { INBOX_SUGGESTION_MODES, type UpdateInboxSettingsInput } from "../../shared/inbox";
import {
  AGENT_INSTRUCTIONS_MAX_COUNT,
  DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
  newHandOffInstruction,
  newReviewInstruction,
  newTextInstruction,
  type AgentInstructionsSettings,
} from "../../shared/agent-instructions-settings";
import { newSystemPrompt, type SavedSystemPrompt } from "../../shared/system-prompts";

const roots: string[] = [];

function fixture(source?: string | Uint8Array) {
  const root = mkdtempSync(path.join(tmpdir(), "nodex-application-settings-"));
  roots.push(root);
  const settingsPath = path.join(root, "config.toml");
  if (source !== undefined) writeFileSync(settingsPath, source);
  return { root, settingsPath };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it.effect("persists per-plugin Project scope in Profile preferences", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture('[plugin]\nname = "keep"\n');
    const input = { environment: {}, hostHomeDirectory: root, settingsPath };
    const pluginId = "example.local@marketplace";
    const settings = yield* makeApplicationSettings(input);
    yield* settings.setPluginScope!(pluginId, { kind: "projects", projectIds: ["b", "a", "b"] });
    const reopened = yield* makeApplicationSettings(input);
    assert.deepEqual(yield* reopened.pluginScopes!, {
      [pluginId]: { kind: "projects", projectIds: ["a", "b"] },
    });
    yield* reopened.setPluginScope!(pluginId, { kind: "all" });
    assert.deepEqual(yield* settings.pluginScopes!, {});
    assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).plugin, { name: "keep" });
  }),
);

it.effect("persists disabled components without changing other Profile settings", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture(
      '[components]\ndisabled = ["future-component"]\n[server]\napp_updates_auto_check_enabled = false\n',
    );
    const input = { environment: {}, hostHomeDirectory: root, settingsPath };
    const settings = yield* makeApplicationSettings(input);
    assert.deepEqual((yield* settings.snapshot()).disabledAppComponents, []);
    yield* settings.update({
      type: "update-app-component",
      input: { id: "desktop-tools", enabled: false },
    });
    const reopened = yield* makeApplicationSettings(input);
    assert.deepEqual((yield* reopened.snapshot()).disabledAppComponents, ["desktop-tools"]);
    yield* reopened.update({
      type: "update-app-component",
      input: { id: "desktop-tools", enabled: true },
    });
    const document = parseToml(readFileSync(settingsPath, "utf8"));
    assert.deepEqual(document.components, { disabled: ["future-component"] });
    assert.deepEqual(document.server, { app_updates_auto_check_enabled: false });
  }),
);

it.effect("persists Mini visibility and dock points per display", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture('[server]\nmini_resting = "unknown"\n');
    const input = { environment: {}, hostHomeDirectory: root, settingsPath };
    const settings = yield* makeApplicationSettings(input);
    // Mini starts hidden; an unknown resting mode reads as the default.
    assert.deepEqual((yield* settings.snapshot()).mini, { shown: false, resting: "always" });
    const first = { x: 270.5, y: 112 };
    const second = { x: 72, y: 860 };
    yield* settings.update({
      type: "update-mini-placement",
      input: { displayId: 11, dock: first },
    });
    yield* settings.update({
      type: "update-mini-placement",
      input: { displayId: 22, dock: second },
    });
    yield* settings.update({ type: "update-mini", input: { resting: "active" } });
    yield* settings.update({ type: "update-mini", input: { shown: true } });
    const reopened = yield* makeApplicationSettings(input);
    const snapshot = yield* reopened.snapshot();
    assert.deepEqual(snapshot.mini, { shown: true, resting: "active" });
    assert.deepEqual(snapshot.miniPlacement, {
      lastDisplayId: 22,
      docks: { 11: first, 22: second },
    });
  }),
);

describe("update channel continuity", () => {
  const previousNightly = "0.5.5-nightly.20261110.2523";

  const migrationFixture = (previousVersion: string | null, settings?: string) => {
    const { root, settingsPath } = fixture(settings);
    const statePath = path.join(root, PRODUCT_ANALYTICS_STATE_FILE);
    mkdirSync(path.dirname(statePath));
    writeFileSync(
      statePath,
      encodeState({ ...initialState(randomUUID()), lastLaunchVersion: previousVersion }),
    );
    return { root, statePath, source: { environment: {}, settingsPath, isPackaged: true } };
  };

  it("persists Nightly with the previous Nightly launch and keeps the automatic-check choice", () => {
    const { root, source, statePath } = migrationFixture(
      previousNightly,
      "[server]\napp_updates_auto_check_enabled = false\n",
    );
    assert.strictEqual(getAppUpdateSettings(source).channel, "stable");
    preserveLegacyNightlyChannel(source, root, "0.5.5");
    rmSync(statePath);
    assert.deepEqual(getAppUpdateSettings(source), {
      automaticChecksEnabled: false,
      installWhenIdle: false,
      channel: "nightly",
    });
  });

  it("keeps an explicit Stable preference even after a legacy Nightly launch", () => {
    const settings = '[server]\napp_updates_channel = "stable"\n';
    const { root, source } = migrationFixture(previousNightly, settings);
    preserveLegacyNightlyChannel(source, root, "0.5.5");
    assert.strictEqual(readFileSync(source.settingsPath, "utf8"), settings);
  });

  it("defaults to Stable when the previous launch is unknown or was Stable", () => {
    for (const previousVersion of [null, "0.5.4"]) {
      const { root, source } = migrationFixture(previousVersion);
      preserveLegacyNightlyChannel(source, root, "0.5.5");
      assert.strictEqual(getAppUpdateSettings(source).channel, "stable");
    }
  });
});

describe("ApplicationSettings", () => {
  it.effect("round-trips the top-level display language without changing other settings", () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture(
        'locale = "zh-TW"\n[server]\nwindow_restore_policy = "none"\n',
      );
      const options = { environment: {}, hostHomeDirectory: root, settingsPath };
      const settings = yield* makeApplicationSettings(options);
      assert.isNull((yield* settings.snapshot()).languagePreference);
      yield* settings.update({ type: "update-language", input: "zh-CN" });
      const reopened = yield* makeApplicationSettings(options);
      assert.strictEqual((yield* reopened.snapshot()).languagePreference, "zh-CN");
      assert.strictEqual(parseToml(readFileSync(settingsPath, "utf8")).locale, "zh-CN");
      const automatic = yield* reopened.update({ type: "update-language", input: null });
      assert.isNull(automatic.languagePreference);
      assert.strictEqual(automatic.windowRestore.policy, "none");
      assert.notProperty(parseToml(readFileSync(settingsPath, "utf8")), "locale");
    }),
  );

  it.effect(
    "defaults Readback on, persists changes and preserves it in other notification updates",
    () =>
      Effect.gen(function* () {
        const { root, settingsPath } = fixture();
        const options = { environment: {}, hostHomeDirectory: root, settingsPath };
        const settings = yield* makeApplicationSettings(options);
        assert.isTrue((yield* settings.snapshot()).notifications.readbackEnabled);
        const saved = yield* settings.update({
          type: "update-thread-notifications",
          input: {
            turnMode: "off",
            questionsEnabled: false,
            readbackEnabled: false,
          },
        });
        assert.deepEqual(saved.notifications, {
          turnMode: "off",
          questionsEnabled: false,
          readbackEnabled: false,
        });
        assert.strictEqual(
          (parseToml(readFileSync(settingsPath, "utf8")).server as Record<string, unknown>)
            .thread_readback_enabled,
          false,
        );
        const reopened = yield* makeApplicationSettings(options);
        assert.deepEqual((yield* reopened.snapshot()).notifications, saved.notifications);
        const changed = yield* reopened.update({
          type: "update-thread-notifications",
          input: {
            turnMode: "always",
            questionsEnabled: true,
          },
        });
        assert.deepEqual(changed.notifications, {
          turnMode: "always",
          questionsEnabled: true,
          readbackEnabled: false,
        });
      }),
  );

  it.effect("persists the shell choice across reopen and rejects unsupported shells", () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture('[plugin]\nname = "keep"\n');
      const input = { environment: {}, hostHomeDirectory: root, settingsPath };
      const settings = yield* makeApplicationSettings(input);
      assert.deepEqual((yield* settings.snapshot()).terminalShell, { windowsShell: "automatic" });
      const saved = yield* settings.update({
        type: "update-terminal-shell",
        input: { windowsShell: "git-bash" },
      });
      assert.deepEqual(saved.terminalShell, { windowsShell: "git-bash" });
      const reopened = yield* makeApplicationSettings(input);
      assert.deepEqual((yield* reopened.snapshot()).terminalShell, saved.terminalShell);
      const invalid = yield* Effect.result(
        settings.update({ type: "update-terminal-shell", input: { windowsShell: "wsl" as never } }),
      );
      assert.strictEqual(invalid._tag, "Failure");
      assert.deepEqual((yield* settings.snapshot()).terminalShell, saved.terminalShell);
      yield* settings.update({
        type: "update-terminal-shell",
        input: { windowsShell: "automatic" },
      });
      assert.deepEqual((yield* settings.snapshot()).terminalShell, { windowsShell: "automatic" });
      assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).plugin, { name: "keep" });
    }),
  );

  it.effect("uses Automatic for an invalid persisted shell identifier", () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture('[server]\nterminal_shell = "C:\\\\untrusted.exe"\n');
      const settings = yield* makeApplicationSettings({
        environment: {},
        hostHomeDirectory: root,
        settingsPath,
      });
      assert.deepEqual((yield* settings.snapshot()).terminalShell, { windowsShell: "automatic" });
    }),
  );

  it.effect(
    "persists link destinations independently, validates shortcuts, and publishes saved changes",
    () =>
      Effect.gen(function* () {
        const { root, settingsPath } = fixture('[plugin]\nname = "keep"\n');
        const input = { environment: {}, hostHomeDirectory: root, settingsPath };
        const settings = yield* makeApplicationSettings(input);
        const defaults = {
          openLinkInTarget: "external-browser",
          openLocalUrlInTarget: "in-app-browser",
          externalBrowserLinkShortcut: "primary",
          openGitHubThreadsInNodex: true,
        } as const;
        assert.deepEqual((yield* settings.snapshot()).linkOpening, defaults);
        const changed = {
          openLinkInTarget: "in-app-browser",
          openLocalUrlInTarget: "external-browser",
          externalBrowserLinkShortcut: "alt",
          openGitHubThreadsInNodex: false,
        } as const;
        const observed = yield* Deferred.make<void>();
        const changes = yield* settings.linkOpeningSettingsChanges.pipe(
          Stream.tap(() => Deferred.succeed(observed, undefined)),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(observed);
        yield* settings.update({ type: "update-link-opening", input: changed });
        assert.deepEqual(yield* Fiber.join(changes), [defaults, changed]);
        const reopened = yield* makeApplicationSettings(input);
        assert.deepEqual((yield* reopened.snapshot()).linkOpening, changed);
        const rejected = yield* Effect.result(
          settings.update({
            type: "update-link-opening",
            input: { ...changed, externalBrowserLinkShortcut: "ctrl" as never },
          }),
        );
        assert.strictEqual(rejected._tag, "Failure");
        assert.deepEqual((yield* settings.snapshot()).linkOpening, changed);
        assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).plugin, { name: "keep" });
      }),
  );

  it.effect("persists Profile predictions and publishes only successful effective changes", () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture('[plugin]\nname = "keep"\n');
      const input = { environment: {}, hostHomeDirectory: root, settingsPath };
      const settings = yield* makeApplicationSettings(input);
      assert.deepEqual((yield* settings.snapshot()).composerPredictions, { enabled: true });
      const disabled = yield* Deferred.make<void>();
      const changes = yield* settings.composerPredictionSettingsChanges.pipe(
        Stream.tap(() => Deferred.succeed(disabled, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      yield* settings.update({ type: "update-composer-predictions", input: { enabled: false } });
      yield* Deferred.await(disabled);
      yield* settings.update({ type: "update-composer-predictions", input: { enabled: false } });
      const reopened = yield* makeApplicationSettings(input);
      assert.deepEqual((yield* reopened.snapshot()).composerPredictions, { enabled: false });
      const malformed = yield* Effect.result(
        settings.update({
          type: "update-composer-predictions",
          input: { enabled: "yes" as unknown as boolean },
        }),
      );
      assert.strictEqual(malformed._tag, "Failure");
      assert.deepEqual((yield* settings.snapshot()).composerPredictions, { enabled: false });
      yield* settings.update({ type: "update-composer-predictions", input: { enabled: true } });
      assert.deepEqual(yield* Fiber.join(changes), [{ enabled: false }, { enabled: true }]);
      assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).plugin, { name: "keep" });
    }),
  );

  it.effect(
    "keeps settings writable while a slow prediction observer catches up to the latest value",
    () =>
      Effect.gen(function* () {
        const { root, settingsPath } = fixture();
        const settings = yield* makeApplicationSettings({
          environment: {},
          hostHomeDirectory: root,
          settingsPath,
        });
        const observing = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const observed: boolean[] = [];
        const observer = yield* settings.composerPredictionSettingsChanges.pipe(
          Stream.take(2),
          Stream.runForEach((value) =>
            Effect.gen(function* () {
              observed.push(value.enabled);
              if (observed.length !== 1) return;
              yield* Deferred.succeed(observing, undefined);
              yield* Deferred.await(resume);
            }),
          ),
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* settings.update({ type: "update-composer-predictions", input: { enabled: false } });
        yield* Deferred.await(observing);
        for (let index = 0; index < 32; index += 1) {
          yield* settings.update({
            type: "update-composer-predictions",
            input: { enabled: index % 2 === 0 },
          });
        }
        assert.deepEqual((yield* settings.snapshot()).composerPredictions, { enabled: false });
        yield* Deferred.succeed(resume, undefined);
        yield* Fiber.join(observer);
        assert.deepEqual(observed, [false, false]);
      }),
  );

  it.effect.each(["default", "environment"] as const)(
    "uses the %s Codex home without modifying Profile history or native configuration",
    (source) =>
      Effect.gen(function* () {
        const { root, settingsPath } = fixture('[plugin]\nname = "keep"\n');
        const hostHomeDirectory = path.join(root, "user");
        const nativeHome =
          source === "default"
            ? path.join(hostHomeDirectory, ".codex")
            : path.join(root, "inherited-codex");
        const legacyHome = path.join(root, "agent");
        mkdirSync(path.join(legacyHome, "sessions"), { recursive: true });
        mkdirSync(nativeHome, { recursive: true });
        const rolloutPath = path.join(legacyHome, "sessions", "rollout-retained.jsonl");
        writeFileSync(
          rolloutPath,
          `${JSON.stringify({
            type: "session_meta",
            payload: {
              id: "11111111-1111-4111-8111-111111111111",
              timestamp: "2026-09-30T00:00:00.000Z",
              cwd: root,
              model_provider: "openai",
            },
          })}\n`,
        );
        const nativeConfigPath = path.join(nativeHome, "config.toml");
        const nativeHooksPath = path.join(nativeHome, "hooks.json");
        const legacyConfigPath = path.join(legacyHome, "config.toml");
        const legacyHooksPath = path.join(legacyHome, "hooks.json");
        writeFileSync(nativeConfigPath, 'model = "shared-model"\n');
        writeFileSync(nativeHooksPath, '{"hooks":{"SessionStart":[]}}\n');
        writeFileSync(legacyConfigPath, 'model = "profile-model"\n');
        writeFileSync(legacyHooksPath, '{"hooks":{"Stop":[]}}\n');
        const files = [
          settingsPath,
          rolloutPath,
          nativeConfigPath,
          nativeHooksPath,
          legacyConfigPath,
          legacyHooksPath,
        ];
        const contentsBefore = files.map((file) => readFileSync(file));
        const entriesBefore = readdirSync(root, { recursive: true, encoding: "utf8" }).sort(
          (a, b) => a.localeCompare(b),
        );
        const settings = yield* makeApplicationSettings({
          environment: source === "environment" ? { CODEX_HOME: nativeHome } : {},
          hostHomeDirectory,
          settingsPath,
        });
        const snapshot = yield* settings.snapshot();
        assert.strictEqual(snapshot.codexHome.homePath, "");
        assert.strictEqual(snapshot.codexHome.resolvedHomePath, nativeHome);
        assert.strictEqual(snapshot.codexHome.activeHomePath, nativeHome);
        assert.strictEqual(snapshot.codexHome.source, source);
        assert.isFalse(snapshot.codexHome.restartRequired);
        assert.deepEqual(yield* settings.snapshot(), snapshot);
        assert.deepEqual(
          files.map((file) => readFileSync(file)),
          contentsBefore,
        );
        assert.deepEqual(
          readdirSync(root, { recursive: true, encoding: "utf8" }).sort((a, b) =>
            a.localeCompare(b),
          ),
          entriesBefore,
        );
      }),
  );

  it.effect("persists the Codex executable for the next launch without migrating defaults", () =>
    Effect.gen(function* () {
      const original = '[plugin]\nname = "keep"\n';
      const { settingsPath } = fixture(original);
      const source = {
        settingsPath,
        environment: {},
        hostHomeDirectory: path.resolve("/host/user"),
      };
      const settings = yield* makeApplicationSettings(source);
      assert.deepEqual((yield* settings.snapshot()).codexExecutable, {
        executable: "",
        activeExecutable: "",
      });
      assert.strictEqual(readFileSync(settingsPath, "utf8"), original);
      const staged = yield* settings.update({
        type: "update-codex-executable",
        input: " ~/bin/codex ",
      });
      assert.deepEqual(staged.codexExecutable, { executable: "~/bin/codex", activeExecutable: "" });
      const restarted = yield* makeApplicationSettings(source);
      assert.deepEqual((yield* restarted.snapshot()).codexExecutable, {
        executable: "~/bin/codex",
        activeExecutable: "~/bin/codex",
      });
      const cleared = yield* restarted.update({ type: "update-codex-executable", input: "" });
      assert.deepEqual(cleared.codexExecutable, {
        executable: "",
        activeExecutable: "~/bin/codex",
      });
      const persisted = parseToml(readFileSync(settingsPath, "utf8")) as {
        server: { codex_executable?: string };
      };
      assert.isUndefined(persisted.server.codex_executable);
    }),
  );

  it.effect(
    "stages the Codex home without moving the active runtime and resets to native defaults",
    () =>
      Effect.gen(function* () {
        const { settingsPath } = fixture('[plugin]\nname = "keep"\n');
        const environment = { CODEX_HOME: path.resolve("/host/native-codex") };
        const settings = yield* makeApplicationSettings({
          environment,
          hostHomeDirectory: path.resolve("/host/user"),
          settingsPath,
        });
        const before = yield* settings.snapshot();
        assert.deepEqual(before.codexHome, {
          homePath: "",
          resolvedHomePath: path.resolve("/host/native-codex"),
          source: "environment",
          accountHomePath: "",
          resolvedAccountHomePath: null,
          activeHomePath: path.resolve("/host/native-codex"),
          activeAccountHomePath: null,
          restartRequired: false,
        });
        environment.CODEX_HOME = "/changed-after-startup";
        const staged = yield* settings.update({
          type: "update-codex-home",
          input: { homePath: " ~/work-codex " },
        });
        assert.deepEqual(staged.codexHome, {
          homePath: path.resolve("/host/user/work-codex"),
          resolvedHomePath: path.resolve("/host/user/work-codex"),
          source: "settings",
          accountHomePath: "",
          resolvedAccountHomePath: null,
          activeHomePath: path.resolve("/host/native-codex"),
          activeAccountHomePath: null,
          restartRequired: true,
        });
        const document = parseToml(readFileSync(settingsPath, "utf8")) as {
          server: { codex_home?: string };
          plugin: { name: string };
        };
        assert.strictEqual(document.server.codex_home, path.resolve("/host/user/work-codex"));
        assert.strictEqual(document.plugin.name, "keep");
        const reopened = yield* makeApplicationSettings({
          environment: {},
          hostHomeDirectory: path.resolve("/host/user"),
          settingsPath,
        });
        const reopenedSnapshot = yield* reopened.snapshot();
        assert.strictEqual(
          reopenedSnapshot.codexHome.activeHomePath,
          path.resolve("/host/user/work-codex"),
        );
        assert.isFalse(reopenedSnapshot.codexHome.restartRequired);
        const reset = yield* settings.update({
          type: "update-codex-home",
          input: { homePath: "" },
        });
        assert.deepEqual(reset.codexHome, before.codexHome);
        const resetDocument = parseToml(readFileSync(settingsPath, "utf8")) as {
          server: { codex_home?: string };
        };
        assert.isUndefined(resetDocument.server.codex_home);
      }),
  );

  it.effect(
    "stages account changes independently while retaining shared home and unrelated config",
    () =>
      Effect.gen(function* () {
        const { settingsPath } = fixture('[plugin]\nname = "keep"\n');
        const input = {
          environment: {},
          hostHomeDirectory: path.resolve("/host/user"),
          settingsPath,
        };
        const settings = yield* makeApplicationSettings(input);
        const initial = yield* settings.snapshot();
        const staged = yield* settings.update({
          type: "update-codex-home",
          input: {
            homePath: "",
            accountHomePath: " ~/codex-personal ",
          },
        });
        assert.strictEqual(staged.codexHome.activeHomePath, initial.codexHome.activeHomePath);
        assert.isNull(staged.codexHome.activeAccountHomePath);
        assert.strictEqual(
          staged.codexHome.resolvedAccountHomePath,
          path.resolve("/host/user/codex-personal"),
        );
        assert.isTrue(staged.codexHome.restartRequired);
        const homeOnly = yield* settings.update({
          type: "update-codex-home",
          input: { homePath: "" },
        });
        assert.strictEqual(
          homeOnly.codexHome.resolvedAccountHomePath,
          staged.codexHome.resolvedAccountHomePath,
        );
        const document = parseToml(readFileSync(settingsPath, "utf8")) as {
          server: { codex_account_home: string };
          plugin: { name: string };
        };
        assert.strictEqual(
          document.server.codex_account_home,
          path.resolve("/host/user/codex-personal"),
        );
        assert.strictEqual(document.plugin.name, "keep");
        const reopened = yield* makeApplicationSettings(input);
        const active = yield* reopened.snapshot();
        assert.strictEqual(
          active.codexHome.activeAccountHomePath,
          path.resolve("/host/user/codex-personal"),
        );
        assert.isFalse(active.codexHome.restartRequired);
        const reset = yield* settings.update({
          type: "update-codex-home",
          input: { homePath: "", accountHomePath: "" },
        });
        assert.deepEqual(reset.codexHome, initial.codexHome);
      }),
  );

  it.effect("rejects invalid Codex paths before altering the settings document", () =>
    Effect.gen(function* () {
      const { settingsPath } = fixture("[server]\nhistory_retention = 41\n");
      const settings = yield* makeApplicationSettings({
        environment: {},
        hostHomeDirectory: path.resolve("/host/user"),
        settingsPath,
      });
      const initial = yield* settings.snapshot();
      assert.strictEqual(initial.codexHome.resolvedHomePath, path.resolve("/host/user/.codex"));
      assert.strictEqual(initial.codexHome.source, "default");
      const before = readFileSync(settingsPath);
      for (const homePath of ["relative/codex", "/invalid\0path", "x".repeat(4_097)]) {
        const result = yield* Effect.result(
          settings.update({ type: "update-codex-home", input: { homePath } }),
        );
        assert.isTrue(Result.isFailure(result));
        assert.deepEqual(readFileSync(settingsPath), before);
      }
    }),
  );

  it.effect("serializes concurrent setting-family mutations and preserves unknown TOML", () =>
    Effect.gen(function* () {
      const { settingsPath } = fixture('[plugin]\nname = "keep"\n\n[server]\nunknown = "keep"\n');
      const settings = yield* makeApplicationSettings({
        environment: {},
        settingsPath,
        hostHomeDirectory: path.dirname(settingsPath),
      });

      yield* Effect.all(
        [
          settings.update({
            type: "update-backup",
            input: {
              autoEnabled: true,
              intervalHours: 3,
              retentionCount: 7,
              retentionGiB: 12,
            },
          }),
          settings.update({ type: "update-history", input: { retentionCount: 41 } }),
        ],
        { concurrency: "unbounded" },
      );

      const document = parseToml(readFileSync(settingsPath, "utf8")) as {
        readonly plugin?: { readonly name?: unknown };
        readonly server?: Record<string, unknown>;
      };
      assert.deepEqual(document.plugin, { name: "keep" });
      assert.strictEqual(document.server?.unknown, "keep");
      assert.strictEqual(document.server?.backup_interval_hours, 3);
      assert.strictEqual(document.server?.history_retention, 41);
    }),
  );

  it.effect.each(INBOX_SUGGESTION_MODES)("persists the Inbox's %s suggestion mode", (mode) =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture();
      const input = { environment: {}, hostHomeDirectory: root, settingsPath };
      const settings = yield* makeApplicationSettings(input);
      assert.strictEqual((yield* settings.snapshot()).inbox.suggestions, "automatic");
      yield* settings.update({ type: "update-inbox", input: { suggestions: mode } });
      const reopened = yield* makeApplicationSettings(input);
      assert.strictEqual((yield* reopened.snapshot()).inbox.suggestions, mode);
    }),
  );

  it.effect.each([true, false])("migrates the Inbox's former enabled=%s preference", (enabled) =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture(
        `[server]\ninbox_suggestions_enabled = ${enabled}\nunknown = "keep"\n`,
      );
      const input = { environment: {}, hostHomeDirectory: root, settingsPath };
      const settings = yield* makeApplicationSettings(input);
      const mode = enabled ? "automatic" : "off";
      assert.strictEqual((yield* settings.snapshot()).inbox.suggestions, mode);
      // A managed Inbox write canonicalizes the stored preference without losing its intent.
      yield* settings.update({ type: "update-inbox", input: { instructions: "Prefer notes" } });
      const server = parseToml(readFileSync(settingsPath, "utf8")).server as Record<
        string,
        unknown
      >;
      assert.strictEqual(server.inbox_suggestions, mode);
      assert.notProperty(server, "inbox_suggestions_enabled");
      assert.strictEqual(server.unknown, "keep");
      const reopened = yield* makeApplicationSettings(input);
      assert.strictEqual((yield* reopened.snapshot()).inbox.suggestions, mode);
    }),
  );

  it.effect("prefers the Inbox's mode over its former boolean and defaults invalid modes", () =>
    Effect.gen(function* () {
      for (const [configured, expected] of [
        ["on_request", "on_request"],
        ["invalid", "automatic"],
      ]) {
        const { root, settingsPath } = fixture(
          `[server]\ninbox_suggestions = "${configured}"\n` +
            (configured === "on_request" ? "inbox_suggestions_enabled = false\n" : ""),
        );
        const settings = yield* makeApplicationSettings({
          environment: {},
          hostHomeDirectory: root,
          settingsPath,
        });
        assert.strictEqual((yield* settings.snapshot()).inbox.suggestions, expected);
      }
    }),
  );

  it.effect("keeps how many suggestions run at once within what the dispatcher can run", () =>
    Effect.gen(function* () {
      const read = Effect.fnUntraced(function* (configured: string) {
        const { root, settingsPath } = fixture(`[server]\n${configured}`);
        const settings = yield* makeApplicationSettings({
          environment: {},
          hostHomeDirectory: root,
          settingsPath,
        });
        return (yield* settings.snapshot()).inbox.suggestionConcurrency;
      });
      assert.strictEqual(yield* read(""), 5);
      assert.strictEqual(yield* read("inbox_suggestion_concurrency = 8\n"), 8);
      assert.strictEqual(yield* read("inbox_suggestion_concurrency = 500\n"), 16);
      assert.strictEqual(yield* read("inbox_suggestion_concurrency = 0\n"), 1);
      assert.strictEqual(yield* read('inbox_suggestion_concurrency = "many"\n'), 5);

      const { root, settingsPath } = fixture();
      const settings = yield* makeApplicationSettings({
        environment: {},
        hostHomeDirectory: root,
        settingsPath,
      });
      const saved = yield* settings.inboxSettingsChanges.pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      const updated = yield* settings.update({
        type: "update-inbox",
        input: { suggestionConcurrency: 12 },
      });
      assert.strictEqual(updated.inbox.suggestionConcurrency, 12);
      assert.deepEqual(
        [...(yield* Fiber.join(saved))].map((inbox) => inbox.suggestionConcurrency),
        [12],
      );
      assert.strictEqual((yield* settings.snapshot()).inbox.suggestionConcurrency, 12);
      const refused = yield* settings
        .update({ type: "update-inbox", input: { suggestionConcurrency: 17 } })
        .pipe(Effect.result);
      assert.strictEqual(refused._tag, "Failure");
      assert.strictEqual((yield* settings.snapshot()).inbox.suggestionConcurrency, 12);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses invalid Inbox suggestion modes without changing the saved preference", () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture();
      const settings = yield* makeApplicationSettings({
        environment: {},
        hostHomeDirectory: root,
        settingsPath,
      });
      yield* settings.update({ type: "update-inbox", input: { suggestions: "on_request" } });
      const before = readFileSync(settingsPath);
      for (const input of [
        { suggestions: "invalid" },
        { suggestions: true },
        { suggestionsEnabled: true },
      ]) {
        const result = yield* settings
          .update({
            type: "update-inbox",
            input: input as unknown as UpdateInboxSettingsInput,
          })
          .pipe(Effect.result);
        assert.strictEqual(result._tag, "Failure");
        assert.deepEqual(readFileSync(settingsPath), before);
      }
      assert.strictEqual((yield* settings.snapshot()).inbox.suggestions, "on_request");
    }),
  );

  it.effect(
    "keeps the Inbox chat model, effort and speed with the Agent they were chosen for",
    () =>
      Effect.gen(function* () {
        const { root, settingsPath } = fixture();
        const input = { environment: {}, hostHomeDirectory: root, settingsPath };
        const settings = yield* makeApplicationSettings(input);
        assert.deepInclude((yield* settings.snapshot()).inbox, {
          suggestionsChooseModels: true,
          useModelGuide: true,
          showPageBesideNewChats: true,
          newChatsUseWorktrees: true,
          suggestSavedWindows: false,
        });
        const chosen = {
          instanceId: "codex",
          model: "gpt-6-astra",
          reasoningEffort: "high",
          serviceTier: "fast",
        };
        yield* settings.update({ type: "update-inbox", input: { chatAgent: chosen } });
        const reopened = yield* makeApplicationSettings(input);
        assert.deepEqual((yield* reopened.snapshot()).inbox.chatAgent, chosen);

        // Another Agent at its own defaults leaves nothing of the previous choice behind.
        const other = {
          instanceId: "opencode",
          model: null,
          reasoningEffort: null,
          serviceTier: null,
        };
        yield* reopened.update({ type: "update-inbox", input: { chatAgent: other } });
        assert.deepEqual(
          (yield* makeApplicationSettings(input).pipe(Effect.flatMap((next) => next.snapshot())))
            .inbox.chatAgent,
          other,
        );
        const server = (
          parseToml(readFileSync(settingsPath, "utf8")) as {
            readonly server?: Record<string, unknown>;
          }
        ).server;
        assert.strictEqual(server?.inbox_chat_agent, "opencode");
        yield* reopened.update({
          type: "update-inbox",
          input: {
            suggestionsChooseModels: false,
            useModelGuide: false,
            showPageBesideNewChats: false,
            newChatsUseWorktrees: false,
            suggestSavedWindows: true,
          },
        });
        assert.deepInclude(
          (yield* makeApplicationSettings(input).pipe(Effect.flatMap((next) => next.snapshot())))
            .inbox,
          {
            suggestionsChooseModels: false,
            useModelGuide: false,
            showPageBesideNewChats: false,
            newChatsUseWorktrees: false,
            suggestSavedWindows: true,
          },
        );
        assert.notProperty(server, "inbox_chat_model");
        assert.notProperty(server, "inbox_chat_effort");
        assert.notProperty(server, "inbox_chat_speed");
      }),
  );

  it.effect("ignores a saved temporary worktree root and warns only once", () =>
    Effect.gen(function* () {
      const temporaryRoot = path.join(tmpdir(), "old-worktrees");
      const { root, settingsPath } = fixture(
        `[server]\nworktree_root = ${JSON.stringify(temporaryRoot)}\nworktree_auto_delete_limit = 8\n`,
      );
      const entries: BackendLogEntry[] = [];
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          subscribeToBackendLogs((entry) => entries.push(entry), { level: "warn" }),
        ),
        (unsubscribe) => Effect.sync(unsubscribe),
      );
      const settings = yield* makeApplicationSettings({
        environment: {},
        hostHomeDirectory: root,
        settingsPath,
      });
      const before = readFileSync(settingsPath);

      for (const _ of [1, 2]) {
        const snapshot = yield* settings.snapshot();
        assert.strictEqual(snapshot.managedWorktrees.worktreeRoot, null);
        assert.strictEqual(snapshot.managedWorktrees.autoDeleteLimit, 8);
      }

      assert.deepEqual(readFileSync(settingsPath), before);
      assert.lengthOf(
        entries.filter(
          (entry) => entry.level === "warn" && entry.component === "worktree-settings",
        ),
        1,
      );
    }),
  );

  it.effect("rejects a temporary worktree root before writing any settings in the update", () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture("[server]\nworktree_auto_delete_limit = 8\n");
      const settings = yield* makeApplicationSettings({
        environment: {},
        hostHomeDirectory: root,
        settingsPath,
      });
      const before = readFileSync(settingsPath);
      const rejection = yield* settings
        .update({
          type: "update-managed-worktrees",
          input: { worktreeRoot: path.join(tmpdir(), "future-worktrees"), autoDeleteLimit: 23 },
        })
        .pipe(Effect.flip);

      assert.include(toElectronIpcRendererError(rejection).message, "Choose a folder outside");
      assert.deepEqual(readFileSync(settingsPath), before);
    }),
  );

  it.effect("allows a disposable scenario to save and reopen a temporary worktree root", () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture();
      const input = {
        environment: {},
        hostHomeDirectory: root,
        settingsPath,
        allowTemporaryWorktreeRoot: true,
      };
      const worktreeRoot = path.join(root, "worktrees");
      const settings = yield* makeApplicationSettings(input);
      yield* settings.update({ type: "update-managed-worktrees", input: { worktreeRoot } });

      const reopened = yield* makeApplicationSettings(input);
      assert.strictEqual((yield* reopened.snapshot()).managedWorktrees.worktreeRoot, worktreeRoot);
    }),
  );

  it.effect("ignores legacy root history and removes it on the next managed settings write", () =>
    Effect.gen(function* () {
      const { settingsPath } = fixture(
        [
          "[server]",
          `worktree_root = ${JSON.stringify(path.resolve("/current/root"))}`,
          'worktree_known_roots = ["/old/one", "/old/two"]',
          'git_branch_prefix = "team/"',
          "",
        ].join("\n"),
      );
      const settings = yield* makeApplicationSettings({
        environment: {},
        settingsPath,
        hostHomeDirectory: path.dirname(settingsPath),
      });
      const before = readFileSync(settingsPath);
      const snapshot = yield* settings.snapshot();
      assert.strictEqual(snapshot.managedWorktrees.worktreeRoot, path.resolve("/current/root"));
      assert.deepEqual(readFileSync(settingsPath), before);

      yield* settings.update({
        type: "update-managed-worktrees",
        input: { autoDeleteLimit: 21 },
      });
      const document = parseToml(readFileSync(settingsPath, "utf8")) as {
        readonly server?: Record<string, unknown>;
      };
      assert.isUndefined(document.server?.worktree_known_roots);
      assert.strictEqual(document.server?.worktree_root, path.resolve("/current/root"));
      assert.strictEqual(document.server?.git_branch_prefix, "team/");
    }),
  );

  it.effect("rejects a stale keybinding revision without writing", () =>
    Effect.gen(function* () {
      const { settingsPath } = fixture();
      const settings = yield* makeApplicationSettings({
        environment: {},
        settingsPath,
        hostHomeDirectory: path.dirname(settingsPath),
      });
      const prepared = yield* settings.snapshot();
      yield* settings.update({ type: "update-history", input: { retentionCount: 73 } });
      const before = readFileSync(settingsPath);
      const result = yield* Effect.result(
        settings.update(
          {
            type: "update-command-keybinding",
            commandId: "openSettings",
            input: { type: "set", keybinding: { key: "CmdOrCtrl+," } },
          },
          { expectedRevision: prepared.revision },
        ),
      );
      assert.isTrue(Result.isFailure(result));
      if (Result.isFailure(result)) {
        assert.instanceOf(result.failure, ApplicationSettingsConflictError);
      }
      assert.deepEqual(readFileSync(settingsPath), before);
    }),
  );

  it.effect("persists bounded ACP Agent instance configuration without storing credentials", () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture();
      const settings = yield* makeApplicationSettings({
        environment: {},
        settingsPath,
        hostHomeDirectory: path.dirname(settingsPath),
      });
      const updated = yield* settings.update({
        type: "update-acp-agents",
        input: {
          instances: [
            {
              id: "qoder-main",
              agentDefinitionId: "qoder",
              displayName: "Qoder",
              source: {
                kind: "local",
                executable: "/usr/local/bin/node",
                args: [path.join(root, "qoder/dist/index.js")],
              },
              environment: [],
              customModels: [],
              enabled: true,
              credentials: { kind: "isolated-home", home: path.join(root, "qoder-home") },
              proxy: "inherit-host",
            },
          ],
        },
      });

      assert.deepEqual(updated.acpAgents.instances, [
        {
          id: "qoder-main",
          agentDefinitionId: "qoder",
          displayName: "Qoder",
          source: {
            kind: "local",
            executable: "/usr/local/bin/node",
            args: [path.join(root, "qoder/dist/index.js")],
          },
          environment: [],
          customModels: [],
          enabled: true,
          credentials: { kind: "isolated-home", home: path.join(root, "qoder-home") },
          proxy: "inherit-host",
        },
      ]);
      const source = readFileSync(settingsPath, "utf8");
      assert.notInclude(source, "API_KEY");
      assert.notInclude(source, "token");
    }),
  );

  it.effect("fails closed for malformed and non-UTF-8 documents", () =>
    Effect.gen(function* () {
      for (const source of [
        "[server\n",
        'server = "not-a-table"\n',
        Uint8Array.from([0xff, 0xfe]),
        new Uint8Array(SETTINGS_DOCUMENT_MAX_BYTES + 1),
      ]) {
        const { settingsPath } = fixture(source);
        const settings = yield* makeApplicationSettings({
          environment: {},
          settingsPath,
          hostHomeDirectory: path.dirname(settingsPath),
        });
        const before = readFileSync(settingsPath);
        assert.isTrue(Result.isFailure(yield* Effect.result(settings.snapshot())));
        assert.isTrue(
          Result.isFailure(
            yield* Effect.result(
              settings.update({ type: "update-history", input: { retentionCount: 2 } }),
            ),
          ),
        );
        assert.deepEqual(readFileSync(settingsPath), before);
      }

      const { root, settingsPath } = fixture();
      const targetPath = path.join(root, "target.toml");
      writeFileSync(targetPath, "[server]\n");
      symlinkSync(targetPath, settingsPath);
      const settings = yield* makeApplicationSettings({
        environment: {},
        settingsPath,
        hostHomeDirectory: path.dirname(settingsPath),
      });
      assert.isTrue(Result.isFailure(yield* Effect.result(settings.snapshot())));
    }),
  );
});

it.effect(
  "defaults all usage meters on, persists independent choices and only publishes effective saved changes",
  () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture(
        '[plugin]\nname = "keep"\n[server.usage_meters]\ncodex = false\n',
      );
      const input = { environment: {}, hostHomeDirectory: root, settingsPath };
      const settings = yield* makeApplicationSettings(input);
      const defaults = {
        antigravity: true,
        claude: true,
        codex: false,
        nodexCredit: true,
        workbuddy: true,
      };
      assert.deepEqual((yield* settings.snapshot()).usageMeters, defaults);
      const changes = yield* settings.usageMeterSettingsChanges.pipe(
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      const hidden = {
        antigravity: false,
        claude: false,
        codex: false,
        nodexCredit: false,
        workbuddy: false,
      };
      yield* settings.update({ type: "update-usage-meters", input: hidden });
      yield* settings.update({ type: "update-usage-meters", input: hidden });
      const reopened = yield* makeApplicationSettings(input);
      assert.deepEqual((yield* reopened.snapshot()).usageMeters, hidden);
      const malformed = yield* Effect.result(
        settings.update({
          type: "update-usage-meters",
          input: { ...hidden, codex: "yes" as unknown as boolean },
        }),
      );
      assert.strictEqual(malformed._tag, "Failure");
      assert.deepEqual((yield* settings.snapshot()).usageMeters, hidden);
      const shown = {
        antigravity: true,
        claude: true,
        codex: true,
        nodexCredit: true,
        workbuddy: true,
      };
      yield* settings.update({ type: "update-usage-meters", input: shown });
      assert.deepEqual(yield* Fiber.join(changes), [defaults, hidden, shown]);
      assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).plugin, { name: "keep" });
      const missing = fixture();
      const fresh = yield* makeApplicationSettings({
        environment: {},
        hostHomeDirectory: missing.root,
        settingsPath: missing.settingsPath,
      });
      assert.deepEqual((yield* fresh.snapshot()).usageMeters, shown);
    }),
);

it.effect("persists the Profile's default native execution mode and rejects invalid updates", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture('[plugin]\nname = "keep"\n');
    const source = { environment: {}, hostHomeDirectory: root, settingsPath };
    const settings = yield* makeApplicationSettings(source);
    assert.deepEqual((yield* settings.snapshot()).agentRuntime, {
      defaultRuntimeMode: "full-access",
      automaticWorkAtOnce: 4,
      writingModel: null,
      instructions: DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
      systemPrompts: [],
      projectSystemPrompts: {},
      subagentsMayDelegate: true,
      continueAfterUsageLimits: true,
    });
    for (const defaultRuntimeMode of ["auto", "approval-required", "full-access"] as const) {
      yield* settings.update({ type: "update-agent-runtime", input: { defaultRuntimeMode } });
      const reopened = yield* makeApplicationSettings(source);
      assert.equal(
        (yield* reopened.snapshot()).agentRuntime.defaultRuntimeMode,
        defaultRuntimeMode,
      );
      assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).plugin, { name: "keep" });
    }
    const before = readFileSync(settingsPath, "utf8");
    assert.equal(
      (yield* settings
        .update({ type: "update-agent-runtime", input: { defaultRuntimeMode: "unknown" as never } })
        .pipe(Effect.result))._tag,
      "Failure",
    );
    assert.equal(readFileSync(settingsPath, "utf8"), before);
  }),
);

it.effect("persists the Agent behavior switches, independent of the other Agent settings", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture("");
    const source = { environment: {}, hostHomeDirectory: root, settingsPath };
    const settings = yield* makeApplicationSettings(source);
    yield* settings.update({
      type: "update-agent-runtime",
      input: { subagentsMayDelegate: false },
    });
    yield* settings.update({
      type: "update-agent-runtime",
      input: { continueAfterUsageLimits: false },
    });
    const reopened = yield* (yield* makeApplicationSettings(source)).snapshot();
    assert.isFalse(reopened.agentRuntime.subagentsMayDelegate);
    assert.isFalse(reopened.agentRuntime.continueAfterUsageLimits);
    assert.equal(reopened.agentRuntime.defaultRuntimeMode, "full-access");
    const server = parseToml(readFileSync(settingsPath, "utf8")).server;
    assert.propertyVal(server, "subagents_may_delegate", false);
    assert.propertyVal(server, "continue_after_usage_limits", false);
    // A damaged value falls back to the default without resetting its neighbours.
    writeFileSync(
      settingsPath,
      '[server]\ndefault_runtime_mode = "auto"\nsubagents_may_delegate = "no"\ncontinue_after_usage_limits = 0\n',
    );
    const damaged = (yield* (yield* makeApplicationSettings(source)).snapshot()).agentRuntime;
    assert.isTrue(damaged.subagentsMayDelegate);
    assert.isTrue(damaged.continueAfterUsageLimits);
    assert.equal(damaged.defaultRuntimeMode, "auto");
  }),
);

it.effect("migrates the writing model and keeps it independent of permission mode", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture(
      '[plugin]\nname = "keep"\n[server.title_model]\ninstanceId = "codex"\nmodel = "gpt-6-luna"\n',
    );
    const source = { environment: {}, hostHomeDirectory: root, settingsPath };
    const settings = yield* makeApplicationSettings(source);
    const writingModel = { instanceId: "codex", model: "gpt-6-luna" };
    yield* settings.update({
      type: "update-agent-runtime",
      input: { defaultRuntimeMode: "auto" },
    });
    assert.deepEqual((yield* settings.snapshot()).agentRuntime.writingModel, writingModel);
    const persisted = parseToml(readFileSync(settingsPath, "utf8")).server;
    assert.deepPropertyVal(persisted, "writing_model", writingModel);
    assert.notProperty(persisted, "title_model");
    assert.deepEqual((yield* (yield* makeApplicationSettings(source)).snapshot()).agentRuntime, {
      automaticWorkAtOnce: 4,
      defaultRuntimeMode: "auto",
      writingModel,
      instructions: DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
      systemPrompts: [],
      projectSystemPrompts: {},
      subagentsMayDelegate: true,
      continueAfterUsageLimits: true,
    });

    yield* settings.update({ type: "update-agent-runtime", input: { writingModel: null } });
    assert.deepEqual((yield* settings.snapshot()).agentRuntime, {
      automaticWorkAtOnce: 4,
      defaultRuntimeMode: "auto",
      writingModel: null,
      instructions: DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
      systemPrompts: [],
      projectSystemPrompts: {},
      subagentsMayDelegate: true,
      continueAfterUsageLimits: true,
    });
    assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).plugin, { name: "keep" });

    writeFileSync(
      settingsPath,
      '[server]\ndefault_runtime_mode = "auto"\n[server.title_model]\nmodel = "no-agent"\n',
    );
    assert.deepEqual((yield* (yield* makeApplicationSettings(source)).snapshot()).agentRuntime, {
      automaticWorkAtOnce: 4,
      defaultRuntimeMode: "auto",
      writingModel: null,
      instructions: DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
      systemPrompts: [],
      projectSystemPrompts: {},
      subagentsMayDelegate: true,
      continueAfterUsageLimits: true,
    });
  }),
);

it.effect("round trips ordered Agent instruction cards and an explicitly empty list", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture('[plugin]\nname = "keep"\n');
    const source = { environment: {}, hostHomeDirectory: root, settingsPath };
    const settings = yield* makeApplicationSettings(source);
    const defaultTarget = { providerInstanceId: "codex", model: null, options: {} };
    const exactTarget = {
      providerInstanceId: "deepseek",
      model: "deepseek-v4",
      options: { reasoning: "high", thinking: false },
    };
    const instructions: AgentInstructionsSettings = {
      instructions: [
        {
          ...newHandOffInstruction(exactTarget, "hand-off-custom"),
          audience: ["codex", "claude"],
          eagerness: "measured",
          work: { "frontend-plumbing": "hand-off", ui: "keep" },
          note: "Share test results.",
          customText: "Delegate the tests.",
        },
        { ...newHandOffInstruction(defaultTarget, "hand-off-default"), work: {} },
        { ...newReviewInstruction(exactTarget, "review-custom"), customText: "" },
        newReviewInstruction(defaultTarget, "review-default"),
        {
          ...newTextInstruction("writing"),
          audience: ["codex"],
          title: "Writing",
          text: "Write the test first.\n\nKeep replies short.",
        },
      ],
    };
    yield* settings.update({ type: "update-agent-runtime", input: { instructions } });
    assert.deepEqual(
      (yield* (yield* makeApplicationSettings(source)).snapshot()).agentRuntime.instructions,
      instructions,
    );
    assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).plugin, { name: "keep" });

    const empty = { ...instructions, instructions: [] };
    yield* settings.update({ type: "update-agent-runtime", input: { instructions: empty } });
    assert.deepEqual(
      (yield* (yield* makeApplicationSettings(source)).snapshot()).agentRuntime.instructions,
      empty,
    );
  }),
);

it.effect("keeps every system prompt's words, and reads past one it can't", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture("");
    const source = { environment: {}, hostHomeDirectory: root, settingsPath };
    const settings = yield* makeApplicationSettings(source);
    const systemPrompts: SavedSystemPrompt[] = [
      {
        ...newSystemPrompt(),
        name: "翻译",
        text: '  # Role\n\nReply with """only""" the translation.\r\n\t\\n stays as written.\n',
        nodex: false,
        instructions: false,
      },
      { ...newSystemPrompt(), main: "agent", text: "Kept for later", nodex: false },
    ];
    const reopened = Effect.fnUntraced(function* () {
      return (yield* (yield* makeApplicationSettings(source)).snapshot()).agentRuntime
        .systemPrompts;
    });
    const projectSystemPrompts = {
      "0192aa11-project": systemPrompts[0]!.id,
      "project.with dots": "reviews@nodex-mods/reviewer",
    };
    yield* settings.update({
      type: "update-agent-runtime",
      input: { systemPrompts, projectSystemPrompts },
    });
    assert.deepEqual(yield* reopened(), systemPrompts);
    assert.deepEqual(
      (yield* (yield* makeApplicationSettings(source)).snapshot()).agentRuntime
        .projectSystemPrompts,
      projectSystemPrompts,
    );

    writeFileSync(
      settingsPath,
      stringifyToml({
        server: { system_prompts: [{ ...systemPrompts[0], main: "other" }, ...systemPrompts] },
      }),
    );
    assert.deepEqual(yield* reopened(), systemPrompts);

    // One written before Mods were a choice of their own had them.
    const { mods: _mods, ...earlier } = systemPrompts[0]!;
    writeFileSync(settingsPath, stringifyToml({ server: { system_prompts: [earlier] } }));
    assert.deepEqual(yield* reopened(), [{ ...earlier, mods: true }]);
  }),
);

it.effect("loads legacy standing instructions after the disabled suggestions", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture(
      '[server.agent_instructions]\nartifactOpening = "never"\nstandingInstructions = "Keep replies short."\n',
    );
    const source = { environment: {}, hostHomeDirectory: root, settingsPath };
    const settings = yield* makeApplicationSettings(source);
    const expected = {
      instructions: [
        ...DEFAULT_AGENT_INSTRUCTIONS_SETTINGS.instructions,
        { ...newTextInstruction("legacy-standing-instructions"), text: "Keep replies short." },
      ],
    };
    assert.deepEqual((yield* settings.snapshot()).agentRuntime.instructions, expected);
    yield* settings.update({ type: "update-agent-runtime", input: { defaultRuntimeMode: "auto" } });
    assert.notMatch(readFileSync(settingsPath, "utf8"), /standingInstructions|artifactOpening/u);
    assert.deepEqual(
      (yield* (yield* makeApplicationSettings(source)).snapshot()).agentRuntime.instructions,
      expected,
    );
  }),
);

it.effect("reads the first valid instruction for each id up to the Profile limit", () =>
  Effect.gen(function* () {
    const valid = Array.from({ length: AGENT_INSTRUCTIONS_MAX_COUNT + 1 }, (_, index) => ({
      ...newTextInstruction(`instruction-${index}`),
      text: `Instruction ${index}`,
    }));
    const first = valid[0]!;
    const { root, settingsPath } = fixture(
      stringifyToml({
        server: {
          agent_instructions: {
            instructions: [
              { ...first, audience: false },
              first,
              { ...first, text: "Duplicate" },
              ...valid.slice(1),
            ],
          },
        },
      }),
    );
    const settings = yield* makeApplicationSettings({
      environment: {},
      hostHomeDirectory: root,
      settingsPath,
    });
    assert.deepEqual((yield* settings.snapshot()).agentRuntime.instructions, {
      instructions: valid.slice(0, AGENT_INSTRUCTIONS_MAX_COUNT),
    });
    const before = readFileSync(settingsPath, "utf8");
    assert.equal(
      (yield* settings
        .update({
          type: "update-agent-runtime",
          input: {
            instructions: { instructions: "unknown" as never },
          },
        })
        .pipe(Effect.result))._tag,
      "Failure",
    );
    assert.equal(readFileSync(settingsPath, "utf8"), before);
  }),
);

it.effect(
  "persists machine Agent capacity independently of permissions and rejects out-of-range values",
  () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture("");
      const source = { environment: {}, hostHomeDirectory: root, settingsPath };
      const settings = yield* makeApplicationSettings(source);
      for (const automaticWorkAtOnce of [1, 7, 16]) {
        yield* settings.update({
          type: "update-agent-runtime",
          input: { defaultRuntimeMode: "approval-required", automaticWorkAtOnce },
        });
        const reopened = yield* makeApplicationSettings(source);
        assert.deepEqual((yield* reopened.snapshot()).agentRuntime, {
          defaultRuntimeMode: "approval-required",
          automaticWorkAtOnce,
          writingModel: null,
          instructions: DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
          systemPrompts: [],
          projectSystemPrompts: {},
          subagentsMayDelegate: true,
          continueAfterUsageLimits: true,
        });
      }
      const before = readFileSync(settingsPath, "utf8");
      for (const automaticWorkAtOnce of [0, 17, 1.5]) {
        const result = yield* settings
          .update({
            type: "update-agent-runtime",
            input: { defaultRuntimeMode: "full-access", automaticWorkAtOnce },
          })
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
      }
      assert.equal(readFileSync(settingsPath, "utf8"), before);
    }),
);

it.effect("keeps only Nodex's switch from a policy saved with a switch per provider", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture(
      '[server.model_policy]\nprovidersOff = ["nodex", "claude_work"]\nexceptions = [\'["codex","gpt-5.6-sol"]\']\nagentsMayChooseCredit = true\n',
    );
    const settings = yield* makeApplicationSettings({
      environment: {},
      hostHomeDirectory: root,
      settingsPath,
    });
    assert.deepEqual((yield* settings.snapshot()).modelPolicy, {
      nodexOff: true,
      exceptions: ['["codex","gpt-5.6-sol"]'],
      agentsMayChooseCredit: true,
    });
  }),
);

it.effect(
  "persists model policy independently of account and meter settings, preserving unrelated TOML",
  () =>
    Effect.gen(function* () {
      const { root, settingsPath } = fixture('[plugin]\nname = "keep"\n');
      const input = { environment: {}, hostHomeDirectory: root, settingsPath };
      const settings = yield* makeApplicationSettings(input);
      const policy = {
        nodexOff: true,
        exceptions: ['["nodex","codex","gpt-6.1-sol"]'],
        agentsMayChooseCredit: false,
        workBuddyRateLimits: { '["acp-workbuddy","flash-sg"]': 0.03 },
      };
      yield* settings.update({ type: "update-model-policy", input: policy });
      const reopened = yield* makeApplicationSettings(input);
      assert.deepEqual((yield* reopened.snapshot()).modelPolicy, policy);
      assert.deepEqual((yield* reopened.snapshot()).usageMeters, {
        antigravity: true,
        codex: true,
        claude: true,
        nodexCredit: true,
        workbuddy: true,
      });
      assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).plugin, { name: "keep" });
      const bad = yield* Effect.result(
        settings.update({
          type: "update-model-policy",
          input: { ...policy, agentsMayChooseCredit: "yes" as never },
        }),
      );
      assert.strictEqual(bad._tag, "Failure");
      assert.deepEqual((yield* settings.snapshot()).modelPolicy, policy);
    }),
);

it.effect("serializes different driver writes through one Profile document", () =>
  Effect.gen(function* () {
    const { root, settingsPath } = fixture("[unrelated]\npresent = true\n");
    const settings = yield* makeApplicationSettings({
      environment: {},
      hostHomeDirectory: root,
      settingsPath,
    });
    const claude = claudeProfile({ displayName: "Claude work", enabled: false });
    const opencode = openCodeProfile({ displayName: "OpenCode work" });
    yield* Effect.all(
      [claude, opencode].map((profile) =>
        settings.update({
          type: "update-agent-profiles",
          input: { driver: profile.driver, instances: [agentProfileInput(profile)] },
        }),
      ),
      { concurrency: "unbounded" },
    );
    const snapshot = yield* settings.snapshot();
    // Antigravity keeps its default profile, which uses agy on this computer.
    assert.deepEqual(snapshot.agentProfiles, [
      claude,
      antigravityProfile({ id: antigravityAgent.profile.initialId }),
      opencode,
    ]);
    assert.deepEqual(parseToml(readFileSync(settingsPath, "utf8")).unrelated, { present: true });
  }),
);
