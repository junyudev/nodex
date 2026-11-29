import type { ReactNode } from "react";
import type {
  CustomizeContext,
  CustomizeItem,
  CustomizeItemHost,
  CustomizeNavigation,
} from "../customize-navigation";
import { resolveCustomizeHomePage } from "../plugins-routes";
import type { QueryClient } from "@tanstack/react-query";
import {
  prefetchPluginsDirectory,
  selectorToRouteTarget,
  type PluginContext,
} from "../plugin-management";
import { useCodexPluginsUnavailable } from "./codex-required-state";
import { ModReviewProvider } from "./mod-review-dialog";
import { PluginAppsOnboarding } from "./plugin-apps-onboarding";
import { PluginDetailPage } from "./plugin-detail-page";
import { PluginsDirectoryPage } from "./plugins-directory-page";
import { SkillItemPage } from "./skill-route-page";
import { SkillsPage } from "./skills-page";
import { InstructionFilePage } from "@/features/instructions/view/instruction-file-page";
import { InstructionPage } from "@/features/instructions/view/instruction-page";
import { InstructionsPage } from "@/features/instructions/view/instructions-page";
import { InstructionsPreviewPage } from "@/features/instructions/view/instructions-preview-page";
import { SystemPromptPage } from "@/features/instructions/view/system-prompt-page";

/** Customize manages the local host's Mods for the Project it was opened over. */
const customizeContext = (projectId: string | null): PluginContext => ({
  hostId: "local",
  projectId,
});

/** What Customize paints first: its sidebar's installed Mods and their directory. */
export function prefetchCustomizeHome(client: QueryClient, projectId: string | null): void {
  prefetchPluginsDirectory(client, customizeContext(projectId));
}

export interface CustomizeHomeProps {
  readonly path: string;
  readonly navigation: CustomizeNavigation;
}

/** Gives a Customize surface its Mod reviews. An installed Mod opens in a tab that stays. */
function CustomizeModReviews({
  context,
  navigation,
  children,
}: {
  readonly context: PluginContext;
  readonly navigation: CustomizeNavigation;
  readonly children: ReactNode;
}) {
  return (
    <ModReviewProvider
      context={context}
      onInstalled={({ pluginId, selector }) =>
        navigation.openItem(
          { kind: "plugin", target: selectorToRouteTarget({ nativeId: pluginId, selector }) },
          { mode: "durable" },
        )
      }
    >
      {/* Grids switch to two columns from the surface's width, not the content column's. */}
      <div className="@container/skills-grid flex h-full w-full min-w-0 flex-1 flex-col">
        {children}
      </div>
    </ModReviewProvider>
  );
}

/**
 * The Customize Scene's Home: the page Customize's sidebar chose, Instructions, Skills or the
 * Mods directory. Every item these pages list opens beside the Home.
 */
export function CustomizeHome({ path, navigation }: CustomizeHomeProps) {
  const page = resolveCustomizeHomePage(path);
  const codexUnavailable = useCodexPluginsUnavailable();
  const context = customizeContext(navigation.projectId);
  if (page.page === "instructions")
    return <InstructionsPage context={context} navigation={navigation} />;
  return (
    <CustomizeModReviews context={context} navigation={navigation}>
      {page.page === "directory" ? (
        <PluginsDirectoryPage
          context={context}
          navigation={navigation}
          tab={page.tab}
          category={page.category}
          search={page.search}
        />
      ) : (
        <SkillsPage context={context} navigation={navigation} />
      )}
      {codexUnavailable ? null : <PluginAppsOnboarding context={context} navigation={navigation} />}
    </CustomizeModReviews>
  );
}

/**
 * One Customize item as a surface: an instruction, a system prompt, an instruction file, what an
 * Agent receives, a skill or a Mod. The same surface shows beside the Customize Home and beside a
 * chat.
 */
export function CustomizeItemSurface({
  item,
  context,
  host,
}: {
  readonly item: CustomizeItem;
  readonly context: CustomizeContext;
  readonly host: CustomizeItemHost;
}) {
  switch (item.kind) {
    case "instruction":
      return <InstructionPage instructionId={item.instructionId} host={host} />;
    case "system_prompt":
      return (
        <SystemPromptPage systemPromptId={item.systemPromptId} context={context} host={host} />
      );
    case "instruction_file":
      return <InstructionFilePage context={context} fileId={item.fileId} host={host} />;
    case "agent_instructions":
      return (
        <InstructionsPreviewPage
          context={context}
          agentId={item.agentId}
          systemPromptId={item.systemPromptId ?? null}
          host={host}
        />
      );
    case "skill":
      return <SkillItemPage context={context} skillId={item.skillId} host={host} />;
    case "plugin":
      return (
        <CustomizeModReviews context={context} navigation={host.navigation}>
          <PluginDetailPage context={context} target={item.target} host={host} />
        </CustomizeModReviews>
      );
  }
}
