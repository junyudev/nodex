import { describe, expect, test } from "vite-plus/test";

import {
  auditPackageVersion,
  introducedPackageVersions,
  lockfilePackageVersions,
  parseAuditResult,
  partitionAdvisories,
} from "./audit-dependencies";

describe("dependency audit scope", () => {
  test.each([
    ["@babel/core@7.29.13", "@babel/core@7.29.13"],
    ["plugin@1.2.3-rc.1+build", "plugin@1.2.3-rc.1+build"],
    ["alias@npm:@scope/target@4.1.0", "@scope/target@4.1.0"],
    ["file:../../local@1.2.3.tgz", undefined],
    ["link:../../local@1.2.3", undefined],
    ["local@file:../../local@1.2.3.tgz", undefined],
    ["local@link:../../local@1.2.3", undefined],
    ["node@runtime:24.22.1", undefined],
  ] as const)("reads the auditable version of %s", (key, expected) => {
    expect(auditPackageVersion(key)).toBe(expected);
  });

  test("compares package versions in both lockfile documents independently of resolution and peers", () => {
    const base = lockfilePackageVersions(`
lockfileVersion: '9.0'
packages:
  pnpm@12.14.0: {}
---
lockfileVersion: '9.0'
packages:
  '@babel/core@7.29.13': {}
  old@2.1.0: {}
snapshots:
  '@babel/core@7.29.13(peer@1.1.0)': {}
`);
    const head = lockfilePackageVersions(`
lockfileVersion: '9.0'
packages:
  pnpm@12.15.0: {}
---
lockfileVersion: '9.0'
packages:
  '@babel/core@7.29.13': { resolution: { integrity: sha512-example } }
  '@scope/target@4.1.0': {}
  'local@file:local.tgz': { version: 1.0.0 }
snapshots:
  '@babel/core@7.29.13(peer@1.2.0)': {}
`);
    expect(introducedPackageVersions(base, head)).toEqual(
      new Set(["pnpm@12.15.0", "@scope/target@4.1.0"]),
    );
    expect(introducedPackageVersions(head, head).size).toBe(0);
  });

  test("rejects malformed or unsupported lockfiles", () => {
    expect(() => lockfilePackageVersions("lockfileVersion: '9.0'\npackages: []")).toThrow();
    expect(() => lockfilePackageVersions("lockfileVersion: '6.0'")).toThrow();
    expect(() => lockfilePackageVersions("")).toThrow();
  });

  const advisory = (name: string, versions: string[]) => ({
    id: 1,
    github_advisory_id: "GHSA-example",
    title: "Advisory title",
    module_name: name,
    severity: "high",
    findings: versions.map((version) => ({ version })),
  });
  const report = (advisories: Record<string, unknown>) =>
    JSON.stringify({ advisories, metadata: { vulnerabilities: {} } });

  test("partitions a mixed advisory by exact package and finding version", () => {
    const findings = parseAuditResult(
      1,
      report({
        "1": advisory("@scope/target", ["4.0.0", "4.1.0", "4.1.0"]),
        "2": advisory("@other/target", ["4.1.0"]),
      }),
    );
    const result = partitionAdvisories(findings, new Set(["@scope/target@4.1.0"]));
    expect(result.introduced).toMatchObject([{ name: "@scope/target", versions: ["4.1.0"] }]);
    expect(result.existing).toMatchObject([
      { name: "@scope/target", versions: ["4.0.0"] },
      { name: "@other/target", versions: ["4.1.0"] },
    ]);
  });

  test("accepts clean pnpm output and fails closed on tool or registry errors", () => {
    expect(parseAuditResult(0, report({}))).toEqual([]);
    expect(() => parseAuditResult(1, report({}))).toThrow("exit status");
    expect(() => parseAuditResult(1, '{"error":{"code":"ERR_PNPM_AUDIT_BAD_RESPONSE"}}')).toThrow();
    expect(() => parseAuditResult(2, report({ "1": advisory("x", ["1.0.0"]) }))).toThrow(
      "exit status",
    );
    expect(() => parseAuditResult(1, report({ "1": advisory("x", []) }))).toThrow();
    expect(() => parseAuditResult(1, "registry returned an unexpected body")).toThrow();
  });
});
