import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe } from "vite-plus/test";
import type { CatalogPlugin } from "../../host/agent-plugins/PluginCatalog";
import { DEFAULT_AGENT_RUNTIME_SETTINGS } from "../../shared/agent-runtime-settings";
import { modManifestFixture } from "../../shared/mods/manifest.testkit";
import { newSystemPrompt } from "../../shared/system-prompts";
import { make } from "./SystemPrompts";

const own = { ...newSystemPrompt(), id: "own", name: "Brief", text: "Be brief.", mods: false };
const pluginId = "page-tools@nodex-mods";
const fromMod = `${pluginId}/editor`;

/** The installed Mods can change between two reads, or be impossible to read at all. */
const fixture = () => {
  const mod: CatalogPlugin = {
    id: pluginId,
    scope: { kind: "projects", projectIds: ["garden"] },
    root: "/mods/page-tools",
    package: {
      identity: { name: "page-tools" },
      presentation: { displayName: "Page Tools" },
      mod: {
        ...modManifestFixture({ version: 1 }),
        systemPrompts: [
          {
            id: "editor",
            title: "Page editor",
            text: "Edit one Page.",
            nodex: true,
            mods: false,
            instructions: false,
          },
        ],
      },
    } as unknown as CatalogPlugin["package"],
  };
  let entries: readonly CatalogPlugin[] | null = [mod];
  const prompts = make({
    catalog: {
      read: () => Effect.sync(() => (entries ? ({ entries } as never) : null)),
    },
    settings: {
      snapshot: () =>
        Effect.succeed({
          agentRuntime: { ...DEFAULT_AGENT_RUNTIME_SETTINGS, systemPrompts: [own] },
        } as never),
    },
  });
  return { prompts, mod, install: (next: typeof entries) => (entries = next) };
};

describe("SystemPrompts", () => {
  it.effect("offers the person's own, then what the Mods of that Project bring", () =>
    Effect.gen(function* () {
      const { prompts } = fixture();
      const ids = (projectId: string | null) =>
        prompts.options(projectId).pipe(Effect.map((options) => options.map(({ id }) => id)));
      assert.deepEqual(yield* ids("garden"), ["own", fromMod]);
      assert.deepEqual(yield* ids("kitchen"), ["own"]);
      assert.deepEqual(yield* ids(null), ["own"]);
    }),
  );

  it.effect("gives a chat its own copy, and refuses one it no longer finds", () =>
    Effect.gen(function* () {
      const { prompts, install } = fixture();
      assert.deepEqual(yield* prompts.resolve(fromMod, "garden"), {
        name: "Page editor",
        text: "Edit one Page.",
        nodex: true,
        mods: false,
        instructions: false,
        mod: { id: pluginId, name: "Page Tools" },
      });
      // A Mod that is off for the Project has nothing to offer its chats.
      assert.equal(
        (yield* Effect.flip(prompts.resolve(fromMod, "kitchen")))._tag,
        "SystemPromptUnavailable",
      );
      install([]);
      assert.match(
        (yield* Effect.flip(prompts.resolve(fromMod, "garden"))).message,
        /no longer available/u,
      );
      // The person's own start even when the installed Mods can't be read.
      install(null);
      assert.equal((yield* prompts.resolve(own.id, "garden")).text, own.text);
      assert.match(
        (yield* Effect.flip(prompts.resolve(fromMod, "garden"))).message,
        /Couldn’t read/u,
      );
    }),
  );
});
