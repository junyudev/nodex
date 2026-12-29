import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import manifest from "../../provider/model-manifest.json" with { type: "json" };

// Stands in for Claude Code: takes a message and answers it once the release file exists.
const { recommendedVersion } = manifest.compatibility.find(
  ({ driver }) => driver === "claudeAgent",
);
if (process.argv.includes("--version")) {
  process.stdout.write(`${recommendedVersion} (Claude Code)\n`);
  process.exit(0);
}
const argument = (name) => {
  const index = process.argv.findIndex((value) => value === name || value.startsWith(`${name}=`));
  return index < 0 ? undefined : (process.argv[index].split("=")[1] ?? process.argv[index + 1]);
};
const session_id = argument("--resume") ?? argument("--session-id") ?? randomUUID();
let model = argument("--model");
let held = false;
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ session_id, uuid: randomUUID(), ...message })}\n`);
const timer = setInterval(() => {
  if (!held || !existsSync(process.env.QUEUE_RELEASE)) return;
  held = false;
  send({
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      id: randomUUID(),
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text: "QUEUE_OK" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  send({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "QUEUE_OK",
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    stop_reason: "end_turn",
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
  });
}, 10);
const responses = {
  // The Agent SDK ends a session whose launch fields go unconfirmed.
  initialize: (request) => ({
    ...Object.fromEntries(
      Object.keys(request).map((field) => [
        `${field.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`)}_applied`,
        true,
      ]),
    ),
    claude_code_version: recommendedVersion,
    hook_on_failure_supported: true,
    commands: [],
    agents: [],
    models: [],
    account: null,
  }),
  get_settings: () => ({
    effective: {},
    sources: [],
    applied: { model, effort: null, ultracode: false },
  }),
};
const lines = createInterface({ input: process.stdin });
lines.on("close", () => clearInterval(timer));
lines.on("line", (line) => {
  const { type, request, request_id } = JSON.parse(line);
  if (type === "control_request") {
    if (request.subtype === "set_model") model = request.model;
    if (request.subtype === "apply_flag_settings") model = request.settings.model ?? model;
    const response = responses[request.subtype]?.(request) ?? {};
    send({
      type: "control_response",
      response: { subtype: "success", request_id, response },
    });
  } else if (type === "user") {
    appendFileSync(process.env.QUEUE_LOG, `${JSON.stringify({ prompt: true })}\n`);
    held = true;
  }
});
