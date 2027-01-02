import type {
  CommandKeybindingRejection,
  CommandKeymapState,
} from "../../../shared/command-keybindings";
import { MiniRuntime } from "../../mini/MiniRuntime";
import { WindowSaveRuntime } from "../../window-save/WindowSaveRuntime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import type { IpcMainInvokeEvent } from "electron";
import { testLayer as mainConfigLayer } from "../../app/MainConfig";
import {
  DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
  newTextInstruction,
} from "../../../shared/agent-instructions-settings";
import { AgentRuntimeProviderConfiguration } from "../../agent-runtime/AgentRuntimeProviderConfiguration";
import { ApplicationMenuRuntime } from "../../host-runtime/ApplicationMenuRuntime";
import { DictationRuntime } from "../../host-runtime/DictationRuntime";
import { StoreAdministrationSchedulerRuntime } from "../../host-runtime/StoreAdministrationSchedulerRuntime";
import { makeTestElectronIpc } from "../../platform/electron/ElectronIpc.test-support";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";
import {
  ApplicationSettings,
  make as makeApplicationSettings,
} from "../../settings/ApplicationSettings";
import { DesktopNotificationRuntime } from "../../host-runtime/DesktopNotificationRuntime";
import { CoreAuthority } from "../../core-runtime/CoreAuthority";
import { CoreModules } from "../../core-runtime/CoreModules";
import { ApplicationSettingsIpcError, live } from "./ApplicationSettingsIpc";
import {
  getMainLanguageSettings,
  onMainLocaleChange,
  resetMainLocaleForTests,
} from "../../i18n/main-intl";
import {
  AgentRuntimeProviderConfigurationError,
  type ProviderConfigurationResult,
} from "../../agent-runtime/AgentRuntimeProviderConfiguration";

const MINI_SENDER_ID = 8;

type Handler = (
  event: IpcMainInvokeEvent,
  ...args: readonly unknown[]
) => Effect.Effect<unknown, ApplicationSettingsIpcError>;

const languageBroadcasts = vi.hoisted(() => ({
  workbench: vi.fn(),
  overlay: vi.fn(),
  browser: vi.fn(),
}));
vi.mock("electron", async (importOriginal) => ({
  ...(await importOriginal<typeof import("electron")>()),
  app: {
    getPreferredSystemLanguages: () => [],
    getLocale: () => "zh-HK",
  },
  BrowserWindow: {
    getAllWindows: () =>
      [
        { url: "app://-/index.html", send: languageBroadcasts.workbench },
        {
          url: "app://-/index.html?initialRoute=/mini",
          send: languageBroadcasts.overlay,
        },
        { url: "https://example.com", send: languageBroadcasts.browser },
      ].map(({ url, send }) => ({
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false, getURL: () => url, send },
      })),
  },
}));

it.effect("validates and persists settings with the owning window authority", () =>
  Effect.gen(function* () {
    let autoHandle: readonly import("../../../shared/inbox").InboxAutoHandle[] = [];
    const handlers = new Map<string, Handler>();
    let providerRefreshes = 0;
    let providerResult: ProviderConfigurationResult = { applied: true, deferredInstanceIds: [] };
    let providerFailure = false;
    const settingsRoot = mkdtempSync(path.join(tmpdir(), "nodex-application-settings-ipc-"));
    const settingsPath = path.join(settingsRoot, "config.toml");
    const settings = yield* makeApplicationSettings({
      environment: {},
      hostHomeDirectory: settingsRoot,
      settingsPath,
    });
    const ipc = makeTestElectronIpc({
      handle: (channel, handler) =>
        Effect.acquireRelease(
          Effect.sync(() => handlers.set(channel, handler as Handler)),
          () => Effect.sync(() => handlers.delete(channel)),
        ).pipe(Effect.asVoid),
      on: () => Effect.void,
    });
    const menus = ApplicationMenuRuntime.of({
      snapshot: () => Effect.succeed({ menus: [] }),
      invoke: () => Effect.succeed(true),
      refresh: () => undefined,
      bindHistory: () => Effect.succeed(1),
      publishHistory: () => Effect.void,
    });
    let miniRegistrationIssue: CommandKeybindingRejection | null = null;
    let miniKeymap: CommandKeymapState | null = null;
    let windowSaveRegistrationIssue: CommandKeybindingRejection | null = null;
    let restoredDictationKeymaps = 0;
    let keymapAdmissionsInFlight = 0;
    let peakKeymapAdmissions = 0;
    const dictation = DictationRuntime.of({
      syncCommandKeymap: () =>
        Effect.gen(function* () {
          keymapAdmissionsInFlight += 1;
          peakKeymapAdmissions = Math.max(peakKeymapAdmissions, keymapAdmissionsInFlight);
          yield* Effect.yieldNow;
          keymapAdmissionsInFlight -= 1;
          return null;
        }),
      restoreCommandKeymap: () =>
        Effect.sync(() => {
          restoredDictationKeymaps += 1;
        }),
    } as unknown as DictationRuntime["Service"]);
    const schedulers = StoreAdministrationSchedulerRuntime.of({
      configureBackup: () => Effect.void,
    } as unknown as StoreAdministrationSchedulerRuntime["Service"]);
    const broadcasts: Array<{ channel: string; value: unknown }> = [];
    const appRenderers = () => [
      {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (channel: string, value: unknown) => broadcasts.push({ channel, value }),
        },
      },
    ];
    const windows = WindowRuntime.of({
      all: appRenderers,
      appRenderers,
      has: () => true,
      hasAppRenderer: () => true,
      hasAuxiliaryRole: (id: number, role: string) => id === MINI_SENDER_ID && role === "mini",
    } as unknown as WindowRuntime["Service"]);
    const scope = yield* Scope.make();
    yield* Layer.buildWithScope(
      live.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(CoreAuthority, {
              identity: { libraryId: "personal" },
            } as CoreAuthority["Service"]),
            Layer.succeed(CoreModules, {
              workspace: {
                read: () =>
                  Effect.succeed({
                    value: { kind: "inbox_routing_consent", auto_handle: autoHandle },
                  }),
                apply: ({ intent }: { intent: { auto_handle: typeof autoHandle } }) =>
                  Effect.sync(() => {
                    autoHandle = intent.auto_handle;
                    return {};
                  }),
              },
            } as unknown as CoreModules["Service"]),
            Layer.succeed(ApplicationMenuRuntime, menus),
            Layer.succeed(ApplicationSettings, settings),
            Layer.succeed(AgentRuntimeProviderConfiguration, {
              refresh: Effect.suspend(() => {
                providerRefreshes += 1;
                return providerFailure
                  ? Effect.fail(new AgentRuntimeProviderConfigurationError({ cause: "offline" }))
                  : Effect.succeed(providerResult);
              }),
            }),
            Layer.succeed(DictationRuntime, dictation),
            Layer.succeed(MiniRuntime, {
              panel: null,
              shown: Effect.succeed(false),
              setShown: () => Effect.void,
              requestPreviewDock: Effect.void,
              setPreviewsDocked: () => Effect.void,
              restingCoverage: () => ({ chats: [], turns: [], showing: false }),
              presentReadback: () => false,
              syncCommandKeymap: (state) =>
                Effect.sync(() => {
                  miniKeymap = state;
                  return miniRegistrationIssue;
                }),
              decorateKeymap: (state) => state,
              withDialog: (_, open) => open(),
            }),
            Layer.succeed(WindowSaveRuntime, {
              save: Effect.void,
              act: () => Effect.void,
              syncCommandKeymap: () => Effect.sync(() => windowSaveRegistrationIssue),
              decorateKeymap: (state) => state,
            }),
            Layer.succeed(DesktopNotificationRuntime, {
              authorization: {
                read: Effect.succeed("authorized"),
                request: Effect.succeed("authorized"),
              },
            } as unknown as DesktopNotificationRuntime["Service"]),
            Layer.succeed(StoreAdministrationSchedulerRuntime, schedulers),
            Layer.succeed(ElectronIpc, ipc),
            mainConfigLayer({
              homeDirectory: settingsRoot,
              nodexHome: settingsRoot,
              profileSettingsPath: settingsPath,
            }),
            Layer.succeed(WindowRuntime, windows),
          ),
        ),
      ),
      scope,
    );

    const frame = { url: "app://-/index.html" };
    const event = {
      sender: { getType: () => "window", id: 7, mainFrame: frame },
      senderFrame: frame,
    } as unknown as IpcMainInvokeEvent;
    resetMainLocaleForTests();
    yield* Effect.addFinalizer(() => Effect.sync(resetMainLocaleForTests));
    const observedLocales: string[] = [];
    onMainLocaleChange((locale) => observedLocales.push(locale));
    const updateLanguage = handlers.get("settings:language:update")!;
    assert.deepEqual(yield* updateLanguage(event, "zh-CN"), {
      preference: "zh-CN",
      locale: "zh-CN",
    });
    assert.deepEqual(getMainLanguageSettings(), { preference: "zh-CN", locale: "zh-CN" });
    assert.strictEqual((yield* settings.snapshot()).languagePreference, "zh-CN");
    assert.strictEqual((yield* Effect.result(updateLanguage(event, "zh-TW")))._tag, "Failure");
    assert.deepEqual(yield* updateLanguage(event, "en-US"), {
      preference: "en-US",
      locale: "en-US",
    });
    const auto = { preference: null, locale: "zh-CN" };
    assert.deepEqual(yield* updateLanguage(event, null), auto);
    assert.deepEqual(observedLocales, ["zh-CN", "en-US", "zh-CN"]);
    assert.deepEqual(languageBroadcasts.workbench.mock.lastCall, [
      "settings:language:changed",
      auto,
    ]);
    assert.deepEqual(languageBroadcasts.overlay.mock.lastCall, ["settings:language:changed", auto]);
    assert.strictEqual(languageBroadcasts.browser.mock.calls.length, 0);
    assert.deepEqual(yield* handlers.get("settings:thread-notifications:get")!(event), {
      turnMode: "unseen",
      questionsEnabled: true,
      readbackEnabled: true,
    });
    const notificationSettings = {
      turnMode: "always",
      questionsEnabled: false,
      readbackEnabled: false,
    };
    assert.deepEqual(
      yield* handlers.get("settings:thread-notifications:update")!(event, notificationSettings),
      notificationSettings,
    );
    assert.deepEqual(
      yield* handlers.get("settings:thread-notifications:get")!(event),
      notificationSettings,
    );
    const invalidReadback = yield* Effect.result(
      handlers.get("settings:thread-notifications:update")!(event, {
        ...notificationSettings,
        readbackEnabled: "yes",
      }),
    );
    assert.strictEqual(invalidReadback._tag, "Failure");
    assert.deepEqual(yield* handlers.get("settings:terminal-shell:get")!(event), {
      windowsShell: "automatic",
    });
    assert.deepEqual(
      yield* handlers.get("settings:terminal-shell:update")!(event, { windowsShell: "git-bash" }),
      { windowsShell: "git-bash" },
    );
    const invalidShell = yield* Effect.result(
      handlers.get("settings:terminal-shell:update")!(event, { windowsShell: "wsl" }),
    );
    assert.strictEqual(invalidShell._tag, "Failure");
    yield* Effect.yieldNow;
    assert.isTrue(
      broadcasts.some(
        (entry) =>
          entry.channel === "terminal-shell-settings-changed" &&
          (entry.value as { windowsShell: string }).windowsShell === "git-bash",
      ),
    );
    assert.deepEqual(yield* handlers.get("settings:usage-meters:get")!(event), {
      antigravity: true,
      claude: true,
      codex: true,
      nodexCredit: true,
      workbuddy: true,
    });
    assert.deepEqual(
      yield* handlers.get("settings:usage-meters:update")!(event, {
        antigravity: false,
        claude: false,
        codex: true,
        nodexCredit: false,
      }),
      { antigravity: false, claude: false, codex: true, nodexCredit: false, workbuddy: true },
    );
    yield* Effect.yieldNow;
    assert.deepEqual(
      broadcasts.filter(({ channel }) => channel === "usage-meter-settings-changed").at(-1)?.value,
      { antigravity: false, claude: false, codex: true, nodexCredit: false, workbuddy: true },
    );
    assert.strictEqual(
      yield* handlers.get("settings:notification-authorization:read")!(event),
      "authorized",
    );
    assert.strictEqual(
      yield* handlers.get("settings:notification-authorization:request")!(event),
      "authorized",
    );
    const untrustedEvent = {
      ...event,
      senderFrame: { url: "https://example.com" },
    } as IpcMainInvokeEvent;
    for (const channel of [
      "settings:notification-authorization:read",
      "settings:notification-authorization:request",
      "settings:model-policy:get",
      "settings:model-policy:update",
      "settings:notification-authorization:open-settings",
    ]) {
      assert.strictEqual(
        (yield* Effect.result(handlers.get(channel)!(untrustedEvent)))._tag,
        "Failure",
      );
    }
    assert.deepEqual(yield* handlers.get("settings:agent-runtime:get")!(event), {
      automaticWorkAtOnce: 4,
      defaultRuntimeMode: "full-access",
      writingModel: null,
      instructions: DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
      systemPrompts: [],
      projectSystemPrompts: {},
      subagentsMayDelegate: true,
      continueAfterUsageLimits: true,
    });
    const instructions = {
      instructions: [{ ...newTextInstruction("ipc-guidance"), text: "Keep answers short." }],
    };
    assert.deepEqual(
      yield* handlers.get("settings:agent-runtime:update")!(event, {
        defaultRuntimeMode: "auto",
        instructions,
      }),
      {
        automaticWorkAtOnce: 4,
        defaultRuntimeMode: "auto",
        writingModel: null,
        instructions,
        systemPrompts: [],
        projectSystemPrompts: {},
        subagentsMayDelegate: true,
        continueAfterUsageLimits: true,
      },
    );
    assert.strictEqual(providerRefreshes, 1);
    assert.equal(
      (yield* Effect.result(
        handlers.get("settings:agent-runtime:update")!(event, {
          defaultRuntimeMode: "acceptAlways",
        }),
      ))._tag,
      "Failure",
    );
    assert.equal(
      (yield* Effect.result(
        handlers.get("settings:agent-runtime:update")!(untrustedEvent, {
          defaultRuntimeMode: "full-access",
          automaticWorkAtOnce: 4,
        }),
      ))._tag,
      "Failure",
    );
    assert.deepEqual(yield* handlers.get("settings:composer-predictions:get")!(event), {
      enabled: true,
    });
    assert.strictEqual(
      (yield* Effect.result(
        handlers.get("settings:composer-predictions:update")!(untrustedEvent, { enabled: false }),
      ))._tag,
      "Failure",
    );
    assert.strictEqual(
      (yield* Effect.result(
        handlers.get("settings:composer-predictions:update")!(event, { enabled: "false" }),
      ))._tag,
      "Failure",
    );
    assert.deepEqual(
      yield* handlers.get("settings:composer-predictions:update")!(event, { enabled: false }),
      { enabled: false },
    );
    yield* Effect.yieldNow;
    assert.deepEqual(
      broadcasts.filter(({ channel }) => channel === "composer-prediction-settings-changed"),
      [{ channel: "composer-prediction-settings-changed", value: { enabled: false } }],
    );
    assert.strictEqual(providerRefreshes, 1);
    const readMini = handlers.get("settings:mini:get")!;
    const updateMini = handlers.get("settings:mini:update")!;
    assert.deepEqual(yield* readMini(event), {
      settings: { shown: false, resting: "always" },
      revision: 0,
    });
    assert.strictEqual(
      (yield* Effect.result(updateMini(untrustedEvent, { shown: true })))._tag,
      "Failure",
    );
    assert.strictEqual(
      (yield* Effect.result(updateMini(event, { resting: "on-demand" })))._tag,
      "Failure",
    );
    const shownMini = { settings: { shown: true, resting: "always" }, revision: 1 };
    assert.deepEqual(yield* updateMini(event, { shown: true }), shownMini);
    assert.deepEqual(yield* readMini(event), shownMini);
    yield* settings.update({ type: "update-mini", input: { shown: false, resting: "active" } });
    yield* Effect.yieldNow;
    assert.deepEqual(
      broadcasts.filter(({ channel }) => channel === "mini-settings-changed").at(-1),
      {
        channel: "mini-settings-changed",
        value: { settings: { shown: false, resting: "active" }, revision: 2 },
      },
    );

    // Mini's composer can make its chosen model the Inbox's own and change nothing else.
    const updateInbox = handlers.get("settings:inbox:update")!;
    const miniEvent = {
      sender: { getType: () => "window", id: MINI_SENDER_ID, mainFrame: frame },
      senderFrame: frame,
    } as unknown as IpcMainInvokeEvent;
    const chatAgent = {
      instanceId: "codex",
      model: "gpt-6-luna",
      reasoningEffort: "medium",
      serviceTier: null,
    };
    assert.deepEqual(
      ((yield* updateInbox(miniEvent, { chatAgent })) as { chatAgent: unknown }).chatAgent,
      chatAgent,
    );
    assert.strictEqual(
      (yield* Effect.result(updateInbox(miniEvent, { chatAgent, suggestions: "off" })))._tag,
      "Failure",
    );
    assert.strictEqual(
      ((yield* updateInbox(event, { suggestions: "off" })) as { suggestions: string }).suggestions,
      "off",
    );

    const readInbox = handlers.get("settings:inbox:get")!;
    assert.deepEqual(((yield* readInbox(event)) as { autoHandle: unknown }).autoHandle, []);
    assert.strictEqual(
      (yield* Effect.result(updateInbox(miniEvent, { autoHandle: ["file_messages"] })))._tag,
      "Failure",
    );
    assert.deepEqual(
      (
        (yield* updateInbox(event, { autoHandle: ["file_messages", "answer_chats"] })) as {
          autoHandle: unknown;
        }
      ).autoHandle,
      ["file_messages", "answer_chats"],
    );
    assert.deepEqual(((yield* readInbox(event)) as { autoHandle: unknown }).autoHandle, [
      "file_messages",
      "answer_chats",
    ]);

    const readProfiles = handlers.get("settings:agent-profiles:get")!;
    const saveProfiles = handlers.get("settings:agent-profiles:update")!;
    assert.strictEqual((yield* Effect.result(readProfiles(event, "unknown")))._tag, "Failure");
    assert.strictEqual(
      (yield* Effect.result(saveProfiles(untrustedEvent, { driver: "claudeAgent", instances: [] })))
        ._tag,
      "Failure",
    );
    assert.strictEqual(
      (yield* Effect.result(saveProfiles(event, { driver: "opencode", instances: [{}] })))._tag,
      "Failure",
    );
    assert.strictEqual(providerRefreshes, 1);
    for (const driver of ["claudeAgent", "opencode", "antigravity"] as const) {
      assert.deepEqual(yield* saveProfiles(event, { driver, instances: [] }), { instances: [] });
      assert.deepEqual(yield* readProfiles(event, driver), { instances: [] });
    }
    yield* handlers.get("settings:acp-agents:update")!(event, { instances: [] });
    assert.strictEqual(providerRefreshes, 5);
    const acpInstance = {
      id: "acp-work",
      agentDefinitionId: "generic",
      displayName: "Work",
      enabled: true,
      source: { kind: "local", executable: "generic", args: [] },
      environment: [],
      customModels: [],
      credentials: { kind: "isolated-home", home: settingsRoot },
      proxy: "isolated",
    };
    providerResult = {
      applied: false,
      deferredInstanceIds: ["acp-work"!],
    };
    const deferred = yield* handlers.get("settings:acp-agents:update")!(event, {
      instances: [acpInstance],
    });
    assert.deepEqual(deferred, {
      instances: [acpInstance],
      deferredInstanceIds: ["acp-work"],
      configurationStatus: "deferred",
    });
    assert.isFalse(readFileSync(settingsPath, "utf8").includes("deferredInstanceIds"));
    const savedBytes = readFileSync(settingsPath, "utf8");
    const broadcastsBeforeStatus = broadcasts.length;
    assert.deepEqual(yield* handlers.get("settings:acp-agents:configuration-status")!(event), {
      deferredInstanceIds: ["acp-work"],
      configurationStatus: "deferred",
    });
    providerResult = { applied: true, deferredInstanceIds: [] };
    assert.deepEqual(yield* handlers.get("settings:acp-agents:configuration-status")!(event), {
      deferredInstanceIds: [],
      configurationStatus: "applied",
    });
    assert.equal(readFileSync(settingsPath, "utf8"), savedBytes);
    assert.equal(broadcasts.length, broadcastsBeforeStatus);
    providerFailure = true;
    assert.deepEqual(yield* handlers.get("settings:acp-agents:configuration-status")!(event), {
      deferredInstanceIds: [],
      configurationStatus: "failed",
    });
    const refreshesBeforeUntrusted = providerRefreshes;
    assert.equal(
      (yield* Effect.result(
        handlers.get("settings:acp-agents:configuration-status")!(untrustedEvent),
      ))._tag,
      "Failure",
    );
    assert.equal(providerRefreshes, refreshesBeforeUntrusted);
    const failed = yield* handlers.get("settings:acp-agents:update")!(event, {
      instances: [acpInstance],
    });
    assert.deepEqual(failed, {
      instances: [acpInstance],
      deferredInstanceIds: [],
      configurationStatus: "failed",
    });
    providerFailure = false;
    providerResult = { applied: true, deferredInstanceIds: [] };
    const rejectedShortcut = (yield* handlers.get("set-codex-command-keybinding")!(
      event,
      "globalDictationHold",
      { type: "set", keybinding: { key: "Y" } },
    )) as {
      readonly type: string;
      readonly reason?: { readonly kind: string; readonly message: string };
    };
    assert.strictEqual(rejectedShortcut.type, "rejected");
    assert.deepEqual(
      rejectedShortcut.reason,
      process.platform === "win32"
        ? {
            kind: "unsupported-key",
            message: "This shortcut key is not supported.",
          }
        : {
            kind: "modifier-required",
            message: "Shortcut must include Cmd/Ctrl or Alt.",
          },
    );
    miniRegistrationIssue = {
      kind: "shortcut-unavailable",
      message: "The Mini shortcut is already in use or unavailable.",
    };
    const savedKeymap = (yield* settings.snapshot()).commandKeymap;
    const miniBinding = yield* handlers.get("set-codex-command-keybinding")!(event, "openMini", {
      type: "set",
      keybinding: { key: "Alt+Shift+F8" },
    });
    assert.deepEqual(miniBinding, {
      type: "rejected",
      state: savedKeymap,
      reason: miniRegistrationIssue,
    });
    assert.deepEqual((yield* settings.snapshot()).commandKeymap, savedKeymap);
    assert.strictEqual(restoredDictationKeymaps, 1);
    miniRegistrationIssue = null;
    // A shortcut one feature cannot take leaves every other feature on its saved one.
    windowSaveRegistrationIssue = {
      kind: "shortcut-unavailable",
      message: "This shortcut is already in use or unavailable.",
    };
    assert.deepEqual(yield* handlers.get("reset-codex-command-keybindings")!(event), {
      type: "rejected",
      state: savedKeymap,
      reason: windowSaveRegistrationIssue,
    });
    assert.deepEqual(miniKeymap, savedKeymap);
    assert.strictEqual(restoredDictationKeymaps, 2);
    windowSaveRegistrationIssue = null;

    const keybindingResults = yield* Effect.all(
      [
        handlers.get("set-codex-command-keybinding")!(event, "settings", {
          type: "set",
          keybinding: { key: "CmdOrCtrl+Shift+1" },
        }),
        handlers.get("set-codex-command-keybinding")!(event, "newWindow", {
          type: "set",
          keybinding: { key: "CmdOrCtrl+Shift+2" },
        }),
      ],
      { concurrency: "unbounded" },
    );
    assert.deepEqual(
      keybindingResults.map((result) => (result as { readonly type: string }).type),
      ["applied", "applied"],
    );
    assert.strictEqual(peakKeymapAdmissions, 1);
    const invalid = yield* Effect.result(
      handlers.get("settings:backup:update")!(event, {
        autoEnabled: true,
        intervalHours: 6,
        retentionCount: 28,
        retentionGiB: 32,
        unexpected: true,
      }),
    );
    assert.strictEqual(invalid._tag, "Failure");
    const invalidCodexHome = yield* Effect.result(
      handlers.get("settings:codex-home:update")!(event, { homePath: "/codex", unexpected: true }),
    );
    assert.strictEqual(invalidCodexHome._tag, "Failure");
    const home = (yield* handlers.get("settings:codex-home:get")!(event)) as {
      activeHomePath: string;
    };
    const savedHome = (yield* handlers.get("settings:codex-home:update")!(event, {
      homePath: path.join(settingsRoot, "codex"),
    })) as { activeHomePath: string; resolvedHomePath: string; restartRequired: boolean };
    assert.strictEqual(savedHome.activeHomePath, home.activeHomePath);
    assert.strictEqual(savedHome.resolvedHomePath, path.join(settingsRoot, "codex"));
    assert.isTrue(savedHome.restartRequired);
    const restartedSettings = yield* makeApplicationSettings({
      environment: {},
      hostHomeDirectory: settingsRoot,
      settingsPath,
    });
    const restartedHome = (yield* restartedSettings.snapshot()).codexHome;
    assert.strictEqual(restartedHome.activeHomePath, savedHome.resolvedHomePath);
    assert.isFalse(restartedHome.restartRequired);

    const beforeInvalidHome = readFileSync(settingsPath);
    for (const input of [
      { homePath: "relative" },
      { homePath: path.join(settingsRoot, "codex"), accountHomePath: "relative" },
      {
        homePath: path.join(settingsRoot, "codex"),
        accountHomePath: path.join(settingsRoot, "codex", "account"),
      },
    ]) {
      const rejectedHome = yield* Effect.result(
        handlers.get("settings:codex-home:update")!(event, input),
      );
      assert.strictEqual(rejectedHome._tag, "Failure");
      assert.deepEqual(readFileSync(settingsPath), beforeInvalidHome);
    }

    const resetHome = (yield* handlers.get("settings:codex-home:update")!(event, {
      homePath: "",
    })) as {
      activeHomePath: string;
      resolvedHomePath: string;
      source: string;
      restartRequired: boolean;
    };
    assert.strictEqual(resetHome.activeHomePath, home.activeHomePath);
    assert.strictEqual(resetHome.resolvedHomePath, path.join(settingsRoot, ".codex"));
    assert.strictEqual(resetHome.source, "default");
    assert.isFalse(resetHome.restartRequired);

    yield* Scope.close(scope, Exit.void);
    assert.strictEqual(handlers.size, 0);
    rmSync(settingsRoot, { recursive: true, force: true });
  }),
);
