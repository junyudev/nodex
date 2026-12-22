import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { runGradle } from "./mobile-distribution";

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "nodex-gradle-"));
});
afterEach(() => rmSync(project, { force: true, recursive: true }));

/** Fails with the message until the given attempt, and records every run. */
const wrapper = (message: string, succeedsOn: number) =>
  writeFileSync(
    join(project, "gradlew"),
    `#!/bin/sh
echo run >> runs
[ "$(wc -l < runs)" -ge ${succeedsOn} ] && exit 0
echo "${message}" >&2
exit 1
`,
    { mode: 0o755 },
  );
const build = () => runGradle([":app:assembleRelease"], project, process.env, () => {});
const runs = () => readFileSync(join(project, "runs"), "utf8").trim().split("\n").length;

const unreachable =
  "Plugin [id: 'org.gradle.toolchains.foojay-resolver-convention', version: '1.0.0'] was not found in any of the following sources:";

test("an Android build survives a repository that drops for a moment", () => {
  wrapper(unreachable, 3);
  build();
  expect(runs()).toBe(3);
});

test("an Android build stops when the repository stays unreachable", () => {
  wrapper(unreachable, 99);
  expect(build).toThrow("Gradle failed with exit code 1.");
  expect(runs()).toBe(3);
});

test("an Android build never repeats a failure of its own", () => {
  wrapper("Execution failed for task ':app:compileReleaseKotlin'.", 99);
  expect(build).toThrow("Gradle failed with exit code 1.");
  expect(runs()).toBe(1);
});
