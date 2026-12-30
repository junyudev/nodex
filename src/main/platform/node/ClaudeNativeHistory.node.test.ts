// @effect-diagnostics processEnv:off - This boundary test proves worker reads do not mutate the ambient native account.
// @effect-diagnostics strictEffectProvide:off
import { mkdtemp, mkdir, writeFile, rm, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { testLayer as mainConfigLayer } from "../../app/MainConfig";
import { HostShellEnvironment } from "../../host-runtime/HostShellEnvironment";
import {
  claudeHistoryImage,
  claudeHistoryToolOutput,
} from "../../claude-native-worker/claude-native-operations";
import { ClaudeSdk } from "./ClaudeSdk";
import { claudeSdkWithWorker } from "./ClaudeSdk.test-support";
import { claudeProfile } from "../../../shared/agents/profile.test-fixtures";
import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
const ambientNativeConfiguration = () => process.env.CLAUDE_CONFIG_DIR;
const sdkLayer = claudeSdkWithWorker.pipe(
  Layer.provide(mainConfigLayer({ projectRootPath: process.cwd() })),
  Layer.provide(
    Layer.succeed(HostShellEnvironment, {
      latest: Effect.die("History must not read host shell discovery"),
      recover: Effect.die("History must not start host shell discovery"),
      load: Effect.die("History reads must not discover the executable PATH"),
    }),
  ),
);
const id = "01991e60-b800-7000-8000-000000000012";
const user = "01991e60-b800-7000-8000-000000000014";
const assistant = "01991e60-b800-7000-8000-000000000016";

it.effect("native home identity survives creating its missing directory under a symlink", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-native-home-"))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    const physicalParent = join(root, "physical");
    const alias = join(root, "alias");
    yield* Effect.promise(() => mkdir(physicalParent));
    yield* Effect.promise(() => symlink(physicalParent, alias, "dir"));
    const configDirectory = join(alias, "nested", "claude");
    const input = {
      instance: claudeProfile({ settings: { configDirectory, customModels: [] } }),
      environment: { HOME: root },
    };
    const sdk = yield* ClaudeSdk;
    const before = yield* sdk.nativeHome(input);
    yield* Effect.promise(() => mkdir(configDirectory, { recursive: true }));
    const after = yield* sdk.nativeHome(input);
    const expected = join(
      yield* Effect.promise(() => realpath(physicalParent)),
      "nested",
      "claude",
    );
    expect(before).toBe(expected);
    expect(after).toBe(before);
  }).pipe(Effect.scoped, Effect.provide(sdkLayer)),
);

it.effect("native home rejects relative paths and non-directory ancestors", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-native-home-"))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    const file = join(root, "file");
    yield* Effect.promise(() => writeFile(file, "Not a directory"));
    const sdk = yield* ClaudeSdk;
    for (const configDirectory of [file, join(file, "claude")]) {
      const result = yield* Effect.result(
        sdk.nativeHome({
          instance: claudeProfile({ settings: { configDirectory, customModels: [] } }),
          environment: { HOME: root },
        }),
      );
      expect(result._tag).toBe("Failure");
    }
    const relative = yield* Effect.result(
      sdk.nativeHome({
        instance: claudeProfile(),
        environment: { HOME: root, CLAUDE_CONFIG_DIR: "relative/claude" },
      }),
    );
    expect(relative._tag).toBe("Failure");
  }).pipe(Effect.scoped, Effect.provide(sdkLayer)),
);

it.effect(
  "native history workers isolate account environments and page without a Claude query",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-native-history-"))),
        (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
      );
      const workspace = join(root, "workspace");
      yield* Effect.promise(() => mkdir(workspace));
      const cwd = yield* Effect.promise(() => realpath(workspace));
      const prepare = (account: string, text: string, imageData = "AA==") =>
        Effect.gen(function* () {
          const configDirectory = join(root, account);
          const projects = join(configDirectory, "projects", cwd.replace(/[^a-zA-Z0-9]/gu, "-"));
          yield* Effect.promise(() => mkdir(projects, { recursive: true }));
          const entries = [
            {
              type: "user",
              uuid: user,
              parentUuid: null,
              sessionId: id,
              cwd,
              timestamp: "2026-09-01T00:00:00.000Z",
              message: {
                role: "user",
                content: [
                  {
                    type: "image",
                    source: { type: "base64", media_type: "image/png", data: imageData },
                  },
                  { type: "text", text },
                ],
              },
            },
            {
              type: "assistant",
              uuid: assistant,
              parentUuid: user,
              sessionId: id,
              cwd,
              timestamp: "2026-09-01T00:00:01.000Z",
              message: {
                id: "reply",
                role: "assistant",
                model: "gateway-private",
                content: [{ type: "text", text: "Acknowledged" }],
              },
            },
            {
              type: "user",
              uuid: "01991e60-b800-7000-8000-000000000018",
              parentUuid: assistant,
              sessionId: id,
              cwd,
              timestamp: "2026-09-01T00:00:02.000Z",
              toolUseResult: {
                query: text,
                results: [
                  {
                    tool_use_id: "native-tool",
                    content: [{ title: text, url: "https://example.com/guide" }],
                  },
                ],
              },
              message: {
                role: "user",
                content: [
                  {
                    type: "tool_result",
                    tool_use_id: "native-tool",
                    content: "Complete native output",
                  },
                ],
              },
            },
          ];
          yield* Effect.promise(() =>
            writeFile(
              join(projects, `${id}.jsonl`),
              `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
            ),
          );
          return {
            instance: claudeProfile({ settings: { configDirectory, customModels: [] } }),
            environment: { HOME: root },
            cwd,
            sessionId: id,
            resume: true,
          };
        });
      const first = yield* prepare("account-a", "Account A");
      const second = yield* prepare("account-b", "Account B");
      const sdk = yield* ClaudeSdk;
      const ambient = ambientNativeConfiguration();
      expect(yield* sdk.nativeHome(first)).toBe(
        yield* Effect.promise(() => realpath(first.instance.settings.configDirectory!)),
      );
      const catalogA = yield* sdk.listSessions(first, { offset: 0, limit: 51 });
      const catalogB = yield* sdk.listSessions(second, { offset: 0, limit: 51 });
      expect(catalogA.map(({ sessionId }) => sessionId)).toEqual([id]);
      expect(catalogA[0]?.summary).toBe("Account A");
      expect(catalogB[0]?.summary).toBe("Account B");
      expect(yield* sdk.listSessions(first, { offset: 1, limit: 51 })).toEqual([]);
      expect(yield* sdk.sessionInfo(first, id)).toMatchObject({
        sessionId: id,
        cwd,
        summary: "Account A",
      });
      expect(yield* sdk.sessionInfo(first, "01991e60-b800-7000-8000-000000000020")).toBeNull();

      const a = yield* sdk.historyPage(first, { limit: 1 });
      const b = yield* sdk.historyPage(second, { limit: 1 });
      expect(a.messages).toHaveLength(3);
      expect(a.messages[0]?.message).toMatchObject({
        content: [{ type: "image" }, { type: "text", text: "Account A" }],
      });
      expect(a.messages.at(-1)).toMatchObject({
        tool_use_result: [
          { type: "web_search_result", title: "Account A", url: "https://example.com/guide" },
        ],
      });
      expect(b.messages.at(-1)).toMatchObject({
        tool_use_result: [
          { type: "web_search_result", title: "Account B", url: "https://example.com/guide" },
        ],
      });
      expect(yield* sdk.historyImage(first, user, 0)).toEqual({
        mediaType: "image/png",
        data: "AA==",
      });
      expect(
        yield* sdk.historyToolOutput(first, "01991e60-b800-7000-8000-000000000018", "native-tool"),
      ).toEqual({ text: "Complete native output", truncated: false, originalBytes: 22 });
      expect(
        (yield* Effect.result(
          sdk.historyToolOutput(first, "01991e60-b800-7000-8000-000000000018", "other-tool"),
        ))._tag,
      ).toBe("Failure");
      expect(b.messages[0]?.message).toMatchObject({
        content: [{ type: "image" }, { type: "text", text: "Account B" }],
      });
      const relocated = { ...first, cwd: join(root, "destination-worktree") };
      expect((yield* sdk.historyPage(relocated)).messages).toEqual(a.messages);
      expect(yield* sdk.historyImage(relocated, user, 0)).toEqual({
        mediaType: "image/png",
        data: "AA==",
      });
      const largeData = Buffer.alloc(5 * 1024 * 1024).toString("base64");
      const large = yield* prepare("account-large", "Large image", largeData);
      const largePage = yield* sdk.historyPage(large, { limit: 1 });
      expect(JSON.stringify(largePage).length).toBeLessThan(1024 * 1024);
      expect(largePage.messages[0]?.message).toMatchObject({
        content: [
          { type: "image", source: { media_type: "image/png" } },
          { type: "text", text: "Large image" },
        ],
      });
      expect((yield* sdk.historyImage(large, user, 0)).data).toBe(largeData);
      expect(ambientNativeConfiguration()).toBe(ambient);
      expect(
        yield* sdk
          .historyPage({ ...first, sessionId: "01991e60-b800-7000-8000-000000000020" })
          .pipe(Effect.flip),
      ).toMatchObject({ reason: "resource-not-found" });
    }).pipe(Effect.scoped, Effect.provide(sdkLayer)),
);

const entry = (
  uuid: string,
  content: unknown,
  extra: Partial<SessionMessage> = {},
): SessionMessage => ({
  type: "user",
  uuid,
  session_id: id,
  parent_tool_use_id: null,
  parent_agent_id: null,
  message: { content },
  ...extra,
});
it.effect(
  "lazy native image reads reject tool results, unsupported sources and oversized data",
  () =>
    Effect.sync(() => {
      const image = {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: "AA==" },
      };
      expect(claudeHistoryImage([entry(user, [image])], user, 0)).toEqual({
        mediaType: "image/png",
        data: "AA==",
      });
      expect(() =>
        claudeHistoryImage([entry(user, [image], { parent_agent_id: "child" })], user, 0),
      ).toThrow("native prompt history");
      expect(() =>
        claudeHistoryImage([entry(user, [{ type: "tool_result", content: [image] }])], user, 0),
      ).toThrow("native prompt history");
      expect(() =>
        claudeHistoryImage(
          [entry(user, [{ ...image, source: { type: "url", url: "https://example.test/image" } }])],
          user,
          0,
        ),
      ).toThrow("invalid");
      expect(() => claudeHistoryImage([entry(user, [image])], user, 1)).toThrow("invalid");
      expect(() =>
        claudeHistoryImage(
          [
            entry(user, [
              { ...image, source: { ...image.source, data: "A".repeat(7 * 1024 * 1024) } },
            ]),
          ],
          user,
          0,
        ),
      ).toThrow("image limit");
    }),
);
it.effect(
  "lazy tool output checks exact native UUID and tool identity and excludes binary payloads",
  () =>
    Effect.sync(() => {
      const output = entry(
        "result",
        [
          {
            type: "tool_result",
            tool_use_id: "tool",
            content: [
              { type: "text", text: "native output" },
              { type: "image", source: { type: "base64", data: "private binary" } },
              { type: "document", source: { type: "base64", data: "private document" } },
              { type: "resource", result: { status: "success", data: "private binary" } },
            ],
          },
        ],
        { parent_agent_id: "child" },
      );
      const expected = 'native output\n{"type":"resource","result":{"status":"success"}}';
      expect(claudeHistoryToolOutput([output], "result", "tool")).toEqual({
        text: expected,
        truncated: false,
        originalBytes: Buffer.byteLength(expected),
      });
      expect(() => claudeHistoryToolOutput([output], "wrong", "tool")).toThrow(
        "selected native result",
      );
      expect(() => claudeHistoryToolOutput([output], "result", "wrong")).toThrow(
        "selected native result",
      );
      const large = entry("result", [
        { type: "tool_result", tool_use_id: "tool", content: "🙂".repeat(150_000) },
      ]);
      const clipped = claudeHistoryToolOutput([large], "result", "tool");
      expect(clipped.truncated).toBe(true);
      expect(clipped.originalBytes).toBe(600_000);
      expect(Buffer.byteLength(clipped.text)).toBeLessThanOrEqual(512 * 1024);
      expect(clipped.text).not.toContain("�");
    }),
);
