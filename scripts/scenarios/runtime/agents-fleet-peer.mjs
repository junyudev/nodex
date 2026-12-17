import { randomUUID } from "node:crypto";
import { createWorkflowRun } from "./claude-workflow-peer.mjs";

// Native Claude Agent calls keep the large, already-completed batches lightweight.
function review({ sessionId, emit, assistant, toolResult }, description) {
  const id = `toolu_${randomUUID()}`;
  const task = {
    task_id: `a${randomUUID().replaceAll("-", "").slice(0, 16)}`,
    tool_use_id: id,
    session_id: sessionId,
  };
  const input = {
    description,
    prompt: `Check ${description} against the latest build.`,
    subagent_type: "general-purpose",
  };
  assistant([{ type: "tool_use", id, name: "Agent", input }]);
  emit({
    type: "system",
    subtype: "task_started",
    uuid: randomUUID(),
    ...task,
    task_type: "local_agent",
    spawn_depth: 1,
    ...input,
  });
  const summary = `${description} matched the expected behavior.`;
  emit({
    type: "system",
    subtype: "task_notification",
    uuid: randomUUID(),
    ...task,
    status: "completed",
    output_file: "",
    summary,
    usage: { total_tokens: 1470, tool_uses: 2, duration_ms: 3100 },
  });
  toolResult(id, summary);
}

export async function runFleetTurn(plan, prompt, peer) {
  const chat = plan.chats.find(({ title }) => prompt.includes(title));
  if (chat?.done) return peer.finish(chat.line);
  if (chat) await peer.say(chat.line);
  if (chat?.approval) return peer.approval();
  for (const title of chat?.review ?? []) review(peer, title);
  if (chat?.workflows) {
    for (const quick of [false, true]) {
      const run = createWorkflowRun({ ...peer, quick, clock: "preview" });
      peer.runs.set(run.taskId, run);
      await run.play();
    }
    peer.finish();
    return;
  }
  if (chat?.dispatch) {
    for (const title of ["Benchmark slow consumers", "Replay the backlog after failover"]) {
      await peer.call("create_session", {
        title,
        prompt: title,
        target: { type: "project", projectId: plan.relay, environment: { type: "local" } },
        idempotencyKey: `fleet:${title}`,
      });
    }
  }
  const nested = !chat && prompt.includes("Inspect resume cursors");
  const tasks = nested ? ["Compare cursor encoding", "Check offset persistence"] : chat?.delegate;
  if (tasks) {
    await peer.call("list_agent_models", {});
    for (const title of tasks) {
      const model = peer.native ? plan.models.claude : plan.models.codex;
      await peer.call("delegate_task", {
        task: title,
        title,
        mode: "async",
        mayDelegate: true,
        target: { providerInstanceId: model.instanceId, model: model.model },
        idempotencyKey: `fleet:${title}`,
      });
    }
  }
  // What the work says and does after its opening, as Aerial view's selection follows it.
  const work = Object.entries(plan.work).find(([title]) => !chat && prompt.includes(title));
  for (const beat of chat?.progress ?? work?.[1] ?? []) {
    if (beat.say) await peer.say(beat.say);
    if (beat.plan) peer.plan(beat.plan);
    if (beat.think) peer.think(beat.think);
    if (beat.run) peer.start(beat.run);
  }
  // Keep the native turn open. The peer still handles interrupts and task stops.
}
