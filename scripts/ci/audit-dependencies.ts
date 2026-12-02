import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { loadAll } from "js-yaml";
import { z } from "zod";

import { runToolingProbe } from "../tooling/probe";
import { vitePlusCommand } from "../vite-plus-command";

export const AUDIT_BASE_OPTIONS = {
  base: { type: "string" },
  "base-lockfile": { type: "string" },
} as const;

const lockfileName = "pnpm-lock.yaml";
const lockfileDocument = z.object({
  lockfileVersion: z.literal(["9.0", 9]),
  packages: z.record(z.string(), z.unknown()).default({}),
});
const semver = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/u;

/** pnpm audits registry versions under the resolved package name. */
export function auditPackageVersion(key: string): string | undefined {
  const separator = key.indexOf("@", 1);
  if (separator < 0) return undefined;
  const name = key.slice(0, separator);
  if (name.includes(":")) return undefined;
  const suffix = key.slice(separator + 1);
  // Aliases normally resolve to the target key in packages and appear only in importers.
  if (suffix.startsWith("npm:")) return auditPackageVersion(suffix.slice(4));
  const [version] = suffix.split("(", 1);
  if (!version || !semver.test(version)) return undefined;
  return `${name}@${version}`;
}

export function lockfilePackageVersions(source: string): ReadonlySet<string> {
  const documents = loadAll(source);
  if (!documents.length) throw new Error("Expected a pnpm lockfile document.");
  const versions = new Set<string>();
  // pnpm can store the package manager and workspace graphs in separate documents.
  for (const document of documents) {
    const { packages } = lockfileDocument.parse(document);
    for (const key of Object.keys(packages)) {
      const version = auditPackageVersion(key);
      if (version) versions.add(version);
    }
  }
  return versions;
}

export function introducedPackageVersions(
  base: ReadonlySet<string>,
  head: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set([...head].filter((version) => !base.has(version)));
}

const auditReport = z.object({
  advisories: z.record(
    z.string(),
    z.object({
      id: z.number(),
      github_advisory_id: z.string(),
      module_name: z.string().min(1),
      title: z.string(),
      severity: z.enum(["low", "moderate", "high", "critical"]),
      findings: z.array(z.object({ version: z.string().min(1) })).min(1),
    }),
  ),
  metadata: z.object({ vulnerabilities: z.record(z.string(), z.number()) }),
  error: z.never().optional(),
});

interface Advisory {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly severity: string;
  readonly versions: readonly string[];
}

export function parseAuditResult(status: number, stdout: string): readonly Advisory[] {
  const { advisories } = auditReport.parse(JSON.parse(stdout));
  const findings = Object.values(advisories);
  if (status !== (findings.length ? 1 : 0)) {
    throw new Error("pnpm's exit status does not match its audit report.");
  }
  return findings.map((advisory) => ({
    id: advisory.github_advisory_id || String(advisory.id),
    name: advisory.module_name,
    title: advisory.title,
    severity: advisory.severity,
    versions: [...new Set(advisory.findings.map(({ version }) => version))],
  }));
}

export function partitionAdvisories(
  advisories: readonly Advisory[],
  introducedVersions: ReadonlySet<string>,
): { introduced: readonly Advisory[]; existing: readonly Advisory[] } {
  const introduced: Advisory[] = [];
  const existing: Advisory[] = [];
  for (const advisory of advisories) {
    const versions = advisory.versions.filter((v) =>
      introducedVersions.has(`${advisory.name}@${v}`),
    );
    const unchanged = advisory.versions.filter((v) => !versions.includes(v));
    if (versions.length) introduced.push({ ...advisory, versions });
    if (unchanged.length) existing.push({ ...advisory, versions: unchanged });
  }
  return { introduced, existing };
}

async function readBaseLockfile(base: string): Promise<string> {
  if (!/^[a-f0-9]{40}$/u.test(base)) throw new Error("--base requires a full commit SHA.");
  const result = await runToolingProbe("read comparison lockfile", {
    command: "git",
    args: ["show", `${base}:${lockfileName}`],
  });
  if (result.status !== 0) {
    throw new Error(`Could not read ${lockfileName} from ${base}. ${result.stderr.trim()}`);
  }
  return result.stdout;
}

const summarize = ({ id, name, title, severity, versions }: Advisory) =>
  `${severity} ${id} ${versions.map((version) => `${name}@${version}`).join(", ")} — ${title}`;

const workflowMessage = (value: string) =>
  value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

const write = (line: string) => process.stdout.write(line + "\n");
const pathsHint = () =>
  write("[dependency-security] Run `vp pm audit` to see each advisory's dependency paths.");

async function audit(): Promise<readonly Advisory[]> {
  // pnpm applies the workspace's audit.ignore policy before producing its report.
  const { status, stdout, stderr } = await runToolingProbe(
    "query pnpm dependency advisories",
    vitePlusCommand(["pm", "audit", "--level", "low", "--json"]),
  );
  try {
    return parseAuditResult(status, stdout);
  } catch (error) {
    // Registry errors need to stay distinguishable from a nonzero exit for real findings.
    const details = workflowMessage((stderr.trim() || String(error)).slice(0, 1000));
    throw new Error(`pnpm audit failed (exit ${status})${details ? `: ${details}` : "."}`, {
      cause: error,
    });
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: AUDIT_BASE_OPTIONS });
  const base = values.base;
  const baseLockfile = values["base-lockfile"];
  if (base !== undefined && baseLockfile !== undefined) {
    throw new Error("Use either --base or --base-lockfile.");
  }
  const previous =
    base !== undefined
      ? await readBaseLockfile(base)
      : baseLockfile === undefined
        ? undefined
        : readFileSync(baseLockfile, "utf8");
  if (previous === undefined) {
    const advisories = await audit();
    write(`[dependency-security] Complete audit found ${advisories.length} advisories.`);
    for (const advisory of advisories) write(workflowMessage(summarize(advisory)));
    if (advisories.length) {
      pathsHint();
      process.exitCode = 1;
    }
    return;
  }

  const head = readFileSync(lockfileName, "utf8");
  const headVersions = lockfilePackageVersions(head);
  const introducedVersions = introducedPackageVersions(
    previous === head ? headVersions : lockfilePackageVersions(previous),
    headVersions,
  );
  if (introducedVersions.size === 0) {
    write("[dependency-security] No package versions introduced. Skipped the registry audit.");
    return;
  }

  const { introduced, existing } = partitionAdvisories(await audit(), introducedVersions);
  write(
    `[dependency-security] Found ${introduced.length} introduced advisories and ${existing.length} affecting unchanged versions.`,
  );
  if (existing.length)
    write(
      "[dependency-security] Nightly CI and release certification enforce advisories on unchanged versions.",
    );
  if (process.env.GITHUB_ACTIONS === "true") {
    for (const advisory of existing) write(`::warning::${workflowMessage(summarize(advisory))}`);
  }
  for (const advisory of introduced) write(`Introduced: ${workflowMessage(summarize(advisory))}`);
  if (introduced.length) {
    pathsHint();
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
