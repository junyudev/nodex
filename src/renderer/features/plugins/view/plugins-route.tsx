import { NodexButton } from "@/components/ui/button";
import { AppComponentRequirement } from "@/features/app-components/app-component-requirement";
import { providerComponentReadiness } from "@/features/app-components/provider-component-setup";
import { useAppComponent } from "@/features/app-components/use-app-components";
import { PageEmptyState } from "@/components/ui/section-header";
import { useIntl } from "@/lib/i18n";
import type { ReactNode } from "react";
import { useAgentRuntimeProviders } from "@/lib/use-agent-runtime-providers";
import type {
  CustomizeContext,
  CustomizeItem,
  CustomizeItemHost,
  CustomizeNavigation,
} from "../customize-navigation";
import { resolveCustomizeHomePage } from "../plugins-routes";
import type { QueryClient } from "@tanstack/react-query";
import { prefetchPluginsDirectory, type PluginContext } from "../plugin-management";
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

/** Customize manages the local host's plugins for the Project it was opened over. */
const customizeContext = (projectId: string | null): PluginContext => ({
  hostId: "local",
  projectId,
});

/** What Customize paints first: its sidebar's installed plugins and the plugin directory. */
export function prefetchCustomizeHome(client: QueryClient, projectId: string | null): void {
  prefetchPluginsDirectory(client, customizeContext(projectId));
}

export interface CustomizeHomeProps {
  readonly path: string;
  readonly navigation: CustomizeNavigation;
}

/** Plugins, their directory and their pages need Codex; this says so in their place. */
function usePluginsUnavailable(navigation: CustomizeNavigation): ReactNode | null {
  const intl = useIntl();
  const codex = useAgentRuntimeProviders().data?.find(({ instanceId }) => instanceId === "codex");
  const component = useAppComponent("codex");
  const readiness = providerComponentReadiness(component);
  const unavailable =
    codex?.componentUnavailableReason !== undefined ||
    (!codex?.installed && (readiness === "installing" || readiness === "failed"));
  if (!unavailable) return null;
  const external = codex?.componentUnavailableReason === "external-unusable";
  if (!component)
    return (
      <PageEmptyState
        title={intl.formatMessage({
          id: "plugins.pluginsRoute.requiresCodex",
          defaultMessage: "Plugins require Codex",
        })}
      />
    );
  return (
    <PageEmptyState
      title={intl.formatMessage({
        id: "plugins.pluginsRoute.needsCodex",
        defaultMessage: "Plugins need Codex",
      })}
      description={
        external
          ? codex.message
          : intl.formatMessage({
              id: "plugins.pluginsRoute.installDescription",
              defaultMessage:
                "Plugins, skills and MCP servers are managed through Codex. Install it to browse and add them.",
            })
      }
      actions={
        external ? (
          <NodexButton size="xs" variant="secondary" onClick={navigation.onOpenAgentsSettings}>
            {intl.formatMessage({
              id: "conversation.agentReadinessNotice.settings",
              defaultMessage: "Settings",
            })}
          </NodexButton>
        ) : (
          <AppComponentRequirement id="codex" />
        )
      }
    />
  );
}

/**
 * The Customize Scene's Home: the page Customize's sidebar chose, Instructions, Skills or the
 * plugin directory. Every item these pages list opens beside the Home.
 */
export function CustomizeHome({ path, navigation }: CustomizeHomeProps) {
  const page = resolveCustomizeHomePage(path);
  const pluginsUnavailable = usePluginsUnavailable(navigation);
  const context = customizeContext(navigation.projectId);
  if (page.page === "instructions")
    return <InstructionsPage context={context} navigation={navigation} />;
  if (page.page === "directory" && pluginsUnavailable) return pluginsUnavailable;
  // Grids switch to two columns from the page's width, not the content column's.
  return (
    <div className="@container/skills-grid flex h-full w-full min-w-0 flex-1 flex-col">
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
      {pluginsUnavailable ? null : (
        <PluginAppsOnboarding context={context} navigation={navigation} />
      )}
    </div>
  );
}

/**
 * One Customize item as a surface: an instruction, a system prompt, an instruction file, what an
 * Agent receives, a skill or a plugin. The same surface shows beside the Customize Home and beside
 * a chat.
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
  const pluginsUnavailable = usePluginsUnavailable(host.navigation);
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
        pluginsUnavailable ?? (
          <div className="@container/skills-grid flex h-full w-full min-w-0 flex-1 flex-col">
            <PluginDetailPage context={context} target={item.target} host={host} />
          </div>
        )
      );
  }
}
