import { mkdir } from "node:fs/promises";
import path from "node:path";
import { asciiDirectoryName } from "../../../src/shared/ascii-name";
import { parseScenarioFacts, type ScenarioDomainRecipe, type ScenarioManifest } from "../contracts";

export const FLEET_SCENARIO_ID = "agents/fleet";
const projects = ["Lumen", "Relay", "Atlas"] as const;

/** What a chat or subagent says and does after its opening, as Aerial view's selection follows it. */
type FleetBeat =
  | { readonly say: string }
  | { readonly plan: readonly (readonly [string, "completed" | "running" | "pending"])[] }
  | { readonly think: string }
  | { readonly run: string };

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
  progress?: readonly FleetBeat[];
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
    progress: [
      {
        plan: [
          ["Map every checkout path", "completed"],
          ["Check each path against the release checklist", "completed"],
          ["Follow up on payment callbacks and mobile redirects", "running"],
          ["Write up the findings", "pending"],
        ],
      },
      {
        say: "Twenty-one of the twenty-three paths match the checklist. Payment callbacks and mobile redirects need a closer look, so two subagents are replaying them now; I’ll fold what they find into the write-up.",
      },
    ],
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
    progress: [
      {
        think:
          "**Comparing resume cursors across the reconnect**\n\nThe server resumes from the last acknowledged offset, but the client may persist a later one.",
      },
      {
        say: "The server resumes from the last acknowledged offset while the client keeps the last received one, so an event in flight during the drop is skipped. I’m confirming that against the captured trace before proposing a fix.",
      },
    ],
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
    progress: [
      {
        say: "偏移来自组合字符：高亮按 UTF-16 下标计算，而分词器返回的是码点下标。我正在把两边统一到码点，并补一个包含组合重音和 emoji 的回归用例。",
      },
      {
        plan: [
          ["定位偏移来源", "completed"],
          ["统一高亮与分词的下标", "running"],
          ["补充回归用例", "pending"],
        ],
      },
    ],
  },
  {
    project: "Relay",
    agent: "codex",
    title: "Bound the retry queue",
    line: "I’m checking how the queue behaves when a worker stalls.",
    progress: [
      {
        plan: [
          ["Reproduce a stalled worker", "completed"],
          ["Cap retries per job", "completed"],
          ["Load-test with two stalled workers", "running"],
          ["Document the new limits", "pending"],
        ],
      },
      {
        say: "With one stalled worker the queue now holds at 64 jobs and drains in under a minute. Running the load test with two stalled workers next to confirm the cap holds.",
      },
      { run: "pnpm test:load --stall-workers 2 --duration 5m" },
    ],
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
    progress: [
      {
        say: "Clean builds take 4m 12s on this checkout. Measuring an incremental build after touching one shared module now.",
      },
      { run: "vp run build --profile" },
    ],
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

/** What delegated and dispatched work says and does, by the task it was given. */
export const fleetWork: Readonly<Record<string, readonly FleetBeat[]>> = {
  "Replay payment callbacks": [
    {
      say: "Replaying the 214 recorded callbacks against the new handler; 180 so far, with no duplicate charges.",
    },
    { run: "pnpm replay:callbacks --since 2026-12-01 --handler v2" },
  ],
  "Check mobile redirects": [
    {
      think:
        "**Following the 3-D Secure return path**\n\nThe redirect comes back through the in-app browser.",
    },
    {
      say: "The 3-D Secure return lands on the old success URL inside the in-app browser. Checking whether the new route is registered for deep links.",
    },
  ],
  "Benchmark slow consumers": [
    {
      say: "Throughput drops to 40% once one consumer falls more than 10k events behind. Profiling the fan-out next.",
    },
    { run: "k6 run bench/slow-consumer.js" },
  ],
};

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
