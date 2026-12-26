import { freemem, totalmem } from "node:os";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { CoreSessionAccess } from "../core-runtime/CoreAuthority";
import { getLogger } from "../logging/logger";
import {
  ElectronProcesses,
  live as electronProcessesLive,
} from "../platform/electron/ElectronProcesses";
import { ElectronWindowHost } from "../platform/electron/ElectronWindowHost";
import { ProcessTelemetry } from "../platform/node/ProcessTelemetry";
import { processRoles } from "../process-telemetry/process-roles";
import { memoryGroupsFor, memoryReading } from "./memory-reading";

const RECORD_EVERY = "30 seconds";
/** Another reader's process table this recent answers a record too. */
const TABLE_MAX_AGE_MS = 5_000;

const logger = getLogger({ subsystem: "diagnostics", component: "memory" });

/**
 * Records in every build how much memory each part of Nodex holds, so a computer that ran low
 * can be explained afterwards. It reads only while a Nodex window has the keyboard: a Nodex in
 * the background is not woken to be measured, and the next record shows what it grew to.
 */
export const layer = (
  record: (reading: ReturnType<typeof memoryReading>) => void = (reading) =>
    logger.record("Memory in use", reading),
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const core = yield* CoreSessionAccess;
      const electron = yield* ElectronProcesses;
      const telemetry = yield* ProcessTelemetry;
      const windows = yield* ElectronWindowHost;

      const readGroups = Effect.gen(function* () {
        const health = yield* core
          .use("health", (client) => client.health())
          .pipe(Effect.option, Effect.map(Option.getOrNull));
        const sample = yield* telemetry.sample({
          baseline: "memory",
          maxAgeMs: TABLE_MAX_AGE_MS,
          groups: memoryGroupsFor({
            mainPid: process.pid,
            corePid: health?.pid ?? null,
            agentRuntimePids: processRoles.pids("agent-runtime"),
            electron: yield* electron.list,
          }),
        });
        return sample.groups;
      }).pipe(Effect.option, Effect.map(Option.getOrNull));

      const take = Effect.gen(function* () {
        const inUse = (yield* windows.all).some(
          (window) => !window.isDestroyed() && window.isFocused(),
        );
        if (!inUse) return;
        const groups = yield* readGroups;
        const renderers = yield* electron.renderers;
        record(
          memoryReading({
            uptimeSeconds: process.uptime(),
            main: process.memoryUsage(),
            system: { freeBytes: freemem(), totalBytes: totalmem() },
            groups,
            renderers,
          }),
        );
      });

      yield* take.pipe(Effect.repeat(Schedule.spaced(RECORD_EVERY)), Effect.forkScoped);
    }),
  );

export const live = layer().pipe(Layer.provide(electronProcessesLive));
