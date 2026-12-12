import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { workflowScene } from "./claude-workflow-scenes.mjs";

const defaultModel = "claude-sonnet-5-5";
const taskType = "local_workflow";

function workflowScript(scene, phases) {
  const metadata = JSON.stringify(
    { name: scene.name, description: scene.description, phases },
    null,
    2,
  );
  const steps = scene.phases.map(({ title, members }) => {
    const calls = members.map(
      ({ label, prompt, model }) =>
        `  () => agent(${JSON.stringify(prompt)}, { label: ${JSON.stringify(`${title.toLowerCase()}:${label}`)}, model: ${JSON.stringify(model)} })`,
    );
    return `phase(${JSON.stringify(title)});\nconst ${title.toLowerCase()} = await parallel([\n${calls.join(",\n")}\n]);`;
  });
  const evidence = phases.map(({ title }) => `...${title.toLowerCase()}`).join(", ");
  return [
    `export const meta = ${metadata};`,
    "await (async () => {",
    [...steps, `return [${evidence}].join("\\n\\n");`]
      .join("\n\n")
      .split("\n")
      .map((line) => (line ? `  ${line}` : line))
      .join("\n"),
    "})();",
    "",
  ].join("\n");
}

function createMemberTranscript({ transcriptDir, agentId, member, sessionId, attempt, error }) {
  const file = path.join(transcriptDir, `agent-${agentId}.jsonl`);
  let parentUuid = null;
  const write = (role, content, stopReason) => {
    const uuid = randomUUID();
    fs.appendFileSync(
      file,
      `${JSON.stringify({
        type: role,
        uuid,
        parentUuid,
        sessionId,
        agentId,
        isSidechain: true,
        timestamp: new Date().toISOString(),
        message: {
          role,
          content,
          ...(role === "assistant"
            ? {
                id: `msg_${uuid}`,
                type: "message",
                model: member.model,
                stop_reason: stopReason,
                stop_sequence: null,
                usage: { input_tokens: 1084, output_tokens: 173 },
              }
            : {}),
        },
      })}\n`,
    );
    parentUuid = uuid;
  };
  const tools = [
    {
      name: "Read",
      input: { file_path: path.join(process.cwd(), member.file) },
      output: `1\t// Lumen release readiness: ${member.label}\n2\t${member.prompt}`,
    },
    {
      name: "Grep",
      input: { path: path.join(process.cwd(), member.file), pattern: "release|staging" },
      output: `1: // Lumen release readiness: ${member.label}`,
    },
    ...(member.check
      ? [
          {
            name: "Bash",
            input: { command: member.check.command, description: `Run the ${member.label} check` },
            output: error ?? member.check.output,
            failed: Boolean(error),
          },
        ]
      : []),
  ].map((tool, index) => ({ ...tool, id: `toolu_${agentId}_${index + 1}` }));
  write(
    "user",
    attempt === 1 ? member.prompt : `Retry after warming the staging cache. ${member.prompt}`,
  );
  write(
    "assistant",
    [
      {
        type: "thinking",
        thinking: `I’ll read ${member.file} first and look for staging-specific behavior before reporting the check.`,
        signature: "",
      },
      ...tools.map(({ id, name, input }) => ({ type: "tool_use", id, name, input })),
    ],
    "tool_use",
  );
  return {
    toolCount: tools.length,
    writeResults() {
      write(
        "user",
        tools.map(({ id, output, failed }) => ({
          type: "tool_result",
          tool_use_id: id,
          content: [{ type: "text", text: output }],
          is_error: failed ?? false,
        })),
      );
    },
    writeAnswer(answer) {
      write(
        "assistant",
        [
          {
            type: "text",
            text: `${answer}\n\nEvidence: \x60${member.file}\x60${member.check ? ` and \x60${member.check.command}\x60` : ""}.`,
          },
        ],
        "end_turn",
      );
    },
  };
}

export function createWorkflowRun({
  home,
  configDir,
  sessionId,
  clock,
  quick,
  emit,
  assistant,
  toolResult,
  record,
}) {
  const scene = workflowScene(quick);
  const phases = scene.phases.map(({ title, detail }) => ({ title, detail }));
  const script = workflowScript(scene, phases);
  const taskId = `wf_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const runId = taskId;
  const toolUseId = `toolu_${randomUUID().replaceAll("-", "")}`;
  const project = process.cwd().replace(/[^a-zA-Z0-9]/gu, "-");
  const sessionDir = path.join(configDir, "projects", project, sessionId);
  const workflowDir = path.join(sessionDir, "workflows");
  const transcriptDir = path.join(sessionDir, "subagents", "workflows", runId);
  const scriptPath = path.join(workflowDir, "scripts", `${scene.name}.js`);
  const outputPath = path.join(workflowDir, `${runId}.json`);
  const controller = new AbortController();
  const participants = new Map();
  const visitedPhases = [];
  const timeline = [];
  const startTime = Date.now();
  const timestamp = () => Date.now();
  let participantIndex = 0;
  let previewAt;
  let phaseStart = quick ? 150 : 1500;
  let totals = { total_tokens: 0, tool_uses: 0, duration_ms: 0 };
  let settled = false;

  const system = (subtype, fields) =>
    emit({
      type: "system",
      subtype,
      task_id: taskId,
      run_id: runId,
      tool_use_id: toolUseId,
      uuid: randomUUID(),
      session_id: sessionId,
      ...fields,
    });
  const workflowProgress = () => [...visitedPhases, ...participants.values()];
  const publish = (at) => {
    totals.duration_ms = at;
    system("task_progress", {
      description: visitedPhases.at(-1).title,
      usage: totals,
      workflow_progress: workflowProgress(),
    });
  };

  const at = (offset, apply) => timeline.push({ offset, apply });
  const gate = async (name) => {
    if (clock !== "manual") return;
    const file = path.join(home, "gates", `${scene.name}-${name}`);
    while (!fs.existsSync(file)) await delay(25, undefined, { signal: controller.signal });
  };

  const pauseAt = (offset, name) => {
    if (clock !== "manual") return;
    at(offset, async () => {
      publish(offset);
      record({ event: "workflow.checkpoint", taskId, name, workflowProgress: workflowProgress() });
      await gate(name);
    });
  };

  for (const [phaseOffset, phase] of scene.phases.entries()) {
    const phaseIndex = phaseOffset + 1;
    const phaseTitle = phase.title;
    at(phaseStart, () =>
      visitedPhases.push({ type: "workflow_phase", index: phaseIndex, title: phaseTitle }),
    );
    if (quick && phaseIndex === 1) pauseAt(phaseStart + 150, "active");

    const finishTimes = phase.members.map((member, memberOffset) => {
      const index = ++participantIndex;
      const label = `${phaseTitle.toLowerCase()}:${member.label}`;
      const queued = phaseStart;
      const start = queued + memberOffset * (quick ? 120 : 430) + (quick ? 100 : 650);
      // Preview holds after the first member of phase two starts, with its siblings still queued.
      if (phaseIndex === 2 && memberOffset === 0) previewAt = start;
      const scheduleAttempt = (attempt, queuedAt, startedAt, durationMs, error) => {
        const agentId = `a${index}-${attempt}`;
        const progress = {
          type: "workflow_agent",
          index,
          label,
          agentId,
          phaseIndex,
          phaseTitle,
          model: member.model,
          attempt,
          promptPreview: member.prompt,
        };
        let transcript;
        const finish = startedAt + durationMs;
        at(queuedAt, () =>
          participants.set(index, { ...progress, state: "queued", queuedAt: timestamp() }),
        );
        at(startedAt, () => {
          transcript = createMemberTranscript({
            transcriptDir,
            agentId,
            member,
            sessionId,
            attempt,
            error,
          });
          participants.set(index, {
            ...participants.get(index),
            state: "start",
            startedAt: timestamp(),
          });
        });
        at(startedAt + Math.floor(durationMs * 0.55), () => {
          transcript.writeResults();
          const tokens = 850 + index * 147;
          totals.total_tokens += tokens;
          totals.tool_uses += transcript.toolCount;
          participants.set(index, {
            ...participants.get(index),
            tokens,
            toolCalls: transcript.toolCount,
          });
        });
        at(finish, () => {
          const resultPreview = error ?? member.finding;
          const tokens = 435 + Math.round(durationMs / 6);
          transcript.writeAnswer(resultPreview);
          totals.total_tokens += tokens;
          const current = participants.get(index);
          participants.set(index, {
            ...current,
            state: error ? "error" : "done",
            tokens: current.tokens + tokens,
            durationMs,
            resultPreview,
          });
        });
        return finish;
      };
      const first = scheduleAttempt(
        1,
        queued,
        start,
        member.durationMs,
        member.retry?.error ?? member.error,
      );
      return member.retry
        ? scheduleAttempt(2, first + 1200, first + 2800, member.retry.durationMs)
        : first;
    });
    phaseStart = Math.max(...finishTimes) + (quick ? 350 : 3200);
    if (phaseTitle === "Verify") pauseAt(phaseStart - 1000, "verify");
  }

  function finish(status, at) {
    if (settled) return;
    settled = true;
    totals.duration_ms = at;
    const workflowStatus =
      status === "stopped" ? "Workflow stopped before all checks finished." : scene.result;
    fs.writeFileSync(
      outputPath,
      JSON.stringify(
        {
          runId,
          timestamp: new Date().toISOString(),
          taskId,
          script,
          scriptPath,
          // A script returns data; the summary is Claude Code's own closing line.
          result: status === "stopped" ? null : (scene.returned ?? workflowStatus),
          agentCount: participants.size,
          logs:
            status === "stopped"
              ? (scene.logs ?? []).slice(0, visitedPhases.length)
              : (scene.logs ?? visitedPhases.map(({ title }) => title)),
          durationMs: at,
          summary: workflowStatus,
          workflowName: scene.name,
          status,
          startTime,
          phases,
          defaultModel,
          workflowProgress: workflowProgress(),
          totalTokens: totals.total_tokens,
          totalToolCalls: totals.tool_uses,
        },
        null,
        2,
      ),
    );
    system("task_notification", {
      status,
      output_file: outputPath,
      summary: workflowStatus,
      usage: totals,
    });
    record({ event: "workflow.finished", taskId, status, outputPath });
  }

  async function play() {
    fs.mkdirSync(transcriptDir, { recursive: true });
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    fs.writeFileSync(scriptPath, script);
    assistant([{ type: "tool_use", id: toolUseId, name: "Workflow", input: { script } }]);
    system("task_started", {
      task_type: taskType,
      workflow_name: scene.name,
      description: scene.name,
      prompt: script,
      is_backgrounded: true,
    });
    toolResult(toolUseId, "Workflow launched in the background.", {
      taskType,
      runId,
      transcriptDir,
      scriptPath,
    });
    record({ event: "workflow.started", taskId, runId, transcriptDir, scriptPath });
    try {
      await gate("launch");
      for (const milestone of timeline.sort((left, right) => left.offset - right.offset)) {
        const wait =
          clock === "realtime" ? Math.max(0, startTime + milestone.offset - timestamp()) : 0;
        if (wait > 0) await delay(wait, undefined, { signal: controller.signal });
        if (controller.signal.aborted) return;
        await milestone.apply();
        if (controller.signal.aborted) return;
        if (clock === "realtime") publish(milestone.offset);
        if (clock === "preview" && milestone.offset === previewAt) {
          publish(milestone.offset);
          return;
        }
      }
      if (clock !== "realtime") publish(phaseStart);
      else
        await delay(Math.max(0, startTime + phaseStart - timestamp()), undefined, {
          signal: controller.signal,
        });
      finish("completed", phaseStart);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  }

  return {
    taskId,
    introduction: scene.introduction,
    play,
    stop() {
      controller.abort();
      finish("stopped", clock === "realtime" ? timestamp() - startTime : totals.duration_ms);
    },
  };
}
