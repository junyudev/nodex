import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { IpcMainInvokeEvent } from "electron";
import { hostLocalCommit } from "../../../host/host-local-commit";
import type { CoreResultFailure } from "../../../shared/core-result";
import {
  scheduleApplySchema,
  scheduleReadSchema,
  type ScheduleReadValue,
} from "../../../shared/page-schedule";
import { MainConfig } from "../../app/MainConfig";
import { CalendarFeeds } from "../../calendar-feeds/CalendarFeeds";
import { CoreModules } from "../../core-runtime/CoreModules";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

const SCHEDULE_READS: ReadonlySet<string> = new Set([
  "page_schedule",
  "calendar",
  "calendar_sources",
  "unscheduled_pages",
]);
const isScheduleValue = (value: { readonly kind: string }): value is ScheduleReadValue =>
  SCHEDULE_READS.has(value.kind);

const invalid = (message: string): CoreResultFailure => ({
  ok: false,
  error: { code: "invalid_input", message, retryable: false, recovery: { kind: "none" } },
});

/** Schedules speak Core's own contract. Main only checks who asks and that the request has its shape. */
export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const core = yield* CoreModules;
    const feeds = yield* CalendarFeeds;
    const ipc = yield* ElectronIpc;
    const windows = yield* WindowRuntime;
    const trusted = (event: IpcMainInvokeEvent): boolean => {
      try {
        requireTrustedAppRendererSender(event, "Schedules", config.rendererUrl);
        return windows.has(event.sender.id);
      } catch {
        return false;
      }
    };

    yield* ipc.handleQuery("schedule:read", (event, input) => {
      if (!trusted(event)) return Effect.succeed(invalid("Schedules need an active Nodex window"));
      const read = scheduleReadSchema.safeParse(input);
      if (!read.success) return Effect.succeed(invalid(read.error.message));
      return core.library.read(read.data).pipe(
        Effect.map(({ value, store_epoch, commit_head }) =>
          isScheduleValue(value)
            ? {
                ok: true as const,
                value: { value, storeEpoch: store_epoch, commitSeq: commit_head },
              }
            : invalid("Core returned another read"),
        ),
      );
    });

    yield* ipc.handleLocalCommitCommand("schedule:apply", (event, input) => {
      if (!trusted(event)) return Effect.succeed(invalid("Schedules need an active Nodex window"));
      const command = scheduleApplySchema.safeParse(input);
      if (!command.success) return Effect.succeed(invalid(command.error.message));
      const { intent } = command.data;
      return hostLocalCommit(
        core.library.apply(command.data).pipe(
          Effect.tap(() =>
            intent.kind === "put_calendar_subscription"
              ? feeds.refresh(intent.subscription_id)
              : Effect.void,
          ),
          Effect.map((apply) => ({
            value: {
              schedules: apply.outcome.page_schedules ?? [],
              createdPageId: apply.outcome.page_create?.page_id ?? null,
            },
            apply,
          })),
        ),
      );
    });
  }),
);
