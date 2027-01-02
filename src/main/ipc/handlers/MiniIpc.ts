import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import { InboxScopeSchema } from "../../../shared/schemas/inbox-scope";
import { MINI_WINDOW_SAVE_ACTIONS, miniDockWidth } from "../../../shared/mini";
import { MINI_WINDOW_WIDTH } from "../../mini/mini-geometry";
import type { MiniOpenTarget } from "../../../shared/mini";
import { RemoteHostedPipRuntime } from "../../host-runtime/RemoteHostedPipRuntime";
import { MiniCompanion } from "../../mini/MiniCompanion";
import { MiniRuntime } from "../../mini/MiniRuntime";
import { buildMiniMenu } from "../../mini/mini-menu";
import type { MiniWindowController } from "../../mini/mini-window-controller";
import { ScopedCallbackRuntime } from "../../app/ScopedCallbackRuntime";
import { DeepLinkRuntime } from "../../host-runtime/DeepLinkRuntime";
import { RendererClientRuntime } from "../../host-runtime/RendererClientRuntime";
import { MainConfig } from "../../app/MainConfig";
import { ElectronIpc } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WindowRuntime, type WindowRuntimeService } from "../../window-runtime/WindowRuntime";
import { WindowSaveRuntime } from "../../window-save/WindowSaveRuntime";

class MiniIpcError extends Schema.TaggedError<MiniIpcError>()("MiniIpcError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

const Id = z.string().trim().min(1).max(512);
const Coverage = z.strictObject({
  chats: z.array(Id),
  turns: z.array(z.strictObject({ pageId: Id, episode: Id })),
  showing: z.boolean(),
});
const Generation = z.number().int().nonnegative();
const ScreenCoordinate = z.number().finite();
// The controller also checks the rectangles against the live panel's client area.
const LayoutRect = z.strictObject({
  x: z.number().finite().min(0).max(MINI_WINDOW_WIDTH),
  y: z.number().finite().nonnegative(),
  width: z.number().finite().positive().max(MINI_WINDOW_WIDTH),
  height: z.number().finite().positive(),
});
const DockWidth = z.literal(
  [false, true].flatMap((dictate) =>
    [false, true].map((saveWindow) => miniDockWidth({ dictate, saveWindow })),
  ),
);
const Layout = z.strictObject({ content: LayoutRect, base: LayoutRect }).nullable();
const WindowSaveAction = z.enum(MINI_WINDOW_SAVE_ACTIONS);
const PreviewVisibility = z.enum(["shown", "hidden"]);
const Drag = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.literal("start"), x: ScreenCoordinate, y: ScreenCoordinate }),
  z.strictObject({ phase: z.literal("end"), snap: z.boolean() }),
]);
const Open = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("inbox"), scope: InboxScopeSchema }),
  z.strictObject({ kind: z.literal("page"), pageId: Id }),
  z.strictObject({ kind: z.literal("session"), sessionId: Id }),
]);

export function requireMiniSender(
  event: IpcMainInvokeEvent,
  windows: WindowRuntimeService,
  rendererUrl: string | null = null,
): void {
  requireTrustedAppRendererSender(event, "Mini", rendererUrl);
  if (!windows.hasAuxiliaryRole(event.sender.id, "mini")) {
    throw new Error("Mini controls require the Mini panel");
  }
}

export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const ipc = yield* ElectronIpc;
    const config = yield* MainConfig;
    const mini = yield* MiniRuntime;
    const previews = yield* RemoteHostedPipRuntime;
    const companion = yield* MiniCompanion;
    const windowSaves = yield* WindowSaveRuntime;
    const windows = yield* WindowRuntime;
    const links = yield* DeepLinkRuntime;
    const rendererClients = yield* RendererClientRuntime;
    const callbacks = yield* ScopedCallbackRuntime;
    const run = <A>(
      event: IpcMainInvokeEvent,
      operation: string,
      task: (panel: NonNullable<typeof mini.panel>) => A,
    ) =>
      Effect.try({
        try: () => {
          requireMiniSender(event, windows, config.rendererUrl);
          if (!mini.panel) throw new Error("The Mini panel is unavailable");
          return task(mini.panel);
        },
        catch: (cause) => new MiniIpcError({ operation, cause }),
      });
    // Opening holds Mini's keyboard ownership until the Nodex window has the target.
    const openTarget = (panel: MiniWindowController, target: MiniOpenTarget) =>
      Effect.acquireUseRelease(
        Effect.sync(() => panel.beginOpen()),
        () => links.openMiniTarget(target),
        (settle, exit) => Effect.sync(() => settle(exit._tag === "Success")),
      );
    // A menu choice outlives the request that showed the menu.
    const fromMenu = <E>(operation: string, effect: Effect.Effect<void, E>) =>
      void callbacks.fork(
        effect.pipe(
          Effect.catch((error) => Effect.logWarning(`Mini menu could not ${operation}`, error)),
        ),
      );
    yield* ipc.handleControl("mini:ready", (event) =>
      run(event, "ready", (panel) => {
        // Keep capability delivery and microphone cleanup on the standard renderer lifetime.
        rendererClients.ensureClient(event.sender);
        panel.ready();
      }).pipe(Effect.andThen(companion.ready(event.sender))),
    );
    yield* ipc.handleControl("mini:layout", (event, input, dockWidth) =>
      run(event, "layout", (panel) =>
        panel.reportLayout(Layout.parse(input), DockWidth.parse(dockWidth)),
      ),
    );
    yield* ipc.handleControl("mini:preview-visibility", (event, sessionId, visibility) =>
      run(event, "preview-visibility", () =>
        previews.setChatPreviewVisibility(Id.parse(sessionId), PreviewVisibility.parse(visibility)),
      ).pipe(Effect.flatten),
    );
    yield* ipc.handleControl("mini:pointer", (event, input) =>
      run(event, "pointer", (panel) => panel.pointer(z.boolean().parse(input))),
    );
    yield* ipc.handleControl("mini:drag", (event, input) =>
      run(event, "drag", (panel) => {
        const drag = Drag.parse(input);
        if (drag.phase === "start") panel.beginDrag({ x: drag.x, y: drag.y });
        else panel.endDrag(drag.snap);
      }),
    );
    yield* ipc.handleControl("mini:activity", (event, input) =>
      run(event, "activity", (panel) =>
        panel.apply({ kind: "presence", update: { coverage: Coverage.parse(input) } }),
      ),
    );
    yield* ipc.handleControl("mini:focus", (event) =>
      run(event, "focus", (panel) => panel.apply({ kind: "focus" })),
    );
    yield* ipc.handleControl("mini:release", (event, generation) =>
      run(event, "release", (panel) =>
        panel.apply({ kind: "release", generation: Generation.parse(generation) }),
      ),
    );
    yield* ipc.handleControl("mini:open", (event, input) =>
      run(event, "open", (panel) => ({ panel, target: Open.parse(input) })).pipe(
        Effect.flatMap(({ panel, target }) => openTarget(panel, target)),
      ),
    );
    yield* ipc.handleControl("mini:save-window", (event) =>
      run(event, "save-window", () => undefined).pipe(Effect.andThen(windowSaves.save)),
    );
    yield* ipc.handleControl("mini:window-save-action", (event, id, action) =>
      run(event, "window-save-action", () =>
        windowSaves.act(Id.parse(id), WindowSaveAction.parse(action)),
      ).pipe(Effect.flatten),
    );
    yield* ipc.handleControl("mini:menu", (event) =>
      run(event, "menu", (panel) => panel).pipe(
        Effect.flatMap((panel) =>
          mini.shown.pipe(
            Effect.mapError((cause) => new MiniIpcError({ operation: "menu", cause })),
            Effect.map((shown) =>
              panel.popupMenu(
                buildMiniMenu({
                  shown,
                  openSettings: () =>
                    fromMenu("open Settings", openTarget(panel, { kind: "settings" })),
                  setShown: (next) =>
                    fromMenu(next ? "show Mini" : "hide Mini", mini.setShown(next)),
                }),
              ),
            ),
          ),
        ),
      ),
    );
  }),
);
