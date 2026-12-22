import { vitePlusCommand } from "../vite-plus-command";
import { ciBound, runToolingProbe } from "../tooling/probe";
import path from "node:path";
import { parseArgs } from "node:util";

import { AUDIT_BASE_OPTIONS } from "./audit-dependencies";
import { STATIC_GROUPS, type StaticGroup } from "./ci-gate-plan";

export interface StaticCheck {
  readonly command: readonly string[];
  readonly group: StaticGroup;
  readonly id: string;
  readonly name: string;
}

export const STATIC_CHECKS: readonly StaticCheck[] = [
  {
    command: ["run", "check"],
    group: "types",
    id: "integrated-check",
    name: "integrated TypeScript, Effect, lint, and format diagnostics",
  },
  {
    command: ["run", "agent-drivers:verify"],
    group: "source-ownership",
    id: "agent-driver-boundaries",
    name: "Agent driver boundaries",
  },
  {
    command: ["run", "verify:source-type-ownership"],
    group: "source-ownership",
    id: "source-type-ownership",
    name: "TypeScript compiler project ownership",
  },
  {
    command: ["run", "verify:module-reachability"],
    group: "source-ownership",
    id: "module-reachability",
    name: "every application module reachable from an entry point",
  },
  {
    command: ["run", "react-compiler:check"],
    group: "ui-contracts",
    id: "react-compiler-coverage",
    name: "renderer React Compiler coverage",
  },
  {
    command: ["run", "semantic-theme:verify"],
    group: "ui-contracts",
    id: "semantic-theme",
    name: "semantic theme",
  },
  {
    command: ["run", "verify:token-color-utilities"],
    group: "ui-contracts",
    id: "token-color-utilities",
    name: "renderer token color utilities",
  },
  {
    command: ["run", "i18n:check"],
    group: "ui-contracts",
    id: "display-language-catalogs",
    name: "display-language message catalogs",
  },
  {
    command: ["run", "verify:icons"],
    group: "ui-contracts",
    id: "icon-boundaries",
    name: "icon boundaries",
  },
  {
    command: ["run", "verify:renderer-ui-boundaries"],
    group: "ui-contracts",
    id: "renderer-ui-boundaries",
    name: "renderer UI dependency boundaries",
  },
  {
    command: ["run", "startup-bundles:verify"],
    group: "startup-bundles",
    id: "startup-bundles",
    name: "production startup bundle budgets",
  },
  {
    command: ["run", "ci:workflow-contracts"],
    group: "ci-contracts",
    id: "workflow-contracts",
    name: "workflow contracts",
  },
  {
    command: ["run", "ci:vite-plus-workflow-contracts"],
    group: "ci-contracts",
    id: "vite-plus-workflow-contracts",
    name: "Vite+ workflow control plane",
  },
  {
    command: ["run", "ci:stress-workflow-contracts"],
    group: "ci-contracts",
    id: "stress-ownership",
    name: "stress workflow ownership",
  },
  {
    command: ["run", "ci:verify-ignored-rust-tests"],
    group: "ci-contracts",
    id: "ignored-rust-tests",
    name: "ignored Rust test tiers",
  },
  {
    command: ["run", "verify:test-inventory"],
    group: "ci-contracts",
    id: "test-inventory",
    name: "test runtime ownership and collection",
  },
  {
    command: ["run", "search-kernel:wasm:check"],
    group: "repository-contracts",
    id: "search-kernel-wasm",
    name: "search kernel WASM freshness",
  },
  {
    command: ["run", "verify:renderer-command-boundaries"],
    group: "repository-contracts",
    id: "renderer-command-boundaries",
    name: "renderer command boundaries",
  },
  {
    command: ["run", "verify:effect-boundaries"],
    group: "repository-contracts",
    id: "effect-boundaries",
    name: "Effect runtime boundaries",
  },
  {
    command: ["run", "verify:host-boundaries"],
    group: "repository-contracts",
    id: "host-boundaries",
    name: "Electron-independent host kernel",
  },
  {
    command: ["run", "core:module-boundaries"],
    group: "repository-contracts",
    id: "module-boundaries",
    name: "module boundaries",
  },
  {
    command: ["run", "verify:product-identity"],
    group: "repository-contracts",
    id: "product-identity",
    name: "product identity",
  },
  {
    command: ["run", "release:check"],
    group: "repository-contracts",
    id: "next-release-version",
    name: "next release version and changelog",
  },
  {
    command: ["run", "version-surfaces:audit"],
    group: "repository-contracts",
    id: "version-surfaces",
    name: "version surfaces",
  },
  {
    command: ["run", "tooling:verify"],
    group: "tooling-contracts",
    id: "tooling-contracts",
    name: "tooling contracts",
  },
  {
    command: ["exec", "pnpm", "peers", "check"],
    group: "dependency-security",
    id: "dependency-peers",
    name: "workspace peer dependencies",
  },
  {
    command: ["exec", "tsx", "scripts/ci/audit-dependencies.ts"],
    group: "dependency-security",
    id: "dependency-security",
    name: "JavaScript dependency advisories",
  },
  {
    command: ["run", "build-resources:verify"],
    group: "generated",
    id: "generated-resources",
    name: "generated build resources and notices/legal",
  },
  {
    command: ["run", "--filter", "@nodex/landing", "typecheck:worker"],
    group: "landing",
    id: "landing-worker-typecheck",
    name: "landing Worker typecheck",
  },
  {
    command: ["run", "build:landing"],
    group: "landing",
    id: "landing-build",
    name: "landing build",
  },
];

export const PROTOCOL_CHECK = {
  command: ["run", "core:protocol:verify"],
  id: "protocol-contracts",
  name: "protocol contracts",
} as const;

interface StaticCliArguments {
  readonly groups: readonly StaticGroup[] | null;
  readonly auditBaseArgs: readonly string[];
}

type StaticExecutor = (
  executable: string,
  arguments_: readonly string[],
  name: string,
) => Promise<void>;

export const selectStaticChecks = (
  checks: readonly StaticCheck[],
  groups: readonly StaticGroup[],
): readonly StaticCheck[] => {
  if (groups.length === 0) throw new Error("At least one static group is required.");
  const selected = new Set(groups);
  return checks.filter((check) => selected.has(check.group));
};

export const parseStaticArguments = (args: readonly string[]): StaticCliArguments => {
  const { values } = parseArgs({
    args: [...args],
    options: { ...AUDIT_BASE_OPTIONS, group: { type: "string", multiple: true } },
  });
  const groups = (values.group ?? []).map((value) => {
    if (!(STATIC_GROUPS as readonly string[]).includes(value)) {
      throw new Error(`Unknown static group: ${JSON.stringify(value)}.`);
    }
    return value as StaticGroup;
  });
  if (new Set(groups).size !== groups.length)
    throw new Error("Static groups must not be repeated.");
  const auditBaseArgs = Object.keys(AUDIT_BASE_OPTIONS).flatMap((key) => {
    const value = values[key as keyof typeof AUDIT_BASE_OPTIONS];
    return value === undefined ? [] : [`--${key}`, value];
  });
  return { groups: groups.length ? groups : null, auditBaseArgs };
};

export const runStaticChecks = async (
  checks: readonly Pick<StaticCheck, "command" | "name">[],
  execute: StaticExecutor = async (executable, arguments_, name) => {
    const invocation =
      executable === "vp" || executable === "vp.cmd"
        ? vitePlusCommand(arguments_)
        : { command: executable, args: [...arguments_] };
    const result = await runToolingProbe(`static: ${name}`, {
      ...invocation,
      cwd: process.cwd(),
      // Normal groups finish in 3–5 minutes; leave time for diagnostics before CI's 20-minute limit.
      timeoutMs: ciBound(10 * 60_000),
      streamOutput: true,
    });
    if (result.status !== 0)
      throw new Error(`Static check ${name} failed with exit code ${result.status}.`);
  },
): Promise<void> => {
  const vpExecutable = process.platform === "win32" ? "vp.cmd" : "vp";
  for (const check of checks) {
    process.stdout.write(`\n[static] ${check.name}\n`);
    await execute(vpExecutable, check.command, check.name);
  }
};

const main = async (): Promise<void> => {
  const { groups, auditBaseArgs } = parseStaticArguments(process.argv.slice(2));
  if (groups) {
    await runStaticChecks(
      selectStaticChecks(STATIC_CHECKS, groups).map((check) =>
        check.id === "dependency-security"
          ? { ...check, command: [...check.command, ...auditBaseArgs] }
          : check,
      ),
    );
    return;
  }
  if (auditBaseArgs.length)
    throw new Error("Select --group dependency-security to compare a base.");
  const protocolIndex = STATIC_CHECKS.findIndex((check) => check.id === "module-boundaries");
  await runStaticChecks([
    ...STATIC_CHECKS.slice(0, protocolIndex),
    PROTOCOL_CHECK,
    ...STATIC_CHECKS.slice(protocolIndex),
  ]);
};

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
