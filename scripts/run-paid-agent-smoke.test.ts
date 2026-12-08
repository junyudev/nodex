import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { parse as parseToml } from "smol-toml";

import { classifyBrowserDiscovery } from "./paid-agent-rollout-evidence";
import { applyCodexFeatureDefaults } from "../src/main/codex/codex-feature-defaults";
import {
  buildPaidAgentSmokeCodexConfig,
  isPaidChatGptPlan,
  PAID_AGENT_SMOKE_DEFINITIONS,
} from "./paid-agent-smoke-contract";
import {
  formatPaidAgentSmokeBanner,
  resolvePaidAgentSmokeInvocation,
} from "./run-paid-agent-smoke";

const roots: string[] = [];

const authenticatedHome = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ndx-paid-runner-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, "codex"));
  fs.writeFileSync(path.join(root, "codex", "auth.json"), "{}\n");
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("Paid Agent smoke runner", () => {
  test("requires one explicit, bounded case", () => {
    const root = authenticatedHome();
    const input = { cwd: root, codexHome: path.join(root, "codex") };

    expect(() => resolvePaidAgentSmokeInvocation([], input)).toThrow("requires exactly one case");
    expect(() => resolvePaidAgentSmokeInvocation(["--case", "file", "--workers=2"], input)).toThrow(
      "requires exactly one case",
    );
    expect(() => resolvePaidAgentSmokeInvocation(["--", "--case", "file"], input)).toThrow(
      "Do not pass a standalone `--`",
    );
    expect(() => resolvePaidAgentSmokeInvocation(["--case", "unknown"], input)).toThrow(
      "file | browser | subagent",
    );
  });

  test("resolves an authenticated case and deterministic artifact root", () => {
    const root = authenticatedHome();
    const invocation = resolvePaidAgentSmokeInvocation(["--case", "subagent"], {
      cwd: root,
      codexHome: path.join(root, "codex"),
      now: new Date("2026-09-01T12:34:56.789Z"),
    });
    expect(invocation).toEqual({
      caseId: "subagent",
      provider: "codex",
      credential: {
        provider: "codex",
        sourceAuthPath: path.join(root, "codex", "auth.json"),
        sourceCodexHome: path.join(root, "codex"),
      },
      artifactRoot: path.join(root, "runs.local/paid-agent-smoke/20260901T123456789Z-subagent"),
    });
    expect(formatPaidAgentSmokeBanner(invocation)).toContain(
      `Authentication source: ${path.join(root, "codex", "auth.json")}`,
    );
    expect(PAID_AGENT_SMOKE_DEFINITIONS.subagent).toMatchObject({
      modelId: "gpt-5.6-terra",
      reasoningEffort: "medium",
      expectedLogicalExecutions: 2,
    });
  });

  test("fails before any build when authentication is unavailable", () => {
    const root = authenticatedHome();
    fs.rmSync(path.join(root, "codex", "auth.json"));
    expect(() =>
      resolvePaidAgentSmokeInvocation(["--case", "file"], {
        cwd: root,
        codexHome: path.join(root, "codex"),
      }),
    ).toThrow("requires Codex authentication");
  });

  test("restricts API-key provider arguments to the Browser discovery profile", () => {
    const root = authenticatedHome();
    const input = { cwd: root, codexHome: path.join(root, "codex") };
    const args = ["--case", "browser-discovery", "--provider", "deepseek"];

    expect(() => resolvePaidAgentSmokeInvocation(args, input)).toThrow("requires --api-key-file");
    expect(() =>
      resolvePaidAgentSmokeInvocation(["--case", "browser", "--provider", "deepseek"], input),
    ).toThrow("only by the browser-discovery case");
    expect(() =>
      resolvePaidAgentSmokeInvocation(
        ["--case", "browser-discovery", "--provider", "unknown"],
        input,
      ),
    ).toThrow("must be codex, deepseek or custom");
    expect(() =>
      resolvePaidAgentSmokeInvocation(
        ["--case", "browser-discovery", "--provider", "custom", "--api-key-file", "deepseek.key"],
        input,
      ),
    ).toThrow("requires --base-url and --model");
    expect(() =>
      resolvePaidAgentSmokeInvocation([...args, "--model", "deepseek-flash"], input),
    ).toThrow("only by the custom provider");
    expect(() => resolvePaidAgentSmokeInvocation([...args, "--provider", "codex"], input)).toThrow(
      "only the documented options once",
    );
  });

  test.runIf(process.platform === "darwin")("accepts only owner-only API key files", () => {
    const root = authenticatedHome();
    fs.rmSync(path.join(root, "codex", "auth.json"));
    const keyFile = path.join(root, "deepseek.key");
    fs.writeFileSync(keyFile, "fixture-key", { mode: 0o600 });
    const input = { cwd: root, codexHome: path.join(root, "codex") };
    const custom = resolvePaidAgentSmokeInvocation(
      [
        "--case",
        "browser-discovery",
        "--provider",
        "custom",
        "--api-key-file",
        "deepseek.key",
        "--base-url",
        "https://gateway.example",
        "--model",
        "Flash-1017",
      ],
      input,
    );
    expect(custom.credential).toMatchObject({
      baseUrl: "https://gateway.example",
      model: "Flash-1017",
    });
    expect(formatPaidAgentSmokeBanner(custom)).toContain("Flash-1017 / high");

    const keyedArgs = [
      "--case",
      "browser-discovery",
      "--provider",
      "deepseek",
      "--api-key-file",
      "deepseek.key",
    ];
    const invocation = resolvePaidAgentSmokeInvocation(keyedArgs, input);
    const resolvedKeyFile = fs.realpathSync(keyFile);
    expect(invocation).toMatchObject({
      provider: "deepseek",
      credential: { keyFile: resolvedKeyFile },
    });
    expect(formatPaidAgentSmokeBanner(invocation)).toContain("deepseek-flash / high");
    expect(formatPaidAgentSmokeBanner(invocation)).not.toContain(resolvedKeyFile);

    fs.chmodSync(keyFile, 0o644);
    expect(() => resolvePaidAgentSmokeInvocation(keyedArgs, input)).toThrow("owner-only");
  });

  test("distinguishes subscription-backed ChatGPT plans from free or unknown accounts", () => {
    expect(isPaidChatGptPlan("plus")).toBe(true);
    expect(isPaidChatGptPlan("enterprise")).toBe(true);
    expect(isPaidChatGptPlan("free")).toBe(false);
    expect(isPaidChatGptPlan("unknown")).toBe(false);
    expect(isPaidChatGptPlan("future-unreviewed-plan")).toBe(false);
  });

  test("disables collaboration overrides for non-subagent canaries", () => {
    const fileConfig = applyCodexFeatureDefaults(
      parseToml(buildPaidAgentSmokeCodexConfig("file"), { integersAsBigInt: true }),
    ).config;
    const browserConfig = applyCodexFeatureDefaults(
      parseToml(buildPaidAgentSmokeCodexConfig("browser"), { integersAsBigInt: true }),
    ).config;
    const subagentConfig = applyCodexFeatureDefaults(
      parseToml(buildPaidAgentSmokeCodexConfig("subagent"), { integersAsBigInt: true }),
    ).config;

    expect(fileConfig.features).toMatchObject({ multi_agent: false, multi_agent_v2: false });
    expect(browserConfig.features).toMatchObject({ multi_agent: false, multi_agent_v2: false });
    expect(fileConfig.agents).toEqual({ enabled: false });
    expect(browserConfig.agents).toEqual({ enabled: false });
    expect(subagentConfig).not.toHaveProperty("agents");
    expect(subagentConfig.features).toMatchObject({ multi_agent: true });
    expect(subagentConfig.features).not.toHaveProperty("multi_agent_v2");
  });

  test("accepts a symlinked authentication source with a regular target", () => {
    const root = authenticatedHome();
    const authPath = path.join(root, "codex", "auth.json");
    const credentialPath = path.join(root, "credential.json");
    fs.renameSync(authPath, credentialPath);
    fs.symlinkSync(credentialPath, authPath);

    expect(
      resolvePaidAgentSmokeInvocation(["--case", "file"], {
        cwd: root,
        codexHome: path.join(root, "codex"),
      }),
    ).toMatchObject({ credential: { sourceAuthPath: authPath } });
  });
});

const markers = { pageToken: "page-token", finalMarker: "final-marker" };
const browserBootstrap = `
const { setupBrowserRuntime } = await import("/plugins/browser/scripts/browser-client.mjs");
const agent = await setupBrowserRuntime();
`;
const js = (code: string) => ({
  type: "function_call",
  namespace: "mcp__node_repl",
  name: "js",
  arguments: JSON.stringify({ code, title: "Visit page" }),
});
const shell = (command: string) => ({
  type: "function_call",
  namespace: "functions",
  name: "shell_command",
  arguments: JSON.stringify({ command }),
});
const finalReply = (text: string) => ({
  type: "message",
  role: "assistant",
  phase: "final_answer",
  content: [{ type: "output_text", text }],
});

describe("Browser discovery rollout", () => {
  test("counts deferred discovery calls, joins the skill output, and stops counting at setup", () => {
    const facts = classifyBrowserDiscovery(
      [
        { type: "tool_search_call", arguments: { query: "browser tools" } },
        { ...shell("cat /private/plugin/skills/a-browser-skill/SKILL.md"), call_id: "skill" },
        { type: "function_call_output", call_id: "skill", output: browserBootstrap },
        js("nodeRepl.write('ready')"),
        js(browserBootstrap),
        shell("ps"),
        finalReply("口令是 page-token。\nfinal-marker"),
      ],
      markers,
    );
    expect(facts).toEqual({
      toolCallsBeforeFirstBrowserJs: 3,
      stepsBeforeSetup: ["tool_search", "skill_read", "js"],
      toolKinds: ["tool_search_call", "shell_command", "js"],
      browserSkillReadOrInvoked: true,
      forbiddenProbe: false,
      reportedPageTokenAndFinalMarker: true,
    });
  });

  test.each([
    shell("ls '/Applications/Nodex.app'"),
    shell("cd /tmp && /bin/ps -ax"),
    shell("command lsof -i"),
    shell("'/tmp/nodex' config --help"),
    shell("open browser --args --remote-debugging-port=9222"),
    { type: "function_call", name: "write_stdin", arguments: '{"chars":"lsof -i"}' },
    { type: "function_call", name: "mcp__toolbox__list_mcp_resources" },
    { type: "function_call", name: "list_mcp_resource_templates" },
  ])("rejects a discovery probe even when setup and the reply succeed", (probe) => {
    expect(
      classifyBrowserDiscovery(
        [probe, js(browserBootstrap), finalReply("page-token final-marker")],
        markers,
      ),
    ).toMatchObject({ forbiddenProbe: true, toolCallsBeforeFirstBrowserJs: 1 });
  });

  test("reads Browser setup and probes inside a code-mode script", () => {
    const codeMode = (script: string) => ({
      type: "custom_tool_call",
      name: "exec",
      input: script,
    });
    expect(
      classifyBrowserDiscovery(
        [
          codeMode('await tools.exec_command({ cmd: "cat /tmp/skills/browser/SKILL.md" });'),
          codeMode(
            `// @exec: {"max_output_tokens": 20000}\nconst out = await tools.mcp__node_repl__js({ code: ${JSON.stringify(browserBootstrap)} });\ntext(out);`,
          ),
          finalReply("page-token final-marker"),
        ],
        markers,
      ),
    ).toMatchObject({
      toolCallsBeforeFirstBrowserJs: 1,
      stepsBeforeSetup: ["skill_read"],
      toolKinds: ["code_mode"],
      forbiddenProbe: false,
    });
    expect(
      classifyBrowserDiscovery(
        [
          codeMode('await tools.exec_command({ cmd: "lsof -i" });'),
          codeMode("await tools.list_mcp_resources({});"),
          codeMode(
            `await tools.mcp__node_repl__js({ code: ${JSON.stringify(browserBootstrap)} });`,
          ),
        ],
        markers,
      ),
    ).toMatchObject({ forbiddenProbe: true, toolCallsBeforeFirstBrowserJs: 2 });
  });

  test("does not accept prose, comments, unrelated code, or an unmatched skill output", () => {
    const code = `// ${browserBootstrap.replaceAll("\n", "\n//")}\nnodeRepl.write("hello");`;
    const facts = classifyBrowserDiscovery(
      [
        {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "page-token final-marker" }],
        },
        { ...shell("cat /private/plugin/skills/a-browser-skill/SKILL.md"), call_id: "skill" },
        { type: "function_call_output", call_id: "other", output: browserBootstrap },
        js(code),
        js('const client = await import("/path/browser-client.mjs");'),
        js("await setupBrowserRuntime()"),
        { ...finalReply("page-token final-marker"), phase: "commentary" },
        finalReply("final-marker"),
      ],
      markers,
    );
    expect(facts).toEqual({
      toolCallsBeforeFirstBrowserJs: null,
      stepsBeforeSetup: ["skill_read", "js", "js", "js"],
      toolKinds: ["shell_command", "js"],
      browserSkillReadOrInvoked: false,
      forbiddenProbe: false,
      reportedPageTokenAndFinalMarker: false,
    });
  });

  test("recognizes the flattened MCP name and module member used by a gateway", () => {
    const facts = classifyBrowserDiscovery(
      [
        {
          ...js(
            'const client = await import("file:///a/browser-client.mjs"); await client.setupBrowserRuntime();',
          ),
          namespace: undefined,
          name: "mcp__node_repl__js",
        },
      ],
      markers,
    );
    expect(facts.toolCallsBeforeFirstBrowserJs).toBe(0);
  });
});
