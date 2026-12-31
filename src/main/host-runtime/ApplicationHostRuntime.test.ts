import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { testLayer as mainConfigLayer } from "../app/MainConfig";
import { type ApplicationHostNativePort, live } from "./ApplicationHostRuntime";

const makeNative = (): ApplicationHostNativePort => ({
  setDevelopmentDockIcon: vi.fn(),
  setDefaultProtocolClient: vi.fn(),
});

const build = (
  native: ApplicationHostNativePort,
  overrides: Parameters<typeof mainConfigLayer>[0],
) => Layer.build(live(native).pipe(Layer.provide(mainConfigLayer(overrides))));

describe("ApplicationHostRuntime", () => {
  it.effect.each([
    { platform: "darwin", isPackaged: true, claims: [["nodex"]] },
    { platform: "linux", isPackaged: true, claims: [["nodex"]] },
    // The installer claims the scheme there.
    { platform: "win32", isPackaged: true, claims: [] },
    { platform: "darwin", isPackaged: false, claims: [] },
    { platform: "win32", isPackaged: false, claims: [] },
  ])("claims nodex links for an installed app only (%o)", ({ platform, isPackaged, claims }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const native = makeNative();
        yield* build(native, { platform, isPackaged });

        expect(vi.mocked(native.setDefaultProtocolClient).mock.calls).toEqual(claims);
      }),
    ),
  );

  it.effect("gives a development build its own Dock icon", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const native = makeNative();
        yield* build(native, { platform: "darwin", projectRootPath: "/workspace/nodex" });

        expect(native.setDevelopmentDockIcon).toHaveBeenCalledWith(
          join("/workspace/nodex", "resources", "icon.png"),
        );
      }),
    ),
  );
});
