import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import { isRecord, readWorkflow, requireRecord, workflowsDirectory } from "./github-workflow-files";
import {
  verifyCommandSteps,
  verifyStaticAuditBase,
  verifyStaticCheckSteps,
  verifyVitePlusVersion,
} from "./verify-vite-plus-workflow-contracts";

test("rejects an older workspace CLI even when the CI launcher has been upgraded", () => {
  expect(() => verifyVitePlusVersion("1.5.1", "1.4.0", "1.5.1")).toThrow(
    /catalog 1\.5\.1, workspace 1\.4\.0, CI launcher 1\.5\.1/u,
  );
});

describe("Vite+ CI command ownership", () => {
  test("accepts direct vp commands after the shared setup action", () => {
    expect(
      verifyCommandSteps(
        "workflow.job",
        [
          { uses: "./.github/actions/setup-vite-plus" },
          { run: "vp install --frozen-lockfile" },
          { run: "vp run test" },
        ],
        true,
      ),
    ).toBe(2);
  });

  test("rejects package-manager indirection", () => {
    expect(() =>
      verifyCommandSteps(
        "workflow.job",
        [{ uses: "./.github/actions/setup-vite-plus" }, { run: "pnpm exec vp run test" }],
        true,
      ),
    ).toThrow(/invokes pnpm directly/u);
  });

  test("rejects vp commands before setup", () => {
    expect(() => verifyCommandSteps("workflow.job", [{ run: "vp run test" }], true)).toThrow(
      /invokes vp before/u,
    );
  });

  test("requires the reusable static matrix to own the integrated check", () => {
    expect(() =>
      verifyStaticCheckSteps("workflow.static-contracts", [
        {
          run: [
            "vp exec tsx scripts/ci/run-timed.ts -- vp run check",
            "vp exec tsx scripts/ci/verify-static.ts --group types",
          ].join("\n"),
        },
      ]),
    ).not.toThrow();

    expect(() =>
      verifyStaticCheckSteps("workflow.static-contracts", [
        { run: "vp exec tsx scripts/ci/verify-static.ts --group types" },
      ]),
    ).toThrow(/canonical vp run check task/u);

    expect(() =>
      verifyStaticCheckSteps("workflow.static-contracts", [
        { run: "vp exec tsx scripts/ci/verify-static.ts --group types" },
        { run: "vp run check" },
      ]),
    ).toThrow(/before grouped static contracts/u);
  });

  test("requires the static audit to receive the checkout's comparison lockfile", () => {
    const workflow = readWorkflow(path.join(workflowsDirectory, "_static-checks.yml"));
    const jobs = requireRecord(workflow.jobs, "jobs");
    const job = requireRecord(jobs.check, "static matrix check");
    expect(Array.isArray(job.steps)).toBe(true);
    const steps = (job.steps as unknown[]).filter(isRecord);
    expect(() => verifyStaticAuditBase(workflow, steps)).not.toThrow();
    const broken = steps.map((step) => {
      if (step.id !== "audit-base") return step;
      const options = requireRecord(step.with, "comparison checkout");
      return { ...step, with: { ...options, ref: "${{ github.sha }}" } };
    });
    expect(() => verifyStaticAuditBase(workflow, broken)).toThrow("base lockfile");
  });
});
