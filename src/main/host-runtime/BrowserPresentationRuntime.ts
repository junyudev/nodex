import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type {
  BrowserBrowsingDataClearResult,
  BrowserBrowsingDataKind,
  BrowserSidebarCommand,
  BrowserSidebarCommandResult,
} from "../../shared/browser-sidebar";
import { BrowserApplication } from "../browser-application/BrowserApplication";
import { BrowserProfileRuntime } from "./BrowserProfileRuntime";
import { BrowserSiteStatusRuntime } from "./BrowserSiteStatusRuntime";

export class BrowserPresentationRuntimeError extends Schema.TaggedError<BrowserPresentationRuntimeError>()(
  "BrowserPresentationRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export interface BrowserPresentationCommandContext {
  readonly browserViewScopeId?: string;
  readonly ownerWebContentsId?: number;
}

export class BrowserPresentationRuntime extends Context.Service<
  BrowserPresentationRuntime,
  {
    readonly applyCommand: (
      command: BrowserSidebarCommand,
      context?: BrowserPresentationCommandContext,
    ) => Effect.Effect<BrowserSidebarCommandResult, BrowserPresentationRuntimeError>;
    readonly clearBrowsingData: (
      kind: BrowserBrowsingDataKind,
    ) => Effect.Effect<BrowserBrowsingDataClearResult, BrowserPresentationRuntimeError>;
  }
>()("nodex/main/host-runtime/BrowserPresentationRuntime") {}

const runtimeError = (operation: string, cause: unknown): BrowserPresentationRuntimeError =>
  new BrowserPresentationRuntimeError({ operation, cause });

const blockedCommentMode: BrowserSidebarCommandResult = {
  ok: false,
  message: "Comment mode is unavailable for this site.",
};

export const live: Layer.Layer<
  BrowserPresentationRuntime,
  never,
  BrowserApplication | BrowserProfileRuntime | BrowserSiteStatusRuntime
> = Layer.effect(
  BrowserPresentationRuntime,
  Effect.gen(function* () {
    const profile = yield* BrowserProfileRuntime;
    const browser = yield* BrowserApplication;
    const siteStatus = yield* BrowserSiteStatusRuntime;
    const applyBaseCommand = (
      command: BrowserSidebarCommand,
      context: BrowserPresentationCommandContext,
    ): Effect.Effect<BrowserSidebarCommandResult, BrowserPresentationRuntimeError> =>
      browser
        .applyCommand(command, context)
        .pipe(Effect.mapError((cause) => runtimeError("apply-command", cause)));

    const applyCommand = Effect.fn("BrowserPresentationRuntime.applyCommand")(
      function* (command: BrowserSidebarCommand, context: BrowserPresentationCommandContext = {}) {
        const requiresSiteDecision =
          command.type === "quick-annotate" ||
          (command.type === "set-interaction-mode" && command.mode === "comment");
        if (requiresSiteDecision) {
          const tab = browser.projection.getTab(command);
          if (tab && (yield* siteStatus.isCommentModeBlocked(tab.url))) {
            return blockedCommentMode;
          }
        }
        return yield* applyBaseCommand(command, context);
      },
      Effect.mapError((cause) =>
        cause instanceof BrowserPresentationRuntimeError
          ? cause
          : runtimeError("apply-command", cause),
      ),
    );

    const clearBrowsingData = Effect.fn("BrowserPresentationRuntime.clearBrowsingData")(
      function* (kind: BrowserBrowsingDataKind) {
        if (kind === "downloads") {
          yield* profile.download.clearHistory;
          return { ok: true } as const;
        }
        return yield* browser
          .clearBrowsingData(kind)
          .pipe(Effect.mapError((cause) => runtimeError("clear-browsing-data", cause)));
      },
      Effect.mapError((cause) =>
        cause instanceof BrowserPresentationRuntimeError
          ? cause
          : runtimeError("clear-browsing-data", cause),
      ),
    );

    return BrowserPresentationRuntime.of({ applyCommand, clearBrowsingData });
  }),
);
