import { afterEach, expect, test, vi } from "vitest";
import { launchNodexElectronApplication } from "./electron-e2e-harness";

const { launch } = vi.hoisted(() => ({
  launch: vi.fn((_input: { env: NodeJS.ProcessEnv; args: readonly string[] }) =>
    Promise.resolve(undefined),
  ),
}));
vi.mock("playwright", () => ({ _electron: { launch } }));

afterEach(() => {
  vi.unstubAllEnvs();
  launch.mockClear();
});

const fixture = {
  executablePath: "/fixture/electron",
  projectsDirectory: "/fixture/workspace",
  nodexHome: "/fixture/.nodex",
};

test("launches the scenario build independently of the parent development renderer", async () => {
  vi.stubEnv("ELECTRON_RENDERER_URL", "http://localhost:45958");
  vi.stubEnv("CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "parent-client");
  vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
  await launchNodexElectronApplication(fixture);
  const environment = launch.mock.calls[0]?.[0].env;
  expect(environment).not.toHaveProperty("ELECTRON_RENDERER_URL");
  expect(environment).not.toHaveProperty("CODEX_INTERNAL_ORIGINATOR_OVERRIDE");
  expect(environment).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
  expect(environment).toMatchObject({ NODEX_HOME: fixture.nodexHome, NODE_ENV: "test" });
});

test("never registers with the user's own browsers, whatever the parent does", async () => {
  vi.stubEnv("NODEX_INTERNAL_BROWSER_HOST_MODE", "development");
  await launchNodexElectronApplication(fixture);
  expect(launch.mock.calls[0]?.[0].env).not.toHaveProperty("NODEX_INTERNAL_BROWSER_HOST_MODE");
});

test.skipIf(process.platform !== "darwin")(
  "keeps isolated Electron scenarios out of the macOS login keychain",
  async () => {
    await launchNodexElectronApplication(fixture);
    await launchNodexElectronApplication({ ...fixture, isolatedHostHome: "/fixture/home" });
    expect(launch.mock.calls[0]?.[0].args).not.toContain("--use-mock-keychain");
    expect(launch.mock.calls[1]?.[0].args).toContain("--use-mock-keychain");
  },
);

test("preserves an explicitly requested development renderer for the scenario", async () => {
  vi.stubEnv("ELECTRON_RENDERER_URL", "http://localhost:45958");
  await launchNodexElectronApplication({
    ...fixture,
    environment: { ELECTRON_RENDERER_URL: "http://localhost:5179" },
  });
  expect(launch.mock.calls[0]?.[0].env.ELECTRON_RENDERER_URL).toBe("http://localhost:5179");
});
