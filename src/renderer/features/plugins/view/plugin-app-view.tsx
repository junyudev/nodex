import { useMemo, useState } from "react";
import {
  pluginAppBindingKey,
  type PluginAppBinding,
} from "../../../../shared/agent-plugins/app-binding";
import type { ModUiSurface } from "../../../../shared/mods/ui/protocol";
import { resourceLocationProjectId } from "../../../../shared/resource-locations";
import { ActivitySpinnerIcon } from "@/components/shared/icons";
import { ChevronRightMdIcon } from "@/components/shared/icons/customize-action-icons";
import { NodexButton } from "@/components/ui/button";
import { RenderBoundary, RenderFailureNotice } from "@/components/ui/render-boundary";
import { PageEmptyState } from "@/components/ui/section-header";
import { useReadRouteComposerAppModelContext } from "@/features/local-conversation/view/composer/composer-app-model-context";
import { useReadPluginAppFollowUp } from "@/features/local-conversation/view/plugin-app-conversation";
import { ModUiView } from "@/features/mods/ui/mod-ui-view";
import { useIntl } from "@/lib/i18n";
import { McpAppRpcError } from "@/lib/mcp-app/mcp-app-host-dispatcher";
import { localizePluginApp } from "@/lib/mod-localization";
import { useResourceLocation } from "@/lib/resource-location-queries";
import { cn } from "@/lib/utils";
import { AppShellHeaderContentRegistrar } from "@/lib/workbench-ui-scopes";
import { buildPluginDetailPath, PLUGINS_ROOT_PATH } from "../plugins-routes";
import { PluginAppLogo } from "./plugin-logo";
import { usePluginAppSession, type PluginAppConversation } from "./use-plugin-app-session";

type AppProps = {
  readonly binding: PluginAppBinding;
  readonly onOpenPlugins?: (path: string) => void;
  readonly unavailable?: boolean;
  readonly conversation?: PluginAppConversation;
  /** Where a sidebar section shows the view's actions. */
  readonly actionsContainer?: HTMLElement | null;
};

export function PluginAppBreadcrumb({ binding }: Pick<AppProps, "binding">) {
  const intl = useIntl();
  const { presentation } = binding;
  const localized = localizePluginApp(presentation, intl.locale);
  const name =
    localized.pluginName ??
    intl.formatMessage({ id: "plugins.pluginAppView.plugin", defaultMessage: "Mod" });
  const title = localized.entryTitle;
  return (
    <AppShellHeaderContentRegistrar
      content={
        <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          <PluginAppLogo presentation={presentation} className="icon-xs shrink-0" />
          <span className="truncate">{name}</span>
          {title && title !== name && (
            <>
              <ChevronRightMdIcon className="icon-xs shrink-0 text-secondary" />
              <span className="truncate">{title}</span>
            </>
          )}
        </div>
      }
    />
  );
}

export function ThreadPluginAppView({
  binding,
  onOpenPlugins,
  hostId,
  threadId,
}: {
  readonly binding: Extract<PluginAppBinding, { kind: "thread" }>;
  readonly onOpenPlugins?: AppProps["onOpenPlugins"];
  readonly hostId: string;
  readonly threadId: string | null;
}) {
  const readFollowUp = useReadPluginAppFollowUp();
  const readContext = useReadRouteComposerAppModelContext();
  const sessionId = binding.sessionId;
  const sourceName = binding.presentation?.pluginName ?? "Mod";
  const conversation = useMemo<PluginAppConversation>(
    () => ({
      send: async (message, id) => {
        const recipient = readFollowUp(sessionId);
        if (!recipient) throw new McpAppRpcError("The chat is unavailable.", -32000);
        return recipient.send(message, id);
      },
      update: threadId
        ? (id, value) => {
            const recipient = readContext({ hostId, threadId });
            if (!readFollowUp(sessionId) || !recipient)
              throw new McpAppRpcError("The chat composer is unavailable.", -32000);
            return recipient.publish({ id, sourceName, server: sourceName }, value);
          }
        : undefined,
    }),
    [hostId, readFollowUp, readContext, sessionId, sourceName, threadId],
  );
  return (
    <PluginAppView binding={binding} conversation={conversation} onOpenPlugins={onOpenPlugins} />
  );
}

export function PluginAppView(props: AppProps) {
  if (props.binding.kind === "page")
    return <PagePluginAppView {...props} pageId={props.binding.pageId} />;
  return <PluginAppSessionView {...props} />;
}

function PagePluginAppView({ pageId, ...props }: AppProps & { readonly pageId: string }) {
  const { data, loading } = useResourceLocation({ kind: "page", pageId });
  const unavailable =
    !loading &&
    (data?.status !== "available" ||
      resourceLocationProjectId(data.segments) !== props.binding.projectId);
  return (
    <PluginAppSessionView
      {...props}
      unavailable={props.unavailable || unavailable}
      key={String(unavailable)}
    />
  );
}

const SURFACES = {
  global: "rail",
  thread: "chat",
  page: "page",
  file: "file",
  sidebar: "sidebar",
} as const satisfies Record<PluginAppBinding["kind"], ModUiSurface>;

/** Keeps a native view's sandbox running without showing it or letting focus into it. */
const HIDDEN_SANDBOX_CLASS = "pointer-events-none absolute size-px overflow-hidden opacity-0";

function PluginAppSessionView(props: AppProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <PluginAppSession
      key={`${attempt}:${pluginAppBindingKey(props.binding)}`}
      {...props}
      onRetry={() => setAttempt(attempt + 1)}
    />
  );
}

function PluginAppSession({
  binding,
  onOpenPlugins,
  conversation,
  unavailable,
  actionsContainer,
  onRetry,
}: AppProps & { readonly onRetry: () => void }) {
  const intl = useIntl();
  const { presentation } = binding;
  const { sandbox, state, native, openLink, dialog } = usePluginAppSession({
    binding,
    conversation,
    unavailable,
    logo: <PluginAppLogo presentation={presentation} className="size-4" />,
  });
  const { status } = state;
  const problem = state.status === "failed" ? state.problem : undefined;
  const inSidebar = binding.kind === "sidebar";
  const description =
    status === "unavailable"
      ? intl.formatMessage({
          id: "plugins.pluginAppView.unavailable",
          defaultMessage: "This app is no longer available here.",
        })
      : intl.formatMessage({
          id: "plugins.pluginAppView.startFailed",
          defaultMessage: "The Mod app could not start.",
        });
  const problemText = problem && (
    <code className="font-mono text-xs wrap-anywhere text-(--color-text-tertiary)">
      {problem.path ? `${problem.path} ` : ""}
      {problem.message}
    </code>
  );
  const actions = (
    <>
      <NodexButton size={inSidebar ? "xs" : "sm"} variant="ghostSecondary" onClick={onRetry}>
        {intl.formatMessage({ id: "plugins.pluginAppView.retry", defaultMessage: "Retry" })}
      </NodexButton>
      {onOpenPlugins && (
        <NodexButton
          size={inSidebar ? "xs" : "sm"}
          variant="ghostSecondary"
          onClick={() => {
            const target = presentation?.target;
            onOpenPlugins(target ? buildPluginDetailPath(target) : PLUGINS_ROOT_PATH);
          }}
        >
          {intl.formatMessage({
            id: "plugins.pluginAppView.openInPlugins",
            defaultMessage: "Open in Mods",
          })}
        </NodexButton>
      )}
    </>
  );
  const spinner = (
    <ActivitySpinnerIcon
      className="icon-sm"
      aria-label={intl.formatMessage({
        id: "plugins.pluginAppView.opening",
        defaultMessage: "Opening Mod app",
      })}
    />
  );
  const drawn = status === "ready" && native;
  return (
    <div className={cn("relative min-w-0", !inSidebar && "h-full min-h-0 flex-1")}>
      <div
        ref={sandbox}
        className={native || inSidebar ? HIDDEN_SANDBOX_CLASS : "h-full min-h-0"}
        aria-hidden={native || inSidebar ? true : undefined}
        inert={native !== null || inSidebar}
      />
      {dialog}
      {drawn ? (
        <RenderBoundary
          resetKey={native}
          renderFailure={({ retry }) => (
            <RenderFailureNotice className="p-3" onRetry={retry}>
              {description}
            </RenderFailureNotice>
          )}
        >
          <ModUiView
            store={native}
            surface={SURFACES[binding.kind]}
            openLink={openLink}
            actionsContainer={actionsContainer}
          />
        </RenderBoundary>
      ) : null}
      {status === "ready" ? null : inSidebar ? (
        <div className="flex min-h-(--height-token-nav-row) min-w-0 flex-col items-start justify-center gap-1 px-2 text-sm text-(--color-text-tertiary)">
          {status === "loading" ? (
            spinner
          ) : (
            <>
              {description}
              {problemText}
              <div className="-mx-2 flex">{actions}</div>
            </>
          )}
        </div>
      ) : (
        <div className="absolute inset-0 grid place-items-center bg-surface">
          {status === "loading" ? (
            spinner
          ) : (
            <PageEmptyState
              illustration={<PluginAppLogo presentation={presentation} className="size-8" />}
              description={
                <>
                  {description}
                  {problemText && <span className="mt-1 block">{problemText}</span>}
                </>
              }
              actions={actions}
            />
          )}
        </div>
      )}
    </div>
  );
}
