import { describe, expect, test } from "vite-plus/test";

import { findUnreachableModules } from "./verify-module-reachability";

const find = (files: Readonly<Record<string, string>>) =>
  findUnreachableModules(new Map(Object.entries(files)));

describe("module reachability", () => {
  test("follows imports, aliases, workers, HTML scripts and configured entries", () => {
    expect(
      find({
        "config/electron.vite.config.ts": 'const input = "src/main/index.ts";',
        "src/main/index.ts": 'export * from "./barrel.js"; new Worker("./job.worker.ts");',
        "src/main/barrel.ts": 'import type { Named } from "../shared/names";',
        "src/main/job.worker.ts": "",
        "src/shared/names/index.ts": "",
        "scripts/page.html": '<script src="../src/renderer/main.tsx"></script>',
        "src/renderer/main.tsx": 'const Panel = lazy(() => import("@/panel"));',
        "src/renderer/panel.tsx": "",
      }),
    ).toEqual({ testOnly: [], unused: [] });
  });

  test("separates modules only tests use from modules nothing uses", () => {
    expect(
      find({
        "scripts/build.ts": 'import "../src/main/index";',
        "src/main/index.ts": "",
        "src/main/old-rules.ts": 'import "./old-rule-parts";',
        "src/main/old-rule-parts.ts": "",
        "src/main/old-rules.node.test.ts": 'import "./old-rules"; import "./sample.test-support";',
        "src/main/sample.test-support.ts": "",
        "src/main/forgotten.ts": 'import "./index";',
        "src/main/ambient.d.ts": "",
      }),
    ).toEqual({
      testOnly: ["src/main/old-rule-parts.ts", "src/main/old-rules.ts"],
      unused: ["src/main/forgotten.ts"],
    });
  });

  test("does not let test support keep product code alive", () => {
    expect(
      find({
        "scripts/build.ts": 'import "../src/main/index";',
        "src/main/index.ts": "",
        "src/main/testing/host.ts": 'import "../retired";',
        "src/main/host.node.test.ts": 'import "./testing/host";',
        "src/main/retired.ts": "",
      }).testOnly,
    ).toEqual(["src/main/retired.ts"]);
  });
});
