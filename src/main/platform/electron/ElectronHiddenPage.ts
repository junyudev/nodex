import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { BrowserWindow, type Session } from "electron";

/**
 * A page that runs or draws something in a window no one sees. It has no preload and no
 * permissions, and it cannot open windows, leave its address or show a dialog.
 */
export class ElectronHiddenPageError extends Schema.TaggedError<ElectronHiddenPageError>()(
  "ElectronHiddenPageError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export interface HiddenPageViewport {
  readonly width: number;
  readonly height: number;
  /** Pixels in a picture for each CSS pixel. Default 1. */
  readonly scale?: number;
}

export interface ElectronHiddenPage {
  readonly load: (url: string) => Effect.Effect<void, ElectronHiddenPageError>;
  /** Runs an expression in the page and waits for the value it resolves to. */
  readonly evaluate: (expression: string) => Effect.Effect<unknown, ElectronHiddenPageError>;
  readonly resize: (viewport: HiddenPageViewport) => Effect.Effect<void, ElectronHiddenPageError>;
  readonly hover: (x: number, y: number) => Effect.Effect<void, ElectronHiddenPageError>;
  /** The top left part of what the page shows now, as a PNG. */
  readonly capture: (part: {
    readonly width: number;
    readonly height: number;
  }) => Effect.Effect<Uint8Array, ElectronHiddenPageError>;
}

export const openElectronHiddenPage = Effect.fn("ElectronHiddenPage.open")(function* ({
  viewport,
  session,
  theme = "light",
  messages,
}: {
  readonly viewport: HiddenPageViewport;
  /** The app's own session when absent. */
  readonly session?: Session;
  readonly theme?: "light" | "dark";
  /** Gives the page a function of this name, which sends Main one string. */
  readonly messages?: { readonly name: string; readonly receive: (message: string) => void };
}): Effect.fn.Return<ElectronHiddenPage, ElectronHiddenPageError, Scope.Scope> {
  const window = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        new BrowserWindow({
          show: false,
          useContentSize: true,
          width: viewport.width,
          height: viewport.height,
          webPreferences: {
            ...(session && { session }),
            // An offscreen window draws without ever being shown.
            offscreen: true,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            disableDialogs: true,
            backgroundThrottling: false,
          },
        }),
      catch: (cause) => new ElectronHiddenPageError({ operation: "create-window", cause }),
    }),
    (created) =>
      Effect.sync(() => {
        if (!created.isDestroyed()) created.destroy();
      }),
  );
  const contents = window.webContents;
  const command = (method: string, params: object = {}) =>
    Effect.tryPromise({
      try: (): Promise<unknown> => contents.debugger.sendCommand(method, params),
      catch: (cause) => new ElectronHiddenPageError({ operation: method, cause }),
    });
  const load = (url: string) =>
    Effect.tryPromise({
      try: () => window.loadURL(url),
      catch: (cause) => new ElectronHiddenPageError({ operation: "load", cause }),
    });
  const resize = ({ width, height, scale = 1 }: HiddenPageViewport) =>
    command("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: scale,
      mobile: false,
    }).pipe(Effect.asVoid);

  // A window with no page yet never answers, so how to draw is settled on a blank one first.
  yield* load("about:blank");
  yield* Effect.try({
    try: () => {
      contents.setAudioMuted(true);
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-navigate", (event) => event.preventDefault());
      contents.debugger.attach("1.3");
      if (messages)
        contents.debugger.on("message", (_event, method: string, params: unknown) => {
          if (method !== "Runtime.bindingCalled") return;
          const { name, payload } = params as { readonly name: string; readonly payload: string };
          if (name === messages.name) messages.receive(payload);
        });
    },
    catch: (cause) => new ElectronHiddenPageError({ operation: "attach", cause }),
  });
  yield* command("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: theme },
      { name: "prefers-reduced-motion", value: "reduce" },
    ],
  });
  if (messages) {
    yield* command("Runtime.enable");
    yield* command("Runtime.addBinding", { name: messages.name });
  }
  yield* resize(viewport);

  return {
    load,
    resize,
    evaluate: Effect.fnUntraced(function* (expression) {
      const { result, exceptionDetails } = (yield* command("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })) as {
        readonly result: { readonly value?: unknown };
        readonly exceptionDetails?: {
          readonly text: string;
          readonly exception?: { readonly description?: string };
        };
      };
      if (!exceptionDetails) return result.value;
      const { text, exception } = exceptionDetails;
      return yield* new ElectronHiddenPageError({
        operation: "evaluate",
        cause: new Error(exception?.description ?? text),
      });
    }),
    hover: (x, y) =>
      command("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }).pipe(Effect.asVoid),
    capture: (part) =>
      command("Page.captureScreenshot", {
        format: "png",
        clip: { x: 0, y: 0, ...part, scale: 1 },
      }).pipe(
        Effect.flatMap((captured) => {
          const { data } = captured as { readonly data?: unknown };
          return typeof data === "string" && data.length > 0
            ? Effect.succeed(new Uint8Array(Buffer.from(data, "base64")))
            : Effect.fail(
                new ElectronHiddenPageError({
                  operation: "capture",
                  cause: new Error("The page drew nothing"),
                }),
              );
        }),
      ),
  };
});
