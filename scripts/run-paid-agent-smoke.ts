import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  PAID_AGENT_SMOKE_CASES,
  paidAgentSmokeProfile,
  requirePaidAgentSmokeCase,
  requirePaidAgentSmokeProvider,
  type PaidAgentSmokeCase,
  type PaidAgentSmokeProvider,
} from "./paid-agent-smoke-contract";
import { resolvePrimaryCheckoutRoot } from "./primary-checkout";

export interface PaidAgentSmokeInvocation {
  readonly caseId: PaidAgentSmokeCase;
  readonly artifactRoot: string;
  readonly provider: PaidAgentSmokeProvider;
  readonly credential:
    | {
        readonly provider: "codex";
        readonly sourceAuthPath: string;
        readonly sourceCodexHome: string;
      }
    | {
        readonly provider: "deepseek" | "custom";
        readonly keyFile: string;
        readonly baseUrl?: string;
        readonly model?: string;
      };
}

const usage = `vp run agent:smoke:paid --case ${PAID_AGENT_SMOKE_CASES.join("|")} [--provider codex|deepseek|custom] [--api-key-file path] [--base-url url --model id]`;

const parseSmokeArguments = (arguments_: readonly string[]) => {
  if (arguments_.includes("--")) {
    throw new Error(`Do not pass a standalone \`--\`. Use: ${usage}`);
  }
  const invalidArguments = () =>
    new Error(
      `Paid Agent smoke requires exactly one case and accepts only the documented options once. Use: ${usage}`,
    );
  const parsed = (() => {
    try {
      return parseArgs({
        args: [...arguments_],
        options: {
          case: { type: "string", multiple: true },
          provider: { type: "string", multiple: true },
          "api-key-file": { type: "string", multiple: true },
          "base-url": { type: "string", multiple: true },
          model: { type: "string", multiple: true },
        },
      });
    } catch {
      throw invalidArguments();
    }
  })();
  const {
    case: cases,
    provider: providers,
    "api-key-file": keyFiles,
    "base-url": baseUrls,
    model: models,
  } = parsed.values;
  if (
    cases?.length !== 1 ||
    [providers, keyFiles, baseUrls, models].some((values) => (values?.length ?? 0) > 1)
  ) {
    throw invalidArguments();
  }
  const caseId = requirePaidAgentSmokeCase(cases[0]);
  const provider = requirePaidAgentSmokeProvider(providers?.[0] ?? "codex");
  const [keyFile, baseUrl, model] = [keyFiles?.[0], baseUrls?.[0], models?.[0]];
  if (provider === "custom" && (!baseUrl?.trim() || !model?.trim())) {
    throw new Error("The custom provider requires --base-url and --model.");
  }
  if (provider !== "custom" && (baseUrl !== undefined || model !== undefined)) {
    throw new Error("--base-url and --model are supported only by the custom provider.");
  }
  paidAgentSmokeProfile(caseId, provider, model);
  if (provider !== "codex") {
    if (!keyFile?.trim()) {
      throw new Error(
        `The ${provider} provider requires --api-key-file with a private file containing the key.`,
      );
    }
    return { caseId, provider, keyFile, baseUrl, model } as const;
  }
  if (keyFile !== undefined) {
    throw new Error("--api-key-file is supported only by API-key providers.");
  }
  return { caseId, provider } as const;
};

const resolveKeyFile = (cwd: string, keyFile: string): string => {
  try {
    const resolved = realpathSync(path.resolve(cwd, keyFile));
    const stats = statSync(resolved);
    if (stats.isFile() && (stats.mode & 0o077) === 0 && stats.size > 0) return resolved;
  } catch {
    // Report fixed guidance without echoing an argument that might have been a key.
  }
  throw new Error("The API key file must be a nonempty, owner-only regular file (chmod 600).");
};

const artifactTimestamp = (now: Date): string =>
  now
    .toISOString()
    .replaceAll(/[-:]/gu, "")
    .replace(/\.(\d{3})Z$/u, "$1Z");

export const resolvePaidAgentSmokeInvocation = (
  arguments_: readonly string[],
  input: {
    readonly cwd?: string;
    readonly codexHome?: string;
    readonly homeDirectory?: string;
    readonly now?: Date;
  } = {},
): PaidAgentSmokeInvocation => {
  const parsed = parseSmokeArguments(arguments_);
  const { caseId, provider } = parsed;
  const cwd = path.resolve(input.cwd ?? process.cwd());
  const artifactRoot = path.join(
    resolvePrimaryCheckoutRoot(cwd),
    "runs.local",
    "paid-agent-smoke",
    `${artifactTimestamp(input.now ?? new Date())}-${caseId}${caseId === "browser-discovery" ? `-${provider}` : ""}`,
  );
  if (parsed.provider !== "codex") {
    return {
      caseId,
      provider,
      artifactRoot,
      credential: {
        provider: parsed.provider,
        keyFile: resolveKeyFile(cwd, parsed.keyFile),
        ...(parsed.baseUrl ? { baseUrl: parsed.baseUrl } : {}),
        ...(parsed.model ? { model: parsed.model } : {}),
      },
    };
  }
  const configuredCodexHome = input.codexHome ?? process.env.CODEX_HOME;
  const sourceCodexHome = path.resolve(
    configuredCodexHome?.trim() || path.join(input.homeDirectory ?? os.homedir(), ".codex"),
  );
  const authPath = path.join(sourceCodexHome, "auth.json");
  if (!existsSync(authPath)) {
    throw new Error(`Paid Agent smoke requires Codex authentication at ${authPath}.`);
  }
  const authStats = statSync(realpathSync(authPath));
  if (!authStats.isFile()) {
    throw new Error(`Paid Agent smoke authentication must be a regular file: ${authPath}.`);
  }
  return {
    caseId,
    provider,
    artifactRoot,
    credential: { provider: "codex", sourceAuthPath: authPath, sourceCodexHome },
  };
};

export const formatPaidAgentSmokeBanner = (invocation: PaidAgentSmokeInvocation): string => {
  const definition = paidAgentSmokeProfile(
    invocation.caseId,
    invocation.provider,
    invocation.credential.provider === "custom" ? invocation.credential.model : undefined,
  );
  return [
    "Paid Agent smoke authorized by explicit command.",
    `Case: ${definition.id}`,
    `Provider: ${invocation.provider}`,
    `Execution profile: ${definition.modelId} / ${definition.reasoningEffort}`,
    `Expected logical Agent executions: ${definition.expectedLogicalExecutions}`,
    invocation.credential.provider === "codex"
      ? `Authentication source: ${invocation.credential.sourceAuthPath}`
      : "Authentication source: private API key file",
    `Artifacts: ${invocation.artifactRoot}`,
    "",
  ].join("\n");
};

const runCommand = (
  command: string,
  arguments_: readonly string[],
  environment: Readonly<Record<string, string>> = {},
): void => {
  const result = spawnSync(command, [...arguments_], {
    cwd: process.cwd(),
    env: { ...process.env, ...environment },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status === 0) return;
  process.exit(result.status ?? 1);
};

const runPaidAgentSmoke = (arguments_: readonly string[]): void => {
  if (process.env.CI) {
    throw new Error("Paid Agent smoke is local-only and must never run in CI.");
  }
  if (process.platform !== "darwin") {
    throw new Error("Paid Agent smoke currently requires the staged macOS Agent runtime.");
  }

  // The explicit `paid` command is the quota authorization. Argument and auth
  // validation happen before runtime staging or application builds.
  const invocation = resolvePaidAgentSmokeInvocation(arguments_);
  const definition = paidAgentSmokeProfile(
    invocation.caseId,
    invocation.provider,
    invocation.credential.provider === "custom" ? invocation.credential.model : undefined,
  );
  mkdirSync(invocation.artifactRoot, { recursive: true });
  process.stdout.write(formatPaidAgentSmokeBanner(invocation));

  runCommand("vp", ["run", "stage:codex-runtime:mac:cached"]);
  runCommand("vp", ["run", "core:binaries:build:dev"]);
  runCommand("vp", ["run", "build"]);
  runCommand(
    "vp",
    [
      "exec",
      "playwright",
      "test",
      "--config",
      "config/playwright.paid-agent-smoke.config.ts",
      "--grep",
      definition.grep,
      "--output",
      invocation.artifactRoot,
    ],
    {
      NODEX_PAID_AGENT_SMOKE_CASE: invocation.caseId,
      NODEX_PAID_AGENT_SMOKE_PROVIDER: invocation.provider,
      NODEX_PAID_AGENT_SMOKE_SOURCE_CODEX_HOME:
        invocation.credential.provider === "codex" ? invocation.credential.sourceCodexHome : "",
      NODEX_PAID_AGENT_SMOKE_KEY_FILE:
        invocation.credential.provider === "codex" ? "" : invocation.credential.keyFile,
      NODEX_PAID_AGENT_SMOKE_BASE_URL:
        invocation.credential.provider === "custom" ? (invocation.credential.baseUrl ?? "") : "",
      NODEX_PAID_AGENT_SMOKE_MODEL:
        invocation.credential.provider === "custom" ? (invocation.credential.model ?? "") : "",
    },
  );
};

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(path.resolve(entryPath)).href) {
  runPaidAgentSmoke(process.argv.slice(2));
}
