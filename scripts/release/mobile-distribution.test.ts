import { expect, test } from "vite-plus/test";
import { completeGradleBuild } from "./mobile-distribution";

/** Builds with a Gradle that fails with the message until the given run, and counts the runs. */
const buildFailing = (stderr: string, succeedsOn = Infinity) => {
  const gradle = { runs: 0 };
  const build = () =>
    completeGradleBuild(
      () => {
        gradle.runs += 1;
        const status = gradle.runs >= succeedsOn ? 0 : 1;
        return { signal: null, status, stderr: status === 0 ? "" : stderr };
      },
      () => {},
    );
  return { build, gradle };
};

const unreachable =
  "Plugin [id: 'org.gradle.toolchains.foojay-resolver-convention', version: '1.0.0'] was not found in any of the following sources:";

test("an Android build survives a repository that drops for a moment", () => {
  const { build, gradle } = buildFailing(unreachable, 3);
  build();
  expect(gradle.runs).toBe(3);
});

test("an Android build stops when the repository stays unreachable", () => {
  const { build, gradle } = buildFailing(unreachable);
  expect(build).toThrow("Gradle failed with exit code 1.");
  expect(gradle.runs).toBe(3);
});

test("an Android build never repeats a failure of its own", () => {
  const { build, gradle } = buildFailing("Execution failed for task ':app:compileReleaseKotlin'.");
  expect(build).toThrow("Gradle failed with exit code 1.");
  expect(gradle.runs).toBe(1);
});
