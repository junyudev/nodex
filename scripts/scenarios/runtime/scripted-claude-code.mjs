// How the scripted peers act as the Claude Code release they report, where the Agent SDK and
// Nodex depend on that release's behavior.
import { readFileSync } from "node:fs";
import { SCRIPTED_CLAUDE_CODE_VERSION } from "./scripted-agent-versions.mjs";

const LAUNCH_FIELDS = [
  ["hooks", "hooks_applied"],
  ["mcpServers", "mcp_servers_applied"],
  ["plugins", "plugins_applied"],
  ["settings", "settings_applied"],
  ["disallowedTools", "disallowed_tools_applied"],
  ["additionalDirectories", "additional_directories_applied"],
  ["managedSettings", "managed_settings_applied"],
];

/**
 * What Claude Code confirms in its initialize reply. It reads launch fields such as MCP servers
 * from that request at startup, and the Agent SDK ends a session whose fields go unconfirmed.
 */
export const claudeInitializeAcknowledgements = (request) => ({
  claude_code_version: SCRIPTED_CLAUDE_CODE_VERSION,
  hook_on_failure_supported: true,
  ...Object.fromEntries(
    LAUNCH_FIELDS.filter(([field]) => request[field] !== undefined).map(([, confirmed]) => [
      confirmed,
      true,
    ]),
  ),
});

/**
 * Answers a one-shot `-p` request, such as a chat title, as Claude Code does with
 * `--output-format json`: one result whose structured output fills the requested schema's text
 * fields. Returns whether this process was such a request.
 */
export function answerClaudePrintRequest(argv = process.argv) {
  if (!argv.includes("-p")) return false;
  readFileSync(0, "utf8");
  const schemaIndex = argv.indexOf("--json-schema");
  const schema = schemaIndex === -1 ? null : JSON.parse(argv[schemaIndex + 1]);
  const structured =
    schema?.type === "object"
      ? Object.fromEntries(
          Object.entries(schema.properties ?? {})
            .filter(([, property]) => property.type === "string")
            .map(([key, property]) => [
              key,
              `Scripted Claude ${key}`.slice(0, property.maxLength ?? undefined),
            ]),
        )
      : undefined;
  process.stdout.write(
    `${JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: structured === undefined ? "Scripted Claude reply" : JSON.stringify(structured),
      ...(structured === undefined ? {} : { structured_output: structured }),
    })}\n`,
  );
  return true;
}
