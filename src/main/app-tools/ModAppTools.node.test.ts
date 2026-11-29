import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { ModDevelopReviews } from "../../host/mods/ModDevelopReviews";
import { ModRegistry } from "../../host/mods/ModRegistry";
import { PORTABLE_1_0_MANIFEST_SCHEMA } from "../../shared/agent-plugins/portable-1.0.0";
import { modId } from "../../shared/mods/registry";
import { modsTool } from "../../shared/nodex-app-tools/mod-schema";
import { AgentRuntimeApplication } from "../agent-runtime/AgentRuntimeApplication";
import { live as modAuthoringLive } from "../mods/ModAuthoringLive";
import { makeModRegistryNode } from "../platform/node/ModRegistryNode";
import { createHostedAppToolCaller } from "./AppToolCaller";
import { make } from "./ModAppTools";

const home = Effect.acquireRelease(
  Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "nodex-mod-tools-")))),
  (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
);
const writeMod = (folder: string, description: string) =>
  Effect.promise(async () => {
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, "plugin.json"),
      JSON.stringify({ $schema: PORTABLE_1_0_MANIFEST_SCHEMA, name: "example", description }),
    );
  });
const id = modId("example");
const text = (result: { readonly structuredContent?: unknown }) =>
  JSON.stringify(result.structuredContent);

/** The chat has Full access. Its delegated task and the other chats do not. */
const modes: Readonly<Record<string, string>> = { root: "full-access" };
const runtime = {
  inspect: ({ threadId = "root" }: { readonly threadId?: string }) =>
    Effect.succeed({ thread: { runtimeMode: modes[threadId] ?? "approval-required" } }),
} as unknown as AgentRuntimeApplication["Service"];

it.live("an Agent without Full access cannot load a folder the person has not approved", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const profile = yield* home;
      const folder = join(profile, "first");
      const elsewhere = join(profile, "second");
      yield* writeMod(folder, "One");
      yield* writeMod(elsewhere, "Elsewhere");
      const services = yield* Layer.build(
        modAuthoringLive.pipe(
          Layer.provideMerge(ModDevelopReviews.live),
          Layer.provideMerge(
            ModRegistry.live(profile, makeModRegistryNode(process.env, process.platform)),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const registry = yield* ModRegistry;
        const reviews = yield* ModDevelopReviews;
        const execute = yield* make.pipe(Effect.provideService(AgentRuntimeApplication, runtime));
        const develop = (threadId: string, path: string) => {
          const authority = {
            threadId,
            turnId: "run",
            rootThreadId: "root",
            actorProjectId: "project",
            libraryId: "library",
            storeEpoch: "epoch",
            admittedAtMs: 1,
            runtime: { sessionId: "session", runtimeId: "runtime", turnKind: "run" },
          } as const;
          return execute({
            caller: createHostedAppToolCaller({
              backend: "claudeAgent",
              authority,
              callId: "call",
              generation: 1,
              isActive: () => true,
              capture: Effect.succeed(authority),
            }),
            name: modsTool.name,
            arguments: { operation: "develop", folder: path },
          });
        };
        /** Starts a call and returns once the person is asked about it. */
        const ask = Effect.fnUntraced(function* (threadId: string, path: string) {
          const asked = yield* reviews.changes.pipe(
            Stream.mapEffect(() => reviews.pending()),
            Stream.filter((pending) => pending.length > 0),
            Stream.runHead,
            Effect.forkScoped({ startImmediately: true }),
          );
          const call = yield* develop(threadId, path).pipe(Effect.forkScoped);
          yield* Fiber.join(asked);
          const [review] = yield* reviews.pending();
          return { call, review: review! };
        });

        const declined = yield* ask("task", folder);
        expect(declined.review).toMatchObject({
          sessionId: "session",
          preview: { name: "example", folder },
        });
        expect(yield* registry.list).toEqual([]);
        yield* reviews.answer(declined.review.id, false);
        expect(text(yield* Fiber.join(declined.call))).toContain("review_declined");
        expect(yield* registry.list).toEqual([]);

        // A turn that ends takes its question with it, so a late answer loads nothing.
        const stopped = yield* ask("task", folder);
        yield* Fiber.interrupt(stopped.call);
        expect(yield* reviews.pending()).toEqual([]);
        expect((yield* reviews.answer(stopped.review.id, true).pipe(Effect.flip)).code).toBe(
          "not_found",
        );
        expect(yield* registry.list).toEqual([]);

        const approved = yield* ask("task", folder);
        yield* reviews.answer(approved.review.id, true);
        expect(yield* Fiber.join(approved.call)).toMatchObject({
          structuredContent: { status: "loaded", mod: { id, sourceKind: "develop" } },
        });

        // The approval covers this folder as it changes, and no other folder with its name.
        yield* writeMod(folder, "Two");
        expect(yield* develop("task", folder)).toMatchObject({
          structuredContent: { status: "loaded" },
        });
        const moved = yield* ask("task", elsewhere);
        expect(moved.review.preview).toMatchObject({ folder: elsewhere, replacesPluginId: id });
        yield* reviews.answer(moved.review.id, false);
        yield* Fiber.join(moved.call);
        expect((yield* registry.list)[0]?.source).toEqual({ kind: "develop", path: folder });

        expect(yield* develop("root", elsewhere)).toMatchObject({
          structuredContent: { status: "loaded" },
        });
        expect((yield* registry.list)[0]?.source).toEqual({ kind: "develop", path: elsewhere });
      }).pipe(Effect.provide(services));
    }),
  ),
);
