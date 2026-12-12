import { mkdir } from "node:fs/promises";
import path from "node:path";
import { asciiDirectoryName } from "../../../src/shared/ascii-name";
import { parseScenarioFacts, type ScenarioDomainRecipe, type ScenarioManifest } from "../contracts";

export const FLEET_SCENARIO_ID = "agents/fleet";
const projects = ["Lumen", "Relay", "Atlas"] as const;

interface FleetChat {
  project: (typeof projects)[number] | null;
  agent: "claude" | "codex";
  title: string;
  line: string;
  done?: boolean;
  approval?: boolean;
  workflows?: boolean;
  review?: readonly string[];
  delegate?: readonly string[];
  dispatch?: boolean;
}

export const fleetChats: readonly FleetChat[] = [
  {
    project: "Lumen",
    agent: "claude",
    title: "Audit the checkout redesign",
    line: "I’m checking each checkout path against the release checklist.",
    review: [
      "Cart totals",
      "Tax rounding",
      "Currency fallback",
      "Promo codes",
      "Guest checkout",
      "Account lookup",
      "Address validation",
      "Shipping zones",
      "Saved cards",
      "Gift credit",
      "Inventory lock",
      "Order preview",
      "Wallet handoff",
      "Receipt email",
      "Retry policy",
      "Duplicate orders",
      "Analytics events",
      "Payment errors",
      "Refund states",
      "Screen readers",
      "Keyboard focus",
      "Small screens",
      "Translation coverage",
    ],
    delegate: ["Replay payment callbacks", "Check mobile redirects"],
  },
  {
    project: "Lumen",
    agent: "claude",
    title: "Prepare the staging release",
    line: "I’ll run the release checks and verify the onboarding guide in parallel.",
    workflows: true,
    review: [
      "Image tags",
      "Build outputs",
      "Feature flags",
      "Rollout owners",
      "Changelog",
      "Support links",
      "Sample data",
      "SDK versions",
      "Release branch",
      "Test accounts",
    ],
  },
  {
    project: "Relay",
    agent: "codex",
    title: "Trace dropped events after reconnect",
    line: "I’m replaying the reconnect sequence on both sides of the stream.",
    delegate: ["Inspect resume cursors", "Trace client retries"],
  },
  {
    project: "Atlas",
    agent: "codex",
    title: "Rebuild the staging index",
    line: "I’ve checked the migration against the staging snapshot.",
    approval: true,
  },
  {
    project: "Relay",
    agent: "claude",
    title: "Profile webhook throughput",
    line: "I’m collecting the p99 latency for burst traffic.",
    dispatch: true,
  },
  {
    project: "Atlas",
    agent: "claude",
    title: "修复搜索结果高亮偏移",
    line: "我会对照原文检查分词边界和组合字符。",
    review: ["中文分词", "Unicode normalization"],
  },
  {
    project: "Relay",
    agent: "codex",
    title: "Bound the retry queue",
    line: "I’m checking how the queue behaves when a worker stalls.",
  },
  {
    project: "Lumen",
    agent: "claude",
    title: "Reduce first paint on product pages",
    line: "I’m comparing the critical CSS with the initial network trace.",
    delegate: ["Measure font loading"],
  },
  {
    project: "Atlas",
    agent: "codex",
    title: "Batch embedding writes",
    line: "I’m measuring write amplification at three batch sizes.",
  },
  {
    project: null,
    agent: "claude",
    title: "Compare local build caches",
    line: "I’ll compare clean and incremental builds on the same checkout.",
  },
  {
    project: "Lumen",
    agent: "codex",
    title: "Fix the empty basket placeholder",
    line: "The empty state now waits for hydration.",
    done: true,
  },
  {
    project: "Atlas",
    agent: "claude",
    title: "补全索引回滚文档",
    line: "已补充回滚步骤和验证命令。",
    done: true,
  },
  {
    project: "Relay",
    agent: "codex",
    title: "Pin the event schema version",
    line: "Pinned the producer and consumer to the same schema.",
    done: true,
  },
  {
    project: "Lumen",
    agent: "claude",
    title: "Refresh checkout snapshots",
    line: "Updated the tablet and phone baselines.",
    done: true,
  },
];

export function fleetId(manifest: ScenarioManifest, key: string) {
  const id = manifest.entityIdsByKey?.[key];
  if (!id) throw new Error(`Missing fleet identity for ${key}`);
  return id;
}

export const agentsFleetScenario: ScenarioDomainRecipe = {
  id: FLEET_SCENARIO_ID,
  revision: 1,
  async materialize(port, workspace) {
    const entityIdsByKey: Record<string, string> = {};
    let databaseViewId;
    for (const name of projects) {
      // Runtime workspace ownership is exclusive to one Project.
      const source = path.join(workspace, asciiDirectoryName(name, "project"));
      await mkdir(source);
      const project = await port.createProject({ name, sources: [source] });
      entityIdsByKey[name] = project.id;
      if (name === projects[0]) databaseViewId = project.defaultDatabaseViewId;
    }
    if (!databaseViewId) throw new Error("Lumen needs its default View");
    for (const { project, title } of fleetChats) {
      const chat = await port.createRelatedChat({
        projectId: project ? entityIdsByKey[project]! : null,
        relatedPageIds: [],
        noThreadFallbackTitle: title,
      });
      entityIdsByKey[title] = chat.sessionId;
    }
    return {
      version: 1,
      scenarioId: FLEET_SCENARIO_ID,
      scenarioRevision: 1,
      projectId: entityIdsByKey[projects[0]]!,
      databaseViewId,
      pageIdsByKey: {},
      entityIdsByKey,
      minimumCommitSeq: 0,
      materializedAt: new Date().toISOString(),
    };
  },
  async inspect(port, manifest) {
    for (const { project, title } of fleetChats) {
      const session = await port.readSession(fleetId(manifest, title));
      if (
        !session ||
        session.projectId !== (project ? fleetId(manifest, project) : null) ||
        session.displayTitle !== title
      )
        throw new Error(`Missing fleet chat: ${title}`);
    }
    return { scenarioId: FLEET_SCENARIO_ID, scenarioRevision: 1 };
  },
  parseFacts: parseScenarioFacts,
};
