import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { realpath } from "node:fs/promises";
import { parseArgs } from "node:util";
import { version } from "../../package.json";
import markdownWasmPath from "../shared/generated/nodex-markdown-wasm/nodex_markdown_bg.wasm?asset";
import { layer as configLayer, type MainConfigValue } from "../main/app/MainConfig";
import { MainShutdown, layer as shutdownLayer } from "../main/app/MainShutdown";
import { CoreClient } from "../main/core-client/core-client";
import { resolveCoreExecutable } from "../main/core-client/core-launcher";
import {
  BACKGROUND_HOST_FAILURES,
  HOST_LEASE_POLL_INTERVAL,
  HOST_TAKEOVER_BUDGET,
} from "../main/host-runtime/HostHandover";
import { configureBackendLogger } from "../main/logging/logger";
import { layer as nodeServices } from "../main/platform/node/NodeServices";
import { verifyHostSecrets, hostListenerWarning } from "../main/platform/node/HostSecurity";
import {
  HostLeaseHeldError,
  type HostLease,
  readHostConfiguration,
  openHostLease,
  recentHostFailures,
  recordHostFailure,
  writeHostStatus,
  clearHostStatus,
} from "../main/platform/node/HostServePlatform";
import { HeadlessHost, live as hostLayer, type HeadlessHostMode } from "./HeadlessApplicationLive";
import { startHostRelay } from "./HostRelay";

const environment = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
);
const packaged = resolve(__dirname, "../..").endsWith("app.asar.unpacked");
const resourcesPath = packaged
  ? resolve(__dirname, "../../..")
  : resolve(__dirname, "../../resources");
const projectRootPath = resolve(__dirname, "../..");

/** A service manager's SIGTERM or SIGINT is the only interruption of this fiber: a stop whose
 * teardown released Core and the Host lease is clean; any failure stays non-zero for restart. */
const stoppedCleanly = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause);

const mainConfiguration = (input: {
  readonly nodexHome: string;
  readonly profileSettingsPath: string;
  readonly headless: NonNullable<MainConfigValue["headless"]>;
}) =>
  configLayer({
    assistantStreamingDebug: false,
    appVersion: version,
    arch: process.arch,
    argv: process.argv,
    composerAppshotHelperPath: null,
    documentsPath: join(homedir(), "Documents"),
    environment,
    environmentPath: environment.PATH ?? null,
    homeDirectory: homedir(),
    projectsDirectory: null,
    isolatedRunId: environment.NODEX_ISOLATED_RUN_ID ?? null,
    isDefaultApp: false,
    isPackaged: packaged,
    headless: input.headless,
    markdownModulePath: markdownWasmPath,
    nodexHome: input.nodexHome,
    platform: process.platform,
    profileSettingsPath: input.profileSettingsPath,
    projectRootPath,
    rendererUrl: null,
    resourcesPath,
    runtimeBinaryPath: process.execPath,
  });

/** Serves until a stop is requested or the lease ends; a relaunch-worthy end fails for restart. */
const serve = (input: {
  readonly coreHome: string;
  readonly coreExecutable: string;
  readonly instance: string;
  readonly mode: HeadlessHostMode;
  readonly configuration: ReturnType<typeof mainConfiguration>;
  readonly leaseClosed: Promise<number | null>;
  readonly status: (admin: CoreClient) => Effect.Effect<Record<string, unknown>, unknown>;
}) =>
  Effect.gen(function* () {
    const host = yield* HeadlessHost;
    const shutdown = yield* MainShutdown;
    yield* startHostRelay({ coreHome: input.coreHome, instance: input.instance, host });
    const admin = yield* Effect.tryPromise(() =>
      CoreClient.connect({
        nodexHome: input.coreHome,
        clientKind: "native_cli",
        buildId: `nodex-host/${version}`,
      }),
    );
    const status = yield* input.status(admin);
    yield* Effect.tryPromise(() =>
      writeHostStatus(input.coreHome, input.coreExecutable, {
        ...status,
        mode: input.mode.kind,
        state: "ready",
        running: true,
        instance: input.instance,
        pid: process.pid,
        coreGeneration: admin.handshake.generation.start_nonce,
      }),
    );
    yield* Effect.logInfo("Host is ready").pipe(Effect.annotateLogs({ mode: input.mode.kind }));
    // A lost lease is a failure, as it is for Desktop: execution stops without the person asking.
    yield* Effect.promise(() => input.leaseClosed).pipe(
      Effect.andThen(
        shutdown.request({
          _tag: "RuntimeFatal",
          subsystem: "host-lease",
          cause: new Error("The Profile's Host lease ended while this Host owned it"),
        }),
      ),
      Effect.forkScoped,
    );
    const reason = yield* shutdown.awaitRequest.pipe(
      Effect.onInterrupt(() => Effect.logInfo("Host is stopping")),
    );
    if (
      reason._tag === "RuntimeFatal" ||
      reason._tag === "AuthorityDriftRelaunch" ||
      reason._tag === "StoreRestoreRelaunch"
    ) {
      yield* Effect.logError("Host generation ended").pipe(Effect.annotateLogs({ reason }));
      return yield* Effect.fail(new Error("The Host requires restart"));
    }
  }).pipe(
    Effect.provide(
      hostLayer({
        coreHome: input.coreHome,
        workerDirectory: __dirname,
        mode: input.mode,
      }).pipe(Layer.provideMerge(input.configuration)),
    ),
    Effect.provide(shutdownLayer),
  );

const leaseCli = (coreExecutable: string) =>
  join(dirname(coreExecutable), process.platform === "win32" ? "nodex.exe" : "nodex");

/** A team Space's Host: a separate execution home and an operator listener for its Members. */
const space = (values: { home: string; instance?: string; allowSameUserAgents: boolean }) =>
  Effect.gen(function* () {
    if (!values.instance)
      return yield* Effect.fail(new Error("Host requires --home and --instance"));
    if (!/^[a-f\d-]{16,64}$/iu.test(values.instance))
      return yield* Effect.fail(new Error("Host instance identity is invalid"));
    const instance = values.instance;
    const coreHome = yield* Effect.tryPromise(() => realpath(values.home));
    const coreExecutable = resolveCoreExecutable({
      environment,
      isPackaged: packaged,
      appResourcesPath: resourcesPath,
      repositoryRoot: projectRootPath,
    });
    const config = yield* Effect.tryPromise(() => readHostConfiguration(coreHome, coreExecutable));
    const warning = hostListenerWarning({
      address: config.address,
      agentRunner: config.agentRunner,
      allowSameUserAgents: values.allowSameUserAgents,
    });
    yield* Effect.tryPromise(() => verifyHostSecrets(coreHome, coreExecutable, { running: false }));
    if (warning)
      yield* Effect.logWarning(warning).pipe(
        Effect.annotateLogs({ allowSameUserAgents: values.allowSameUserAgents }),
      );
    const lease = yield* Effect.acquireRelease(
      Effect.tryPromise(() =>
        openHostLease({
          cli: leaseCli(coreExecutable),
          coreHome,
          instance,
          pid: process.pid,
          environment,
        }),
      ),
      (lease) => Effect.promise(lease.close),
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => clearHostStatus(coreHome, instance)));
    yield* serve({
      coreHome,
      coreExecutable,
      instance,
      mode: {
        kind: "space",
        listenerAddress: config.address,
        agentRunner: config.agentRunner,
        repositories: config.repositories,
      },
      configuration: mainConfiguration({
        nodexHome: config.executionHome,
        profileSettingsPath: join(coreHome, "config.toml"),
        headless: "space",
      }),
      leaseClosed: lease.closed,
      status: (admin) =>
        Effect.gen(function* () {
          if (admin.handshake.library_id !== config.spaceId)
            return yield* Effect.fail(new Error("Host configuration belongs to another Space"));
          yield* Effect.tryPromise(() => verifyHostSecrets(coreHome, coreExecutable));
          const listener = yield* Effect.tryPromise(() =>
            admin.listenSpace({
              address: config.address,
              cert: null,
              key: null,
              peer_policy: "operator",
            }),
          );
          yield* Effect.logInfo("Space listener is open").pipe(
            Effect.annotateLogs({ spaceId: config.spaceId, address: listener.url }),
          );
          return {
            spaceId: config.spaceId,
            listener,
            warning,
            agentRunner: config.agentRunner?.user ?? null,
            allowSameUserAgents: values.allowSameUserAgents,
          };
        }),
    });
  });

/**
 * A personal Profile's background Host keeps its Agents working after Nodex quits. Its Desktop
 * starts it after releasing the Profile, so the lease may still be on its way; a Desktop that holds
 * it again owns the Profile, and this Host leaves without a failure for its supervisor to retry.
 */
const personal = (values: { home: string; instance?: string }) =>
  Effect.gen(function* () {
    const resolved = yield* Effect.tryPromise(() => realpath(values.home)).pipe(Effect.option);
    if (Option.isNone(resolved)) {
      yield* Effect.logInfo("This Profile no longer exists; no Agents are left to keep working");
      return;
    }
    const home = resolved.value;
    // Neither case mends itself, so neither asks the supervisor for a restart.
    if (existsSync(join(home, "host.json"))) {
      yield* Effect.logError("This home belongs to a team Space's Host");
      return;
    }
    const startedAt = yield* Clock.currentTimeMillis;
    const window = Duration.toMillis(BACKGROUND_HOST_FAILURES.window);
    const failures = yield* Effect.promise(() => recentHostFailures(home, startedAt, window));
    if (failures.length >= BACKGROUND_HOST_FAILURES.budget) {
      yield* Effect.logWarning(
        "Stopped keeping Agents working after repeated failures; they continue when Nodex opens",
      );
      return;
    }
    yield* keepWorking(home, values.instance).pipe(
      Effect.onExit((exit) =>
        stoppedCleanly(exit)
          ? Effect.void
          : Clock.currentTimeMillis.pipe(
              Effect.flatMap((now) =>
                Effect.promise(() => recordHostFailure(home, now, window).catch(() => undefined)),
              ),
            ),
      ),
    );
  });

const keepWorking = (home: string, instanceArgument: string | undefined) =>
  Effect.gen(function* () {
    const instance = instanceArgument ?? randomBytes(16).toString("hex");
    environment.NODEX_INTERNAL_APP_PACKAGED = packaged ? "true" : "false";
    configureBackendLogger({ cwd: home, environment, nodexHome: home });
    const coreExecutable = resolveCoreExecutable({
      environment,
      isPackaged: packaged,
      appResourcesPath: resourcesPath,
      repositoryRoot: projectRootPath,
    });
    // Each attempt is atomic with its release; a stop request still ends the wait between them.
    const attempt = Effect.uninterruptible(
      Effect.tryPromise({
        try: () =>
          openHostLease({
            cli: leaseCli(coreExecutable),
            coreHome: home,
            instance,
            pid: process.pid,
            environment,
          }),
        catch: (cause) => cause,
      }).pipe(Effect.tap((lease) => Effect.addFinalizer(() => Effect.promise(lease.close)))),
    );
    const lease: HostLease | null = yield* attempt.pipe(
      Effect.retry({
        while: (cause) => cause instanceof HostLeaseHeldError,
        schedule: Schedule.spaced(HOST_LEASE_POLL_INTERVAL).pipe(
          Schedule.upTo({ duration: HOST_TAKEOVER_BUDGET }),
        ),
      }),
      Effect.catch((cause) =>
        cause instanceof HostLeaseHeldError ? Effect.succeed(null) : Effect.fail(cause),
      ),
    );
    if (!lease) {
      yield* Effect.logInfo("Nodex owns this Profile; Agents keep working there");
      return;
    }
    yield* Effect.addFinalizer(() => Effect.promise(() => clearHostStatus(home, instance)));
    // Desktop identifies the holder it may stop by this record, before the Host is ready.
    yield* Effect.tryPromise(() =>
      writeHostStatus(home, coreExecutable, {
        mode: "personal",
        state: "starting",
        running: false,
        instance,
        pid: process.pid,
      }),
    );
    yield* serve({
      coreHome: home,
      coreExecutable,
      instance,
      mode: { kind: "personal" },
      configuration: mainConfiguration({
        nodexHome: home,
        profileSettingsPath: join(home, "config.toml"),
        headless: "personal",
      }),
      leaseClosed: lease.closed,
      status: () => Effect.succeed({}),
    });
  });

const program = Effect.gen(function* () {
  if (!process.versions.electron)
    return yield* Effect.fail(new Error("The Host requires Electron in Node mode"));
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      home: { type: "string" },
      instance: { type: "string" },
      personal: { type: "boolean", default: false },
      "allow-same-user-agents": { type: "boolean", default: false },
    },
  });
  if (!values.home) return yield* Effect.fail(new Error("Host requires --home"));
  if (values.personal) return yield* personal({ home: values.home, instance: values.instance });
  yield* space({
    home: values.home,
    instance: values.instance,
    allowSameUserAgents: values["allow-same-user-agents"],
  });
}).pipe(
  Effect.scoped,
  Effect.provide(nodeServices),
  Effect.onExit((exit) =>
    Exit.isFailure(exit) && !stoppedCleanly(exit)
      ? Effect.logError("Host stopped after a failure", exit.cause)
      : Effect.logInfo("Host stopped"),
  ),
);

NodeRuntime.runMain(program, {
  disableErrorReporting: true,
  teardown: (exit, onExit) => onExit(stoppedCleanly(exit) ? 0 : 1),
});
