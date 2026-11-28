import { useIntl } from "@/lib/i18n";
import { SPACE_ACTION_REASON_MESSAGES } from "../../../shared/space-connection";
import { isRemoteSpace } from "@/lib/renderer-space";
import { lazy, type ComponentProps } from "react";
import { ApplicationSurface } from "@/bootstrap/application-surface";
import { SettingsRouteShell } from "./workbench-settings-route-shell";

const PendingWorktreeRoute = lazy(async () => ({
  default: (await import("./pending-worktree-route")).PendingWorktreeRoute,
}));
const AutomationsRoute = lazy(async () => ({
  default: (await import("@/features/automations/automations-route")).AutomationsRoute,
}));
const loadPluginsRoute = () => import("@/features/plugins/view/plugins-route");
const PluginsRoute = lazy(async () => ({ default: (await loadPluginsRoute()).PluginsRoute }));
/** Loads Plugins and what it paints first while the pointer is on its way to the rail entry. */
export function prefetchPluginsRoute(
  ...input: Parameters<Awaited<ReturnType<typeof loadPluginsRoute>>["prefetchPluginsRoute"]>
): void {
  void loadPluginsRoute().then((route) => route.prefetchPluginsRoute(...input));
}

const InsightsRoute = lazy(async () => ({
  default: (await import("@/features/insights/insights-route")).InsightsRoute,
}));

const SettledChatsRoute = lazy(async () => ({
  default: (await import("@/features/settled-chats/settled-chats-route")).SettledChatsRoute,
}));

type SettingsProps = Omit<ComponentProps<typeof SettingsRouteShell>, "path">;
type AutomationsProps = Omit<ComponentProps<typeof AutomationsRoute>, "path">;
type PluginsProps = Omit<ComponentProps<typeof PluginsRoute>, "path">;
type SettledChatsProps = Omit<ComponentProps<typeof SettledChatsRoute>, "path">;
type PendingWorktreeProps = Omit<ComponentProps<typeof PendingWorktreeRoute>, "clientThreadId">;

interface WorkbenchRouteSurfacesInput {
  readonly settings: {
    readonly path: string | null;
    readonly props: SettingsProps;
  };
  readonly automations: {
    readonly path: string | null;
    readonly props: AutomationsProps;
  };
  readonly plugins: {
    readonly path: string | null;
    readonly props: PluginsProps;
  };
  readonly insights: {
    readonly path: string | null;
  };
  readonly settled: {
    readonly path: string | null;
    readonly props: SettledChatsProps;
  };
  readonly pendingWorktree: {
    readonly clientThreadId: string | null;
    readonly props: PendingWorktreeProps;
  };
}

/**
 * Owns auxiliary route surface selection. The Shell supplies route state and
 * route-specific ports, then consumes the resulting mutually-exclusive views.
 */
export function useWorkbenchRouteSurfaces({
  settings,
  automations,
  plugins,
  insights,
  settled,
  pendingWorktree,
}: WorkbenchRouteSurfacesInput) {
  const intl = useIntl();
  const settingsRouteShell = settings.path ? (
    <ApplicationSurface>
      <SettingsRouteShell path={settings.path} {...settings.props} />
    </ApplicationSurface>
  ) : null;

  // A team window reaches these only through a restored route; they belong to this desktop's
  // own Agents, or to the Space host, so the route says why instead of failing.
  const hostOnly = (reason: string) => (
    <div
      role="status"
      className="flex h-full items-center justify-center text-sm text-token-description-foreground"
    >
      {reason}
    </div>
  );
  const automationsRouteShell = automations.path ? (
    <ApplicationSurface>
      {isRemoteSpace() ? (
        hostOnly(
          intl.formatMessage({
            id: "workbench.useWorkbenchRouteSurfaces.hostAutomations",
            defaultMessage: "Automations for this Space run on its host",
          }),
        )
      ) : (
        <AutomationsRoute path={automations.path} {...automations.props} />
      )}
    </ApplicationSurface>
  ) : null;

  const pluginsRouteShell = plugins.path ? (
    <ApplicationSurface>
      {isRemoteSpace() ? (
        hostOnly(intl.formatMessage(SPACE_ACTION_REASON_MESSAGES.remoteAgent))
      ) : (
        <PluginsRoute path={plugins.path} {...plugins.props} />
      )}
    </ApplicationSurface>
  ) : null;

  const insightsRouteShell = insights.path ? (
    <ApplicationSurface>
      {isRemoteSpace() ? (
        hostOnly(intl.formatMessage(SPACE_ACTION_REASON_MESSAGES.remoteAgent))
      ) : (
        <InsightsRoute />
      )}
    </ApplicationSurface>
  ) : null;

  // Settled reads the Space's own chats, so a team window shows them too.
  const settledRouteShell = settled.path ? (
    <ApplicationSurface>
      <SettledChatsRoute path={settled.path} {...settled.props} />
    </ApplicationSurface>
  ) : null;

  const pendingWorktreeRouteShell = pendingWorktree.clientThreadId ? (
    <ApplicationSurface>
      <PendingWorktreeRoute
        clientThreadId={pendingWorktree.clientThreadId}
        {...pendingWorktree.props}
      />
    </ApplicationSurface>
  ) : null;

  return {
    automationsRouteShell,
    pluginsRouteShell,
    insightsRouteShell,
    settledRouteShell,
    pendingWorktreeRouteShell,
    settingsRouteShell,
  };
}
