// The provider versions scripted Agent peers report. Each peer stands in for a release this Nodex
// runs; where Nodex rates releases, the version comes from the same manifest it rates them with.
import manifest from "../../../packages/agent-runtime/src/provider/model-manifest.json" with { type: "json" };

const compareStableVersions = (left, right) => {
  const [a, b] = [left, right].map((version) => version.split(".").map(Number));
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
};

const claudePolicy = manifest.compatibility.find(({ driver }) => driver === "claudeAgent");
if (!claudePolicy?.recommendedVersion)
  throw new Error("The model manifest recommends no Claude Code release");

/**
 * The Claude Code release Nodex recommends, or a newer one a current model needs, so a raised
 * compatibility floor or a new model never leaves the scripted Claude peers behind.
 */
export const SCRIPTED_CLAUDE_CODE_VERSION = manifest.providers.claudeAgent.models
  .filter(({ status }) => status === "current")
  .flatMap((model) => model.adapter?.claudeCode?.minVersion ?? [])
  .reduce(
    (newest, version) => (compareStableVersions(version, newest) > 0 ? version : newest),
    claudePolicy.recommendedVersion,
  );

/**
 * The Codex app-server protocol the scripted Codex peers speak. A Codex runtime fixture tells its
 * peer the version it was prepared with through `NODEX_FAKE_CODEX_APP_SERVER_VERSION`.
 */
export const SCRIPTED_CODEX_VERSION = "0.145.0-alpha.15";

/** The OpenCode server release the scripted OpenCode peer reports. */
export const SCRIPTED_OPENCODE_VERSION = "1.15.13";
