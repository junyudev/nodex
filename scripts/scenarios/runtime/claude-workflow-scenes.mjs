const sonnet = "claude-sonnet-5-5";
const haiku = "claude-haiku-5-5";

const member = (label, prompt, file, finding, seconds, options = {}) => ({
  label,
  prompt,
  file,
  finding,
  durationMs: seconds * 1000,
  model: options.model ?? sonnet,
  ...(options.error ? { error: options.error } : {}),
  ...(options.retry ? { retry: options.retry } : {}),
  ...(options.check ? { check: options.check } : {}),
});

const release = {
  name: "release-readiness-audit",
  description: "Audit Lumen’s release surface, verify the critical paths, and prepare the handoff.",
  introduction: "I’ll audit the release in four phases and keep the evidence with each check.",
  result:
    "### Ready for staging\n\n- Sign-in, checkout, and rollback checks passed.\n- The release checklist now includes the cache warm-up and rollback owners.\n- The media smoke check is still blocked by a missing FFmpeg binary.",
  returned: {
    verdict: "staging",
    passed: ["auth-flow", "checkout", "recovery", "a11y", "migrations", "cache-headers"],
    blockers: [{ check: "media-smoke", reason: "ffmpeg not found on PATH", owner: "platform" }],
    checklist: "docs/release-checklist.md",
  },
  logs: [
    "survey: 3 areas mapped",
    "verify: 7 checks started",
    "verify: cache-headers retried after a cold cache",
    "fix: checklist and rollback owners updated",
  ],
  phases: [
    {
      title: "Survey",
      detail: "Map changed routes, release settings, and the rollback plan.",
      members: [
        member(
          "routes",
          "Inventory the public routes touched by the release.",
          "app/routes.ts",
          "Found three changed public routes: sign-in, checkout, and the order receipt.",
          8,
        ),
        member(
          "settings",
          "Compare staging and production release flags.",
          "config/release.ts",
          "Staging mirrors production. Passkeys are still behind a rollout flag.",
          10,
          { model: haiku },
        ),
        member(
          "rollback",
          "Locate the rollback procedure and confirm ownership.",
          "docs/runbooks/rollback.md",
          "The release captain owns rollback and the last stable image is pinned.",
          12,
        ),
      ],
    },
    {
      title: "Verify",
      detail: "Exercise sign-in, checkout, recovery, and the staging smoke checks.",
      members: [
        member(
          "auth-flow",
          "Verify sign-in and the password fallback with staging fixtures.",
          "tests/auth-flow.spec.ts",
          "Passkey and password sign-in both returned to the requested page.",
          18,
          {
            check: {
              command: "pnpm test auth-flow",
              output: "8 passed (6.4s)\nFallback redirect and passkey recovery passed.",
            },
          },
        ),
        member(
          "checkout",
          "Run the checkout smoke test against the fixture catalog.",
          "tests/checkout.spec.ts",
          "Guest and returning-customer checkout passed with the fixture catalog.",
          20,
          { check: { command: "pnpm test checkout", output: "12 passed (8.9s)" } },
        ),
        member(
          "recovery",
          "Check expired links and session recovery.",
          "app/auth/recovery.ts",
          "Expired links redirect to recovery, and a fresh link restores the session.",
          16,
        ),
        member(
          "a11y",
          "Check keyboard focus through sign-in and purchase.",
          "tests/keyboard.spec.ts",
          "Focus moves to the error summary and returns to the control after dismissal.",
          17,
          { model: haiku },
        ),
        member(
          "migrations",
          "Verify bounce-back from the release migration.",
          "db/migrations/20261129_orders.sql",
          "The migration and its rollback both passed on the staging schema.",
          22,
        ),
        member(
          "media-smoke",
          "Verify that a sample receipt video can be transcoded.",
          "scripts/smoke-media.sh",
          "",
          13,
          {
            model: haiku,
            error: "ffmpeg not found on PATH",
            check: { command: "pnpm smoke:media", output: "ffmpeg not found on PATH" },
          },
        ),
        member(
          "cache-headers",
          "Verify cache headers for a cold and a warm staging response.",
          "tests/cache-headers.spec.ts",
          "The warm response used the expected cache policy after the retry.",
          13,
          {
            retry: {
              durationMs: 11_000,
              error: "Staging cache did not finish warming before the probe timed out.",
            },
            check: {
              command: "pnpm test cache-headers",
              output: "4 passed (2.3s)\nx-cache: HIT; cache-control: public, max-age=60",
            },
          },
        ),
      ],
    },
    {
      title: "Fix",
      detail: "Update the release checklist and confirm the rollback handoff.",
      members: [
        member(
          "checklist",
          "Add a cache warm-up checkpoint to the release checklist.",
          "docs/release-checklist.md",
          "Added a cache warm-up checkpoint before the production probe.",
          10,
        ),
        member(
          "handoff",
          "Clarify which owner runs the post-deploy checks.",
          "docs/runbooks/rollback.md",
          "Named the release captain and the on-call owner in the handoff.",
          12,
          { model: haiku },
        ),
      ],
    },
    {
      title: "Report",
      detail: "Summarize staging readiness and record the remaining blocker.",
      members: [
        member(
          "summary",
          "Write a staging verdict with checks, fixes, and blockers.",
          "docs/release-checklist.md",
          "Ready for staging. Install FFmpeg on the runner before signing off on media.",
          10,
        ),
      ],
    },
  ],
};

const docs = {
  name: "docs-refresh-audit",
  description: "Check Lumen’s onboarding docs and summarize the changes for the next release.",
  introduction: "I’ll check the onboarding links and refresh the release instructions.",
  result:
    "### Docs are ready\n\nRepaired two setup links, verified the examples, and refreshed the first-run notes.",
  returned: { repairedLinks: 2, examples: "verified", notes: "docs/first-run.md" },
  logs: ["review: 2 stale links found", "refresh: first-run notes rewritten"],
  phases: [
    {
      title: "Review",
      detail: "Check the setup links and examples against the current release.",
      members: [
        member(
          "links",
          "Find stale links in the onboarding guide.",
          "docs/onboarding.md",
          "Found two links that point to the retired settings page.",
          1.4,
          { model: haiku },
        ),
        member(
          "examples",
          "Verify the starter commands in the quickstart.",
          "docs/quickstart.md",
          "The quickstart examples match the current package scripts.",
          1.8,
        ),
      ],
    },
    {
      title: "Refresh",
      detail: "Repair the links and verify the reader’s first-run steps.",
      members: [
        member(
          "setup",
          "Replace the two retired settings links.",
          "docs/onboarding.md",
          "Pointed both setup links to the current settings page.",
          1.4,
          { model: haiku },
        ),
        member(
          "notes",
          "Update the release notes for first-time users.",
          "docs/release-notes.md",
          "The first-run notes now link directly to the quickstart.",
          1.9,
        ),
      ],
    },
  ],
};

export const workflowScene = (quick) => (quick ? docs : release);
