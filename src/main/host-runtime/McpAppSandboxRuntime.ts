import { WebContentsDestructionSubscriptions } from "../platform/electron/WebContentsDestructionSubscriptions";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { getMainIntl } from "../i18n/main-intl";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  net,
  session,
  webContents,
  type IpcMainEvent,
  type WebContents,
} from "electron";
import {
  makeMcpAppSandboxController,
  McpAppSandboxDataError,
  type McpAppSandboxHost,
  type McpAppSandboxHostOptions,
  type McpAppSandboxController,
} from "../mcp-app/mcp-app-sandbox-host";
import { makeMcpAppSandboxProtocolCache } from "../mcp-app/mcp-app-sandbox-protocol";
import {
  MCP_APP_SANDBOX_GUEST_MESSAGE_CHANNEL,
  parseMcpAppModPartition,
} from "../../shared/mcp-app/mcp-app-sandbox-contract";

export type McpAppSandboxRuntimeOptions = Omit<
  McpAppSandboxHostOptions,
  "applicationName" | "locale" | "preferredSystemLanguages"
>;

export class McpAppSandboxRuntime extends Context.Service<
  McpAppSandboxRuntime,
  {
    readonly createHost: (owner: WebContents) => McpAppSandboxHost;
    readonly configureGuestShortcuts: McpAppSandboxController["configureGuestShortcuts"];
    readonly appDataAvailable: McpAppSandboxController["appDataAvailable"];
    readonly clearModViewStorage: McpAppSandboxController["clearModViewStorage"];
    readonly clearAppData: McpAppSandboxController["clearAppData"];
    readonly consumeUserGesture: (
      owner: WebContents,
      sandboxId: string,
      initId?: string,
    ) => boolean;
    readonly captureImage: McpAppSandboxController["captureImage"];
    readonly releaseGuest: McpAppSandboxController["releaseGuest"];
    readonly setGuestPresentation: McpAppSandboxController["setGuestPresentation"];
  }
>()("nodex/main/host-runtime/McpAppSandboxRuntime") {}

// Electron stores persistent Session directories by partition name under the scoped session path.
const listStoredModPartitions = Effect.tryPromise({
  try: async () => {
    const entries = await readdir(join(app.getPath("sessionData"), "Partitions"), {
      withFileTypes: true,
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    return entries.flatMap((entry) => {
      const partition = `persist:${entry.name}`;
      return entry.isDirectory() && parseMcpAppModPartition(partition) ? [partition] : [];
    });
  },
  catch: () => new McpAppSandboxDataError({ reason: "failed" }),
});

export const live = (options: McpAppSandboxRuntimeOptions): Layer.Layer<McpAppSandboxRuntime> =>
  Layer.effect(
    McpAppSandboxRuntime,
    Effect.gen(function* () {
      const hostOptions: McpAppSandboxHostOptions = {
        ...options,
        applicationName: app.getName(),
        locale: app.getLocale(),
        preferredSystemLanguages: app.getPreferredSystemLanguages(),
      };
      const protocolCache = yield* makeMcpAppSandboxProtocolCache(options.fetch ?? net.fetch);
      const runTimer = yield* FiberSet.makeRuntime();
      const controller = yield* makeMcpAppSandboxController(
        hostOptions,
        protocolCache,
        {
          schedule: (delayMs, task) => {
            const fiber = runTimer(
              Effect.sleep(Duration.millis(delayMs)).pipe(Effect.andThen(Effect.sync(task))),
            );
            return () => {
              void runTimer(Fiber.interrupt(fiber));
            };
          },
        },
        {
          defaultSession: session.defaultSession,
          fromPartition: (partition) => session.fromPartition(partition),
          allContents: () => webContents.getAllWebContents(),
          onGuestCreated: (listener) => {
            const onCreated = (_event: Electron.Event, contents: WebContents) => {
              if (contents.getType() === "webview") listener(contents);
            };
            app.on("web-contents-created", onCreated);
            return () => app.removeListener("web-contents-created", onCreated);
          },
          listStoredModPartitions,
          onGuestMessage: (listener) => {
            const onMessage = listener as (event: IpcMainEvent, rawMessage: unknown) => void;
            ipcMain.on(MCP_APP_SANDBOX_GUEST_MESSAGE_CHANNEL, onMessage);
            return () => ipcMain.removeListener(MCP_APP_SANDBOX_GUEST_MESSAGE_CHANNEL, onMessage);
          },
          showGuestContextMenu: (owner, guest) => {
            Menu.buildFromTemplate([
              {
                label: getMainIntl().formatMessage({
                  id: "main.contextMenu.devTools",
                  defaultMessage: "DevTools",
                }),
                click: () => {
                  if (guest.isDestroyed()) return;
                  guest.openDevTools({ mode: "detach" });
                },
              },
            ]).popup({
              window: BrowserWindow.fromWebContents(owner) ?? undefined,
            });
          },
        },
      );
      return McpAppSandboxRuntime.of({
        configureGuestShortcuts: controller.configureGuestShortcuts,
        appDataAvailable: controller.appDataAvailable,
        clearAppData: controller.clearAppData,
        clearModViewStorage: controller.clearModViewStorage,
        createHost: controller.createHost,
        consumeUserGesture: controller.consumeUserGesture,
        captureImage: controller.captureImage,
        releaseGuest: controller.releaseGuest,
        setGuestPresentation: controller.setGuestPresentation,
      });
    }),
  ).pipe(Layer.provide(WebContentsDestructionSubscriptions.live));
