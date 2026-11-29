import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { expect } from "vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { make as makeApplicationSettings } from "../settings/ApplicationSettings";
import { makeMiniPetLibrary } from "./MiniPetLibrary";

it.effect("verifies catalog installs before creating a file and clears a removed choice", () =>
  Effect.gen(function* () {
    const profileHome = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "nodex-mini-pets-"))),
      (directory) => Effect.promise(() => rm(directory, { force: true, recursive: true })),
    );
    const settings = yield* makeApplicationSettings({
      environment: {},
      hostHomeDirectory: profileHome,
      settingsPath: join(profileHome, "config.toml"),
    });
    const catalogPath = join(profileHome, "catalog.json");
    const candidate = {
      id: "sample-pet",
      name: "Sample Pet",
      version: 1,
      credit: { author: "Sample Artist", license: "Public domain" },
    };
    const bytes = Buffer.from(
      JSON.stringify({
        ...candidate,
        format: 1,
        character: {},
        layers: [
          {
            name: "body",
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            image: "data:image/png;base64,AA==",
          },
        ],
      }),
    );
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const entry = {
      ...candidate,
      bytes: bytes.length,
      url: "sample.nodexpet",
      sha256: checksum,
    };
    yield* Effect.promise(() => writeFile(join(profileHome, "sample.nodexpet"), bytes));
    yield* Effect.promise(() =>
      writeFile(
        catalogPath,
        JSON.stringify({
          pets: [entry, { ...entry, id: "wrong-checksum", sha256: "0".repeat(64) }],
        }),
      ),
    );
    const library = yield* makeMiniPetLibrary({
      profileHome,
      catalogOverride: catalogPath,
      fetch: () => Effect.die("A local catalog does not require the network"),
      settings,
    });
    yield* library.read;
    yield* library.changes.pipe(
      Stream.filter((state) => state.available.length === 2 || state.catalogError !== null),
      Stream.take(1),
      Stream.runForEach((state) => Effect.sync(() => expect(state.catalogError).toBeNull())),
    );

    yield* library.install("wrong-checksum");
    expect((yield* library.read).install).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining("SHA-256"),
    });
    expect(yield* Effect.promise(() => readdir(profileHome))).not.toContain("mini-pets");

    yield* library.install(candidate.id);
    expect((yield* library.read).installed).toEqual([{ ...candidate, bytes: bytes.length }]);
    expect(yield* Effect.promise(() => readdir(join(profileHome, "mini-pets")))).toEqual([
      "sample-pet.nodexpet",
    ]);

    yield* library.changeSettings({ look: "pet", petId: candidate.id });
    const base = yield* library.baseChanges.pipe(Stream.runHead);
    expect(base).toMatchObject({ _tag: "Some", value: { look: "pet", pet: candidate } });

    yield* library.remove(candidate.id);
    expect(yield* library.baseChanges.pipe(Stream.runHead)).toMatchObject({
      _tag: "Some",
      value: { look: "dock" },
    });
    expect(yield* library.read).toMatchObject({ look: "pet", petId: null, installed: [] });
    expect(yield* Effect.promise(() => readdir(join(profileHome, "mini-pets")))).toEqual([]);
  }),
);
