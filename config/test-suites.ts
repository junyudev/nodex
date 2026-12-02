import path from "node:path";
import {
  VITEST_TEST_TIERS,
  type VitestTestScope,
  type VitestTestTier,
} from "./vitest-test-tier.ts";

export const APP_TEST_SUITES = [
  "unit",
  "effect-codex",
  "agent-runtime",
  "core-client",
  "main",
  "renderer",
  "integration",
  "browser",
] as const;
export type SuiteId = (typeof APP_TEST_SUITES)[number];
export type TestRuntime = "host-node" | "electron-node" | "jsdom" | "chromium";
export type NativeExecutableId = "core-server" | "yjs-yrs-bridge" | "cli" | "windows-maintenance";
type NativePartId = "agent-runtime" | "dictation-helper" | "native-bridges";
export type NativeArtifactId = NativeExecutableId | NativePartId;
export const isNativeExecutable = (artifact: NativeArtifactId): artifact is NativeExecutableId =>
  artifact !== "agent-runtime" && artifact !== "dictation-helper" && artifact !== "native-bridges";
export const MAC_DICTATION_HELPER_TEST = "scripts/macos-dictation-helper.test.ts";
export const MAC_CLIPBOARD_TEST = "src/main/platform/electron/native-clipboard.integration.ts";
export const NATIVE_PIP_PROBE_TEST = "scripts/desktop-tools/probe-remote-hosted-pip-native.test.ts";
export const NODEX_CLI_BOOTSTRAP_TEST = "src/main/platform/node/NodexCliBootstrap.node.test.ts";
export const SCOPED_AGENT_CORE_TEST = "src/main/platform/node/ScopedAgentCoreServer.node.test.ts";
export const HOST_SERVE_PLATFORM_TEST = "src/main/platform/node/HostServePlatform.node.test.ts";
export const AGENT_EVAL_DESKTOP_ENVIRONMENT_TEST =
  "src/main/core-client/agent-eval-desktop-environment.node.test.ts";
export const AUTOMATIONS_CLI_TEST = "src/main/core-client/automations-cli.node.test.ts";
export const PROFILE_CLONE_TEST = "src/main/core-client/profile-clone.node.test.ts";
export const CODEX_SCALE_TEST =
  "src/main/core-client/CodexSubagentParityPerformance.stress.test.ts";
export const YJS_YRS_TEST = "src/shared/block-documents/yjs-yrs-conformance.test.ts";

/** Native MessagePort RPC delivers objects with Node prototypes, which Cap'n Web checks by identity. */
export const rendererNativePortTests = [
  "src/renderer/features/local-conversation/conversation-coordination-connection.jsdom.test.ts",
  "src/renderer/features/local-conversation/local-conversation-native-stream.jsdom.test.ts",
  "src/renderer/features/local-conversation/local-conversation-store.test.tsx",
  "src/renderer/features/local-conversation/transcript/local-transcript-connection.jsdom.test.ts",
  "src/renderer/features/local-conversation/view/connected-thread-stage.test.tsx",
] as const;

const blocknoteTests = [
  "third_party/blocknote/packages/core/src/api/getBlocksChangedByTransaction.test.ts",
  "third_party/blocknote/packages/core/src/schema/schema.test.ts",
  "third_party/blocknote/packages/core/src/schema/nodeViewMutations.test.ts",
  "third_party/blocknote/packages/core/src/extensions/PreviousBlockType/PreviousBlockType.test.ts",
  "third_party/blocknote/packages/core/src/exporter/Exporter.test.ts",
  "third_party/blocknote/packages/core/src/api/getBlockInfoFromPos.test.ts",
  "third_party/blocknote/packages/core/src/api/blockManipulation/tables/table-resource-limits.test.ts",
  "third_party/blocknote/packages/core/src/api/exporters/markdown/htmlToMarkdown.test.ts",
  "third_party/blocknote/packages/core/src/api/nodeConversions/blockToNode.test.ts",
  "third_party/blocknote/packages/core/src/api/parsers/markdown/markdownToHtml.security.test.ts",
  "third_party/blocknote/packages/core/src/blocks/Code/block.test.ts",
  "third_party/blocknote/packages/core/src/blocks/Code/indentation.test.ts",
  "third_party/blocknote/packages/core/src/schema/inlineContent/createSpec.test.ts",
  "third_party/blocknote/packages/core/src/extensions/Versioning/Versioning.test.ts",
  "third_party/blocknote/packages/core/src/extensions/Versioning/inMemoryVersioning.test.ts",
  "third_party/blocknote/packages/core/src/extensions/tiptap-extensions/KeyboardShortcuts/KeyboardShortcutsExtension.test.ts",
  "third_party/blocknote/packages/core/src/extensions/tiptap-extensions/Link/link.test.ts",
  "third_party/blocknote/packages/core/src/extensions/SuggestionMenu/SuggestionMenu.test.ts",
  "third_party/blocknote/packages/core/src/extensions/SideMenu/dragging.test.ts",
  "third_party/blocknote/packages/core/src/extensions/SourceBlockWithPreview/SourceBlockWithPreview.test.ts",
  "third_party/blocknote/packages/core/src/yjs/extensions/Versioning.test.ts",
  "third_party/blocknote/packages/react/src/components/SuggestionMenu/SuggestionMenuFreshness.test.tsx",
  "third_party/blocknote/packages/react/src/components/SuggestionMenu/hooks/useCloseSuggestionMenuNoItems.test.tsx",
  "third_party/blocknote/packages/react/src/util/sanitizeUrl.test.ts",
] as const;

interface TestSuite {
  readonly config: string;
  readonly runtime: TestRuntime;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly nightly: readonly string[];
  readonly stress: readonly string[];
  readonly live?: readonly string[];
  readonly native: readonly NativeArtifactId[];
}

/** Runtime, discovery and prerequisites change together; consumers never copy globs. */
const suites: Readonly<Record<SuiteId, TestSuite>> = {
  unit: {
    config: "config/vitest.node.config.ts",
    runtime: "host-node",
    include: [
      "config/**/*.test.ts",
      "scripts/**/*.test.ts",
      "src/shared/**/*.test.ts",
      "src/renderer/**/*.test.ts",
      "src/renderer/**/*.node.test.{ts,tsx}",
      "packages/landing/src/**/*.test.ts",
      "packages/landing/worker/**/*.test.ts",
      "packages/mobile/src/**/*.test.ts",
      "packages/mobile-protocol/src/**/*.test.ts",
      "packages/push-relay/src/**/*.test.ts",
      "packages/nodex-app-tools-mcp/src/**/*.test.ts",
      "packages/insights-cards/src/**/*.test.ts",
      "packages/insights/src/**/*.test.ts",
      "packages/nodex-card/src/**/*.test.ts",
    ],
    exclude: [
      YJS_YRS_TEST,
      "packages/landing/src/**/*.jsdom.test.ts",
      "scripts/fixtures/**",
      "src/renderer/**/*.browser.test.{ts,tsx}",
      "src/renderer/**/*.jsdom.test.ts",
      "src/renderer/**/*.stress.test.{ts,tsx}",
      "third_party/**",
    ],
    nightly: [
      "config/**/*.nightly.test.ts",
      "scripts/**/*.nightly.test.ts",
      "src/shared/**/*.nightly.test.ts",
      "src/renderer/**/*.nightly.test.ts",
      "src/renderer/**/*.nightly.node.test.{ts,tsx}",
      "packages/landing/src/**/*.nightly.test.ts",
    ],
    stress: [
      "config/**/*.stress.test.ts",
      "scripts/**/*.stress.test.ts",
      "src/shared/**/*.stress.test.ts",
      "src/renderer/**/*.stress.node.test.{ts,tsx}",
      "packages/landing/src/**/*.stress.test.ts",
    ],
    native: ["agent-runtime", "dictation-helper"],
  },
  "effect-codex": {
    config: "config/vitest.effect-codex.config.ts",
    runtime: "host-node",
    include: ["packages/effect-codex-app-server/src/**/*.test.ts"],
    exclude: [],
    nightly: [],
    stress: [],
    native: [],
  },
  "agent-runtime": {
    config: "packages/agent-runtime/vite.config.ts",
    runtime: "host-node",
    include: [
      "packages/agent-runtime/src/**/*.test.ts",
      "packages/agent-runtime/vendor/*/src/**/*.test.ts",
    ],
    exclude: [],
    // Upstream-derived suites keep their source layout and stay in the default tier.
    nightly: [
      "packages/agent-runtime/src/orchestration-v2/Adapters/ClaudeAdapterV2.nightly.test.ts",
      "packages/agent-runtime/src/orchestration-v2/testkit/StreamSteadyWork.nightly.integration.test.ts",
    ],
    stress: [],
    // OpenCode 2 needs OPENCODE2_BIN; orchestrator probes also need explicit fixture/auth setup.
    live: [
      "packages/agent-runtime/src/**/*.live.test.ts",
      "packages/agent-runtime/vendor/*/src/**/*.live.test.ts",
    ],
    native: [],
  },
  "core-client": {
    config: "config/vitest.core-client.config.ts",
    runtime: "host-node",
    include: ["src/main/**/*.node.test.ts", "src/host/**/*.node.test.ts", YJS_YRS_TEST],
    exclude: [],
    nightly: ["src/main/**/*.nightly.node.test.ts", "src/host/**/*.nightly.node.test.ts"],
    stress: ["src/main/**/*.stress.node.test.ts", "src/host/**/*.stress.node.test.ts"],
    native: ["core-server", "yjs-yrs-bridge", "cli"],
  },
  main: {
    config: "config/vitest.main.config.ts",
    runtime: "electron-node",
    include: ["src/main/**/*.test.ts", "src/host/**/*.test.ts"],
    exclude: [
      "src/main/**/*.integration.ts",
      "src/host/**/*.integration.ts",
      "src/main/**/*.node.test.ts",
      "src/host/**/*.node.test.ts",
      "src/main/**/*.browser.test.ts",
    ],
    nightly: ["src/main/**/*.nightly.test.ts", "src/host/**/*.nightly.test.ts"],
    stress: ["src/main/**/*.stress*.test.ts", "src/host/**/*.stress*.test.ts"],
    native: ["core-server"],
  },
  renderer: {
    config: "config/vitest.renderer.config.ts",
    runtime: "jsdom",
    include: [
      "src/renderer/**/*.test.tsx",
      "src/renderer/**/*.jsdom.test.ts",
      "packages/landing/src/**/*.jsdom.test.ts",
      ...blocknoteTests,
    ],
    exclude: [
      "src/renderer/**/*.browser.test.{ts,tsx}",
      "src/renderer/**/*.node.test.{ts,tsx}",
      "src/renderer/**/*.integration.ts",
    ],
    nightly: [
      "src/renderer/**/*.nightly.test.tsx",
      "src/renderer/**/*.nightly.jsdom.test.ts",
      "packages/landing/src/**/*.nightly.jsdom.test.ts",
    ],
    stress: ["src/renderer/**/*.stress.test.{ts,tsx}"],
    native: [],
  },
  integration: {
    config: "config/vitest.integration.config.ts",
    runtime: "electron-node",
    include: [
      "src/main/**/*.integration.ts",
      "src/host/**/*.integration.ts",
      "src/renderer/**/*.integration.ts",
    ],
    exclude: [],
    nightly: [
      "src/main/**/*.nightly.integration.ts",
      "src/host/**/*.nightly.integration.ts",
      "src/renderer/**/*.nightly.integration.ts",
    ],
    stress: [
      "src/main/**/*.stress.integration.ts",
      "src/host/**/*.stress.integration.ts",
      "src/renderer/**/*.stress.integration.ts",
    ],
    native: ["core-server"],
  },
  browser: {
    config: "config/vitest.browser.config.ts",
    runtime: "chromium",
    include: [
      "src/{main,renderer}/**/*.browser.test.{ts,tsx}",
      "third_party/blocknote/packages/core/src/extensions/TableHandles/TableHandles.browser.test.ts",
      "third_party/blocknote/packages/diagram-block/src/helpers/renderDiagramToImage.browser.test.ts",
    ],
    exclude: [],
    nightly: ["src/{main,renderer}/**/*.nightly.browser.test.{ts,tsx}"],
    stress: ["src/{main,renderer}/**/*.stress.browser.test.{ts,tsx}"],
    native: [],
  },
};

export const STANDARD_TEST_SUITES = APP_TEST_SUITES.filter((suite) => suite !== "browser");
export const NIGHTLY_TEST_SUITES = APP_TEST_SUITES.filter(
  (suite) => suites[suite].nightly.length > 0,
);
export const STRESS_TEST_SUITES = APP_TEST_SUITES.filter(
  (suite) => suites[suite].stress.length > 0,
);
export const LIVE_TEST_SUITES = APP_TEST_SUITES.filter(
  (suite) => (suites[suite].live?.length ?? 0) > 0,
);
export const suiteConfig = (suite: SuiteId): string => suites[suite].config;
export const runtimeForSuite = (suite: SuiteId): TestRuntime => suites[suite].runtime;

export function parseTestSuite(value: string): SuiteId {
  if ((APP_TEST_SUITES as readonly string[]).includes(value)) return value as SuiteId;
  throw new Error("Unknown application test suite: " + JSON.stringify(value) + ".");
}

export function filesForSuite(suite: SuiteId, scope: VitestTestScope = "default") {
  const definition = suites[suite];
  const includesDefault = scope === "default" || scope === "related";
  const include = includesDefault ? definition.include : (definition[scope] ?? []);
  return {
    include: [...include, ...(scope === "related" ? definition.nightly : [])],
    exclude: [
      ...definition.exclude,
      ...(scope === "default" ? ["**/*.nightly.*"] : []),
      ...(includesDefault ? ["**/*.stress.*", "**/*.live.*"] : []),
    ],
    isStress: scope === "stress",
  };
}

export function ownersOfTest(file: string): readonly { suite: SuiteId; tier: VitestTestTier }[] {
  const normalized = file.replaceAll("\\", "/").replace(/^\.\//u, "");
  const tier =
    VITEST_TEST_TIERS.findLast((tier) => tier !== "default" && normalized.includes(`.${tier}.`)) ??
    "default";
  return APP_TEST_SUITES.flatMap((suite) => {
    const { include, exclude } = filesForSuite(suite, tier);
    const matches = (glob: string) => path.posix.matchesGlob(normalized, glob);
    return include.some(matches) && !exclude.some(matches) ? [{ suite, tier }] : [];
  });
}

export function ownerOfTest(file: string) {
  const owners = ownersOfTest(file);
  if (owners.length > 1) throw new Error("Test has multiple owners: " + file);
  return owners[0];
}

/** Omitted files means the full suite. An empty selection needs no build. */
export function nativeRequirements(
  suite: SuiteId,
  files?: readonly string[],
  platform: NodeJS.Platform = process.platform,
): readonly NativeArtifactId[] {
  const maintenance =
    platform === "win32" &&
    ((suite === "unit" &&
      (!files || files.includes("scripts/windows-installation-processes.test.ts"))) ||
      (suite === "core-client" &&
        (!files || files.includes("src/main/core-client/core-client.node.test.ts"))))
      ? ["windows-maintenance" as const]
      : [];
  if (suite === "unit") {
    if (platform !== "darwin") return maintenance;
    if (!files) return suites.unit.native;
    return [
      ...(files.includes(NATIVE_PIP_PROBE_TEST) ? ["agent-runtime" as const] : []),
      ...(files.includes(MAC_DICTATION_HELPER_TEST) ? ["dictation-helper" as const] : []),
    ];
  }
  if (suite === "integration") {
    if (files?.length === 0) return [];
    const bridges = platform === "darwin" && (!files || files.includes(MAC_CLIPBOARD_TEST));
    return [...suites.integration.native, ...(bridges ? ["native-bridges" as const] : [])];
  }
  if (!files) return [...suites[suite].native, ...maintenance];
  if (files.length === 0) return [];
  if (suite !== "core-client") return suites[suite].native;
  return [
    ...maintenance,
    ...(files.some((file) => file !== YJS_YRS_TEST) ? ["core-server" as const] : []),
    ...(files.includes(YJS_YRS_TEST) ? ["yjs-yrs-bridge" as const] : []),
    ...(files.some(
      (file) =>
        file === NODEX_CLI_BOOTSTRAP_TEST ||
        file === SCOPED_AGENT_CORE_TEST ||
        file === HOST_SERVE_PLATFORM_TEST ||
        file === AGENT_EVAL_DESKTOP_ENVIRONMENT_TEST ||
        file === PROFILE_CLONE_TEST ||
        file === AUTOMATIONS_CLI_TEST,
    )
      ? ["cli" as const]
      : []),
  ];
}

export const maintainedThirdPartyTests: readonly string[] = blocknoteTests;

/** The real-history pressure gate uses the same locked macOS package as Nodex. */
export function requiresAgentRuntime(
  suite: SuiteId,
  tier: VitestTestScope,
  files?: readonly string[],
): boolean {
  return suite === "main" && tier === "stress" && (!files || files.includes(CODEX_SCALE_TEST));
}
