import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isBrowserPageOnAir } from "../../shared/browser-sidebar";
import {
  AgentRuntimeSessionActivity,
  agentsAtWork,
} from "../agent-runtime/AgentRuntimeSessionActivity";
import { MainConfig } from "../app/MainConfig";
import { BrowserApplication } from "../browser-application/BrowserApplication";
import { CodexPendingWorktreeRuntime } from "../codex-application/CodexPendingWorktreeRuntime";
import { CodexRealtimeVoice } from "../codex-application/CodexRealtimeVoice";
import { getLogger } from "../logging/logger";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import { TerminalSessions } from "../terminal-runtime/TerminalSessions";
import { AppUpdateRuntime } from "./AppUpdateRuntime";

const CHECK_EVERY = "1 minute";
/** Nobody has touched the computer for this long. */
const IDLE_BEFORE_INSTALL_MS = 60 * 60 * 1_000;

const logger = getLogger({ component: "idle-update-installer" });

const IdleInstallAttempt = Schema.fromJsonString(Schema.Struct({ from: Schema.String }));

/** What a restart now would interrupt or lose. Everything else resumes when Nodex returns. */
export const makeRestartBlockers = Effect.gen(function* () {
  const activity = yield* AgentRuntimeSessionActivity;
  const browser = yield* BrowserApplication;
  const terminals = yield* TerminalSessions;
  const voice = yield* CodexRealtimeVoice;
  const worktrees = yield* CodexPendingWorktreeRuntime;
  return Effect.gen(function* () {
    const pages = browser.projection.getState().tabs;
    const blocking = {
      agents: agentsAtWork(yield* activity.read),
      terminals: yield* terminals.hasLiveSessions,
      worktrees: worktrees.list().some((entry) => entry.phase !== "failed"),
      voice: voice.readSession() !== null,
      downloads: pages.some((page) => page.activeDownload === true),
      onAir: pages.some(isBrowserPageOnAir),
    };
    return Object.entries(blocking).flatMap(([name, blocks]) => (blocks ? [name] : []));
  });
});

/**
 * Restarts Nodex to install an update that has finished downloading, once nobody has used the
 * computer for an hour and `blockers` finds nothing a restart would interrupt.
 *
 * An attempt that did not lead to a newer version is not repeated until someone has used the
 * computer since, so a broken update cannot restart Nodex over and over. The attempt is noted on
 * disk first, because the Nodex that learns the outcome is the next one to start.
 */
export const installUpdatesWhenIdle = Effect.fn("IdleUpdateInstaller.installUpdatesWhenIdle")(
  function* (blockers: Effect.Effect<readonly string[]>) {
    const updates = yield* AppUpdateRuntime;
    const { currentVersion, supported } = yield* updates.currentStatus;
    if (!supported) return;
    const config = yield* MainConfig;
    const desktop = yield* ElectronDesktop;
    const fs = yield* FileSystem.FileSystem;

    const attemptPath = join(config.nodexHome, "updates", "idle-install.json");
    const forgetAttempt = fs.remove(attemptPath, { force: true }).pipe(Effect.ignore);
    const previous = yield* fs
      .readFileString(attemptPath)
      .pipe(Effect.flatMap(Schema.decodeEffect(IdleInstallAttempt)), Effect.option);
    yield* forgetAttempt;
    /** Set by an attempt, cleared by the first check that finds the computer in use. */
    let attempted = Option.isSome(previous) && previous.value.from === currentVersion;
    if (attempted) logger.warn("An app update did not install while idle", { currentVersion });
    else if (Option.isSome(previous)) {
      logger.info("Installed an app update while idle", { currentVersion });
    }

    let reported = "";
    const report = (found: readonly string[]) => {
      const next = found.join(",");
      if (next === reported) return;
      reported = next;
      logger.info("What keeps an app update from installing while idle changed", { found });
    };

    const computerIdle = desktop.systemIdleMillis.pipe(
      Effect.map((idle) => idle >= IDLE_BEFORE_INSTALL_MS),
    );
    const check = Effect.gen(function* () {
      if (!(yield* computerIdle)) {
        attempted = false;
        return;
      }
      if (attempted || !(yield* updates.currentSettings).installWhenIdle) return;
      if ((yield* updates.currentStatus).status !== "downloaded") return;
      const found = yield* blockers;
      report(found);
      // Someone may have come back while the blockers were read.
      if (found.length > 0 || !(yield* computerIdle)) return;
      attempted = true;
      yield* fs.makeDirectory(dirname(attemptPath), { recursive: true });
      yield* fs.writeFileString(
        attemptPath,
        yield* Schema.encodeEffect(IdleInstallAttempt)({ from: currentVersion }),
      );
      logger.info("Restarting to install an app update while idle", { currentVersion });
      if (!(yield* updates.install)) yield* forgetAttempt;
    }).pipe(
      Effect.uninterruptible,
      Effect.catchCause((cause) =>
        Effect.sync(() => logger.warn("Could not install an app update while idle", { cause })),
      ),
    );

    // A computer that just woke gets a full interval before the first check.
    const checks = yield* FiberHandle.make();
    const start = FiberHandle.run(checks, check.pipe(Effect.delay(CHECK_EVERY), Effect.forever));
    yield* desktop.onPowerEvent("suspend", FiberHandle.clear(checks));
    yield* desktop.onPowerEvent("resume", start.pipe(Effect.asVoid));
    yield* start;
  },
);
