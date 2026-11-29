import { parseScenarioFacts, type ScenarioDomainRecipe } from "../contracts";

export const CLAUDE_WORKFLOW_SCENARIO_ID = "agent/claude-workflow-run";

const chats = {
  releaseSession: "Release readiness",
  docsSession: "Docs refresh",
};

export const agentClaudeWorkflowRunScenario: ScenarioDomainRecipe = {
  id: CLAUDE_WORKFLOW_SCENARIO_ID,
  revision: 1,
  async materialize(port, workspace) {
    const project = await port.createProject({ name: "lumen-web", sources: [workspace] });
    if (!project.defaultDatabaseViewId) throw new Error("Lumen needs its default View");
    const entityIdsByKey: Record<string, string> = {};
    for (const [key, title] of Object.entries(chats)) {
      const chat = await port.createRelatedChat({
        projectId: project.id,
        relatedPageIds: [],
        noThreadFallbackTitle: title,
      });
      entityIdsByKey[key] = chat.sessionId;
    }
    return {
      version: 1,
      scenarioId: CLAUDE_WORKFLOW_SCENARIO_ID,
      scenarioRevision: 1,
      projectId: project.id,
      databaseViewId: project.defaultDatabaseViewId,
      pageIdsByKey: {},
      entityIdsByKey,
      minimumCommitSeq: 0,
      materializedAt: new Date().toISOString(),
    };
  },
  async inspect(port, manifest) {
    for (const [key, title] of Object.entries(chats)) {
      const id = manifest.entityIdsByKey?.[key];
      const session = id ? await port.readSession(id) : null;
      if (!session || session.projectId !== manifest.projectId || session.displayTitle !== title)
        throw new Error(`Lumen Session ${key} is missing`);
    }
    return { scenarioId: CLAUDE_WORKFLOW_SCENARIO_ID, scenarioRevision: 1 };
  },
  parseFacts: parseScenarioFacts,
};
