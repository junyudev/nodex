import { expect, test } from "vitest";

import { decideRunnerShortageRetry, type WorkflowJob } from "./retry-runner-shortage.ts";

const shortage: WorkflowJob = {
  id: 148414835540,
  name: "nightly macOS runtime contracts",
  conclusion: "cancelled",
  runner_id: 0,
  runner_name: "",
  started_at: "2026-12-09T15:22:01Z",
  completed_at: "2026-12-09T15:37:02Z",
  steps: [],
};
const hostedShortages = new Set([shortage.id]);

const gate: WorkflowJob = {
  id: 148454345744,
  name: "nightly complete",
  conclusion: "failure",
  runner_id: 1000044203,
  runner_name: "GitHub Actions 1000044203",
  started_at: "2026-12-09T15:37:02Z",
  completed_at: "2026-12-09T15:37:15Z",
  steps: [
    { name: "Set up job", conclusion: "success" },
    { name: "Run actions/checkout", conclusion: "success" },
    { name: "Require every nightly gate", conclusion: "failure" },
    { name: "Post Run actions/checkout", conclusion: "success" },
    { name: "Complete job", conclusion: "success" },
  ],
};

const testFailure: WorkflowJob = {
  id: 148415025670,
  name: "nightly application and browser tests / app browser",
  conclusion: "failure",
  runner_id: 1000044200,
  runner_name: "GitHub Actions 1000044200",
  started_at: "2026-12-09T15:22:16Z",
  completed_at: "2026-12-09T15:41:00Z",
  steps: [{ name: "Run application suite", conclusion: "failure" }],
};

test.each(["failure", "cancelled", "timed_out"])(
  "retries an unacquired %s job and its downstream aggregate failure",
  (conclusion) => {
    const unacquired = { ...shortage, conclusion };
    const skipped: WorkflowJob = {
      ...shortage,
      id: 148454345745,
      name: "dependent job",
      conclusion: "skipped",
      runner_id: null,
      runner_name: null,
    };
    expect(
      decideRunnerShortageRetry(2, [unacquired, skipped, gate], hostedShortages),
    ).toMatchObject({
      retry: true,
      unacquired: [unacquired],
    });
  },
);

test.each([testFailure.started_at, "2026-12-09T15:38:00Z"])(
  "preserves a genuine test failure started at %s",
  (started_at) => {
    expect(
      decideRunnerShortageRetry(
        1,
        [shortage, gate, { ...testFailure, started_at }],
        hostedShortages,
      ).retry,
    ).toBe(false);
  },
);

test("keeps a gate failure that precedes the shortage", () => {
  const earlyGate = { ...gate, started_at: "2026-12-09T15:37:01Z" };
  expect(decideRunnerShortageRetry(1, [shortage, earlyGate], hostedShortages).retry).toBe(false);
});

test("keeps a gate failure with a failed diagnostic step", () => {
  const failedUpload = {
    ...gate,
    steps: [...gate.steps, { name: "Upload CI verdict", conclusion: "failure" }],
  };
  expect(decideRunnerShortageRetry(1, [shortage, failedUpload], hostedShortages).retry).toBe(false);
});

test("keeps a failure with no unacquired job", () => {
  expect(decideRunnerShortageRetry(1, [testFailure, gate], new Set()).retry).toBe(false);
});

test("requires hosted capacity evidence for a job that never ran", () => {
  expect(decideRunnerShortageRetry(1, [shortage, gate], new Set()).retry).toBe(false);
});

test("keeps the failure when the third attempt has already completed", () => {
  expect(decideRunnerShortageRetry(3, [shortage, gate], hostedShortages)).toMatchObject({
    retry: false,
    reason: "attempt limit reached",
    unacquired: [shortage],
  });
});

test("leaves a superseded Nightly Release to the later run", () => {
  expect(decideRunnerShortageRetry(1, [shortage, gate], hostedShortages, true)).toMatchObject({
    retry: false,
    reason: "a later Nightly Release resolves a newer candidate",
  });
});
