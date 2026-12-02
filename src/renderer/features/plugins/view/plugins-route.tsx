import type { CustomizeNavigation } from "../customize-navigation";
import type { QueryClient } from "@tanstack/react-query";
import {
  prefetchPluginsDirectory,
  selectorToRouteTarget,
  type PluginContext,
} from "../plugin-management";
import { buildPluginDetailPath, resolvePluginsRouteState } from "../plugins-routes";
import { ModReviewProvider } from "./mod-review-dialog";
import { useCodexPluginsUnavailable } from "./codex-required-state";
import { PluginAppsOnboarding } from "./plugin-apps-onboarding";
import { PluginDetailPage } from "./plugin-detail-page";
import { PluginsDirectoryPage } from "./plugins-directory-page";
import { SkillRoutePage } from "./skill-route-page";
import { SkillsPage } from "./skills-page";

/** Customize manages the local host's plugins for the Project it was opened over. */
const customizeContext = (projectId: string | null): PluginContext => ({
  hostId: "local",
  projectId,
});

export function prefetchPluginsRoute(client: QueryClient, projectId: string | null): void {
  prefetchPluginsDirectory(client, customizeContext(projectId));
}

export interface PluginsRouteProps {
  readonly path: string;
  readonly navigation: CustomizeNavigation;
}

/** Customize's main surface: the Mods directory, a Mod's details, or Skills. */
export function PluginsRoute({ path, navigation }: PluginsRouteProps) {
  const state = resolvePluginsRouteState(path);
  const codexUnavailable = useCodexPluginsUnavailable();
  const context = customizeContext(navigation.projectId);
  // Grids switch to two columns from the page's width, not the content column's.
  return (
    <ModReviewProvider
      context={context}
      onInstalled={({ pluginId, selector }) =>
        navigation.onNavigate(
          buildPluginDetailPath(selectorToRouteTarget({ nativeId: pluginId, selector })),
        )
      }
    >
      <div className="@container/skills-grid flex h-full w-full min-w-0 flex-1 flex-col">
        {state.page === "directory" ? (
          <PluginsDirectoryPage
            context={context}
            navigation={navigation}
            tab={state.tab}
            category={state.category}
            search={state.search}
          />
        ) : state.page === "plugin" ? (
          <PluginDetailPage
            key={state.target.pluginId}
            context={context}
            navigation={navigation}
            target={state.target}
            browse={state.browse}
          />
        ) : state.page === "skill" ? (
          <SkillRoutePage
            context={context}
            navigation={navigation}
            skillId={state.skillId}
            created={state.created}
          />
        ) : (
          <SkillsPage context={context} navigation={navigation} />
        )}
        {!codexUnavailable && <PluginAppsOnboarding context={context} navigation={navigation} />}
      </div>
    </ModReviewProvider>
  );
}
