import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { assert, it } from "@effect/vitest";
import type { BrowserWindow } from "electron";
import { buildSessionDeepLink } from "../../shared/nodex-deeplink";
import type { WindowRuntimeService } from "../window-runtime/WindowRuntime";
import { DeepLinkRuntime, DeepLinkRuntimeError, live } from "./DeepLinkRuntime";

it.effect("keeps the newest queued targets behind readiness and flushes resolved routes", () =>
  Effect.gen(function* () {
    let rendererReady = false;
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const window = {
      isDestroyed: () => false,
      webContents: {
        id: 1,
        isDestroyed: () => false,
        isLoadingMainFrame: () => false,
        send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
      },
    } as unknown as BrowserWindow;
    const windows = {
      getLastFocused: () => window,
      isRendererInitialized: () => rendererReady,
    } as unknown as WindowRuntimeService;
    const context = yield* Layer.build(live({ focusWindow: () => undefined, windows }));
    const runtime = Context.get(context, DeepLinkRuntime);
    yield* runtime.configureSpaces({
      personalSpaceId: "personal",
      resolve: (target) => Effect.succeed({ ...target, projectId: "project-1" }),
    });
    assert.isFalse(yield* runtime.handle("https://example.com/sessions/chat"));
    const trayLink = buildSessionDeepLink({ sessionId: "chat", spaceId: "personal" });
    assert.isTrue(yield* runtime.handle(trayLink));
    assert.isTrue(yield* runtime.handle("nodex://pages/old?spaceId=personal"));
    assert.isTrue(yield* runtime.handle("nodex://pages/new?spaceId=personal"));
    assert.strictEqual(sent.length, 0);

    yield* runtime.markReady;
    assert.strictEqual(sent.length, 0);
    rendererReady = true;
    yield* runtime.flush;
    assert.deepStrictEqual(sent, [
      {
        channel: "deeplink:open-session",
        payload: { spaceId: "personal", projectId: "project-1", sessionId: "chat" },
      },
      {
        channel: "deeplink:open-page",
        payload: { spaceId: "personal", projectId: "project-1", pageId: "new" },
      },
    ]);
    assert.isNull(yield* runtime.extractFromArgv(["--flag"]));
  }),
);

it.effect("delivers projectless links with their coordinates to the addressed Space", () =>
  Effect.gen(function* () {
    const sent: Array<{ window: string; channel: string; payload: unknown }> = [];
    const windowFor = (spaceId: string, id: number) =>
      ({
        isDestroyed: () => false,
        webContents: {
          id,
          getURL: () => (spaceId === "personal" ? "app://-/" : `app://-/?spaceId=${spaceId}`),
          isDestroyed: () => false,
          isLoadingMainFrame: () => false,
          send: (channel: string, payload: unknown) =>
            sent.push({ window: spaceId, channel, payload }),
        },
      }) as unknown as BrowserWindow;
    const personal = windowFor("personal", 1);
    const team = windowFor("team", 2);
    const context = yield* Layer.build(
      live({
        focusWindow: () => undefined,
        windows: {
          getLastFocused: () => personal,
          all: () => [personal, team],
          isRendererInitialized: () => true,
        } as unknown as WindowRuntimeService,
      }),
    );
    const links = Context.get(context, DeepLinkRuntime);
    yield* links.configureSpaces({
      personalSpaceId: "personal",
      resolve: (target) => Effect.succeed({ ...target, projectId: null }),
    });
    yield* links.markReady;
    const pageLink = "nodex://pages/same-page?spaceId=team#block%2Fone";
    assert.strictEqual(yield* links.extractFromArgv(["--flag", pageLink]), pageLink);
    assert.deepStrictEqual(sent, [
      {
        window: "team",
        channel: "deeplink:open-page",
        payload: { spaceId: "team", pageId: "same-page", projectId: null, blockId: "block/one" },
      },
    ]);
    yield* links.handle("nodex://views/same-view?spaceId=team");
    assert.deepStrictEqual(sent[1], {
      window: "team",
      channel: "deeplink:open-view",
      payload: { spaceId: "team", viewId: "same-view", projectId: null },
    });
  }),
);

it.effect("says in the window at hand why a link leads nowhere, and goes on", () =>
  Effect.gen(function* () {
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const window = {
      isDestroyed: () => false,
      webContents: {
        id: 1,
        isDestroyed: () => false,
        isLoadingMainFrame: () => false,
        send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
      },
    } as unknown as BrowserWindow;
    const context = yield* Layer.build(
      live({
        focusWindow: () => undefined,
        windows: {
          getLastFocused: () => window,
          all: () => [window],
          isRendererInitialized: () => true,
        } as unknown as WindowRuntimeService,
      }),
    );
    const links = Context.get(context, DeepLinkRuntime);
    yield* links.configureSpaces({
      personalSpaceId: "personal",
      resolve: (target) => {
        if (target.spaceId === "elsewhere") return Effect.succeed("unknown-space");
        if (target.spaceId === "offline")
          return Effect.fail(
            new DeepLinkRuntimeError({ operation: "resolve", cause: new Error("No connection") }),
          );
        if (target.kind === "page" && target.pageId === "gone") return Effect.succeed("missing");
        return Effect.succeed({ ...target, projectId: null });
      },
    });
    // The link that started the app waits with the others until a window can say it.
    yield* links.extractFromArgv(["nodex://sessions/chat"]);
    assert.deepStrictEqual(sent, []);
    yield* links.markReady;
    for (const link of [
      "nodex://pages/page?spaceId=elsewhere",
      "nodex://pages/gone?spaceId=personal",
      "nodex://views/view?spaceId=offline",
      "nodex://pages/page?spaceId=personal",
    ])
      assert.isTrue(yield* links.handle(link));
    assert.deepStrictEqual(sent, [
      { channel: "deeplink:unavailable", payload: { kind: "session", reason: "unqualified" } },
      { channel: "deeplink:unavailable", payload: { kind: "page", reason: "unknown-space" } },
      { channel: "deeplink:unavailable", payload: { kind: "page", reason: "missing" } },
      { channel: "deeplink:unavailable", payload: { kind: "view", reason: "unreachable" } },
      {
        channel: "deeplink:open-page",
        payload: { spaceId: "personal", pageId: "page", projectId: null },
      },
    ]);
  }),
);
